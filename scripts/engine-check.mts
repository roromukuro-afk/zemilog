// 端末内エンジンの動作確認（Node + onnxruntime-web）。使い方: npx vite-node は不要、`node scripts/engine-check.mts <models> <wav> [ref.json]`
import * as ort from 'onnxruntime-web'
import fs from 'node:fs'
import path from 'node:path'
import { diarize, toChunks } from '../src/engine/diarize'
import { senseVoiceFeatures, speakerFeatures } from '../src/engine/fbank'
import { ctcDecode, parseTokens } from '../src/engine/ctc'
import { cosine } from '../src/engine/cluster'
const [dir, wav, refFile, maxSpk] = process.argv.slice(2)
const root = path.resolve(import.meta.dirname, '..')
const cmvn = JSON.parse(fs.readFileSync(root + '/src/engine/cmvn.json', 'utf8'))
ort.env.wasm.numThreads = 4
const find = (re: RegExp) => { const w = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? w(d + '/' + e.name) : [d + '/' + e.name]); return w(dir).find((f) => re.test(f))! }
const load = (f: string) => ort.InferenceSession.create(new Uint8Array(fs.readFileSync(f)))
const b = fs.readFileSync(wav); const sr = b.readUInt32LE(24)
const at = b.indexOf('data') + 8; const x = Float32Array.from(new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + b.length - ((b.length - at) % 2))), (v) => v / 32768)
if (sr !== 16000) throw new Error('16kHz wav only')
const seg = await load(find(/pyannote.*model\.int8\.onnx/)), emb = await load(find(/campplus/))
let ts = 0, te = 0
const models = {
  async segment(w: Float32Array) { const t = performance.now(); const r = await seg.run({ x: new ort.Tensor('float32', w, [1, 1, w.length]) }); ts += performance.now() - t; return r.y.data as Float32Array },
  async embed(w: Float32Array) { const t = performance.now(); const f = speakerFeatures(w); const r = await emb.run({ x: new ort.Tensor('float32', f.data, [1, f.frames, 80]) }); te += performance.now() - t; return r.embedding.data.slice() as Float32Array },
}
const t0 = performance.now()
const d = await diarize(x, models, { maxSpeakers: maxSpk ? Number(maxSpk) : undefined })
console.log(`diarize ${(x.length / 16000).toFixed(1)}s audio in ${((performance.now() - t0) / 1000).toFixed(1)}s (seg ${(ts / 1000).toFixed(1)} emb ${(te / 1000).toFixed(1)}) speakers=${d.centroids.length} seconds=${d.seconds.map((s) => s.toFixed(1))}`)
d.centroids.forEach((a, i) => console.log(i, d.centroids.map((c) => cosine(a, c).toFixed(2)).join(' ')))
const chunks = toChunks(d.turns, x)
if (refFile && refFile !== '-') {
  const ref = JSON.parse(fs.readFileSync(refFile, 'utf8')) as { spk: string; start: number; end: number; text: string }[]
  // 話者の対応付けを総当たりで最適化し、フレーム単位の誤り率を出す
  const step = 0.05; let tot = 0; const co: Record<string, number> = {}
  for (const r of ref) for (let t = r.start; t < r.end; t += step) { tot++; const h = d.turns.find((u) => t >= u.start && t < u.end); co[`${r.spk}:${h ? h.spk : -1}`] = (co[`${r.spk}:${h ? h.spk : -1}`] ?? 0) + 1 }
  const spk = [...new Set(ref.map((r) => r.spk))]
  const best = (i: number, used: number[]): number => i === spk.length ? 0 : Math.max(best(i + 1, used), ...d.centroids.map((_, c) => used.includes(c) ? 0 : (co[`${spk[i]}:${c}`] ?? 0) + best(i + 1, [...used, c])))
  console.log('frame accuracy', (best(0, []) / tot).toFixed(3), co)
}
if (process.env.ASR !== '0') {
  const asr = await load(find(/sense.*model\.int8\.onnx/)); const tokens = parseTokens(fs.readFileSync(find(/sense.*tokens\.txt/), 'utf8'))
  const dump: object[] = []
  const t1 = performance.now(); const i32 = (v: number) => new ort.Tensor('int32', new Int32Array([v]), [1])
  for (const c of chunks) {
    const f = senseVoiceFeatures(x.subarray(Math.round(c.start * 16000), Math.round(c.end * 16000)), cmvn)
    const r = await asr.run({ x: new ort.Tensor('float32', f.data, [1, f.frames, 560]), x_length: i32(f.frames), language: i32(11), text_norm: i32(14) })
    const o = ctcDecode(r.logits.data as Float32Array, r.logits.dims[1], r.logits.dims[2], tokens)
    dump.push({ start: +c.start.toFixed(2), end: +c.end.toFixed(2), k: c.spk, text: o.text, low: o.low })
    console.log(c.start.toFixed(1).padStart(6), c.end.toFixed(1).padStart(6), `S${c.spk}`, o.confidence.toFixed(2), o.text, o.low.map(([a, b]) => `[${o.text.slice(a, b)}]`).join(''))
  }
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify({ utts: dump, seconds: d.seconds, centroids: d.centroids.map((v) => [...v].map((x) => +x.toFixed(4))) }))
  console.log(`asr ${((performance.now() - t1) / 1000).toFixed(1)}s`)
}
