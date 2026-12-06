/**
 * One headless Chrome on this machine's GPU with a built FOSS Earth app and
 * no server: the app's files are answered from the build folder, outside
 * requests are fetched once and replayed from a cache, and the page is cross-
 * origin isolated as the real host makes it. Shared by run.mjs and compare.mjs.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate, openHeadlessChrome } from "../../lib/headlessChrome.mjs";

export const root = fileURLToPath(new URL("../../../", import.meta.url));
export const ORIGIN = "https://foss-earth.test";
const AGENT = "foss-earth-check/1.0";
const ISOLATION = [
  { name: "Access-Control-Allow-Origin", value: "*" },
  { name: "Cross-Origin-Resource-Policy", value: "cross-origin" },
  { name: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { name: "Cross-Origin-Embedder-Policy", value: "require-corp" },
];
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".webmanifest": "application/manifest+json" };

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const arg = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
export const flag = name => process.argv.includes(`--${name}`);

/**
 * Opens Chrome on `about:blank` with the interception in place. `out` holds
 * the profile; `viewport` is CSS pixels at `dpr`.
 */
export async function openSession({ dist, out, viewport, dpr, uncapped }) {
  const tileCache = path.join(root, "build", "benchmarks", "panini", "tile-cache");
  await mkdir(tileCache, { recursive: true });
  process.env.TMPDIR = out;
  if (process.platform === "darwin") spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" }).unref();
  const chromeArgs = ["--enable-webgpu-developer-features", `--window-size=${viewport.width},${viewport.height}`,
    ...(uncapped ? ["--disable-gpu-vsync", "--disable-frame-rate-limit"] : [])];
  const chrome = await openHeadlessChrome(path.join(out, "chrome-profile"), process.env.CHROME_BIN, chromeArgs);
  const version = await chrome.send("Browser.getVersion");
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params = {}) => chrome.send(method, params, sessionId);
  const exceptions = [], consoleErrors = [], traffic = { own: 0, cacheHits: 0, fetched: 0, failed: 0 };

  async function ownFile(pathname) {
    const relative = pathname.replace(/^\/app\//, "").replace(/^\//, "");
    let file = path.join(dist, decodeURIComponent(relative));
    if (!relative || pathname.endsWith("/")) file = path.join(file, "index.html");
    if (!file.startsWith(dist)) return null;
    try { return (await stat(file)).isFile() ? file : null; } catch { return null; }
  }

  async function outside(request) {
    const key = createHash("sha256").update(`${request.method} ${request.url}`).digest("hex");
    const body = path.join(tileCache, `${key}.bin`), meta = path.join(tileCache, `${key}.json`);
    try {
      const stored = JSON.parse(await readFile(meta, "utf8"));
      traffic.cacheHits++;
      return { ...stored, body: await readFile(body) };
    } catch { /* not cached yet */ }
    const response = await fetch(request.url, { headers: { "User-Agent": AGENT, Accept: request.headers?.Accept ?? "*/*" } });
    const bytes = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get("content-type") ?? "application/octet-stream";
    traffic.fetched++;
    if (response.ok || response.status === 404) {
      await writeFile(body, bytes);
      await writeFile(meta, JSON.stringify({ url: request.url, status: response.status, contentType }));
    }
    return { status: response.status, contentType, body: bytes };
  }

  chrome.onEvent(message => {
    if (message.sessionId !== sessionId) return;
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === "Runtime.consoleAPICalled" && (message.params.type === "error" || message.params.type === "warning")) consoleErrors.push(message.params.args.map(value => value.value ?? value.description).join(" ").slice(0, 600));
    if (message.method !== "Fetch.requestPaused") return;
    void (async () => {
      const { requestId, request } = message.params;
      const url = new URL(request.url);
      let reply;
      if (url.origin === ORIGIN) {
        const file = await ownFile(url.pathname);
        if (file) { traffic.own++; reply = { status: 200, contentType: MIME[path.extname(file)] ?? "application/octet-stream", body: await readFile(file) }; }
        else reply = { status: 404, contentType: "text/plain", body: Buffer.alloc(0) };
      } else if (request.method === "GET" && url.protocol.startsWith("http")) {
        try { reply = await outside(request); } catch (error) {
          traffic.failed++;
          consoleErrors.push(`outside request ${url.host}: ${error.message}`);
          await send("Fetch.failRequest", { requestId, errorReason: "Failed" });
          return;
        }
      } else { await send("Fetch.continueRequest", { requestId }); return; }
      await send("Fetch.fulfillRequest", { requestId, responseCode: reply.status,
        responseHeaders: [{ name: "Content-Type", value: reply.contentType }, ...ISOLATION], body: reply.body.toString("base64") });
    })().catch(error => exceptions.push(`interception: ${error.message}`));
  });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Network.enable");
  await send("Network.setBypassServiceWorker", { bypass: true });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await send("Emulation.setUserAgentOverride", { userAgent: `${version.userAgent} ${AGENT}` });
  await send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: dpr, mobile: false });

  const page = expression => evaluate(chrome, sessionId, expression);
  /** A long page task, polled so that no protocol call stays open for its length. */
  async function job(expression, timeoutMs = 300_000) {
    await page(`window.__paniniResult = undefined; (async () => ${expression})().then(value => { window.__paniniResult = { ok: true, value }; }, error => { window.__paniniResult = { ok: false, error: String(error && error.stack || error) }; }); true`);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(100);
      if (await page("window.__paniniResult !== undefined")) {
        const result = await page("window.__paniniResult");
        if (!result.ok) throw new Error(result.error);
        return result.value;
      }
    }
    throw new Error(`Timed out: ${expression.slice(0, 120)}`);
  }

  /** Navigates to the app with these query parameters, waits for the globe camera and injects agent.js. */
  async function openApp(query) {
    await send("Page.navigate", { url: `${ORIGIN}/app/?${query.join("&")}` });
    const deadline = Date.now() + 90_000;
    while (!(await page("Boolean(window.__fossEarthPanoramaTest?.runtime?.geospatialCamera)").catch(() => false))) {
      if (Date.now() > deadline) throw new Error(`The app never exposed its camera: ${[...exceptions, ...consoleErrors].slice(0, 6).join(" | ")}`);
      await sleep(250);
    }
    await page(await readFile(path.join(root, "scripts/benchmarks/panini/agent.js"), "utf8"));
  }

  /** A mouse click at CSS pixels. */
  async function click(x, y) {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    await sleep(400);
  }

  return { chrome, send, page, job, openApp, click, version, chromeArgs, exceptions, consoleErrors, traffic, close: () => chrome.close() };
}
