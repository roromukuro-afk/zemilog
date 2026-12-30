/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm'
import { diarize, toChunks, type Turn } from './diarize'
import { senseVoiceFeatures, speakerFeatures } from './fbank'
import { ctcDecode, parseTokens } from './ctc'
import { MODELS, modelReady, readModel } from './models'
import cmvn from './cmvn.json'

export type Req =
  | { id: number; op: 'init'; wasm: string; threads: number }
  | { id: number; op: 'transcribe'; pcm: Float32Array; maxSpeakers?: number }
  | { id: number; op: 'embed'; clips: Float32Array[] }
  | { id: number; op: 'free' }
export interface LocalUtt { start: number; end: number; k: number; text: string; low: [number, number][] }
export interface LocalResult { utts: LocalUtt[]; centroids: Float32Array[]; seconds: number[] }

let seg: ort.InferenceSession | null = null, emb: ort.InferenceSession | null = null, asr: ort.InferenceSession | null = null
let tokens: string[] = []
const make = async (m: (typeof MODELS)[keyof typeof MODELS]) =>
  ort.InferenceSession.create(new Uint8Array(await readModel(m)), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })

async function segment(x: Float32Array) {
  seg ??= await make(MODELS.seg)
  const r = await seg.run({ x: new ort.Tensor('float32', x, [1, 1, x.length]) })
  const out = (r.y.data as Float32Array).slice()
  r.y.dispose()
  return out
}
async function embed(x: Float32Array) {
  emb ??= await make(MODELS.emb)
  // 1話者あたり10秒あれば声紋は安定する。長い音声は計算量を抑える
  const f = speakerFeatures(x.length > 160000 ? x.subarray(0, 160000) : x)
  if (f.frames < 10) return new Float32Array(192)
  const r = await emb.run({ x: new ort.Tensor('float32', f.data, [1, f.frames, f.dim]) })
  const out = (r.embedding.data as Float32Array).slice()
  r.embedding.dispose()
  return out
}
const i32 = (v: number) => new ort.Tensor('int32', new Int32Array([v]), [1])
async function recognize(x: Float32Array) {
  if (!asr) {
    asr = await make(MODELS.asr)
    tokens = parseTokens(new TextDecoder().decode(await readModel(MODELS.tokens)))
  }
  const f = senseVoiceFeatures(x, cmvn)
  if (f.frames < 4) return { text: '', low: [] as [number, number][], confidence: 0 }
  const r = await asr.run({ x: new ort.Tensor('float32', f.data, [1, f.frames, f.dim]), x_length: i32(f.frames), language: i32(11), text_norm: i32(14) })
  const out = ctcDecode(r.logits.data as Float32Array, r.logits.dims[1], r.logits.dims[2], tokens)
  r.logits.dispose()
  return out
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const q = e.data
  const send = (m: object, tr: Transferable[] = []) => self.postMessage({ id: q.id, ...m }, tr)
  try {
    if (q.op === 'init') {
      ort.env.wasm.wasmPaths = q.wasm
      ort.env.wasm.numThreads = q.threads
      // いちばん小さいモデルを先に開き、起動できない端末をここで見分ける
      if (await modelReady([MODELS.seg])) seg ??= await make(MODELS.seg)
      send({ ok: true })
    } else if (q.op === 'transcribe') {
      const x = q.pcm
      const d = await diarize(x, { segment, embed }, { maxSpeakers: q.maxSpeakers, onProgress: (p) => send({ progress: p * 0.45, stage: '話者を分けています' }) })
      const chunks = toChunks(d.turns as Turn[], x)
      const utts: LocalUtt[] = []
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i]
        const r = await recognize(x.subarray(Math.round(c.start * 16000), Math.round(c.end * 16000)))
        if (r.text.replace(/[\s、。？！.,?!]/g, '')) utts.push({ start: c.start, end: c.end, k: c.spk, text: r.text, low: r.low })
        send({ progress: 0.45 + ((i + 1) / chunks.length) * 0.55, stage: '文字に起こしています' })
      }
      const result: LocalResult = { utts, centroids: d.centroids, seconds: d.seconds }
      send({ result })
    } else if (q.op === 'embed') {
      const out: Float32Array[] = []
      for (const c of q.clips) out.push(await embed(c))
      send({ result: out })
    } else if (q.op === 'free') {
      await Promise.all([seg?.release(), emb?.release(), asr?.release()])
      seg = emb = asr = null
      send({ ok: true })
    }
  } catch (err) {
    send({ error: err instanceof Error ? err.message : String(err) })
  }
}
