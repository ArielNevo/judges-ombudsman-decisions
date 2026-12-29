/* The language model runs here, in its own thread, so the page stays responsive while it thinks. Nothing leaves the browser. */
let ext = null;
async function load({lib, models, model}) {
  const T = await import(lib);
  T.env.allowRemoteModels = false;
  T.env.allowLocalModels = true;
  T.env.localModelPath = models;
  T.env.backends.onnx.wasm.wasmPaths = lib.replace(/[^/]*$/, "");
  T.env.backends.onnx.wasm.numThreads = 1;                      // GitHub Pages is not cross-origin isolated
  const seen = {};
  ext = await T.pipeline("feature-extraction", model, {
    dtype: "q8", device: "wasm",
    progress_callback: e => {
      if (e.status !== "progress" || !e.total) return;
      seen[e.file] = [e.loaded, e.total];
      const v = Object.values(seen), done = v.reduce((s, x) => s + x[0], 0), tot = v.reduce((s, x) => s + x[1], 0);
      postMessage({progress: tot ? done / tot : 0});
    },
  });
}
/** the library keeps the model in the browser by its address: the copy of an earlier release, of this site only, is of no more use */
async function tidy({models, model}) {
  try { const c = await caches.open("transformers-cache"); for (const r of await c.keys()) if (r.url.startsWith(models) && !r.url.startsWith(models + model + "/")) await c.delete(r); } catch { /* nothing kept */ }
}
onmessage = async ({data: m}) => {
  try {
    if (m.load) { await load(m.load); postMessage({id: m.id, ok: true}); tidy(m.load); return; }
    const out = await ext(m.texts, {pooling: "mean", normalize: true}), data = new Float32Array(out.data);
    postMessage({id: m.id, data, dim: out.dims[out.dims.length - 1]}, [data.buffer]);
  } catch (err) { postMessage({id: m.id, error: String(err?.message || err)}); }
};
