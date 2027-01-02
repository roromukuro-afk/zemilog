/**
 * 音声・PDF・写真などの中身の保管。
 * iPhone の Safari では IndexedDB に Blob を直接入れると失敗・破損することがあるため、
 * 小さく分けた ArrayBuffer として保存し、使うときに Blob へ組み立てる。
 */
import { db, type FileRec, type Id, type Part, type ZemiDB } from './schema'

const PIECE = 4 * 1024 * 1024

export async function putBin(id: Id, blob: Blob, d: ZemiDB = db) {
  await delBin([id], d)
  try {
    for (let at = 0, seq = 0; at < blob.size || !seq; at += PIECE, seq++) await d.bin.put({ id, seq, data: await blob.slice(at, at + PIECE).arrayBuffer() })
  } catch (e) { await delBin([id], d).catch(() => {}); throw e }
}
export async function getBin(id: Id, type: string, d: ZemiDB = db): Promise<Blob | null> {
  const rows = await d.bin.where('id').equals(id).toArray()
  return rows.length ? new Blob(rows.sort((a, b) => a.seq - b.seq).map((r) => r.data), { type }) : null
}
export const delBin = (ids: Id[], d: ZemiDB = db) => d.bin.where('id').anyOf(ids).delete()

/** 別の端末で預けた音声・ファイルを受け取る役（sync/engine.ts） */
let fetcher: ((d: ZemiDB, id: Id) => Promise<void>) | null = null
export const setFetcher = (f: typeof fetcher) => { fetcher = f }
/** 手元になければ、保存先から受け取って手元に置く。画面の読み出し（liveQuery）の外で書き込む */
export async function ensureBin(id: Id, d: ZemiDB = db) {
  const c = await d.cloud.get(id)
  if (!c || !fetcher || (await d.bin.where('id').equals(id).count()) >= c.n) return
  await new Promise<void>((ok, ng) => { setTimeout(() => { fetcher!(d, id).then(ok, ng) }) })
}
/** 完全に消すとき。保存先に預けた分も、次の同期で消す */
export async function dropBin(ids: Id[], d: ZemiDB = db) {
  await delBin(ids, d)
  const up = (await d.cloud.bulkGet(ids)).filter((c) => !!c)
  if (up.length) await d.outbox.bulkPut(up.map((c) => ({ key: `bin:${c.id}`, at: Date.now(), n: Math.random() })))
}

/** 録音の1区間。まとめ終えていない区間は、録音中に保存した断片から組み立てる */
export async function partBlob(p: Part, d: ZemiDB = db): Promise<Blob | null> {
  if (p.blob) return p.blob // 以前の版で保存したもの
  const type = p.mime.split(';')[0] || 'audio/mp4'
  if (p.state === 'closed') { await ensureBin(p.id, d); return getBin(p.id, type, d) }
  const c = await chunksOf(p.id, d)
  return c.length ? new Blob(c.map((x) => x.data), { type }) : null
}
export const chunksOf = async (partId: Id, d: ZemiDB = db) => (await d.chunks.where('[partId+seq]').between([partId, 0], [partId, Infinity]).toArray()).sort((a, b) => a.seq - b.seq)
export const fileBlob = async (f: FileRec, d: ZemiDB = db): Promise<Blob> => f.blob ?? (await ensureBin(f.id, d), await getBin(f.id, f.mime, d)) ?? new Blob([], { type: f.mime })
