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

/** 録音の1区間。まとめ終えていない区間は、録音中に保存した断片から組み立てる */
export async function partBlob(p: Part, d: ZemiDB = db): Promise<Blob | null> {
  if (p.blob) return p.blob // 以前の版で保存したもの
  const type = p.mime.split(';')[0] || 'audio/mp4'
  if (p.state === 'closed') return getBin(p.id, type, d)
  const c = await chunksOf(p.id, d)
  return c.length ? new Blob(c.map((x) => x.data), { type }) : null
}
export const chunksOf = async (partId: Id, d: ZemiDB = db) => (await d.chunks.where('[partId+seq]').between([partId, 0], [partId, Infinity]).toArray()).sort((a, b) => a.seq - b.seq)
export const fileBlob = async (f: FileRec, d: ZemiDB = db): Promise<Blob> => f.blob ?? (await getBin(f.id, f.mime, d)) ?? new Blob([], { type: f.mime })
