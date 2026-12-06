/**
 * In-page half of benchmarks/panini/run.mjs, for a FOSS Earth app opened with
 * `?panoramaTest=1`. It reads that test hook and the frame profiler, changes
 * only registry parameters, and moves the globe camera.
 */
(() => {
  const T = window.__fossEarthPanoramaTest;
  if (!T) throw new Error("No panorama test hook: open the app with ?panoramaTest=1.");
  const { runtime, settings } = T;
  const scene = runtime.scene;
  const engine = runtime.engine;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function frames(count) {
    return new Promise(resolve => {
      let left = count;
      const observer = scene.onAfterRenderObservable.add(() => {
        if (--left > 0) { runtime.requestRender(); return; }
        scene.onAfterRenderObservable.remove(observer);
        resolve();
      });
      runtime.requestRender();
    });
  }

  const pending = () => runtime.getTileMetrics()?.pendingTiles ?? runtime.status?.pendingTiles ?? 0;

  /** Waits until nothing is pending and no frame has been asked for during `quietMs`. */
  async function settle(timeoutMs = 90_000, quietMs = 2000) {
    const deadline = performance.now() + timeoutMs;
    let quietSince = null;
    while (performance.now() < deadline) {
      if (!runtime.isRendering() && !pending()) {
        quietSince ??= performance.now();
        if (performance.now() - quietSince >= quietMs) return true;
      } else quietSince = null;
      await sleep(100);
    }
    return false;
  }

  async function apply(values) {
    const result = settings.setMany(values);
    if (!result.ok) throw new Error(`Could not apply ${JSON.stringify(values)}: ${result.reason}`);
    await frames(4);
    await scene.whenReadyAsync();
    await frames(6);
  }

  const chain = () => (scene.activeCamera?._postProcesses ?? []).filter(Boolean).map(pass => ({ name: pass.name, ready: pass.isReady(), width: pass.width, height: pass.height }));

  /** Draw calls of one frame with the view held still. */
  async function drawCallsPerFrame() {
    await frames(3);
    const before = engine._drawCalls?.current ?? 0;
    await frames(10);
    return ((engine._drawCalls?.current ?? 0) - before) / 10;
  }

  function info() {
    const camera = scene.activeCamera;
    const gl = engine._gl;
    const debug = gl?.getExtension?.("WEBGL_debug_renderer_info");
    const m = camera?.getProjectionMatrix().m;
    return {
      rendererMode: runtime.renderer.mode,
      gpu: gl ? (debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : engine._adapter?.info ?? engine.getInfo?.() ?? null,
      renderSize: [engine.getRenderWidth(), engine.getRenderHeight()],
      canvasCss: [engine.getRenderingCanvas().clientWidth, engine.getRenderingCanvas().clientHeight],
      devicePixelRatio: window.devicePixelRatio,
      hardwareScaling: engine.getHardwareScalingLevel(),
      resolutionScale: settings.get("renderer.resolutionScale"),
      dynamicResolution: settings.get("renderer.dynamicResolution"),
      upscaling: settings.get("renderer.upscaling"),
      antialias: settings.get("renderer.antialias"),
      frameRateCap: settings.get("renderer.frameRateCap"),
      projectionSetting: settings.get("camera.projection"),
      fieldOfView: settings.get("camera.fieldOfView"),
      fieldOfViewAxis: settings.has("camera.fieldOfView.axis") ? settings.get("camera.fieldOfView.axis") : "vertical",
      verticalFovDeg: camera ? (camera.fov * 180) / Math.PI : null,
      horizontalFovDeg: m ? (2 * Math.atan(1 / Math.abs(m[0])) * 180) / Math.PI : null,
      isGlobeCamera: camera === runtime.geospatialCamera,
      chain: chain(),
      gpuTimed: runtime.frameProfile.gpuTimed(),
      crossOriginIsolated: window.crossOriginIsolated === true,
      activeMeshes: scene.getActiveMeshes().length,
      tiles: runtime.getTileMetrics?.() ?? null,
    };
  }

  async function pose(view, quietMs = 2000) {
    runtime.setViewState(view);
    await frames(4);
    const settled = await settle(90_000, quietMs);
    await frames(4);
    return settled;
  }

  /**
   * Flies the same path by elapsed time while frames are held continuous, and
   * returns each frame's interval, GPU and CPU milliseconds.
   */
  async function sweep({ seconds, from, still = false }) {
    runtime.setViewState(from);
    await frames(4);
    await settle(still ? 2_000 : 20_000, still ? 200 : 800);
    runtime.frameProfile.profiler.reset();
    runtime.beginContinuous();
    const started = performance.now();
    await new Promise(resolve => {
      const observer = scene.onBeforeRenderObservable.add(() => {
        const t = (performance.now() - started) / 1000;
        if (t >= seconds) { scene.onBeforeRenderObservable.remove(observer); resolve(); return; }
        const share = t / seconds;
        if (!still) runtime.setViewState({ ...from, lonDeg: from.lonDeg + share * 0.08, headingDeg: from.headingDeg + share * 360 });
      });
    });
    runtime.endContinuous();
    return runtime.frameProfile.trace().frames.map(entry => ({
      interval: entry.intervalMs,
      gpu: entry.sections["gpu/globe"] ?? 0,
      render: entry.sections.render ?? 0,
    }));
  }

  /** Mean absolute horizontal-plus-vertical luma step in a rectangle: how much fine detail it holds. */
  function gradient(data, width, height) {
    const luma = new Float32Array(width * height);
    for (let i = 0; i < luma.length; i++) luma[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
    let sum = 0;
    for (let y = 0; y < height - 1; y++) for (let x = 0; x < width - 1; x++) {
      const i = y * width + x;
      sum += Math.abs(luma[i + 1] - luma[i]) + Math.abs(luma[i + width] - luma[i]);
    }
    return sum / ((width - 1) * (height - 1));
  }

  function psnr(a, b) {
    let sum = 0;
    for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) sum += (a[i + c] - b[i + c]) ** 2;
    const mse = sum / ((a.length / 4) * 3);
    return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
  }

  const images = new Map();
  async function keep(key, base64) {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    images.set(key, await createImageBitmap(new Blob([bytes], { type: "image/png" })));
    return [images.get(key).width, images.get(key).height];
  }

  /** Crops are shares of the screen: [left, top, width, height]. */
  const pixels = (key, [fx, fy, fw, fh]) => {
    const image = images.get(key);
    const x = Math.round(image.width * fx), y = Math.round(image.height * fy);
    const width = Math.round(image.width * fw), height = Math.round(image.height * fh);
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    context.drawImage(image, x, y, width, height, 0, 0, width, height);
    return context.getImageData(0, 0, width, height);
  };

  function measure(key, crop, reference) {
    const own = pixels(key, crop);
    const result = { gradient: gradient(own.data, own.width, own.height) };
    if (reference) {
      const other = pixels(reference, crop);
      result.referenceGradient = gradient(other.data, other.width, other.height);
      result.detailKept = result.gradient / result.referenceGradient;
      result.psnrDb = psnr(own.data, other.data);
    }
    return result;
  }

  /** Crops side by side, each magnified by a whole factor without smoothing, labelled. */
  async function sheet(items, crop, zoom) {
    const parts = items.map(item => ({ ...item, data: pixels(item.key, crop) }));
    const { width, height } = parts[0].data;
    const gap = 8, label = 28;
    const canvas = new OffscreenCanvas(parts.length * width * zoom + (parts.length - 1) * gap, height * zoom + label);
    const context = canvas.getContext("2d");
    context.fillStyle = "#000";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingEnabled = false;
    for (const [index, part] of parts.entries()) {
      const source = new OffscreenCanvas(width, height);
      source.getContext("2d").putImageData(part.data, 0, 0);
      const x = index * (width * zoom + gap);
      context.drawImage(source, x, label, width * zoom, height * zoom);
      context.fillStyle = "#fff";
      context.font = "18px sans-serif";
      context.fillText(part.label, x + 6, 20);
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }

  /**
   * Forward warp of the pass now in use: a source (rectilinear) NDC point to
   * the output NDC that shows it; identity without a pass.
   */
  function toOutput(sx, sy) {
    const p = runtime.paniniProjection?.();
    if (!p || !(p.distance > 0 || p.verticalCompensation > 0)) return [sx, sy];
    const rx = sx * p.sourceTanX, ry = sy * p.sourceTanY, rz = 1;
    const horizontal = Math.hypot(rx, rz), d = p.distance, s = p.verticalCompensation;
    const cos = rz / horizontal, sin = rx / horizontal;
    const scale = (d + 1) / (d + cos);
    const t = sin / cos, m = s > 0 ? 1 + s * (1 / Math.sqrt(1 + (t * t) / ((d + 1) * (d + 1))) - 1) : 1;
    return [(scale * sin) / p.planeX, (scale * (ry / horizontal)) / m / p.planeY];
  }

  /**
   * The geometric horizon (WGS84 ellipsoid seen from the eye's height) on the
   * screen as it is drawn now: output NDC points left to right, and its bow,
   * the middle's height above the side edges' as a share of screen height
   * (positive: arched up in the middle).
   */
  function horizon(samples = 4096) {
    const camera = scene.activeCamera;
    const eye = scene.floatingOriginOffset;
    const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f);
    const px = Math.hypot(eye.x, eye.y);
    let lat = Math.atan2(eye.z, px * (1 - e2)), height = 0;
    for (let i = 0; i < 8; i++) {
      const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
      height = px / Math.cos(lat) - n;
      lat = Math.atan2(eye.z, px * (1 - (e2 * n) / (n + height)));
    }
    const lon = Math.atan2(eye.y, eye.x);
    const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2), mRad = (n * (1 - e2)) / (1 - e2 * Math.sin(lat) ** 2);
    const radius = Math.sqrt(n * mRad);
    const dip = Math.acos(radius / (radius + Math.max(0, height)));
    const up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
    const east = [-Math.sin(lon), Math.cos(lon), 0];
    const north = [up[1] * east[2] - up[2] * east[1], up[2] * east[0] - up[0] * east[2], up[0] * east[1] - up[1] * east[0]];
    const view = camera.getViewMatrix().m, proj = camera.getProjectionMatrix().m;
    const points = [];
    for (let i = 0; i < samples; i++) {
      const az = (i / samples) * 2 * Math.PI;
      const w = [0, 1, 2].map(k => Math.cos(dip) * (Math.cos(az) * north[k] + Math.sin(az) * east[k]) - Math.sin(dip) * up[k]);
      // Row vectors: v' = w·M, rotation only.
      const v = [0, 1, 2].map(c => w[0] * view[c] + w[1] * view[4 + c] + w[2] * view[8 + c]);
      const cx = v[0] * proj[0] + v[1] * proj[4] + v[2] * proj[8];
      const cy = v[0] * proj[1] + v[1] * proj[5] + v[2] * proj[9];
      const cw = v[0] * proj[3] + v[1] * proj[7] + v[2] * proj[11];
      if (!(cw > 1e-6)) continue;
      const [x, y] = toOutput(cx / cw, cy / cw);
      if (Math.abs(x) <= 1.5) points.push([x, y]);
    }
    points.sort((p, q) => p[0] - q[0]);
    const at = x => {
      for (let i = 1; i < points.length; i++) if (points[i][0] >= x) {
        const [x0, y0] = points[i - 1], [x1, y1] = points[i];
        return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
      }
      return null;
    };
    const spansScreen = points.length > 2 && points[0][0] <= -1 && points[points.length - 1][0] >= 1;
    const middle = spansScreen ? at(0) : null, left = spansScreen ? at(-1) : null, right = spansScreen ? at(1) : null;
    const visible = points.filter(([x, y]) => Math.abs(x) <= 1 && Math.abs(y) <= 1);
    return {
      heightMeters: height, dipDeg: (dip * 180) / Math.PI,
      middleY: middle, edgeY: spansScreen ? (left + right) / 2 : null,
      bowShare: spansScreen ? (middle - (left + right) / 2) / 2 : null,
      visibleShare: points.length ? visible.length / points.filter(([x]) => Math.abs(x) <= 1).length : 0,
      ends: spansScreen ? [[-1, left], [1, right]] : null,
      points: points.filter(([x], i) => Math.abs(x) <= 1.02 && (i % 4 === 0 || i === points.length - 1)),
    };
  }

  /** Hides everything but the globe canvas (display: none, so no world cover stays), and shows a label in the corner. */
  let hidden = null, labelBox = null;
  function captureMode(on) {
    const canvas = engine.getRenderingCanvas();
    if (on && !hidden) {
      hidden = [];
      for (let node = canvas; node && node !== document.body; node = node.parentElement) {
        for (const sibling of node.parentElement?.children ?? []) {
          if (sibling === node || sibling.tagName === "SCRIPT" || sibling.tagName === "STYLE") continue;
          hidden.push([sibling, sibling.style.display]);
          sibling.style.display = "none";
        }
      }
      labelBox = document.createElement("div");
      labelBox.style.cssText = "position:fixed;left:10px;top:10px;z-index:2147483647;padding:4px 10px;border-radius:4px;background:rgba(0,0,0,.72);color:#fff;font:600 22px/1.25 system-ui,sans-serif;pointer-events:none;white-space:pre";
      document.body.append(labelBox);
    } else if (!on && hidden) {
      for (const [element, display] of hidden) element.style.display = display;
      hidden = null;
      labelBox?.remove();
      labelBox = null;
    }
    return [canvas.clientWidth, canvas.clientHeight];
  }
  function label(text) {
    if (labelBox) { labelBox.textContent = text; labelBox.style.display = text ? "" : "none"; }
  }

  /** Switches settings and draws a few frames, without waiting for shaders the warm-up has compiled. */
  async function quick(values, count = 3) {
    const result = settings.setMany(values);
    if (!result.ok) throw new Error(`Could not apply ${JSON.stringify(values)}: ${result.reason}`);
    await frames(count);
  }

  /**
   * Kept images in a grid, each scaled to cell size, labelled, with optional
   * polylines in output NDC (the horizon, and its chord as a dashed line).
   */
  async function contact(items, { columns, cellWidth, cellHeight, title = "" }) {
    const gap = 6, head = title ? 40 : 0, labelHeight = 30;
    const rows = Math.ceil(items.length / columns);
    const canvas = new OffscreenCanvas(columns * cellWidth + (columns - 1) * gap, head + rows * (cellHeight + labelHeight + gap) - gap);
    const context = canvas.getContext("2d");
    context.fillStyle = "#111";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#fff";
    context.font = "600 24px sans-serif";
    if (title) context.fillText(title, 8, 28);
    for (const [index, item] of items.entries()) {
      const x = (index % columns) * (cellWidth + gap), y = head + Math.floor(index / columns) * (cellHeight + labelHeight + gap);
      context.fillStyle = "#fff";
      context.font = "18px sans-serif";
      context.fillText(item.label, x + 4, y + 21);
      if (item.key) {
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(images.get(item.key), x, y + labelHeight, cellWidth, cellHeight);
      } else if (item.lines) {
        context.font = "16px monospace";
        item.lines.forEach((line, i) => context.fillText(line, x + 8, y + labelHeight + 22 + i * 22));
      }
      const toPixel = ([nx, ny]) => [x + ((nx + 1) / 2) * cellWidth, y + labelHeight + ((1 - ny) / 2) * cellHeight];
      for (const line of item.overlays ?? []) {
        context.save();
        context.beginPath();
        context.rect(x, y + labelHeight, cellWidth, cellHeight);
        context.clip();
        context.strokeStyle = line.color;
        context.lineWidth = line.width ?? 2;
        context.setLineDash(line.dash ?? []);
        context.beginPath();
        line.points.forEach((point, i) => { const [px, py] = toPixel(point); if (i) context.lineTo(px, py); else context.moveTo(px, py); });
        context.stroke();
        context.restore();
      }
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }

  const forget = key => { images.get(key)?.close?.(); images.delete(key); };

  window.__panini = { frames, settle, apply, info, pose, sweep, drawCallsPerFrame, keep, measure, sheet, chain, horizon, captureMode, label, quick, contact, forget };
  return true;
})();
