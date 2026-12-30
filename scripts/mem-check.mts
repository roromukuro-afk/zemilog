// 端末内モデルが使うメモリを、設定ごとに測る: npx tsx scripts/mem-check.mts <モデルのフォルダー>
import * as ort from 'onnxruntime-web'
import fs from 'node:fs'
const [dir, mode = 'all'] = process.argv.slice(2), file = `${dir}/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/model.int8.onnx`
let mem: WebAssembly.Memory | null = null
const M = WebAssembly.Memory; (WebAssembly as any).Memory = function (d: any) { const m = new M(d); if (d.initial >= 256) mem = m; return m }
ort.env.wasm.numThreads = 1
const OPT: Record<string, ort.InferenceSession.SessionOptions> = {
  all: { graphOptimizationLevel: 'all' },
  noarena: { graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false },
  noprepack: { graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false, extra: { session: { disable_prepacking: '1' } } },
  basic: { graphOptimizationLevel: 'basic', enableCpuMemArena: false, enableMemPattern: false },
  basicnp: { graphOptimizationLevel: 'basic', enableCpuMemArena: false, enableMemPattern: false, extra: { session: { disable_prepacking: '1' } } },
}
const mb = () => (mem ? (mem.buffer.byteLength / 1048576).toFixed(0) : '?'), t0 = Date.now()
const s = await ort.InferenceSession.create(new Uint8Array(fs.readFileSync(file)), { executionProviders: ['wasm'], ...OPT[mode] })
const a = mb(), t1 = Date.now(), T = 300, i = (v: number) => new ort.Tensor('int32', new Int32Array([v]), [1])
for (let k = 0; k < 2; k++) await s.run({ x: new ort.Tensor('float32', new Float32Array(T * 560).fill(.1), [1, T, 560]), x_length: i(T), language: i(11), text_norm: i(14) })
console.log(mode.padEnd(10), '読み込み後', a, 'MB / 認識後', mb(), 'MB / 読み込み', t1 - t0, 'ms / 18秒の音声1回', ((Date.now() - t1) / 2).toFixed(0), 'ms')
process.exit(0)
