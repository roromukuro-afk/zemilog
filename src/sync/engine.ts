/**
 * ワークスペース1つ分の同期。
 * 1. 保存先が変わっていれば受け取り、手元のまだ送っていない変更と1行ずつ重ね合わせる
 * 2. 手元の変更を送る。その間にほかの端末が先に送っていれば（409）、1 からやり直す
 * 3. 音声とファイルを預ける。受け取りは、使うときか、設定に応じてまとめて行う
 */
import { delBin, putBin, setFetcher } from '../db/bin'
import { newer } from '../db/backup'
import type { Id, ZemiDB } from '../db/schema'
import { SYNCED, type SyncTx } from '../db/outbox'
import { getSettings } from '../db/settings'
import { MAIN, shared } from '../db/spaces'
import { mtOf, TOMBED } from '../db/stamp'
import type { TrashItem } from '../db/trash'
import { deviceName } from '../lib/device'
import { api, claim, SyncError, type Api } from './api'
import { codeKeys, derive, nameOf, newCode, newKey, readCode, seal, sealJson, unseal, unsealJson, type Keys } from './crypt'

export interface Config { id: 'config'; key: string; /** この端末の音声も預けるか */ audio: boolean; /** 音声とファイルを、使う前に受け取っておくか */ ahead: boolean; since: number }
export interface State { id: 'state'; cursor: number; head: string; at: number; error?: string; /** 保存先のデータがなくなった */ gone?: boolean }
interface Sweep { id: 'sweep'; bins: { id: Id; at: number }[] }
export type SyncRow = Config | State | Sweep
type Row = Record<string, unknown> & { id: Id }
interface Item { t: string; id: Id; row: Row | null; at: number }
interface Ctx { d: ZemiDB; c: Config; k: Keys; api: Api }

export const configOf = async (d: ZemiDB) => (await d.sync.get('config')) as Config | undefined
export const stateOf = async (d: ZemiDB) => ((await d.sync.get('state')) as State | undefined) ?? { id: 'state', cursor: 0, head: '', at: 0 }
const note = async (d: ZemiDB, p: Partial<State>) => { await d.sync.put({ ...(await stateOf(d)), ...p }) }
const memo = new Map<string, Promise<Keys>>()
const keysOf = (key: string) => memo.get(key) ?? (memo.set(key, derive(key)), memo.get(key)!)
async function open(d: ZemiDB): Promise<Ctx | null> { const c = await configOf(d); if (!c) return null; const k = await keysOf(c.key); return { d, c, k, api: api((await getSettings()).syncBase, k) } }
const lock = <T>(name: string, f: () => Promise<T>): Promise<T> => (navigator.locks ? (navigator.locks.request(`zemi-sync:${name}`, f) as Promise<T>) : f())
const split = (key: string) => { const i = key.indexOf(':'); return [key.slice(0, i), key.slice(i + 1)] as const }

/** 中身が同じかを見分ける印（時刻の印だけの違いは無視する） */
function hashOf(v: unknown) { const s = JSON.stringify(v, (k, x) => (k === 'mt' ? undefined : x)); let a = 0xdeadbeef, b = 0x41c6ce57; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677) } return `${s.length.toString(36)}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}` }
const bare = (r: Row) => { const { blob: _, ...x } = r; return x as Row }
/** 送る形。端末ごとの途中経過と、音声の中身は含めない */
function clean(t: string, r: Row): Row {
  if (t === 'recordings') { const { asrProgress: _p, asrStage: _s, ...x } = r; return (x.asr === 'running' || x.asr === 'queued' ? { ...x, asr: 'none' } : x) as Row }
  if (t === 'trash') { const { segments: _, ...rows } = (r as unknown as TrashItem).rows; return { ...r, rows: { ...rows, ...(rows.parts ? { parts: rows.parts.map((x) => bare(x as Row)) } : {}), ...(rows.files ? { files: rows.files.map((x) => bare(x as Row)) } : {}) } } }
  return bare(r)
}
const ownBins = (t: TrashItem) => [...(t.rows.parts ?? []), ...(t.rows.files ?? [])].map((x) => x.id)

// ───── 受け取る
async function pull(x: Ctx, head: string) {
  for (;;) {
    const st = await stateOf(x.d), r = await x.api.pull(st.cursor)
    const items = await Promise.all(r.items.map(([name, data]) => unsealJson<Item>(x.k.enc, data, name)))
    await apply(x.d, items.filter((i) => (SYNCED as readonly string[]).includes(i.t)), { ...st, cursor: r.upto, ...(r.upto >= r.rev ? { head } : {}) })
    if (r.upto >= r.rev) return
  }
}
export async function apply(d: ZemiDB, items: Item[], st: State) {
  const tables = [...new Set(items.map((i) => i.t))]
  await d.transaction('rw', [...tables.map((t) => d.table(t)), d.outbox, d.known, d.sync, d.tombs, d.segments], async (tx) => {
    ;(tx as SyncTx).still = true
    const keys = items.map((i) => `${i.t}:${i.id}`), wait = new Map((await d.outbox.bulkGet(keys)).filter((o) => !!o).map((o) => [o.key, o])), sent: string[] = [], loose: Id[] = []
    for (const t of tables) {
      const list = items.filter((i) => i.t === t), mine = new Map(((await d.table(t).bulkGet(list.map((i) => i.id))) as (Row | undefined)[]).filter((r): r is Row => !!r).map((r) => [r.id, r])), put: Row[] = [], del: Id[] = []
      for (const i of list) {
        const key = `${t}:${i.id}`, o = wait.get(key), m = mine.get(i.id)
        if (i.row) {
          let row: Row = i.row
          if (o && m) { const n = newer(t, m, row); if (!n) continue; if (n === row) sent.push(key); row = n as Row } // 両方で直したときは新しいほう
          else if (o && mtOf(row) <= o.at) continue // こちらで消したあとに直されていなければ、消したまま
          else if (o) sent.push(key)
          if (m?.blob) row = { ...row, blob: m.blob }
          if (t === 'recordings' && (m?.asr === 'running' || m?.asr === 'queued')) row = { ...row, asr: m.asr, asrProgress: m.asrProgress, asrStage: m.asrStage }
          put.push(row)
        } else {
          if (o && m && mtOf(m) > i.at) continue // 消されたあとに、こちらで直した
          if (o) sent.push(key)
          if (m) { del.push(i.id); if (t === 'trash') loose.push(...ownBins(m as unknown as TrashItem)); if (t === 'parts' || t === 'files') loose.push(i.id) }
        }
      }
      if (put.length) await d.table(t).bulkPut(put)
      if (del.length) { await d.table(t).bulkDelete(del); if (t === 'recordings') await d.segments.where('recordingId').anyOf(del).delete() }
      if (TOMBED.has(t)) { const dead = list.filter((i) => !i.row); if (dead.length) await d.tombs.bulkPut(dead.map((i) => ({ id: `${t}:${i.id}`, at: i.at }))); await d.tombs.bulkDelete(list.filter((i) => i.row).map((i) => `${t}:${i.id}`)) }
    }
    await d.known.bulkPut(items.map((i) => ({ key: `${i.t}:${i.id}`, h: i.row ? hashOf(i.row) : 'x' })))
    if (sent.length) await d.outbox.bulkDelete(sent)
    if (loose.length) { const s = ((await d.sync.get('sweep')) as Sweep | undefined)?.bins ?? []; await d.sync.put({ id: 'sweep', bins: [...s, ...loose.map((id) => ({ id, at: Date.now() }))] }) }
    await d.sync.put(st)
  })
  // ワークスペースの名前と色は、端末のあいだでそろえる
  const s = items.find((i) => i.t === 'common' && i.id === 'space')?.row
  if (s) { const id = d.name === 'zemilog' ? MAIN : d.name.slice(8); if (!(await shared.spaces.update(id, { name: s.name as string, color: s.color as number }))) await shared.spaces.put({ id, name: s.name as string, color: (s.color as number) ?? 0, createdAt: id === MAIN ? 0 : Date.now() }) }
}

// ───── 送る
/** 送り終えたら true、ほかの端末が先に送っていたら false */
async function push(x: Ctx): Promise<boolean> {
  const { d } = x
  for (const { key } of await d.outbox.where('key').startsWith('bin:').toArray()) { const id = key.slice(4); await x.api.drop(await nameOf(x.k, key)); await d.cloud.delete(id); await d.outbox.delete(key) }
  const all = (await d.outbox.toArray()).filter((o) => !o.key.startsWith('bin:')), live = new Set((await d.recordings.where('status').equals('recording').primaryKeys()) as Id[])
  for (let at = 0; at < all.length; at += 300) {
    const part = all.slice(at, at + 300), rows = new Map<string, Row>(), known = new Map((await d.known.bulkGet(part.map((o) => o.key))).filter((k) => !!k).map((k) => [k.key, k.h])), done: { key: string; n: number; h?: string }[] = []
    for (const t of new Set(part.map((o) => split(o.key)[0]))) for (const r of (await d.table(t).bulkGet(part.filter((o) => split(o.key)[0] === t).map((o) => split(o.key)[1]))) as (Row | undefined)[]) if (r) rows.set(`${t}:${r.id}`, r)
    let box: { id: string; data: string }[] = [], size = 0, marks: typeof done = []
    const send = async () => {
      if (!box.length) return true
      let r: { rev: number; v: string }
      try { r = await x.api.push((await stateOf(d)).cursor, box) } catch (e) { if (e instanceof SyncError && e.status === 409) return false; throw e }
      await settle(d, marks); await note(d, { cursor: r.rev, head: r.v }); box = []; marks = []; size = 0
      return true
    }
    for (const o of part) {
      const [t, id] = split(o.key), row = rows.get(o.key), h = known.get(o.key)
      if (!row) { if (h === undefined || h === 'x') { done.push({ key: o.key, n: o.n }); continue } }
      else {
        // 録音中のものは、終わって保存してから。文字起こし中は、終わってから
        if (live.has((t === 'recordings' ? id : row.recordingId) as Id) || (t === 'parts' && row.state !== 'closed')) continue
        if (t === 'recordings' && (row.asr === 'running' || row.asr === 'queued') && h !== undefined) continue
      }
      const out = row ? clean(t, row) : null, now = out ? hashOf(out) : 'x'
      if (now === h) { done.push({ key: o.key, n: o.n }); continue }
      const name = await nameOf(x.k, o.key), data = await sealJson(x.k.enc, { t, id, row: out, at: o.at } satisfies Item, name)
      if (data.length > 9e6) throw new SyncError(413, '大きすぎて送れない項目があります')
      if (size + data.length > 3e6 && !(await send())) return false
      box.push({ id: name, data }); marks.push({ key: o.key, n: o.n, h: now }); size += data.length
    }
    if (!(await send())) return false
    await settle(d, done)
  }
  return true
}
/** 送っているあいだにまた変わった行は、控えを残す */
async function settle(d: ZemiDB, list: { key: string; n: number; h?: string }[]) {
  if (!list.length) return
  await d.transaction('rw', d.outbox, d.known, async () => {
    const now = await d.outbox.bulkGet(list.map((m) => m.key))
    await d.outbox.bulkDelete(list.filter((m, i) => now[i]?.n === m.n).map((m) => m.key)); await d.known.bulkPut(list.filter((m) => m.h).map((m) => ({ key: m.key, h: m.h! })))
  })
}

// ───── 音声とファイル
async function upload(x: Ctx): Promise<boolean> {
  const { d } = x, have = new Set((await d.cloud.toCollection().primaryKeys()) as Id[]), saved = new Set((await d.recordings.where('status').equals('saved').primaryKeys()) as Id[])
  const list = [...(await d.files.toArray()).map((f) => f.id), ...(x.c.audio ? (await d.parts.toArray()).filter((p) => p.state === 'closed' && saved.has(p.recordingId)).map((p) => p.id) : [])].filter((id) => !have.has(id))
  let any = false
  for (const id of list) {
    const seqs = (await d.bin.where('id').equals(id).primaryKeys()) as unknown as [string, number][], name = await nameOf(x.k, `bin:${id}`); let size = 0
    if (!seqs.length) continue
    for (const k of seqs) { const b = await d.bin.get(k); if (!b) break; size += b.data.byteLength; await x.api.put(name, k[1], await seal(x.k.enc, new Uint8Array(b.data), `${name}/${k[1]}`)) }
    if (!(await d.parts.get(id)) && !(await d.files.get(id))) { await x.api.drop(name); continue } // 送っているあいだに消された
    await d.cloud.put({ id, n: seqs.length, size }); any = true
  }
  return any
}
const coming = new Map<string, Promise<void>>()
/** 手元にない音声・ファイルを受け取る。保存先にもなければ何もしない */
export function receive(d: ZemiDB, id: Id): Promise<void> {
  const key = `${d.name}/${id}`, now = coming.get(key)
  if (now) return now
  const p = (async () => {
    const c = await d.cloud.get(id), x = c && (await open(d))
    if (!x) return
    const name = await nameOf(x.k, `bin:${id}`)
    for (let seq = 0; seq < c.n; seq++) { if (await d.bin.where('[id+seq]').equals([id, seq]).count()) continue; const b = await unseal(x.k.enc, await x.api.get(name, seq), `${name}/${seq}`); await d.bin.put({ id, seq, data: b.buffer }) }
  })().finally(() => coming.delete(key))
  coming.set(key, p)
  return p
}
setFetcher(receive)
/** まだ受け取っていない音声とファイル */
export async function missing(d: ZemiDB): Promise<{ id: Id; size: number }[]> {
  const use = new Set([...((await d.parts.toCollection().primaryKeys()) as Id[]), ...((await d.files.toCollection().primaryKeys()) as Id[])]), n = new Map<Id, number>()
  for (const [id] of (await d.bin.toCollection().primaryKeys()) as unknown as [string, number][]) n.set(id, (n.get(id) ?? 0) + 1)
  return (await d.cloud.toArray()).filter((c) => use.has(c.id) && (n.get(c.id) ?? 0) < c.n)
}
export async function receiveAll(d: ZemiDB, say?: (done: number, all: number) => void, signal?: AbortSignal) { const list = await missing(d); for (const [i, m] of list.entries()) { signal?.throwIfAborted(); say?.(i, list.length); await receive(d, m.id) } }
/** ほかの端末で完全に消された音声を、1日おいてから片づける（戻す操作と行き違っても失わないように） */
async function sweep(d: ZemiDB) {
  const s = ((await d.sync.get('sweep')) as Sweep | undefined)?.bins ?? [], due = s.filter((b) => b.at < Date.now() - 86400_000)
  if (!due.length) return
  const kept = new Set((await d.trash.toArray()).flatMap((t) => ownBins(t)))
  for (const b of due) if (!kept.has(b.id) && !(await d.parts.get(b.id)) && !(await d.files.get(b.id))) await delBin([b.id], d)
  await d.sync.put({ id: 'sweep', bins: s.filter((b) => !due.includes(b)) })
}

// ───── まとめ
export async function syncOnce(d: ZemiDB, o: { blobs?: boolean } = {}): Promise<void> {
  await lock(d.name, async () => {
    const x = await open(d)
    if (!x) return
    try {
      for (let i = 0; i < 40; i++) {
        const { v } = await x.api.head()
        if (v !== (await stateOf(d)).head) await pull(x, v)
        if (!(await push(x))) continue
        if (o.blobs !== false && (await upload(x))) continue
        break
      }
      await sweep(d); await note(d, { at: Date.now(), error: undefined })
    } catch (e) {
      // ほかの端末で保存先ごと消されたときは、同期だけをやめる。手元の中身は残す
      if (e instanceof SyncError && e.status === 401) { await forget(d); await d.sync.put({ id: 'state', cursor: 0, head: '', at: 0, gone: true }); return }
      await note(d, { error: e instanceof Error ? e.message : String(e) }); throw e
    }
  })
}
const forget = async (d: ZemiDB) => { await d.sync.clear(); await d.known.clear(); await d.cloud.clear(); await d.common.clear(); await d.outbox.clear() }
export const mineOf = async (key: 'syncOwner' | 'syncDevice') => { const r = await shared.settings.get(key); if (r) return r.value as string; const value = newKey(); await shared.settings.put({ key, value }); return value }

const myself = async () => ({ id: `dev:${(await mineOf('syncDevice')).slice(0, 12)}`, name: deviceName(), at: Date.now() })
async function begin(d: ZemiDB, c: Omit<Config, 'id' | 'since'>, info: { name: string; color: number } | null) {
  // 以前の版で行の中に保存した音声は、先に取り出しておく
  for (const t of ['parts', 'files'] as const) for (const r of (await d.table(t).toArray()) as Row[]) if (r.blob) { await putBin(r.id, r.blob as Blob, d); await d.table(t).where('id').equals(r.id).modify((v: Row) => { delete v.blob }) }
  await forget(d)
  if (info) await d.common.put({ id: 'space', name: info.name, color: info.color })
  for (const t of SYNCED) { const keys = (await d.table(t).toCollection().primaryKeys()) as string[], at = Date.now(); for (let i = 0; i < keys.length; i += 5000) await d.outbox.bulkPut(keys.slice(i, i + 5000).map((k) => ({ key: `${t}:${k}`, at, n: Math.random() }))) }
  await d.sync.bulkPut([{ id: 'config', since: Date.now(), ...c }, { id: 'state', cursor: 0, head: '', at: 0 }])
}
/** このワークスペースの置き場所を新しく作り、同期を始める */
export async function enable(d: ZemiDB, o: { audio: boolean; ahead: boolean; name: string; color: number }): Promise<{ key: string; cloud: string }> {
  const key = newKey(), k = await keysOf(key)
  await api((await getSettings()).syncBase, k).create(await mineOf('syncOwner'))
  await begin(d, { key, audio: o.audio, ahead: o.ahead }, o)
  return { key, cloud: k.space }
}
/** すでにある置き場所につなぐ。手元に中身があれば重ね合わせる */
export async function join(d: ZemiDB, v: { key: string; audio: boolean }, ahead: boolean) { await api((await getSettings()).syncBase, await keysOf(v.key)).head(); await begin(d, { key: v.key, audio: v.audio, ahead }, null) }
export async function stop(d: ZemiDB, erase: boolean) { await lock(d.name, async () => { const x = await open(d); if (x && erase) await x.api.erase().catch((e) => { if (!(e instanceof SyncError && e.status === 401)) throw e }); await forget(d) }) }
/** ワークスペースの一覧の同期。つながっている端末も、ここに並べる */
export async function beginList(d: ZemiDB, key: string, audio: boolean) { await forget(d); await d.common.put(await myself()); await d.sync.bulkPut([{ id: 'config', key, audio, ahead: false, since: Date.now() }, { id: 'state', cursor: 0, head: '', at: 0 }]) }
export async function leaveList(d: ZemiDB) { await d.common.delete((await myself()).id); await syncOnce(d).catch(() => {}); await lock(d.name, () => forget(d)) }
export async function setSync(d: ZemiDB, p: Partial<Pick<Config, 'audio' | 'ahead'>>) { const c = await configOf(d); if (c) await d.sync.put({ ...c, ...p }) }

/** 別の端末に渡すコードを作る。10分間、一度だけ使える */
export async function invite(d: ZemiDB, owner: string, first: string): Promise<string> {
  const code = newCode(), k = await codeKeys(code), x = (await open(d))!
  await x.api.offer(k.id, await sealJson(k.enc, { owner, first }, k.id))
  return code
}
export async function accept(code: string): Promise<{ owner: string; first: string }> {
  if (!readCode(code)) throw new Error('コードは12文字です。もう一度確かめてください')
  const k = await codeKeys(code), data = await claim((await getSettings()).syncBase, k.id).catch((e) => { throw e instanceof SyncError && e.status === 404 ? new Error('このコードは使えません。10分を過ぎたか、すでに使われています。もう一度コードを出してください') : e })
  return unsealJson(k.enc, data, k.id)
}
