#!/usr/bin/env node
/**
 * Whether taps and markers land where the picture shows them, in rectilinear
 * and Panini, on the flat-screen globe of a built FOSS Earth app in headless
 * Chrome. For each shape it holds one camera pose, clicks a grid of points
 * with Pick point armed and, for each pin:
 *   html   the pin's on-screen marker (projected on the CPU), against the click;
 *   drawn  a small magenta solid placed at the pinned point and drawn by the
 *          GPU with the world (found in a screenshot), against the click.
 * A tap is right when both sit under the cursor. Rectilinear is the baseline:
 * the picked surface and the drawn tiles can differ a little in any projection.
 *
 * Usage (from research/scripts):
 *   node benchmarks/panini/align.mjs --dist=<built app> [--renderer=webgpu|webgl2]
 *     [--viewport=1280x720] [--dpr=2] [--vfov=120] [--shapes=0,0.15:0.25,0.15:0.25:warp]
 * Output: build/benchmarks/panini/<local time>/ (alignment.json, alignment.md,
 * <shape>.png with each click crossed in cyan).
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { newOutputDirectory } from "../../lib/outputDirectory.mjs";
import { arg, openSession, root } from "./session.mjs";

const [width, height] = arg("viewport", "1280x720").split("x").map(Number);
const config = {
  dist: path.resolve(arg("dist", "")),
  renderer: arg("renderer", "webgpu"),
  viewport: { width, height },
  dpr: Number(arg("dpr", "2")),
  vfov: Number(arg("vfov", "120")),
  shapes: arg("shapes", "0,0.15:0.25,0.15:0.25:warp").split(",").map(item => {
    const [distance, verticalCompensation = "0", method = "geometry"] = item.split(":");
    if (method !== "geometry" && method !== "warp") throw new Error(`Unknown Panini method ${method} in --shapes.`);
    return { distance: Number(distance), verticalCompensation: Number(verticalCompensation), method };
  }),
  mapSource: arg("map", "usgs-imagery"),
};
if (!arg("dist")) throw new Error("--dist=<built app folder> is required.");

/** An oblique view over the Grand Canyon (the compare script's middle pose). */
const POSE = { latDeg: 36.1, lonDeg: -112.12, zoomMeters: 3500, pitchDeg: 45, headingDeg: 30 };
const COLUMNS = [0.04, 0.27, 0.5, 0.73, 0.96];
const ROWS = [0.45, 0.65, 0.85, 0.96];

const isRect = shape => !(shape.distance > 0) && !(shape.verticalCompensation > 0);
const shapeId = shape => isRect(shape) ? "rect" : `d${shape.distance}${shape.verticalCompensation > 0 ? `-s${shape.verticalCompensation}` : ""}-${shape.method}`;
const values = shape => JSON.stringify({
  "camera.projection": isRect(shape) ? "rectilinear" : "panini",
  "camera.panini.method": shape.method,
  "camera.panini.distance": isRect(shape) ? 0 : shape.distance,
  "camera.panini.verticalCompensation": isRect(shape) ? 0 : shape.verticalCompensation,
});

/** In-page half: GPU markers at pinned points, the pin's HTML marker, and finding magenta in a screenshot. */
const PAGE = String.raw`(() => {
  const { runtime } = window.__fossEarthPanoramaTest;
  const scene = runtime.scene;
  const markers = [];
  let material = null, observer = null;
  const anchorsRoot = () => document.querySelector("[data-foss-earth-navigation-anchors]");

  function newMaterial() {
    const base = scene.materials.find(m => m.getClassName() === "StandardMaterial");
    if (!base) throw new Error("No StandardMaterial in the scene to take the class from.");
    const m = new base.constructor("panini-align-marker", scene);
    m.diffuseColor.set(0, 0, 0); m.specularColor.set(0, 0, 0); m.emissiveColor.set(1, 0, 1);
    m.disableLighting = true; m.fogEnabled = false; m.backFaceCulling = false;
    return m;
  }

  /** A unit octahedron, scaled each frame to about 7 CSS px across the slider's vertical view at its distance. */
  function place(points) {
    const MeshClass = scene.meshes.find(m => m.getClassName() === "Mesh")?.constructor;
    if (!MeshClass) throw new Error("No Mesh in the scene to take the class from.");
    material ??= newMaterial();
    const positions = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
    const indices = [0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5];
    const camera = runtime.geospatialCamera;
    for (const point of points) {
      const mesh = new MeshClass("panini-align-marker", scene);
      mesh.setVerticesData("position", positions);
      mesh.setVerticesData("normal", positions);
      mesh.setIndices(indices);
      mesh.position.set(point.x, point.y, point.z);
      mesh.material = material;
      mesh.isPickable = false;
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.renderingGroupId = 3;
      mesh.layerMask = camera.layerMask;
      markers.push(mesh);
    }
    observer ??= scene.onBeforeRenderObservable.add(() => {
      const cam = runtime.geospatialCamera, eye = cam.globalPosition;
      const perPixel = (2 * Math.tan(cam.fov / 2)) / runtime.engine.getRenderingCanvas().clientHeight;
      for (const mesh of markers) {
        const d = Math.hypot(mesh.position.x - eye.x, mesh.position.y - eye.y, mesh.position.z - eye.z);
        mesh.scaling.setAll(d * perPixel * 3.5);
      }
    });
    runtime.requestRender();
  }

  function clear() {
    for (const mesh of markers) mesh.dispose();
    markers.length = 0;
    if (observer) scene.onBeforeRenderObservable.remove(observer);
    observer = null;
    runtime.requestRender();
  }

  function showAnchors(on) {
    const element = anchorsRoot();
    if (element) element.style.display = on ? "" : "none";
  }

  /** Centre of the pinned point's HTML marker in client pixels, or null. */
  function pinMarker() {
    const element = anchorsRoot();
    if (!element || element.hidden) return null;
    const pin = [...element.querySelectorAll("svg[role=img]")].find(svg => svg.style.display !== "none" && (svg.getAttribute("aria-label") ?? "").startsWith("Pinned point"));
    if (!pin) return null;
    const box = pin.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }

  function view() {
    const cam = runtime.geospatialCamera;
    return [...cam.getViewMatrix().m].map(v => Math.round(v * 1e6) / 1e6).join(",");
  }

  /** Magenta centroids near each click (CSS px), and the screenshot with each click crossed. */
  async function find(base64, clicks, radiusCss = 60) {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const scale = bitmap.width / window.innerWidth;
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const found = clicks.map(({ x, y }) => {
      const r = radiusCss * scale, cx = x * scale, cy = y * scale;
      let sx = 0, sy = 0, n = 0;
      for (let py = Math.max(0, Math.floor(cy - r)); py < Math.min(bitmap.height, Math.ceil(cy + r)); py++) {
        for (let px = Math.max(0, Math.floor(cx - r)); px < Math.min(bitmap.width, Math.ceil(cx + r)); px++) {
          const i = (py * bitmap.width + px) * 4;
          if (data[i] - data[i + 1] > 120 && data[i + 2] - data[i + 1] > 120) { sx += px + 0.5; sy += py + 0.5; n++; }
        }
      }
      return n ? { x: sx / n / scale, y: sy / n / scale, pixels: n } : null;
    });
    context.lineWidth = 2 * scale;
    for (const { x, y } of clicks) {
      context.strokeStyle = "rgba(0,255,255,0.95)";
      context.beginPath();
      context.moveTo((x - 12) * scale, y * scale); context.lineTo((x + 12) * scale, y * scale);
      context.moveTo(x * scale, (y - 12) * scale); context.lineTo(x * scale, (y + 12) * scale);
      context.stroke();
    }
    const blob = await canvas.convertToBlob({ type: "image/png" });
    const buffer = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < buffer.length; i += 0x8000) binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
    return { found, annotated: btoa(binary) };
  }

  window.__align = { place, clear, showAnchors, pinMarker, view, find };
})()`;

const out = newOutputDirectory("benchmarks", "panini");
const session = await openSession({ dist: config.dist, out, viewport: config.viewport, dpr: config.dpr, uncapped: false });
const { send, page, job, click } = session;
const report = { generatedAt: new Date().toISOString(), config: { ...config, dist: path.relative(root, config.dist) }, pose: POSE, shapes: {} };

const stats = errors => {
  const list = errors.filter(e => e !== null).sort((a, b) => a - b);
  if (!list.length) return { n: 0, median: null, p90: null, max: null };
  const at = q => list[Math.min(list.length - 1, Math.floor(q * list.length))];
  return { n: list.length, median: at(0.5), p90: at(0.9), max: list[list.length - 1] };
};
const distance = (a, b) => a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null;
const fmt = value => value === null ? "–" : value.toFixed(1);

try {
  await session.openApp(["panoramaTest=1", `renderer=${config.renderer}`, `mapSource=${config.mapSource}`,
    "set.renderer.dynamicResolution=false", `set.camera.fieldOfView=${config.vfov}`, "set.camera.fieldOfView.axis=vertical", "set.input.showNavigationAnchors=true"]);
  await page(PAGE);
  await page("window.__panini.captureMode(true)");
  await page("window.__align.showAnchors(true)");
  const box = await page("(() => { const r = window.__fossEarthPanoramaTest.runtime.engine.getRenderingCanvas().getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()");
  const clicks = ROWS.flatMap(fy => COLUMNS.map(fx => ({ x: Math.round(box[0] + fx * box[2]), y: Math.round(box[1] + fy * box[3]) })));

  for (const shape of config.shapes) {
    const id = shapeId(shape);
    console.log(`${id}…`);
    await job(`window.__panini.apply(${values(shape)})`);
    await job(`window.__panini.pose(${JSON.stringify(POSE)})`, 150_000);
    await job("window.__panini.settle(60000, 1500)", 90_000);
    const viewBefore = await page("window.__align.view()");
    const rows = [];
    for (const at of clicks) {
      await page("window.__fossEarthPanoramaTest.runtime.navigationAnchors.clearPin()");
      if (!(await page("window.__fossEarthPanoramaTest.runtime.navigationAnchors.armPick()"))) throw new Error("Pick point would not arm.");
      await click(at.x, at.y);
      await job("window.__panini.frames(3)");
      const pin = await page("window.__fossEarthPanoramaTest.runtime.navigationAnchors.status().pin");
      const html = pin ? await page("window.__align.pinMarker()") : null;
      await page("window.__fossEarthPanoramaTest.runtime.navigationAnchors.cancelPick()");
      rows.push({ click: at, pin: pin ? { point: pin.point, heightMeters: pin.heightMeters, source: pin.source } : null, html });
    }
    const viewAfter = await page("window.__align.view()");
    await page("window.__fossEarthPanoramaTest.runtime.navigationAnchors.clearPin()");
    await page("window.__align.showAnchors(false)");
    await page(`window.__align.place(${JSON.stringify(rows.filter(r => r.pin).map(r => r.pin.point))})`);
    await job("window.__panini.settle(30000, 800)", 60_000);
    await job("window.__panini.frames(6)");
    const { data } = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const { found, annotated } = await job(`window.__align.find(${JSON.stringify(data)}, ${JSON.stringify(clicks)})`);
    await writeFile(path.join(out, `${id}.png`), Buffer.from(annotated, "base64"));
    await page("window.__align.clear()");
    await page("window.__align.showAnchors(true)");
    rows.forEach((row, index) => {
      row.drawn = row.pin ? found[index] : null;
      row.htmlError = distance(row.html, row.click);
      row.drawnError = distance(row.drawn, row.click);
    });
    const missing = rows.filter(r => r.pin && !r.drawn).length;
    report.shapes[id] = { shape, cameraHeld: viewBefore === viewAfter, rows, html: stats(rows.map(r => r.htmlError)), drawn: stats(rows.map(r => r.drawnError)), noGround: rows.filter(r => !r.pin).length, drawnMissing: missing };
    const s = report.shapes[id];
    console.log(`  pins ${rows.length - s.noGround}/${rows.length}; HTML marker off the click: median ${fmt(s.html.median)} px, max ${fmt(s.html.max)}; drawn marker: median ${fmt(s.drawn.median)} px, p90 ${fmt(s.drawn.p90)}, max ${fmt(s.drawn.max)}${missing ? `; ${missing} drawn not found near the click` : ""}${s.cameraHeld ? "" : "; CAMERA MOVED"}`);
  }

  const lines = [`# Tap and marker alignment (${report.generatedAt})`, "",
    `${config.renderer}, ${config.viewport.width}×${config.viewport.height} CSS at DPR ${config.dpr}, slider ${config.vfov}° V; oblique pose ${JSON.stringify(POSE)}.`,
    "Distances are CSS pixels from the click. html: the pin's on-screen marker. drawn: a magenta solid at the pinned point, as the GPU drew it.", "",
    "| Shape | Pins | HTML median / max | Drawn median / p90 / max | Camera held |", "|---|---|---|---|---|"];
  for (const [id, s] of Object.entries(report.shapes)) {
    lines.push(`| ${id} | ${s.rows.length - s.noGround}/${s.rows.length} | ${fmt(s.html.median)} / ${fmt(s.html.max)} | ${fmt(s.drawn.median)} / ${fmt(s.drawn.p90)} / ${fmt(s.drawn.max)}${s.drawnMissing ? ` (${s.drawnMissing} not found)` : ""} | ${s.cameraHeld ? "yes" : "no"} |`);
  }
  lines.push("", "## Per point (drawn error, CSS px)", "", `| Row \\ column | ${COLUMNS.map(c => `x ${c}`).join(" | ")} |`, `|---|${COLUMNS.map(() => "---").join("|")}|`);
  for (const [id, s] of Object.entries(report.shapes)) {
    ROWS.forEach((fy, r) => lines.push(`| ${id} y ${fy} | ${COLUMNS.map((_, c) => { const row = s.rows[r * COLUMNS.length + c]; return row.pin ? `${fmt(row.drawnError)} (html ${fmt(row.htmlError)})` : "sky"; }).join(" | ")} |`));
  }
  lines.push("", `Output: ${path.relative(process.cwd(), out)}`);
  report.exceptions = session.exceptions;
  report.consoleErrors = session.consoleErrors;
  await writeFile(path.join(out, "alignment.json"), JSON.stringify(report, null, 2));
  await writeFile(path.join(out, "alignment.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
} finally {
  await session.close();
}
