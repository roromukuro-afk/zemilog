/** 文字の読み取り専用の Worker。使い終わったら終了して、メモリをすべて返す */
import * as ort from 'onnxruntime-web/wasm'
import { MODELS, readModel } from './models'
import { layout, parseDict, recognize, type Runner } from './ocr'

const make = async (m: (typeof MODELS)['odet']) => ort.InferenceSession.create(new Uint8Array(await readModel(m)), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
let run: Runner, dict: string[]
self.onmessage = async (e: MessageEvent<{ wasm: string; threads: number } | { data: Uint8ClampedArray; w: number; h: number }>) => {
  const q = e.data
  try {
    if ('wasm' in q) {
      ort.env.wasm.wasmPaths = q.wasm; ort.env.wasm.numThreads = q.threads
      const det = await make(MODELS.odet), rec = await make(MODELS.orec); dict = parseDict(new TextDecoder().decode(await readModel(MODELS.odict)))
      run = {
        async detect(x, h, w) { return (await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, h, w]) }))[det.outputNames[0]].data as Float32Array },
        async read(x, w) { const o = (await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, 48, w]) }))[rec.outputNames[0]]; return { data: o.data as Float32Array, frames: o.dims[1], vocab: o.dims[2] } },
      }
      self.postMessage({ text: '' })
    } else self.postMessage({ text: layout(await recognize(q, run, dict)) })
  } catch (x) { self.postMessage({ error: (x as Error)?.message ?? String(x) }) }
}
