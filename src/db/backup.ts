/**
 * 端末内データの書き出し・読み込み（zip）。
 * 音声は前回から増えた分だけを入れられる。iPhone のメモリに収まるよう、大きいときは複数のファイルに分ける。
 */
import { Zip, ZipPassThrough, ZipDeflate, unzip, strToU8, strFromU8 } from 'fflate'
import { fileBlob, partBlob, putBin } from './bin'
import { db, type FileRec, type Id, type Part, type ZemiDB } from './schema'
import { DEVICE_KEYS, isShared, SECRET_KEYS } from './settings'
import { INFO, shared, type Space } from './spaces'
import { KEEP_TOMB, mtOf, quietly, type Tomb } from './stamp'

const LOG = 'backupLog'
const SKIP = [...SECRET_KEYS, ...DEVICE_KEYS, LOG, INFO]
const TABLES = ['pages', 'recordings', 'utterances', 'marks', 'refs', 'nodes', 'concepts', 'edges', 'mentions', 'rules', 'terms', 'members', 'docs', 'highlights', 'evolutions', 'reviews', 'settings'] as const
const FORMAT = 'zemilog-backup'
const VOLUME = 120 * 1024 * 1024

interface Log { at: number; ids: Id[] }
export const readLog = async (d: ZemiDB = db): Promise<Log | null> => ((await d.settings.get(LOG))?.value as Log | undefined) ?? null
/** まだ書き出していない録音とファイル */
export async function pending(d: ZemiDB = db) {
  const log = await readLog(d), done = new Set(log?.ids)
  if ((((await shared.settings.get('syncPeers'))?.value as number | undefined) ?? 0) > 1) for (const id of (await d.cloud.toCollection().primaryKeys()) as Id[]) done.add(id)
  const live = new Set((await d.recordings.where('status').equals('saved').primaryKeys()) as Id[])
  const held = new Set(((await d.bin.toCollection().primaryKeys()) as unknown as [Id, number][]).map(([id]) => id)), here = (x: { id: Id; blob?: Blob }) => !!x.blob || held.has(x.id)
  const parts = (await d.parts.toArray()).filter((p) => !done.has(p.id) && live.has(p.recordingId) && here(p)), files = (await d.files.toArray()).filter((f) => !done.has(f.id) && here(f))
  return { at: log?.at ?? null, recordings: new Set(parts.map((p) => p.recordingId)).size, files: files.length, ids: [...parts, ...files].map((x) => x.id), size: [...parts, ...files].reduce((n, x) => n + x.size, 0) }
}
export async function markDone(ids: Id[], at = Date.now(), d: ZemiDB = db) {
  await d.transaction('rw', d.settings, d.parts, d.files, async () => {
    const keep = new Set([...(await d.parts.toCollection().primaryKeys()), ...(await d.files.toCollection().primaryKeys())] as Id[]), old = (await readLog(d))?.ids ?? []
    await d.settings.put({ key: LOG, value: { at, ids: [...new Set([...old, ...ids])].filter((i) => keep.has(i)) } satisfies Log })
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
export async function exportBackup(o: BackupOptions, onProgress?: (p: number) => void, d: ZemiDB = db, space: Pick<Space, 'id' | 'name' | 'color'> | null = null): Promise<{ blobs: Blob[]; ids: Id[] }> {
  const pick = (ids: Id[]) => (o.only ? ids.filter((i) => o.only!.includes(i)) : ids), createdAt = Date.now()
  const pk = o.audio ? pick((await d.parts.toCollection().primaryKeys()) as Id[]) : [], fk = o.files ? pick((await d.files.toCollection().primaryKeys()) as Id[]) : []
  const blobs: Blob[] = [], ids: Id[] = []
  let z = zipper(), parts: Omit<Part, 'blob'>[] = [], files: Omit<FileRec, 'blob'>[] = [], n = 0
  const close = async () => { z.text('meta.json', { format: FORMAT, version: 2, createdAt, volume: blobs.length + 1, space }); z.text('parts.json', parts); z.text('files.json', files); blobs.push(await z.close()); z = zipper(); parts = []; files = [] }
  const common = new Map((await shared.settings.toArray()).map((r) => [r.key, r]))
  for (const t of TABLES) {
    let rows: unknown[] = await d.table(t).toArray()
    if (t === 'settings') rows = [...(rows as { key: string }[]).filter((r) => !isShared(r.key) || !common.has(r.key)), ...common.values()].filter((r) => !SKIP.includes(r.key))
    if (t === 'recordings') rows = (rows as { status: string }[]).filter((r) => r.status === 'saved')
    if (t === 'members' && !o.voices) rows = (rows as object[]).map((m) => ({ ...m, voice: undefined, voiceSec: 0 }))
    if (t === 'recordings' && !o.voices) rows = (rows as { speakers: object[] }[]).map((r) => ({ ...r, speakers: r.speakers.map((s) => ({ ...s, centroid: undefined })) }))
    z.text(`${t}.json`, rows)
  }
  z.text('tombs.json', await d.tombs.where('at').above(Date.now() - KEEP_TOMB).toArray())
  const step = () => onProgress?.(++n / Math.max(1, pk.length + fk.length))
  for (const id of pk) {
    const p = await d.parts.get(id), blob = p && (await partBlob(p, d))
    if (p && blob) { if (z.size && z.size + blob.size > VOLUME) await close(); const { blob: _, ...m } = p; parts.push({ ...m, state: 'closed', size: blob.size }); await z.raw(`audio/${id}`, blob); ids.push(id) }
    step()
  }
  for (const id of fk) {
    const f = await d.files.get(id)
    if (f) { const blob = await fileBlob(f, d); if (z.size && z.size + blob.size > VOLUME) await close(); const { blob: _, ...m } = f; files.push(m); await z.raw(`files/${id}`, blob); ids.push(id) }
    step()
  }
  await close()
  return { blobs, ids }
}

const ASR = ['asr', 'asrEngine', 'asrProgress', 'asrStage', 'asrError', 'speakers', 'summary'] as const
/** 手元と相手の行を重ねる。新しいほうを残し、片方でだけ済んだ文字起こしは失わない */
/** 同じ行が両方にあるとき、どちらを残すか。null は手元のまま */
export function newer(t: string, mine: { id: Id } | undefined, theirs: { id: Id }): { id: Id } | null {
  if (!mine) return theirs
  const a = mtOf(mine), b = mtOf(theirs), take = b > a || (!a && !b)
  if (t === 'recordings') {
    const win = (take ? theirs : mine) as unknown as Record<string, unknown>, lose = (take ? mine : theirs) as unknown as Record<string, unknown>
    if (win.asr !== 'done' && lose.asr === 'done') return { ...win, ...Object.fromEntries(ASR.map((k) => [k, lose[k]])) } as unknown as { id: Id }
  }
  return take ? theirs : null
}
/** どのワークスペースのバックアップかを、中身を読み込む前に見る。以前の版で作ったものは space がない */
export async function peekBackup(files: File[]): Promise<{ file: File; space: Pick<Space, 'id' | 'name' | 'color'> | null }[]> {
  return Promise.all(files.map(async (file) => {
    const z = await new Promise<Record<string, Uint8Array>>((ok, ng) => file.arrayBuffer().then((x) => unzip(new Uint8Array(x), { filter: (f) => f.name === 'meta.json' }, (e, r) => (e ? ng(new Error('zip を読み取れませんでした')) : ok(r))), ng)), m = z['meta.json'] ? JSON.parse(strFromU8(z['meta.json'])) : null
    if (m?.format !== FORMAT) throw new Error('ゼミログのバックアップではないファイルが含まれています')
    return { file, space: m.space ?? null }
  }))
}
/** 複数のバックアップを古い順に重ねて読み込む。同じ項目は新しいほうを残し、それ以外は今のデータに足す */
export async function importBackup(input: Blob | Blob[], d: ZemiDB = db): Promise<{ recordings: number; pages: number; refs: number }> {
  const open = (b: Blob) => new Promise<Record<string, Uint8Array>>((ok, ng) => b.arrayBuffer().then((x) => unzip(new Uint8Array(x), (e, d) => (e ? ng(new Error('zip を読み取れませんでした')) : ok(d))), ng))
  const read = (z: Record<string, Uint8Array>, n: string) => (z[n] ? JSON.parse(strFromU8(z[n])) : [])
  const list: { blob: Blob; at: number; vol: number }[] = []
  for (const blob of [input].flat()) {
    const z = await open(blob), m = z['meta.json'] ? read(z, 'meta.json') : null
    if (m?.format !== FORMAT) throw new Error('ゼミログのバックアップではないファイルが含まれています')
    list.push({ blob, at: m.createdAt, vol: m.volume ?? 1 })
  }
  list.sort((a, b) => a.at - b.at || a.vol - b.vol)
  const got: Id[] = [], common: { key: string; value: unknown }[] = []
  const seen = { recordings: new Set<Id>(), pages: new Set<Id>(), refs: new Set<Id>() }
  for (const { blob } of list) {
    const z = await open(blob), has = (k: string) => (x: { id: string }) => !!z[`${k}/${x.id}`]
    const parts = (read(z, 'parts.json') as Part[]).filter(has('audio')), files = (read(z, 'files.json') as FileRec[]).filter(has('files'))
    for (const [k, rows] of [['audio', parts], ['files', files]] as const) for (const x of rows) await putBin(x.id, new Blob([z[`${k}/${x.id}`] as Uint8Array<ArrayBuffer>]), d)
    await quietly(() => d.transaction('rw', d.tables, async () => {
      // 消した記録は両方を合わせ、それより古い行は読み込まない・手元からも外す
      const theirs = read(z, 'tombs.json') as Tomb[], dead = new Map((await d.tombs.toArray()).map((x) => [x.id, x.at]))
      for (const x of theirs) if (x.at > (dead.get(x.id) ?? 0)) { dead.set(x.id, x.at); await d.tombs.put(x) }
      for (const t of TABLES) {
        const rows = read(z, `${t}.json`) as { id: Id; key: string; asr?: string }[]
        if (t in seen) rows.forEach((r) => seen[t as keyof typeof seen].add(r.id))
        // 設定は端末ごとに違ってよいので、手元にないものだけを入れる
        if (t === 'settings') { const have = new Set((await d.settings.toCollection().primaryKeys()) as string[]), ok = (rows as unknown as { key: string; value: unknown }[]).filter((r) => !SKIP.includes(r.key) && !have.has(r.key)); common.push(...ok.filter((r) => isShared(r.key))); await d.settings.bulkPut(ok.filter((r) => !isShared(r.key))); continue }
        // 途中だった文字起こしは、端末をまたぐと続きから再開できない
        if (t === 'recordings') for (const r of rows) if (r.asr === 'running' || r.asr === 'queued') r.asr = 'none'
        const now = new Map(((await d.table(t).toArray()) as { id: Id }[]).map((r) => [r.id, r]))
        await d.table(t).bulkPut(rows.flatMap((r) => { if ((dead.get(`${t}:${r.id}`) ?? 0) > mtOf(r)) return []; const x = newer(t, now.get(r.id), r); return x ? [x] : [] }))
        const gone = theirs.filter((x) => x.id.startsWith(`${t}:`)).map((x) => ({ id: x.id.slice(t.length + 1), at: x.at })).filter((x) => { const m = now.get(x.id); return m && x.at > mtOf(m) })
        if (gone.length) await d.table(t).bulkDelete(gone.map((x) => x.id))
      }
      await d.parts.bulkPut(parts); await d.files.bulkPut(files); got.push(...[...parts, ...files].map((x) => x.id))
    }))
  }
  // 読み込んだものは、手元のファイルに控えがある
  await markDone(got, Math.max((await readLog(d))?.at ?? 0, list.at(-1)!.at), d)
  const have = new Set((await shared.settings.toCollection().primaryKeys()) as string[]); await shared.settings.bulkPut(common.filter((r) => !have.has(r.key)))
  return { recordings: seen.recordings.size, pages: seen.pages.size, refs: seen.refs.size }
}
