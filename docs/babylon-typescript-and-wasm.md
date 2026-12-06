# Is FOSS Earth slower because Babylon.js is TypeScript?

Research date: 9 November 2026. Owner: FOSS Earth.

The question: Babylon.js is written in TypeScript, Google Earth on the web is a C++ engine compiled to WebAssembly, and FOSS Earth draws with Babylon. Is the language why a FOSS Earth view is slower?

This note answers from Babylon's own investigation, from what Google has published about Earth on the web, and from FOSS Earth's paired timings. It does not add a new benchmark. The [Earth comparison harness](../benchmarks/earth-compare/README.md) still has no qualified baseline, so this note does not state a speed gap against Earth in frames, watts, or bytes.

## Findings

1. **TypeScript is not what the browser runs.** It is erased at compile time. The live comparison is JavaScript, compiled by the browser, against WebAssembly. A rewrite "from TypeScript to WebAssembly" is a rewrite of the engine into another language that then compiles to WebAssembly.
2. **No qualified run says how much slower FOSS Earth is than Google Earth.** Until that comparison exists, a cause for the gap cannot be measured. The mechanisms Google does publish are a pre-existing C++ engine and a job system that keeps fetch and decompress off the thread that submits the frame.
3. **On the kernels FOSS Earth has timed, replacing TypeScript with WebAssembly has not made the page faster.** Moving the sky's work off the page did. An isolated sky kernel got faster still with WebAssembly and with threads, and the page and the frame did not follow it. Terrain, raster decode, imagery, and ground-index construction were slower in WebAssembly than in the TypeScript doing the same job, or the gain was the index rather than the language.
4. **The changes that have moved frame time are about how much work a frame does.** The measured ones are a single world-matrix read per star update, materials that stop dirtying every mesh, disabled meshes left out of the walk, a frame skipped when the picture has not changed, and shared aircraft parts drawn once. Those are JavaScript edits to how Babylon is called. Fewer pixels and fewer tiles are the same kind of lever. The runs that counted tiles, and the resolution default, did not time the frame.
5. **Babylon's maintainers measured the same split and declined a port of the engine.** A WebAssembly call per vector add was several times slower than the JavaScript add, in 2018, because the crossing dominates the arithmetic. They use WebAssembly for decoders, physics, navigation, and shader translation, where a native library does a long job and returns. David Catuhe restated the data-movement cost in June 2024. The port has not been reopened.
6. **WebAssembly can still be the right tool for one loop.** The loop has to be long, the bytes have to stay inside the module, and a paired timing has to beat the TypeScript on the workload that misses frames or spends the battery. FOSS Earth's November terrain work is that kind of change: the kernel sped up when it stopped calling JavaScript per number, and on the measured mesh it was still slower than the TypeScript reference. The win and the remaining loss are both boundary and size, not a property of TypeScript as a language.

## Three different things called WebAssembly

The question mixes three architectures. They have different costs, and FOSS Earth has already chosen differently for each.

| | What runs | Who crosses into JavaScript | What FOSS Earth does |
| --- | --- | --- | --- |
| Babylon | Scene graph, materials, and draw submission, authored in TypeScript and executed as JavaScript | Every WebGL or WebGPU call is a JavaScript call into the browser | Babylon stays. The [WebAssembly plan](https://github.com/foss-earth/docs/blob/main/docs/proposals/webassembly.md) lists rendering as not compiled |
| A numeric kernel | One loop over typed arrays: a mesh, a height batch, a sky march, a BVH build | Once per job, if the job's bytes are copied at the edge | Rust twins exist beside the TypeScript. The TypeScript remains the reference |
| A whole application compiled from C++ | Earth, Unity, Wonderland: scene, jobs, and math in one module, with a thin edge for input and the graphics API | At the edge of the application, not per vector | JSBSim is this shape, for the flight model. The globe is not |

A faster kernel is a faster frame only when that kernel was on the path that missed the display refresh, or when the same picture is produced with less CPU, GPU, or power. A run already at the refresh cap cannot show a language win in frames per second. The page's busy time can.

## What Babylon measured

The investigation is [issue 3248](https://github.com/BabylonJS/Babylon.js/issues/3248), opened 29 November 2017 and closed 20 January 2022, and the article [Why WASM is not the future of Babylon.js](https://babylonjs.medium.com/why-wasm-is-not-the-future-of-babylon-js-5832b09c9b10), 6 August 2021. The article's own hedge is "at least for now."

Sebastien Vandenberghe, on the day the issue opened: with thousands of nodes the next cost after the math is binding those nodes to WebGL. A faster matrix library does not remove that call. The issue quotes his name on the mail it archived.

jbousquie, from particle experiments the same week: a hand-written asm.js update of 40,000 particles lost to the same work split across four JavaScript workers. A tight loop of 500,000 float adds was about twice as fast in asm.js as in JavaScript. The gain he wanted was the loop living in the compiled code. Calling across the boundary once per quaternion does not.

vtange's microbenchmark, 16 October 2018, is the number the article points at. Ten million in-place color adds:

| Browser, that month | JavaScript | One WebAssembly call per add |
| --- | ---: | ---: |
| Chrome | 62 ms | 800 ms |
| Firefox | 50 ms | 247 ms |

A longer expression in the same harness narrowed Firefox and left Chrome near 800 ms for the WebAssembly side against 140 to 208 ms for JavaScript. The harness calls out and reads the result back on every iteration. It is a test of the crossing, and it was run on the browsers of October 2018.

V8 9.0, in 2021, started inlining the JavaScript-to-WebAssembly wrapper at the call site, which was the extra frame in that kind of call. That work has continued. The 13× Chrome ratio is a 2018 measurement of a per-call design, not a 2026 constant. The design lesson is the one Babylon still states: the call has to buy more arithmetic than it costs.

briantbutton, on the same issue in September 2019: a large three-dimensional proximity kernel over a typed array was about 2.5× faster in WebAssembly, the complexity was high, and that one function was as far as the port went.

TheLeftover, on the forum, 21 July 2020: putting the data in typed structures that do not move had already produced most of the gain, and optimized WebAssembly over optimized JavaScript was about 3× on the kernels tried. The effort was high. An MD5 of a small file, about 20 million integer operations, was the case that suited a module, because the function does not change.

The article's own positive example is a PDF renderer, PSPDFKit, on the author's machine: WebAssembly scored 2928 and JavaScript 3701, lower better, about 21%. That is a long job inside a module. It is not an order of magnitude, and it is one run of a benchmark that is not a globe.

The costs they name for a port of the engine, beyond speed:

- The source would have to become C++ or a TypeScript dialect such as AssemblyScript. Catuhe's position, February 2021, was that the source people contribute to stays TypeScript. AssemblyScript is not that language. He closed the issue in January 2022: reopen if it becomes relevant.
- Debugging a framework from generated code is a worse experience than reading the TypeScript.
- A module that carries its own runtime can be large. Their example in 2021 was the GLSL-to-WGSL compiler, a WebAssembly module of about 3 MB, the same order as the Babylon library of that date. FOSS Earth's globe no longer pays that download. Ledger P-038 records 2.6 MiB of glslang and twgsl no longer fetched, and the [startup note](https://github.com/foss-earth/docs/blob/main/docs/proposals/startup-loading.md) says the globe never asks WebGPU to translate GLSL, so the pair costs nothing at startup. They still load if some other shader does. That is WebAssembly as weight, removed by not calling it.

What they kept, and still describe as the fit: Draco, KTX2, the shader translator, Ammo, and the navigation mesh. Each is an existing native library, called to do a bounded job.

Catuhe, on the forum, 12 June 2024, answering a request to move Babylon calculations into WebAssembly: the cost of moving data to and from JavaScript is prohibitive, and he asked which computation was actually slow. On 25 July 2024 he pointed the same question back at the 2021 article. The position has been restated after SIMD and improved call inlining shipped. It has not been reopened as an engine port.

## What Google published about Earth

The [graded record](../google-earth/README.md) is the source for Earth. This section uses it and the two pages it grades.

[How we're bringing Google Earth to the web](https://web.dev/case-studies/earth-webassembly), 2019, gives the reason they compile to WebAssembly. Most of Earth was written in C++ as an installed desktop application. The same code was ported to Android and iOS. The web needed a compile target that was not Chrome-only Native Client. WebAssembly was that target. The case study's performance section is threads. Fetching, decompressing, and preparing on a background thread showed a clear improvement. Multi-threaded WebAssembly needed `SharedArrayBuffer`. In that beta, Chrome on the desktop had it and the other browsers ran Earth on one thread. Firefox was the slower one for that reason. SIMD was a hope, tied to a future LLVM backend, not a result.

[Performance of WebAssembly: a thread on threading](https://medium.com/google-earth/performance-of-web-assembly-a-thread-on-threading-54f62fd50cf7), 22 May 2019, is the test behind the graphs. A stripped-down Earth flew a scripted path in Chrome 72 on a dual-core laptop with Intel HD Graphics 520. Repeated runs, a warm cache, the rest averaged. Threads raised the average frame rate and cut dropped frames. The post does not print the axis scales. The [numbers note](../google-earth/measurements.md) leaves those scales unknown.

Mears, in the 2019 interview recorded in the [client note](../google-earth/client.md): about 80 to 90 percent of the application is C++, and the platform view is the rest. WebAssembly threads are workers. They can fetch, store, and compute. They cannot touch the DOM or the graphics context. He says a JavaScript engine would use workers for the same jobs, and that he has no measurement of a full Earth engine written in JavaScript.

The 2013 asm.js attempt is the only startup rate they print: under 3 frames a second, then an out-of-memory crash. The later published draw-path number in the same record is the 2021 label change, a canvas copied into a texture instead of read back: +2 frames a second on average and 15 percent less 60 fps jank, on a large sample of Earth Web sessions, on the multi-threaded build. That is an upload path. It is silent on the language of the renderer.

Two inferences follow, and one does not. Earth is WebAssembly because the engine already existed in C++ and had to run in more than one browser. The published speed story of the web port is keeping decode and prepare off the draw thread. Nothing in these pages says a JavaScript Earth would be slower by a measured factor, because they never built one.

## What FOSS Earth has timed

The detailed record is the [WebAssembly state](https://github.com/foss-earth/docs/blob/main/docs/proposals/implementation/webassembly-state.md), updated 19 October 2026, and the [performance ledger](https://github.com/foss-earth/docs/blob/main/docs/performance-ledger.md) after that. Numbers from different methods are not one budget. A Node kernel time and a Chrome frame time do not subtract.

### October 2026, same work in TypeScript and in WebAssembly

Sky, unchanged source, integrated app. Moving evaluation to a TypeScript worker, and then star colors, took mean page task from 12.043 s to 7.369 s, about 39 percent. The WebAssembly sky in that same worker architecture was 7.444 s, about 1 percent higher, inside the variation. The report calls it no whole-app gain from Rust.

The sky kernel by itself, in a browser worker, did get faster. Warm dome, median: TypeScript 17.0 ms, single-threaded WebAssembly 12.1 ms, four threads 3.9 ms, eight threads 3.0 ms. On the Earth A/B the worker's own time per job fell from about 3.05 ms single-threaded to 1.73–1.83 ms with four threads. The round trip stayed 3.3–3.7 ms in every arm. Page task and frame callbacks stayed inside the A/A spread. Total sky CPU rose, from 4.2 s single-threaded to 4.4–4.7 s at four threads and 5.1 s at eight. The kernel got cheaper, the frame did not, and the machine did more CPU.

Terrain mesh targets, six arms, one flight from orbit to the street, WebGPU. Frames per second sat at about 59 in every arm. On-page TypeScript page task was 13.77–13.79 s. The worker arms, TypeScript and WebAssembly, were about 15.5–15.7 s. Inside the worker, WebAssembly target work was 30.4–33.5 ms against 25.5–28.3 ms for TypeScript, bit-identical, and the note attributes the difference to copying float vertices. Frame-callback p95 stayed near one frame, 16.0–16.9 ms. For that flight the message to the worker cost more page time than the arithmetic saved, and the language was the more expensive of the two kernels.

Raster decode, already in a worker: WebAssembly 11.8–14.1 ms against TypeScript 8.9–10.7 ms. Page task was unaffected.

Ground, a static mesh, 12,800 rays. Building an index cut query time about 40 percent, and both query arms were TypeScript. Building the index in WebAssembly took 20.9–21.6 ms against 14.9–15.4 ms in TypeScript.

Imagery worker totals in the integrated run were higher for WebAssembly than for TypeScript, and the page reference was faster. The note leaves imagery's whole-page comparison unqualified because the TypeScript repeats drifted by seconds. Panorama preparation matched exactly and was slower in WebAssembly.

The per-core automatic choices recorded from those runs stay with TypeScript: the sky on a TypeScript worker, terrain on the page, raster, imagery, and ground on their TypeScript paths. On 19 October the global tier default was set to single-threaded WebAssembly in workers, after it was tried on a Mac and an Android phone and judged to work. That note says the default is not a speed claim. The November ledger still describes the terrain core as the worker default. The kernel comparison against TypeScript is the 7 November one below; the 9 November change does not repeat it.

### November 2026, the boundary inside a kernel that is already WebAssembly

The terrain core's later gains come from calling JavaScript less, not from being WebAssembly.

[Unbound Math imports](https://github.com/foss-earth/engine/blob/main/docs/performance/2026-11-07/terrain-math-imports.md), 7 November. V8 calls an unbound Math function from WebAssembly faster than a bound copy. A 64-segment mesh went from 586 µs to 291 µs in Node 22, and 16,384 heights from 1,545 µs to 723 µs. The TypeScript reference on that run was 131 µs and 506 µs. The core remained slower. This is worker time, not a frame rate.

[Bulk copies](https://github.com/foss-earth/engine/blob/main/docs/performance/2026-11-07/height-batch-copies.md). Copying a height batch as whole typed arrays, instead of one `DataView` call per number, cut a kept sampler and cut a one-shot dense sampler several times over. Same caveat.

[sqrt, floor, round, min, and max done inside the module](https://github.com/foss-earth/engine/blob/main/docs/performance/2026-11-07/terrain-native-math.md). `sin`, `cos`, `atan`, `sinh`, and `pow` stay imported, because those have to match the realm. In Node 26 a 64-segment mesh went from 428 µs to 184 µs, a kept batch of 8,192 heights from 839 µs to 222 µs, a sparse batch from 1,384 µs to 666 µs. The TypeScript reference was 102 µs, 183 µs, and 620 µs. Mesh build was still slower. The height batch had moved into the same range. The binary grew by a few hundred bytes.

[One power-of-two scale per grid](https://github.com/foss-earth/engine/blob/main/docs/performance/2026-11-09/terrain-sampling-scales.md), 9 November. `Math.pow` was being called from WebAssembly on edges and neighbour tests. Hoisting it, still through the realm's `Math.pow`, saved 21 percent on a kept dense batch of 8,192 points (192 µs to 153 µs) and 7.6 percent on a sparse per-job batch. Mesh timing was inside the noise. No frame-rate claim.

Read as one series: the expensive part of this core was the trip into JavaScript and the per-number copy. Each of those changes cut the kernel it timed by about half or more, on that change's own baseline. After the math moved inside the module, the TypeScript of the same mesh was still ahead, and the height batch had caught up to it. A 64-segment tile is 4,225 vertices. That is the size Babylon's 2018 note was warning about, a small chunk with a crossing, and it is the terrain mesh FOSS Earth builds.

### Work that moved frame time, in JavaScript

These are other runs, on other days, and they are not a single frame split open. They locate the kind of cost that has actually shown up.

[One world matrix per star update, not one per star](https://github.com/foss-earth/sky/blob/main/docs/performance/2026-11-07/star-world.md). In flight the globe rebuilds the world matrix through its parents, and the star field was doing that for about 8,400 stars. Reads fell from 824,657 to 1,163 across the harness, and a turning update from 873 µs to 209 µs. In Chrome, a phone-sized view with 4× CPU throttling, at night: about 39 frames per second to about 54, frames over 25 ms from about 40 percent to a few percent, `computeWorldMatrix` from about 143 ms/s to about 10. A WebAssembly math library does not remove 8,400 scene-graph walks. Calling the scene graph once does.

[Tile materials stop dirtying the whole scene before they are attached](https://github.com/foss-earth/engine/blob/main/docs/performance/2026-11-07/tile-material-dirty-marks.md). Babylon walks every mesh for a material dirty mark. Four marks per tile found nothing. Self time in a WebGL2 flight profile fell from about 36–39 ms/s to 0.1. The raster-tile section of the frame profiler moved from about 1.27 ms to about 1.10 ms. This is the cost Vandenberghe named in 2017, paid in the way the engine is used, and removed without leaving JavaScript.

[Disabled meshes are not offered to Babylon](https://github.com/foss-earth/renderer/blob/main/docs/performance/2026-11-07/hidden-mesh-candidates.md). With Google tiles, the active-mesh pass fell from about 49–52 ms/s to 31–34, on a scene of 836 meshes of which about 500 were disabled. Frames per second were unchanged, at the display rate.

[Draw a frame when the picture changed](https://github.com/foss-earth/engine/blob/main/docs/performance/2026-11-07/draw-only-changes.md). A cold load with a still camera drew 3,385–3,398 frames, then 864–874. Across that load, render time fell by about two thirds and GPU time by about three quarters. The language of the renderer does not decide whether an unchanged frame is submitted.

[Instanced nozzle flaps](https://github.com/0SFS/F135/blob/main/docs/performance/2026-11-07/instanced-nozzle-flaps.md). Parts that share vertices draw as instances. WebGPU frame time on that built app went from about 4.1 ms to 3.45 ms, and draw calls fell. The picture changes at depth ties, which is why it shipped as a setting the user turned on. The saving is fewer draw submissions.

[Tiles wholly below the horizon are not selected](https://github.com/foss-earth/engine/blob/main/docs/performance/2026-11-08/horizon-cull.md). At two approach views the drawn count fell from the mid-60s to under 30. Pixels differ only where the two sides already differed from themselves. Not timed. The saving, if the GPU was the limit, is shade work.

The [optimization backlog](https://github.com/foss-earth/docs/blob/main/docs/optimization-backlog.md) already ranks the same family first: a power harness, a cap on device pixels, a frame cap on battery, an opaque canvas. Those estimates were not measurements when they were written. The ones above that have since been measured landed in that family, or in "call Babylon less," and not in "compile Babylon."

The discarded [globe comparison](globe-comparison.md) of 23 September is not a ranking. Its own reading is recorded here only because it bears on the language question: on that busy machine, FOSS Earth, CesiumJS, and MapLibre all finished the flight inside the frame, and WorldWind, which is also JavaScript, was the one whose main thread was heavier. Cesium is a JavaScript globe. A slow JavaScript renderer and a fast one already exist. The language does not pick which.

## Where a slow view can still come from

These are the mechanisms worth separating the next time a view feels slow. Each says what evidence would confirm it. None of them is established as the gap against Earth, because that gap is not measured.

**The GPU is shading more than the display can finish.** Device pixels, overdraw, a shader that does too much, tiles that are drawn and then hidden by the atmosphere. Confirm with GPU time against a lower resolution scale on the same camera. A language change does not retire those fragments. The pixel cap and dynamic resolution are the experiments, and they change the picture, so they are a user choice.

**Babylon is visiting more objects than the GPU needs.** Dirty marks, active meshes, one draw per flap, a world matrix per star. Confirm with a CPU profile whose heaviest functions are Babylon walks and whose self time is small. The fix is fewer objects and fewer state changes: instances, thin instances, skipping disabled meshes, render bundles for what is static. Vandenberghe's 2017 comment still describes the end of that road. After the walks are gone, the remaining cost is the graphics call, which a WebAssembly scene graph also has to make, through JavaScript, unless the whole renderer moves.

**A tile arrives on the thread that is trying to present.** Earth's published design puts fetch, decompress, and prepare on workers, and the main thread uploads a result that is ready. FOSS Earth's sky placement matched that shape and the page got cheaper. The terrain-target flight matched it and the page got more expensive, because the transfer cost more than the build. Confirm with a trace that shows a long task when a tile's bytes become a mesh, and compare the TypeScript on the page, the TypeScript in the worker, and WebAssembly in the worker. The October flight already did that for raster targets and kept the page.

**One numeric loop is long enough to matter, and its bytes already live in the module.** Atmosphere directions, a large BVH, a height batch that runs every frame, skinning. Confirm with that function's self time, then time the TypeScript and the WebAssembly on the same bytes without a copy per element. The November terrain series is the method. Adopt the module when it wins by more than the run's own spread. The sky dome is the case FOSS Earth already has of a kernel win that did not reach the frame: four threads were about four times the single TypeScript dome, the round trip ate the difference, and total CPU went up.

**Startup, before the first view.** Babylon's warning that a helper module can be as large as the engine is the shader translator. The globe no longer downloads it, as P-038 records. What startup still pays is JavaScript parse. Importing the Babylon modules in use, rather than the barrels, is already measured: flight globe JavaScript 2.12 to 1.43 MiB compressed, app start 1.83 to 1.10 (ledger P-034 and P-035). That is a bundle, and it is not the frame rate once the view is up.

**The data is different.** Earth serves a packed mesh from a store built for its engine. The Photorealistic 3D Tiles FOSS Earth loaded on 16 October 2026 were glTF, JPEG, float32 positions and UVs, no Draco. A coarser or tighter encoding changes memory and upload size. That is a tile format, and the plan already treats it as one. It is independent of whether Babylon is TypeScript.

**The frame allocates, and the collector runs.** Per-star objects and per-point objects have shown up, and the fixes reused arrays. WebAssembly does not collect its own linear memory. The JavaScript that feeds it still does, if the scene graph still allocates. Moving only the math leaves the allocation where it was.

A purpose-built C++ engine can be faster for a reason this list does not capture: the scene lives in one memory, updates are a loop over plain records, and SIMD applies across many of them with no crossing. [Wonderland](https://wonderlandengine.com/about/optimizations/) describes itself that way. The scene graph is dual quaternions in C++ compiled to WebAssembly, SIMD is a baseline, and they say the module is faster than JavaScript for transforms and for batching. The same page says they merge thousands of draw calls into one and hand the runtime a binary scene instead of a glTF to parse. Their runtime figure, as the page stated it when this note was written, is about 580 kB gzipped. None of that is a measurement against FOSS Earth. Taking the architecture means replacing Babylon. The WebAssembly plan declines that, because a Rust renderer would drop WebGL 1 and replace the engine. This note does not reopen it. The evidence for it would be a profile in which the scene-graph walks remain large after the reductions above, on a view Earth completes and FOSS Earth does not.

## What would reopen the question

A profile of one view that is actually slow, on an idle machine, split four ways:

- GPU time for the frame
- Babylon's submission: active meshes, draws, uniform and buffer updates
- tile arrival: decode, mesh build, upload, and whether that work is on the page
- any single numeric function over a millisecond, and whether its bytes already sit in a WebAssembly memory

If the first is the large term, the next experiment is pixels and tiles, not a compiler. If the second is the large term, the next experiment is fewer meshes and fewer state changes. If the third is a hitch, repeat the October placement comparison on that hitch before choosing a language. If the fourth is the large term, that function is a kernel candidate, timed against its TypeScript with the loop inside the module.

The Earth harness answers a different question, which is still open: on the same machine and the same cameras, which of those four is larger in Earth and which is larger in FOSS Earth. A language conclusion drawn before that split is a guess.

## Decisions this evidence supports

These are recommendations. The defaults already chosen on 19 October stay as they are.

1. Leave Babylon in TypeScript. A port of the engine is the investigation Babylon closed, and nothing timed here has reopened it.
2. Keep each kernel's TypeScript as the reference, and keep the automatic choice on the arm a paired run showed was cheaper. A global WebAssembly default that was chosen because it works is a functional default. It is not evidence that the module is faster.
3. When a WebAssembly kernel is slower, profile the crossing before rewriting the algorithm. Unbound imports, bulk copies, and hoisting a `Math.pow` were the terrain core's measured gains, and they have a frame-rate claim only after a frame profile says so.
4. Treat threads the way the sky A/B did. They cut the kernel and raised total CPU, and the frame did not move. Power is unmeasured. A thread count is not a speed result.
5. Spend the next performance session on a slow view's four-way split, or on the Earth harness. A kernel is the candidate that split names, including one whose TypeScript is already a small part of the frame.

## Sources

Babylon:

- [Port to asm.js/webassembly, is it worth?](https://github.com/BabylonJS/Babylon.js/issues/3248), BabylonJS/Babylon.js issue 3248, 29 November 2017 to 20 January 2022
- [Why WASM is not the future of Babylon.js](https://babylonjs.medium.com/why-wasm-is-not-the-future-of-babylon-js-5832b09c9b10), Babylon.js, 6 August 2021
- [Why is Babylon still not using WebAssembly?](https://forum.babylonjs.com/t/why-is-babylon-still-not-using-webassembly/9780), forum thread, April to July 2020. TheLeftover's 3× note is 21 July 2020
- [WebAssembly modules for Babylon.JS](https://forum.babylonjs.com/t/webassembly-modules-for-babylon-js/51278), 12 June 2024
- [Advantages of Babylon over wasm builds](https://forum.babylonjs.com/t/advantages-of-babylon-over-wasm-builds/52307), 25 July 2024
- [Faster JS-to-Wasm calls](https://v8.dev/blog/v8-release-90), V8 release 9.0
- [Wonderland Engine's optimizations](https://wonderlandengine.com/about/optimizations/), their description of a C++ scene graph compiled to WebAssembly. Retrieved 9 November 2026

Google Earth, graded in [the runtime note](../google-earth/README.md):

- [How we're bringing Google Earth to the web](https://web.dev/case-studies/earth-webassembly), web.dev, 2019
- [Performance of WebAssembly: a thread on threading](https://medium.com/google-earth/performance-of-web-assembly-a-thread-on-threading-54f62fd50cf7), Google Earth, 22 May 2019
- [The client](../google-earth/client.md) and [the numbers](../google-earth/measurements.md)

FOSS Earth:

- [WebAssembly builds](https://github.com/foss-earth/docs/blob/main/docs/proposals/webassembly.md), the plan, 16–19 October 2026
- [Rust/WASM implementation state](https://github.com/foss-earth/docs/blob/main/docs/proposals/implementation/webassembly-state.md), 19 October 2026
- [Performance ledger](https://github.com/foss-earth/docs/blob/main/docs/performance-ledger.md), through 9 November 2026
- [Optimization backlog](https://github.com/foss-earth/docs/blob/main/docs/optimization-backlog.md), 16 October 2026
- [Globe comparison](globe-comparison.md), 23 September 2026, discarded as a ranking
- [Earth comparison](../benchmarks/earth-compare/README.md), harness, baseline not qualified
