/** 端末内データの書き出し・読み込み（zip）。音声や添付ファイルは圧縮せずそのまま入れる */
import { Zip, ZipPassThrough, ZipDeflate, unzip, strToU8, strFromU8 } from 'fflate'
import { fileBlob, partBlob, putBin } from './bin'
import { db, type FileRec, type Part } from './schema'
import { DEVICE_KEYS, SECRET_KEYS } from './settings'
const SKIP = [...SECRET_KEYS, ...DEVICE_KEYS]

const TABLES = ['pages', 'recordings', 'utterances', 'marks', 'refs', 'nodes', 'concepts', 'edges', 'mentions', 'rules', 'terms', 'members', 'docs', 'settings'] as const
const FORMAT = 'zemilog-backup'

export async function exportBackup(o: { audio: boolean; files: boolean; voices: boolean }, onProgress?: (p: number) => void): Promise<Blob> {
  const out: Uint8Array<ArrayBuffer>[] = []
  let fail: Error | null = null
  let finish!: () => void
  const done = new Promise<void>((r) => { finish = r })
  const zip = new Zip((e, d, final) => { if (e) { fail = e; finish() } else { out.push(d as Uint8Array<ArrayBuffer>); if (final) finish() } })
  const text = (name: string, v: unknown) => { const f = new ZipDeflate(name, { level: 6 }); zip.add(f); f.push(strToU8(JSON.stringify(v)), true) }
  const raw = async (name: string, b: Blob) => { const f = new ZipPassThrough(name); zip.add(f); f.push(new Uint8Array(await b.arrayBuffer()), true) }
  text('meta.json', { format: FORMAT, version: 1, createdAt: Date.now(), audio: o.audio, files: o.files })
  for (const t of TABLES) {
    let rows: unknown[] = await db.table(t).toArray()
    if (t === 'settings') rows = (rows as { key: string }[]).filter((r) => !SKIP.includes(r.key))
    if (t === 'recordings') rows = (rows as { status: string }[]).filter((r) => r.status === 'saved')
    if (t === 'members' && !o.voices) rows = (rows as object[]).map((m) => ({ ...m, voice: undefined, voiceSec: 0 }))
    if (t === 'recordings' && !o.voices) rows = (rows as { speakers: object[] }[]).map((r) => ({ ...r, speakers: r.speakers.map((s) => ({ ...s, centroid: undefined })) }))
    text(`${t}.json`, rows)
  }
  const pk = o.audio ? await db.parts.toCollection().primaryKeys() : [], fk = o.files ? await db.files.toCollection().primaryKeys() : []
  const parts: Omit<Part, 'blob'>[] = [], files: Omit<FileRec, 'blob'>[] = []
  let n = 0
  for (const id of pk) { const p = (await db.parts.get(id))!, { blob: _, ...m } = p, blob = await partBlob(p); if (blob) { parts.push({ ...m, state: 'closed', size: blob.size }); await raw(`audio/${id}`, blob) } onProgress?.(++n / (pk.length + fk.length)) }
  for (const id of fk) { const f = (await db.files.get(id))!, { blob: _, ...m } = f; files.push(m); await raw(`files/${id}`, await fileBlob(f)); onProgress?.(++n / (pk.length + fk.length)) }
  text('parts.json', parts); text('files.json', files)
  zip.end()
  await done
  if (fail) throw fail
  return new Blob(out, { type: 'application/zip' })
}
/** 同じ id は上書き、それ以外は今のデータに足す */
export async function importBackup(blob: Blob): Promise<{ recordings: number; pages: number; refs: number }> {
  const z = await new Promise<Record<string, Uint8Array>>((ok, ng) => blob.arrayBuffer().then((b) => unzip(new Uint8Array(b), (e, d) => (e ? ng(new Error('zip を読み取れませんでした')) : ok(d)))))
  const json = (n: string) => (z[n] ? JSON.parse(strFromU8(z[n])) : [])
  if (!z['meta.json'] || json('meta.json').format !== FORMAT) throw new Error('ゼミログのバックアップではありません')
  const has = (k: string) => (x: { id: string }) => !!z[`${k}/${x.id}`]
  const parts = (json('parts.json') as Part[]).filter(has('audio')), files = (json('files.json') as FileRec[]).filter(has('files'))
  for (const [k, list] of [['audio', parts], ['files', files]] as const) for (const x of list) await putBin(x.id, new Blob([z[`${k}/${x.id}`] as Uint8Array<ArrayBuffer>]))
  await db.transaction('rw', db.tables, async () => {
    for (const t of TABLES) {
      const rows = json(`${t}.json`)
      if (t === 'settings') await db.settings.bulkPut(rows.filter((r: { key: string }) => !SKIP.includes(r.key)))
      else await db.table(t).bulkPut(rows)
    }
    await db.parts.bulkPut(parts); await db.files.bulkPut(files)
  })
  // 途中だった文字起こしは、端末をまたぐと続きから再開できない
  await db.recordings.where('asr').anyOf('running', 'queued').modify({ asr: 'none' })
  return { recordings: json('recordings.json').length, pages: json('pages.json').length, refs: json('refs.json').length }
}
