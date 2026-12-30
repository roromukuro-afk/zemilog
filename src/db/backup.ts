/**
 * 端末内データの書き出し・読み込み（zip）。
 * 音声は前回から増えた分だけを入れられる。iPhone のメモリに収まるよう、大きいときは複数のファイルに分ける。
 */
import { Zip, ZipPassThrough, ZipDeflate, unzip, strToU8, strFromU8 } from 'fflate'
import { fileBlob, partBlob, putBin } from './bin'
import { db, type FileRec, type Id, type Part } from './schema'
import { DEVICE_KEYS, SECRET_KEYS } from './settings'

const LOG = 'backupLog'
const SKIP = [...SECRET_KEYS, ...DEVICE_KEYS, LOG]
const TABLES = ['pages', 'recordings', 'utterances', 'marks', 'refs', 'nodes', 'concepts', 'edges', 'mentions', 'rules', 'terms', 'members', 'docs', 'highlights', 'evolutions', 'reviews', 'settings'] as const
/** 書き換えの新旧を比べられる表。読み込むとき、手元のほうが新しければ残す */
const DATED = ['pages', 'refs', 'docs', 'evolutions', 'reviews']
const FORMAT = 'zemilog-backup'
const VOLUME = 120 * 1024 * 1024

interface Log { at: number; ids: Id[] }
export const readLog = async (): Promise<Log | null> => ((await db.settings.get(LOG))?.value as Log | undefined) ?? null
/** まだ書き出していない録音とファイル */
export async function pending() {
  const log = await readLog(), done = new Set(log?.ids)
  const live = new Set((await db.recordings.where('status').equals('saved').primaryKeys()) as Id[])
  const parts = (await db.parts.toArray()).filter((p) => !done.has(p.id) && live.has(p.recordingId)), files = (await db.files.toArray()).filter((f) => !done.has(f.id))
  return { at: log?.at ?? null, recordings: new Set(parts.map((p) => p.recordingId)).size, files: files.length, ids: [...parts, ...files].map((x) => x.id), size: [...parts, ...files].reduce((n, x) => n + x.size, 0) }
}
export async function markDone(ids: Id[], at = Date.now()) {
  await db.transaction('rw', db.settings, db.parts, db.files, async () => {
    const keep = new Set([...(await db.parts.toCollection().primaryKeys()), ...(await db.files.toCollection().primaryKeys())] as Id[]), old = (await readLog())?.ids ?? []
    await db.settings.put({ key: LOG, value: { at, ids: [...new Set([...old, ...ids])].filter((i) => keep.has(i)) } satisfies Log })
  })
}

function zipper() {
  const out: Uint8Array<ArrayBuffer>[] = []
  let fail: Error | null = null, finish!: () => void, size = 0
  const done = new Promise<void>((r) => { finish = r })
  const zip = new Zip((e, d, final) => { if (e) { fail = e; finish() } else { out.push(d as Uint8Array<ArrayBuffer>); if (final) finish() } })
  return {
    get size() { return size },
    text(name: string, v: unknown) { const f = new ZipDeflate(name, { level: 6 }); zip.add(f); f.push(strToU8(JSON.stringify(v)), true) },
    async raw(name: string, b: Blob) { const f = new ZipPassThrough(name); zip.add(f); f.push(new Uint8Array(await b.arrayBuffer()), true); size += b.size },
    async close() { zip.end(); await done; if (fail) throw fail; return new Blob(out, { type: 'application/zip' }) },
  }
}
export interface BackupOptions { audio: boolean; files: boolean; voices: boolean; only?: Id[] }
export async function exportBackup(o: BackupOptions, onProgress?: (p: number) => void): Promise<{ blobs: Blob[]; ids: Id[] }> {
  const pick = (ids: Id[]) => (o.only ? ids.filter((i) => o.only!.includes(i)) : ids), createdAt = Date.now()
  const pk = o.audio ? pick((await db.parts.toCollection().primaryKeys()) as Id[]) : [], fk = o.files ? pick((await db.files.toCollection().primaryKeys()) as Id[]) : []
  const blobs: Blob[] = [], ids: Id[] = []
  let z = zipper(), parts: Omit<Part, 'blob'>[] = [], files: Omit<FileRec, 'blob'>[] = [], n = 0
  const close = async () => { z.text('meta.json', { format: FORMAT, version: 2, createdAt, volume: blobs.length + 1 }); z.text('parts.json', parts); z.text('files.json', files); blobs.push(await z.close()); z = zipper(); parts = []; files = [] }
  for (const t of TABLES) {
    let rows: unknown[] = await db.table(t).toArray()
    if (t === 'settings') rows = (rows as { key: string }[]).filter((r) => !SKIP.includes(r.key))
    if (t === 'recordings') rows = (rows as { status: string }[]).filter((r) => r.status === 'saved')
    if (t === 'members' && !o.voices) rows = (rows as object[]).map((m) => ({ ...m, voice: undefined, voiceSec: 0 }))
    if (t === 'recordings' && !o.voices) rows = (rows as { speakers: object[] }[]).map((r) => ({ ...r, speakers: r.speakers.map((s) => ({ ...s, centroid: undefined })) }))
    z.text(`${t}.json`, rows)
  }
  const step = () => onProgress?.(++n / Math.max(1, pk.length + fk.length))
  for (const id of pk) {
    const p = await db.parts.get(id), blob = p && (await partBlob(p))
    if (p && blob) { if (z.size && z.size + blob.size > VOLUME) await close(); const { blob: _, ...m } = p; parts.push({ ...m, state: 'closed', size: blob.size }); await z.raw(`audio/${id}`, blob); ids.push(id) }
    step()
  }
  for (const id of fk) {
    const f = await db.files.get(id)
    if (f) { const blob = await fileBlob(f); if (z.size && z.size + blob.size > VOLUME) await close(); const { blob: _, ...m } = f; files.push(m); await z.raw(`files/${id}`, blob); ids.push(id) }
    step()
  }
  await close()
  return { blobs, ids }
}

/** 複数のバックアップを古い順に重ねて読み込む。同じ項目は新しいほうを残し、それ以外は今のデータに足す */
export async function importBackup(input: Blob | Blob[]): Promise<{ recordings: number; pages: number; refs: number }> {
  const open = (b: Blob) => new Promise<Record<string, Uint8Array>>((ok, ng) => b.arrayBuffer().then((x) => unzip(new Uint8Array(x), (e, d) => (e ? ng(new Error('zip を読み取れませんでした')) : ok(d))), ng))
  const read = (z: Record<string, Uint8Array>, n: string) => (z[n] ? JSON.parse(strFromU8(z[n])) : [])
  const list: { blob: Blob; at: number; vol: number }[] = []
  for (const blob of [input].flat()) {
    const z = await open(blob), m = z['meta.json'] ? read(z, 'meta.json') : null
    if (m?.format !== FORMAT) throw new Error('ゼミログのバックアップではないファイルが含まれています')
    list.push({ blob, at: m.createdAt, vol: m.volume ?? 1 })
  }
  list.sort((a, b) => a.at - b.at || a.vol - b.vol)
  const got: Id[] = []
  const seen = { recordings: new Set<Id>(), pages: new Set<Id>(), refs: new Set<Id>() }
  for (const { blob } of list) {
    const z = await open(blob), has = (k: string) => (x: { id: string }) => !!z[`${k}/${x.id}`]
    const parts = (read(z, 'parts.json') as Part[]).filter(has('audio')), files = (read(z, 'files.json') as FileRec[]).filter(has('files'))
    for (const [k, rows] of [['audio', parts], ['files', files]] as const) for (const x of rows) await putBin(x.id, new Blob([z[`${k}/${x.id}`] as Uint8Array<ArrayBuffer>]))
    await db.transaction('rw', db.tables, async () => {
      for (const t of TABLES) {
        let rows = read(z, `${t}.json`) as { id: Id; key: string; updatedAt?: number }[]
        if (t in seen) rows.forEach((r) => seen[t as keyof typeof seen].add(r.id))
        if (t === 'settings') rows = rows.filter((r) => !SKIP.includes(r.key))
        if (DATED.includes(t)) { const now = new Map(((await db.table(t).toArray()) as typeof rows).map((r) => [r.id, r.updatedAt ?? 0])); rows = rows.filter((r) => (now.get(r.id) ?? -1) <= (r.updatedAt ?? 0)) }
        await db.table(t).bulkPut(rows)
      }
      await db.parts.bulkPut(parts); await db.files.bulkPut(files); got.push(...[...parts, ...files].map((x) => x.id))
    })
  }
  // 読み込んだものは、手元のファイルに控えがある
  await markDone(got, Math.max((await readLog())?.at ?? 0, list.at(-1)!.at))
  // 途中だった文字起こしは、端末をまたぐと続きから再開できない
  await db.recordings.where('asr').anyOf('running', 'queued').modify({ asr: 'none' })
  return { recordings: seen.recordings.size, pages: seen.pages.size, refs: seen.refs.size }
}
