#!/usr/bin/env node
/**
 * Panini strengths side by side on the flat-screen globe of a built FOSS Earth
 * app, in headless Chrome on this machine's GPU: the same camera poses,
 * horizontal coverage, viewport and render scale for every shape, one world
 * render at the scale in use.
 *
 * For each scenario (a low-altitude turn, an oblique view, a downward-looking
 * view with the horizon near the top):
 *   stills   the settled middle pose in every shape at full device resolution,
 *            the same at a reference render scale for a detail measure, centre
 *            and side-edge crops at 1:1 device pixels (shown 2× without
 *            smoothing), and a contact sheet with the geometric horizon drawn
 *            over each frame next to its straight chord;
 *   motion   one camera path, sampled frame by frame and settled at each step
 *            so every shape shows the same tiles, captured in every shape and
 *            joined into videos (a grid of all shapes and rectilinear against
 *            each Panini), with the horizon's bow at each step.
 *
 * Usage (from research/scripts):
 *   node benchmarks/panini/compare.mjs --dist=<built app> [--renderer=webgpu|webgl2]
 *     [--viewport=1280x720] [--dpr=2] [--vfov=120] [--reference-scale=2]
 *     [--shapes=0,0.15,0.3,0.5,1]   d, or d:s with vertical compensation s, or
 *                                   d:s:warp for the warp pass (geometry otherwise)
 *     [--scenarios=turn,oblique,horizon] [--frames=72] [--fps=24]
 *     [--skip-stills] [--skip-motion]
 * Output: build/benchmarks/panini/<local time>/ (report.json, summary.md,
 * stills/, motion/).
 */
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { newOutputDirectory } from "../../lib/outputDirectory.mjs";
import { arg, flag, openSession, root } from "./session.mjs";

const panini = await import(new URL("../../../../renderer/dist/panini.js", import.meta.url).href);

const [width, height] = arg("viewport", "1280x720").split("x").map(Number);
const config = {
  dist: path.resolve(arg("dist", "")),
  renderer: arg("renderer", "webgpu"),
  viewport: { width, height },
  dpr: Number(arg("dpr", "2")),
  vfov: Number(arg("vfov", "120")),
  referenceScale: Number(arg("reference-scale", "2")),
  shapes: arg("shapes", "0,0.15,0.3,0.5,1").split(",").map(item => {
    const [distance, verticalCompensation = "0", method = "geometry"] = item.split(":");
    if (method !== "geometry" && method !== "warp") throw new Error(`Unknown Panini method ${method} in --shapes.`);
    return { distance: Number(distance), verticalCompensation: Number(verticalCompensation), method };
  }),
  scenarios: arg("scenarios", "turn,oblique,horizon").split(","),
  frames: Number(arg("frames", "72")),
  fps: Number(arg("fps", "24")),
  stills: !flag("skip-stills"),
  motion: !flag("skip-motion"),
  mapSource: arg("map", "usgs-imagery"),
};
if (!arg("dist")) throw new Error("--dist=<built app folder> is required.");

/**
 * Camera paths over the Grand Canyon: orbit poses (target, heading, pitch 0 at
 * the horizon and 90 straight down, distance), linear from `from` to `to`.
 */
const SCENARIOS = {
  turn: { title: "Low-altitude turn", from: { latDeg: 36.06, lonDeg: -112.12, zoomMeters: 800, pitchDeg: 8, headingDeg: -30 }, to: { headingDeg: 30 } },
  oblique: { title: "Oblique view", from: { latDeg: 36.1, lonDeg: -112.12, zoomMeters: 3500, pitchDeg: 45, headingDeg: 10 }, to: { headingDeg: 50 } },
  horizon: { title: "Looking down, horizon near the top", from: { latDeg: 36.1, lonDeg: -112.1, zoomMeters: 2500, pitchDeg: 26, headingDeg: 0 }, to: { pitchDeg: 34, headingDeg: 30 } },
};
const CROPS = { centre: [0.4375, 0.4375, 0.125, 0.125], edge: [0, 0.4375, 0.125, 0.125] };

const poseAt = (scenario, t) => {
  const { from, to } = SCENARIOS[scenario];
  const pose = { ...from };
  for (const [key, end] of Object.entries(to)) pose[key] = from[key] + (end - from[key]) * t;
  pose.headingDeg = ((pose.headingDeg % 360) + 360) % 360;
  return pose;
};

const isRect = shape => !(shape.distance > 0) && !(shape.verticalCompensation > 0);
const shapeId = shape => isRect(shape) ? "rect" : `d${shape.distance}${shape.verticalCompensation > 0 ? `-s${shape.verticalCompensation}` : ""}-${shape.method}`;
const aspect = width / height;
const tanY = Math.tan((config.vfov * Math.PI) / 360);
const analytic = shape => {
  const view = panini.paniniFromSourceTangents(tanY * aspect, tanY, shape);
  const stretch = panini.paniniEdgeStretch(view);
  return {
    centreMagnification: view.centreMagnification,
    middleVerticalDeg: (panini.paniniMiddleVerticalFovRad(view) * 180) / Math.PI,
    edgeVerticalDeg: (panini.paniniEdgeVerticalFovRad(view) * 180) / Math.PI,
    horizontalDeg: (2 * Math.atan(tanY * aspect) * 180) / Math.PI,
    edgeStretch: stretch,
  };
};
const shapeLabel = shape => {
  const a = analytic(shape);
  const name = isRect(shape) ? "Rectilinear (D 0)" : `Panini D ${shape.distance}${shape.verticalCompensation > 0 ? ` · s ${shape.verticalCompensation}` : ""} · ${shape.method}`;
  return `${name} · ${a.middleVerticalDeg.toFixed(1)}° mid V`;
};

const out = newOutputDirectory("benchmarks", "panini");
await mkdir(path.join(out, "stills"), { recursive: true });
const session = await openSession({ dist: config.dist, out, viewport: config.viewport, dpr: config.dpr, uncapped: false });
const { send, page, job, version, chromeArgs, exceptions, consoleErrors, traffic } = session;

const report = {
  generatedAt: new Date().toISOString(),
  config: { ...config, dist: path.relative(root, config.dist) },
  browser: { product: version.product, args: chromeArgs },
  scenarios: Object.fromEntries(config.scenarios.map(name => [name, SCENARIOS[name]])),
  shapes: config.shapes.map(shape => ({ id: shapeId(shape), ...shape, label: shapeLabel(shape), ...analytic(shape) })),
  info: {}, stills: {}, motion: {}, exceptions, consoleErrors, traffic,
};

const values = (shape, scale) => JSON.stringify({
  "camera.projection": isRect(shape) ? "rectilinear" : "panini",
  "camera.panini.method": shape.method,
  "camera.panini.distance": isRect(shape) ? 0 : shape.distance,
  "camera.panini.verticalCompensation": isRect(shape) ? 0 : shape.verticalCompensation,
  "renderer.resolutionScale": scale,
});

async function shoot(file, format = "png") {
  const { data } = await send("Page.captureScreenshot", { format, ...(format === "jpeg" ? { quality: 90 } : {}), fromSurface: true });
  await writeFile(file, Buffer.from(data, "base64"));
  return data;
}

function ffmpeg(args) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${args.join(" ").slice(0, 200)}`);
}

try {
  await session.openApp(["panoramaTest=1", `renderer=${config.renderer}`, `mapSource=${config.mapSource}`,
    "set.renderer.dynamicResolution=false", `set.camera.fieldOfView=${config.vfov}`, "set.camera.fieldOfView.axis=vertical"]);
  const scale = await page("window.__fossEarthPanoramaTest.settings.get('renderer.resolutionScale')");
  const before = await page("[window.__fossEarthPanoramaTest.runtime.engine.getRenderingCanvas().clientWidth, window.__fossEarthPanoramaTest.runtime.engine.getRenderingCanvas().clientHeight]");
  const during = await page("window.__panini.captureMode(true)");
  if (before.join() !== during.join()) throw new Error(`Hiding the interface resized the globe: ${before} → ${during}`);
  report.info = { scale, ...(await page("window.__panini.info()")) };
  console.log(`${report.info.rendererMode}: ${report.info.renderSize.join("×")} px for ${report.info.canvasCss.join("×")} CSS @${report.info.devicePixelRatio} (scale ${scale}), V ${report.info.verticalFovDeg.toFixed(1)}° H ${report.info.horizontalFovDeg.toFixed(1)}°`);

  console.log("Warming up…");
  for (const name of config.scenarios) {
    for (let step = 0; step <= 8; step++) {
      await job(`window.__panini.apply(${values(config.shapes[0], scale)})`);
      await job(`window.__panini.pose(${JSON.stringify(poseAt(name, step / 8))})`, 150_000);
    }
  }
  for (const shape of config.shapes) await job(`window.__panini.apply(${values(shape, scale)})`);

  if (config.stills) {
    for (const name of config.scenarios) {
      console.log(`Stills: ${SCENARIOS[name].title}…`);
      const dir = path.join(out, "stills", name);
      await mkdir(dir, { recursive: true });
      const pose = poseAt(name, 0.5);
      await job(`window.__panini.apply(${values(config.shapes[0], scale)})`);
      await job(`window.__panini.pose(${JSON.stringify(pose)})`, 150_000);
      const rows = [];
      for (const shape of config.shapes) {
        const id = shapeId(shape);
        const row = { shape: id, pose };
        for (const [kind, renderScale] of [["reference", config.referenceScale], ["used", scale]]) {
          await job(`window.__panini.apply(${values(shape, renderScale)})`);
          await job("window.__panini.settle(60000, 1500)", 90_000);
          await job("window.__panini.frames(6)");
          await page("window.__panini.label('')");
          const data = await shoot(path.join(dir, `${id}${kind === "used" ? "" : "-reference"}.png`));
          await job(`window.__panini.keep(${JSON.stringify(`${name}-${id}-${kind}`)}, ${JSON.stringify(data)})`);
        }
        row.horizon = await page("window.__panini.horizon()");
        row.chain = await page("window.__panini.chain().map(p => p.name)");
        for (const [crop, area] of Object.entries(CROPS)) {
          row[crop] = await job(`window.__panini.measure(${JSON.stringify(`${name}-${id}-used`)}, ${JSON.stringify(area)}, ${JSON.stringify(`${name}-${id}-reference`)})`);
        }
        await page(`window.__panini.forget(${JSON.stringify(`${name}-${id}-reference`)})`);
        rows.push(row);
        const h = row.horizon;
        console.log(`  ${id}: horizon ${h.bowShare === null ? "not across the screen" : `bow ${(h.bowShare * 100).toFixed(2)}% of height, middle at y ${h.middleY.toFixed(3)}`}; centre detail kept ${(row.centre.detailKept * 100).toFixed(1)}%, edge ${(row.edge.detailKept * 100).toFixed(1)}%`);
      }
      report.stills[name] = rows;
      const items = config.shapes.map(shape => ({ key: `${name}-${shapeId(shape)}-used`, label: shapeLabel(shape) }));
      for (const crop of Object.keys(CROPS)) {
        const sheet = await job(`window.__panini.sheet(${JSON.stringify(items)}, ${JSON.stringify(CROPS[crop])}, 2)`);
        await writeFile(path.join(dir, `${crop}-crops.png`), Buffer.from(sheet, "base64"));
      }
      const cells = rows.map((row, index) => {
        const overlays = [];
        if (row.horizon.points.length > 1) overlays.push({ color: "rgba(255,60,60,0.95)", width: 2, points: row.horizon.points });
        if (row.horizon.bowShare !== null) {
          overlays.push({ color: "rgba(255,230,0,0.95)", width: 2, dash: [10, 8], points: row.horizon.ends });
        }
        const bow = row.horizon.bowShare === null ? "" : ` · bow ${(row.horizon.bowShare * 100).toFixed(1)}%`;
        return { ...items[index], label: `${items[index].label}${bow}`, overlays };
      });
      const lines = [SCENARIOS[name].title, `lat ${pose.latDeg.toFixed(3)} lon ${pose.lonDeg.toFixed(3)}`, `heading ${pose.headingDeg.toFixed(0)}° pitch ${pose.pitchDeg.toFixed(0)}°`, `distance ${pose.zoomMeters} m, eye ${rows[0].horizon.heightMeters.toFixed(0)} m`,
        `slider ${config.vfov}° V, ${analytic(config.shapes[0]).horizontalDeg.toFixed(1)}° H`, "red: geometric horizon", "yellow dashed: its chord", "bow: middle above edges,", "  share of screen height"];
      if (cells.length % 3) cells.push({ label: "", lines });
      const contact = await job(`window.__panini.contact(${JSON.stringify(cells)}, ${JSON.stringify({ columns: 3, cellWidth: 960, cellHeight: 540, title: `${SCENARIOS[name].title}: the same pose and horizontal coverage, one render at scale ${scale}` })})`);
      await writeFile(path.join(dir, "contact.png"), Buffer.from(contact, "base64"));
      for (const shape of config.shapes) await page(`window.__panini.forget(${JSON.stringify(`${name}-${shapeId(shape)}-used`)})`);
    }
  }

  if (config.motion) {
    for (const name of config.scenarios) {
      console.log(`Motion: ${SCENARIOS[name].title}, ${config.frames} steps…`);
      const dir = path.join(out, "motion", name);
      for (const shape of config.shapes) await mkdir(path.join(dir, shapeId(shape)), { recursive: true });
      const bows = Object.fromEntries(config.shapes.map(shape => [shapeId(shape), []]));
      await job(`window.__panini.apply(${values(config.shapes[0], scale)})`);
      for (let step = 0; step < config.frames; step++) {
        const pose = poseAt(name, step / Math.max(1, config.frames - 1));
        await job(`window.__panini.quick(${values(config.shapes[0], scale)}, 1)`);
        await job(`window.__panini.pose(${JSON.stringify(pose)}, 300)`, 150_000);
        for (const shape of config.shapes) {
          await job(`window.__panini.quick(${values(shape, scale)}, 3)`);
          await page(`window.__panini.label(${JSON.stringify(shapeLabel(shape))})`);
          await shoot(path.join(dir, shapeId(shape), `${String(step).padStart(4, "0")}.jpg`), "jpeg");
          bows[shapeId(shape)].push((await page("window.__panini.horizon(2048).bowShare")));
        }
        if (step % 12 === 0) console.log(`  step ${step}`);
      }
      await page("window.__panini.label('')");
      report.motion[name] = { frames: config.frames, fps: config.fps, bows };

      // Videos: each sequence played forward then back.
      const pingPong = (input, output) => `[${input}]split[${output}a][${output}b];[${output}b]reverse[${output}r];[${output}a][${output}r]concat=n=2:v=1[${output}]`;
      const inputs = config.shapes.flatMap(shape => ["-framerate", String(config.fps), "-i", path.join(dir, shapeId(shape), "%04d.jpg")]);
      const cellW = 1280, cellH = 720, columns = 3;
      const count = config.shapes.length;
      const scaled = config.shapes.map((_, i) => `[${i}:v]scale=${cellW}:${cellH}:flags=lanczos[s${i}]`);
      const pad = count % columns ? [`color=c=0x111111:s=${cellW}x${cellH}:r=${config.fps}:d=${config.frames / config.fps}[blank]`] : [];
      const cells = [...config.shapes.map((_, i) => `[s${i}]`), ...(pad.length ? ["[blank]"] : [])];
      const layout = cells.map((_, i) => `${(i % columns) * cellW}_${Math.floor(i / columns) * cellH}`).join("|");
      const grid = [...scaled, ...pad, `${cells.join("")}xstack=inputs=${cells.length}:layout=${layout}[g]`, pingPong("g", "v")].join(";");
      const encode = ["-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-r", String(config.fps)];
      ffmpeg([...inputs, "-filter_complex", grid, "-map", "[v]", ...encode, path.join(out, "motion", `${name}-all.mp4`)]);
      const rect = config.shapes.find(isRect);
      for (const shape of config.shapes.filter(shape => shape !== rect && rect)) {
        const pair = ["-framerate", String(config.fps), "-i", path.join(dir, shapeId(rect), "%04d.jpg"), "-framerate", String(config.fps), "-i", path.join(dir, shapeId(shape), "%04d.jpg")];
        const graph = `[0:v]scale=1920:1080:flags=lanczos[a];[1:v]scale=1920:1080:flags=lanczos[b];[a][b]hstack=inputs=2[h];${pingPong("h", "v")}`;
        ffmpeg([...pair, "-filter_complex", graph, "-map", "[v]", ...encode, path.join(out, "motion", `${name}-rect-vs-${shapeId(shape)}.mp4`)]);
      }
      console.log(`  videos in motion/${name}-*.mp4`);
    }
  }
} finally {
  await writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2));
  await session.close();
}

// Summary.
const lines = [`# Panini strengths compared (${report.generatedAt})`, "",
  `${report.info.rendererMode ?? "?"} on ${report.info.gpu ?? "?"}; ${report.info.renderSize?.join("×")} render for ${config.viewport.width}×${config.viewport.height} CSS at DPR ${config.dpr} (scale ${report.info.scale}); slider ${config.vfov}° V; dynamic resolution off.`, "",
  "| Shape | Centre magnification | Render px per device px at centre | Vertical through centre | Vertical at side edges | Edge stretch H / V (elongation) |",
  "|---|---|---|---|---|---|",
  ...report.shapes.map(s => `| ${s.label.split(" · ").slice(0, -1).join(" · ")} | ${s.centreMagnification.toFixed(3)}× | ${((report.info.renderSize?.[0] ?? 0) / (config.viewport.width * config.dpr) / s.centreMagnification).toFixed(3)} | ${s.middleVerticalDeg.toFixed(1)}° | ${s.edgeVerticalDeg.toFixed(1)}° | ${s.edgeStretch.horizontal.toFixed(2)} / ${s.edgeStretch.vertical.toFixed(2)} (${s.edgeStretch.elongation.toFixed(2)}) |`)];
for (const [name, rows] of Object.entries(report.stills)) {
  lines.push("", `## ${SCENARIOS[name].title} (still at the middle of the path)`, "", "| Shape | Horizon bow (share of height) | Centre detail kept vs ×" + config.referenceScale + " render | Edge detail kept |", "|---|---|---|---|");
  for (const row of rows) lines.push(`| ${row.shape} | ${row.horizon.bowShare === null ? "off screen" : `${(row.horizon.bowShare * 100).toFixed(2)}%`} | ${(row.centre.detailKept * 100).toFixed(1)}% | ${(row.edge.detailKept * 100).toFixed(1)}% |`);
}
for (const [name, motion] of Object.entries(report.motion)) {
  lines.push("", `## ${SCENARIOS[name].title} (motion, ${motion.frames} steps)`, "", "| Shape | Horizon bow min / max over the path |", "|---|---|");
  for (const [id, series] of Object.entries(motion.bows)) {
    const known = series.filter(v => v !== null);
    lines.push(`| ${id} | ${known.length ? `${(Math.min(...known) * 100).toFixed(2)}% / ${(Math.max(...known) * 100).toFixed(2)}%` : "off screen"} (${known.length}/${series.length} steps across the screen) |`);
  }
}
if (exceptions.length) lines.push("", "Exceptions:", ...exceptions.slice(0, 10).map(e => `- ${e.slice(0, 300)}`));
await writeFile(path.join(out, "summary.md"), `${lines.join("\n")}\n`);
console.log(`\n${lines.join("\n")}\n\nOutput: ${path.relative(process.cwd(), out)}`);
