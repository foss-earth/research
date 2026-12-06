#!/usr/bin/env node
/**
 * Rectilinear against Panini (camera.projection) on the flat-screen globe of a
 * built FOSS Earth app, in headless Chrome on this machine's GPU, with no
 * server: the same camera, horizontal coverage, viewport and render scale,
 * dynamic resolution off.
 *
 * Quality: at fixed views over the Grand Canyon, screenshots of each
 * projection at the render scale in use and at a reference scale, the share of
 * the reference's fine detail each keeps at the centre and the side edge, and
 * crops side by side. Timing: rounds of rectilinear, Panini and rectilinear
 * again (the A/A control) in a random order, each the same timed flight.
 * Outside requests are fetched once and replayed from the cache.
 *
 * Usage (from research/scripts):
 *   node benchmarks/panini/run.mjs --dist=<built app> [--renderer=webgpu|webgl2]
 *     [--viewport=1280x720] [--dpr=2] [--rounds=5] [--seconds=8]
 *     [--fov=120|default] [--axis=vertical|horizontal|smaller|larger|average|default]
 *                          the field of view and the side it measures ("default": the app's);
 *                          --vfov=X is --fov=X --axis=vertical
 *     [--uncapped] [--reference-scale=2] [--skip-quality] [--skip-timing]
 *     [--pairs=N] [--pair-seconds=1.5]   N alternating rectilinear/Panini stretches of held views
 *     [--d=1] [--s=0]   the Panini condition's distance and vertical compensation
 *     [--method=geometry|warp]   how the Panini condition is drawn
 *     [--upscaling=off|easu|easu-rcas]   for both conditions
 *     [--window]   with the Camera tab open on the right while timing
 * Output: build/benchmarks/panini/<local time>/ (report.json, summary.md, shots/).
 */
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { newOutputDirectory } from "../../lib/outputDirectory.mjs";
import { arg, flag, openSession, root, sleep } from "./session.mjs";

const [width, height] = arg("viewport", "1280x720").split("x").map(Number);
const config = {
  dist: path.resolve(arg("dist", "")),
  renderer: arg("renderer", "webgpu"),
  viewport: { width, height },
  dpr: Number(arg("dpr", "2")),
  fov: arg("vfov") ?? arg("fov", "120"),
  axis: arg("vfov") ? "vertical" : arg("axis", "vertical"),
  rounds: Number(arg("rounds", "5")),
  seconds: Number(arg("seconds", "8")),
  uncapped: flag("uncapped"),
  referenceScale: Number(arg("reference-scale", "2")),
  quality: !flag("skip-quality"),
  timing: !flag("skip-timing"),
  pairs: Number(arg("pairs", "0")),
  pairSeconds: Number(arg("pair-seconds", "1.5")),
  distance: Number(arg("d", "1")),
  verticalCompensation: Number(arg("s", "0")),
  method: arg("method", "geometry"),
  upscaling: arg("upscaling", "off"),
  window: flag("window"),
  mapSource: arg("map", "usgs-imagery"),
};
if (!arg("dist")) throw new Error("--dist=<built app folder> is required.");

const out = newOutputDirectory("benchmarks", "panini");
await mkdir(path.join(out, "shots"), { recursive: true });
const session = await openSession({ dist: config.dist, out, viewport: config.viewport, dpr: config.dpr, uncapped: config.uncapped });
const { send, page, job, version, chromeArgs, exceptions, consoleErrors, traffic } = session;

/** Views over the Grand Canyon; pitch 0 looks at the horizon, 90 straight down. */
const VIEWS = {
  oblique: { latDeg: 36.1, lonDeg: -112.14, zoomMeters: 3000, pitchDeg: 35, headingDeg: 20 },
  down: { latDeg: 36.1, lonDeg: -112.14, zoomMeters: 2500, pitchDeg: 75, headingDeg: 0 },
  low: { latDeg: 36.07, lonDeg: -112.12, zoomMeters: 1500, pitchDeg: 18, headingDeg: 300 },
};
const CROPS = { centre: [0.4375, 0.4375, 0.125, 0.125], edge: [0, 0.4375, 0.125, 0.125] };

const report = { generatedAt: new Date().toISOString(), config: { ...config, dist: path.relative(root, config.dist) },
  browser: { product: version.product, args: chromeArgs }, machine: { cpus: os.cpus()[0].model, load: os.loadavg() },
  info: {}, quality: [], timing: [], exceptions, consoleErrors, traffic };

async function screenshot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  await writeFile(path.join(out, "shots", `${name}.png`), Buffer.from(data, "base64"));
  await job(`window.__panini.keep(${JSON.stringify(name)}, ${JSON.stringify(data)})`);
}

const values = (projection, scale) => JSON.stringify({ "camera.projection": projection, "renderer.resolutionScale": scale,
  "camera.panini.method": config.method, "camera.panini.distance": config.distance, "camera.panini.verticalCompensation": config.verticalCompensation, "renderer.upscaling": config.upscaling });

/** Opens the right window's Camera tab, as a person would, and leaves it open. */
async function openCameraWindow() {
  const at = selector => page(`(() => { const e = ${selector}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const opener = await at(`[...document.querySelectorAll("button")].find(e => e.getAttribute("aria-label") === "Open right panel")`);
  if (!opener) throw new Error("No right panel button");
  await session.click(...opener);
  const tab = await at(`[...document.querySelectorAll("button")].filter(e => e.getBoundingClientRect().x > ${config.viewport.width / 2}).find(e => e.textContent.trim() === "Camera")`);
  if (!tab) throw new Error("No Camera tab in the picker");
  await session.click(...tab);
  await sleep(1500);
  return page(`(() => { const covers = [...document.querySelectorAll("[data-occlude-world]")].map(e => e.getBoundingClientRect()).filter(r => r.width > 1 && r.height > 1); return covers.map(r => [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]); })()`);
}

try {
  const query = ["panoramaTest=1", `renderer=${config.renderer}`, `mapSource=${config.mapSource}`,
    "set.renderer.profiling.enabled=true", "set.renderer.profiling.traceFrames=20000", "set.renderer.profiling.windowFrames=20000",
    "set.renderer.dynamicResolution=false",
    ...(config.fov === "default" ? [] : [`set.camera.fieldOfView=${Number(config.fov)}`]),
    ...(config.axis === "default" ? [] : [`set.camera.fieldOfView.axis=${config.axis}`]),
    ...(config.uncapped ? ["set.renderer.frameRateCap=off"] : [])];
  await session.openApp(query);
  const scale = await page("window.__fossEarthPanoramaTest.settings.get('renderer.resolutionScale')");
  report.info.scale = scale;

  // Warm up: every view in both projections, so tiles are cached and shaders compiled.
  console.log("Warming up…");
  for (const [name, view] of Object.entries(VIEWS)) {
    for (const projection of ["rectilinear", "panini"]) {
      await job(`window.__panini.apply(${values(projection, scale)})`);
      const settled = await job(`window.__panini.pose(${JSON.stringify(view)})`, 150_000);
      if (!settled) console.log(`  ${name} ${projection}: did not settle`);
    }
  }
  for (const projection of ["rectilinear", "panini"]) {
    await job(`window.__panini.apply(${values(projection, scale)})`);
    report.info[projection] = { ...(await page("window.__panini.info()")), drawCallsPerFrame: await job("window.__panini.drawCallsPerFrame()") };
    const i = report.info[projection];
    console.log(`  ${projection}: ${i.rendererMode} ${i.renderSize.join("×")} px for ${i.canvasCss.join("×")} CSS @${i.devicePixelRatio}, V ${i.verticalFovDeg.toFixed(1)}° H ${i.horizontalFovDeg.toFixed(1)}°, passes [${i.chain.map(p => `${p.name}${p.ready ? "" : " (not ready)"}`).join(", ")}], ${i.drawCallsPerFrame} draws/frame, GPU timing ${i.gpuTimed ? "yes" : "no"}`);
  }
  if (report.info.rectilinear.chain.length !== 0) console.log("  Note: rectilinear has post-processes.");

  if (config.quality) {
    console.log("Quality…");
    for (const [name, view] of Object.entries(VIEWS)) {
      await job(`window.__panini.apply(${values("rectilinear", scale)})`);
      await job(`window.__panini.pose(${JSON.stringify(view)})`, 150_000);
      const row = { view: name, measures: {} };
      for (const projection of ["rectilinear", "panini"]) {
        for (const [kind, renderScale] of [["used", scale], ["reference", config.referenceScale]]) {
          await job(`window.__panini.apply(${values(projection, renderScale)})`);
          await job("window.__panini.settle(120000, 2500)", 150_000);
          await job("window.__panini.frames(6)");
          await screenshot(`${name}-${projection}-${kind}`);
          if (kind === "used") row[`${projection}Info`] = await page("window.__panini.info()");
          else row[`${projection}ReferenceSize`] = await page("window.__panini.info().renderSize");
        }
        await job(`window.__panini.apply(${values(projection, scale)})`);
        for (const [crop, rect] of Object.entries(CROPS)) {
          row.measures[`${projection} ${crop}`] = await page(`window.__panini.measure(${JSON.stringify(`${name}-${projection}-used`)}, ${JSON.stringify(rect)}, ${JSON.stringify(`${name}-${projection}-reference`)})`);
        }
      }
      for (const [crop, rect] of Object.entries(CROPS)) {
        const items = ["rectilinear", "panini"].flatMap(projection => [
          { key: `${name}-${projection}-used`, label: `${projection} @${scale}` },
          { key: `${name}-${projection}-reference`, label: `${projection} @${config.referenceScale} (reference)` },
        ]);
        const data = await job(`window.__panini.sheet(${JSON.stringify(items)}, ${JSON.stringify(rect)}, 2)`);
        await writeFile(path.join(out, "shots", `${name}-${crop}-crops.png`), Buffer.from(data, "base64"));
      }
      report.quality.push(row);
      for (const [key, m] of Object.entries(row.measures)) console.log(`  ${name} ${key}: keeps ${(m.detailKept * 100).toFixed(0)}% of reference detail, PSNR ${m.psnrDb.toFixed(1)} dB`);
    }
  }

  if (config.window) {
    report.windowCovers = await openCameraWindow();
    console.log(`  Camera window open; opaque covers ${JSON.stringify(report.windowCovers)}`);
  }

  if (config.pairs > 0) {
    console.log(`Held views, alternating (Panini ${config.method} d ${config.distance} s ${config.verticalCompensation}${config.window ? ", Camera window open" : ""})…`);
    const poses = Object.entries(VIEWS);
    const rows = [];
    for (let pair = 0; pair < config.pairs; pair++) {
      const [poseName, from] = poses[pair % poses.length];
      await job(`window.__panini.pose(${JSON.stringify(from)})`, 150_000);
      // Each pose sees both orders equally often.
      const order = Math.floor(pair / poses.length) % 2 ? ["panini", "rectilinear"] : ["rectilinear", "panini"];
      const row = { pose: poseName };
      for (const projection of order) {
        await job(`window.__panini.apply(${values(projection, scale)})`);
        const frames = (await job(`window.__panini.sweep(${JSON.stringify({ seconds: config.pairSeconds, from, still: true })})`)).slice(10);
        const sorted = frames.map(f => f.interval).sort((a, b) => a - b);
        const gpu = frames.map(f => f.gpu).filter(v => v > 0);
        const mean = list => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
        row[projection] = { frames: frames.length, mean: mean(sorted), p95: sorted[Math.floor((sorted.length - 1) * 0.95)],
          gpu: mean(gpu), render: mean(frames.map(f => f.render)), chain: await page("window.__panini.chain().map(p => p.name).join(' ')") };
      }
      rows.push(row);
    }
    report.pairs = rows;
    const quantiles = list => { const s = [...list].sort((a, b) => a - b); return [0.25, 0.5, 0.75].map(q => s[Math.floor((s.length - 1) * q)]); };
    for (const name of ["p95", "mean", "gpu", "render"]) {
      const [low, middle, high] = quantiles(rows.map(r => r.panini[name] - r.rectilinear[name]));
      const base = quantiles(rows.map(r => r.rectilinear[name]))[1];
      const ratio = quantiles(rows.map(r => r.panini[name] / r.rectilinear[name] - 1));
      const label = { p95: "frame p95", mean: "frame mean", gpu: "GPU", render: "CPU render" }[name];
      const line = `${label}: rect median ${base.toFixed(2)} ms; Panini adds ${middle.toFixed(2)} ms (quartiles ${low.toFixed(2)} to ${high.toFixed(2)}); paired change ${(ratio[1] * 100).toFixed(1)}% (quartiles ${(ratio[0] * 100).toFixed(1)} to ${(ratio[2] * 100).toFixed(1)}%)`;
      (report.pairSummary ??= []).push(line);
      console.log(`  ${line}`);
    }
    // Wins: in how many pairs Panini's p95 was within 5% of the same pair's rectilinear.
    const within = rows.filter(r => r.panini.p95 <= r.rectilinear.p95 * 1.05).length;
    const summary = `p95 within +5% of its paired rectilinear in ${within} of ${rows.length} pairs`;
    report.pairSummary.push(summary);
    console.log(`  ${summary}`);
  }

  if (config.timing) {
    console.log("Timing…");
    const from = VIEWS.oblique;
    const conditions = { rect: "rectilinear", panini: "panini", "rect-again": "rectilinear" };
    // One unmeasured flight of each first, so the path's tiles are loaded.
    for (const projection of ["rectilinear", "panini"]) {
      await job(`window.__panini.apply(${values(projection, scale)})`);
      await job(`window.__panini.sweep(${JSON.stringify({ seconds: config.seconds, from })})`, 150_000);
    }
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let round = 0; round < config.rounds; round++) {
      const order = Object.keys(conditions).map(key => [random(), key]).sort().map(pair => pair[1]);
      for (const condition of order) {
        await job(`window.__panini.apply(${values(conditions[condition], scale)})`);
        const before = os.cpus();
        const frames = (await job(`window.__panini.sweep(${JSON.stringify({ seconds: config.seconds, from })})`, 150_000)).slice(5);
        const busy = os.cpus().reduce((sum, cpu, index) => {
          const a = cpu.times, b = before[index].times;
          const total = a.user + a.nice + a.sys + a.idle + a.irq - (b.user + b.nice + b.sys + b.idle + b.irq);
          return sum + (total > 0 ? 1 - (a.idle - b.idle) / total : 0);
        }, 0);
        const q = (list, share) => { const s = [...list].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor((s.length - 1) * share))] : null; };
        const mean = list => list.length ? list.reduce((x, y) => x + y, 0) / list.length : null;
        const gpu = frames.map(f => f.gpu).filter(v => v > 0);
        const row = { round, condition, frames: frames.length, busyCores: busy,
          intervalP50: q(frames.map(f => f.interval), 0.5), intervalP95: q(frames.map(f => f.interval), 0.95), intervalMean: mean(frames.map(f => f.interval)),
          renderP95: q(frames.map(f => f.render), 0.95), gpuMean: mean(gpu), gpuP50: q(gpu, 0.5), gpuP95: q(gpu, 0.95), gpuSamples: gpu.length };
        report.timing.push(row);
        console.log(`  round ${round + 1} ${condition}: frame p50 ${row.intervalP50.toFixed(2)} p95 ${row.intervalP95.toFixed(2)} ms, GPU mean ${row.gpuMean?.toFixed(2) ?? "–"} p95 ${row.gpuP95?.toFixed(2) ?? "–"} ms, ${row.frames} frames, ${busy.toFixed(1)} cores busy`);
      }
    }
  }
} finally {
  const median = list => { const s = [...list].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };
  const lines = [`# Panini against rectilinear, ${config.renderer}${config.uncapped ? ", uncapped" : ""}`, "",
    `Viewport ${width}×${height} CSS at DPR ${config.dpr}, field of view ${report.info.rectilinear?.fieldOfView}° along ${report.info.rectilinear?.fieldOfViewAxis} (vertical ${report.info.rectilinear?.verticalFovDeg?.toFixed(1)}°, horizontal ${report.info.rectilinear?.horizontalFovDeg?.toFixed(1)}°), render scale ${report.info.scale}.`, ""];
  if (report.timing.length) {
    lines.push("Paired with the same round's rectilinear flight; the median of the rounds' changes.", "",
      "| Compared | frame p95 | frame mean | GPU mean | GPU p95 |", "| --- | ---: | ---: | ---: | ---: |");
    for (const condition of ["panini", "rect-again"]) {
      const change = name => {
        const changes = report.timing.filter(row => row.condition === condition).flatMap(row => {
          const base = report.timing.find(other => other.condition === "rect" && other.round === row.round);
          return base?.[name] && row[name] != null ? [(row[name] / base[name] - 1) * 100] : [];
        });
        return changes.length ? `${median(changes).toFixed(1)}% (${Math.min(...changes).toFixed(1)} to ${Math.max(...changes).toFixed(1)})` : "–";
      };
      lines.push(`| ${condition} vs rect | ${change("intervalP95")} | ${change("intervalMean")} | ${change("gpuMean")} | ${change("gpuP95")} |`);
    }
    lines.push("", "| Condition | frame p50 ms | frame p95 ms | GPU mean ms | GPU p95 ms |", "| --- | ---: | ---: | ---: | ---: |");
    for (const condition of ["rect", "panini", "rect-again"]) {
      const of = name => median(report.timing.filter(row => row.condition === condition && row[name] != null).map(row => row[name]))?.toFixed(2) ?? "–";
      lines.push(`| ${condition} | ${of("intervalP50")} | ${of("intervalP95")} | ${of("gpuMean")} | ${of("gpuP95")} |`);
    }
  }
  if (report.pairSummary) lines.push("", ...report.pairSummary);
  await writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2));
  await writeFile(path.join(out, "summary.md"), `${lines.join("\n")}\n`);
  await session.close();
  console.log(`Report: ${out}`);
}
