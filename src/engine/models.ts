/** 端末内モデルの取得と保管（Cache Storage）。一度取得すればオフラインで使える */
export interface ModelFile { key: 'seg' | 'emb' | 'asr' | 'tokens' | 'odet' | 'orec' | 'odict' | 'henc' | 'hwts' | 'hdec' | 'hjoin' | 'htok'; path: string; size: number }
const HAAS = 'csukuangfj/sherpa-onnx-nemo-haas-ja-v1.5-int4/resolve/main'
export const MODELS: Record<ModelFile['key'], ModelFile> = {
  seg: { key: 'seg', path: 'csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.int8.onnx', size: 1540506 },
  emb: { key: 'emb', path: 'csukuangfj/speaker-embedding-models/resolve/main/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx', size: 28281165 },
  asr: { key: 'asr', path: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx', size: 239233841 },
  tokens: { key: 'tokens', path: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt', size: 315894 },
  henc: { key: 'henc', path: `${HAAS}/encoder.int4.onnx`, size: 41939117 },
  hwts: { key: 'hwts', path: `${HAAS}/encoder.int4.weights`, size: 346660864 },
  hdec: { key: 'hdec', path: `${HAAS}/decoder.int8.onnx`, size: 4000983 },
  hjoin: { key: 'hjoin', path: `${HAAS}/joiner.int8.onnx`, size: 3057993 },
  htok: { key: 'htok', path: `${HAAS}/tokens.txt`, size: 28704 },
  odet: { key: 'odet', path: 'PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx', size: 4826518 },
  orec: { key: 'orec', path: 'PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.onnx', size: 16534782 },
  odict: { key: 'odict', path: 'PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.yml', size: 148345 },
}
export const SPEAKER_SET = [MODELS.seg, MODELS.emb]
export const FULL_SET = [MODELS.seg, MODELS.emb, MODELS.asr, MODELS.tokens]
/** 高精度の聞き直し用。約400MBでメモリも1GB近く使うため、パソコンだけで使う */
export const PRECISE_SET = [MODELS.henc, MODELS.hwts, MODELS.hdec, MODELS.hjoin, MODELS.htok]
/** 文字の読み取り用 */
export const OCR_SET = [MODELS.odet, MODELS.orec, MODELS.odict]
const CACHE = 'zemilog-models-v1'
const keyOf = (m: ModelFile) => `https://models.zemilog.local/${m.path}`

export async function modelReady(set: ModelFile[]): Promise<boolean> {
  if (!('caches' in self)) return false
  const c = await caches.open(CACHE)
  for (const m of set) if (!(await c.match(keyOf(m)))) return false
  return true
}
export async function downloadModels(set: ModelFile[], base: string, onProgress: (done: number, total: number) => void, signal?: AbortSignal) {
  const c = await caches.open(CACHE)
  const total = set.reduce((s, m) => s + m.size, 0)
  let done = 0
  for (const m of set) {
    if (await c.match(keyOf(m))) { done += m.size; onProgress(done, total); continue }
    const res = await fetchRetry(`${base.replace(/\/$/, '')}/${m.path}`, signal)
    if (!res.ok || !res.body) throw new Error(`モデルを取得できませんでした（${res.status}）`)
    let got = 0
    const count = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(x, ctl) { got += x.byteLength; onProgress(done + got, total); ctl.enqueue(x) },
    })
    try { await c.put(keyOf(m), new Response(res.body.pipeThrough(count), { headers: { 'content-type': 'application/octet-stream' } })) } catch (e) { await c.delete(keyOf(m)).catch(() => {}); signal?.throwIfAborted(); throw (e as Error)?.name === 'QuotaExceededError' ? new Error(`ブラウザーの空き容量が足りません。約${Math.ceil(total / 1048576)}MB必要です`) : e }
    if (got !== m.size) { await c.delete(keyOf(m)); throw new Error('モデルのダウンロードが途中で切れました。もう一度お試しください。') }
    done += got
  }
}
/** 配布元が混み合っているとき（429・5xx）は、間隔をあけて数回だけやり直す */
async function fetchRetry(url: string, signal?: AbortSignal) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { signal })
    if (r.ok || i >= 3 || !(r.status === 429 || r.status >= 500)) return r
    const after = Number(r.headers.get('retry-after'))
    await new Promise((ok) => setTimeout(ok, Math.min(30000, after > 0 ? after * 1000 : 4000 * 2 ** i)))
    signal?.throwIfAborted()
  }
}
export async function readModel(m: ModelFile): Promise<ArrayBuffer> {
  const r = await (await caches.open(CACHE)).match(keyOf(m))
  if (!r) throw new Error('端末内モデルがまだダウンロードされていません')
  return r.arrayBuffer()
}
export const deleteModels = () => caches.delete(CACHE)
