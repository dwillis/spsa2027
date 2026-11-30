// Browser-side EmbeddingGemma: embeds text the same way build_index.py does
// (same prompts, truncated to `dim`, then renormalized).
// Transformers.js is imported lazily, so the rest of the site (keyword search,
// browsing) still works if the CDN or the model can't be reached.
const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

let loading = null;

async function pickDevice() {
  try {
    if (navigator.gpu && (await navigator.gpu.requestAdapter())) return "webgpu";
  } catch {}
  return "wasm";
}

// ONNX Runtime's WASM backend has no kernel for the q4 build's quantized
// embedding layer (GatherBlockQuantized), so without WebGPU use q8, which runs on WASM.
const WASM_DTYPE = "q8";

/** Load tokenizer + model once. `onProgress(fraction)` reports download progress. */
export function loadEmbedder(modelId, { dtype = "q4", onProgress } = {}) {
  if (loading) return loading;
  loading = (async () => {
    const files = new Map();
    const progress_callback = (p) => {
      if (p.status === "progress" && p.total) {
        files.set(p.file, [p.loaded, p.total]);
        let loaded = 0, total = 0;
        for (const [l, t] of files.values()) { loaded += l; total += t; }
        onProgress?.(loaded / total);
      }
    };
    const { AutoModel, AutoTokenizer } = await import(TRANSFORMERS_URL);
    const device = await pickDevice();
    const tokenizer = await AutoTokenizer.from_pretrained(modelId, { progress_callback });
    const model = await AutoModel.from_pretrained(modelId, {
      dtype: device === "wasm" ? WASM_DTYPE : dtype, device, progress_callback,
    });
    return { tokenizer, model, device };
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

/** Embed an array of already-prompted strings -> array of Float32Array(dim). */
export async function embed(embedder, texts, dim) {
  const { tokenizer, model } = embedder;
  const inputs = await tokenizer(texts, { padding: true, truncation: true });
  const { sentence_embedding } = await model(inputs);
  const full = sentence_embedding.dims[1];
  const data = sentence_embedding.data;
  return texts.map((_, i) => {
    const v = new Float32Array(dim);
    let norm = 0;
    for (let j = 0; j < dim; j++) { v[j] = data[i * full + j]; norm += v[j] * v[j]; }
    norm = Math.sqrt(norm) || 1;
    for (let j = 0; j < dim; j++) v[j] /= norm;
    return v;
  });
}
