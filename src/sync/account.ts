/**
 * 同期を標準にするための、端末どうしで共有するワークスペースの一覧。
 * 一度つないだ端末では、一覧にあるワークスペースが自動で現れ、新しく作ったものも自動で同期に加わる。
 * 一覧そのものも1つの同期先で、鍵は持ち主の合言葉（syncOwner）から作る。中身は各ワークスペースの鍵なので、ほかと同じく暗号化して預ける。
 */
import { ZemiDB, type Common } from '../db/schema'
import { getSettings } from '../db/settings'
import { getSpace, listSpaces, MAIN, shared, SPACE_DAYS, spaceId, type Space } from '../db/spaces'
import { createSpace, dropSpace, editSpace, eraseSpace, reviveSpace, within } from '../db/workspace'
import { isDesk } from '../lib/device'
import { api, SyncError } from './api'
import { derive } from './crypt'
import { accept, beginList, configOf, enable, invite, join, leaveList, mineOf, stateOf, stop, syncOnce } from './engine'

export const index = new ZemiDB('zemi-index')
/** 一覧の1件。id は「ws:保存先での名前」。erased は、保存先からも消したもの */
export interface Entry extends Common { key?: string; audio?: boolean; gone?: number; erased?: boolean }
const rowId = (cloud: string) => `ws:${cloud}`
export const active = async () => !!(await configOf(index))
export const entries = async () => (await index.common.where('id').startsWith('ws:').toArray()) as Entry[]
export const devices = async () => (await index.common.where('id').startsWith('dev:').toArray()).sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
const skips = async () => new Set(((await shared.settings.get('syncSkip'))?.value as string[] | undefined) ?? [])
const setSkips = (s: Set<string>) => shared.settings.put({ key: 'syncSkip', value: [...s] })
const patch = (cloud: string, p: Partial<Entry>) => index.common.where('id').equals(rowId(cloud)).modify((r) => { Object.assign(r, p); for (const [k, v] of Object.entries(p)) if (v === undefined) delete (r as unknown as Record<string, unknown>)[k] })

/** この端末から始める。audio は、新しいワークスペースでも音声を預けるか */
export async function start(audio: boolean) {
  const key = await mineOf('syncOwner')
  await api((await getSettings()).syncBase, await derive(key)).create(key)
  await beginList(index, key, audio); await syncOnce(index)
}
/** コードで、先に使っている端末につなぐ。最初に開くワークスペースを返す */
export async function connect(code: string): Promise<Entry | undefined> {
  const { owner, first } = await accept(code), audio = true
  await shared.settings.put({ key: 'syncOwner', value: owner })
  await beginList(index, owner, audio); await syncOnce(index)
  const list = (await entries()).filter((r) => r.key && !r.gone && !r.erased)
  return list.find((r) => r.id === first) ?? list[0]
}
export const offer = async () => invite(index, await mineOf('syncOwner'), rowId((await getSpace(spaceId))?.cloud ?? ''))

/** 手元のワークスペースを、一覧の1件につなぐ */
export async function link(id: string, r: Entry) {
  await shared.spaces.update(id, { cloud: r.id.slice(3), off: false })
  await within(id, async (d) => { await join(d, { key: r.key!, audio: r.audio ?? true }, isDesk) })
}
let working: Promise<void> | null = null, aligned = ''
/** 一覧に、まだ手元へ反映していない変化があるか */
export const behind = async () => (await stateOf(index)).head !== aligned || (await index.outbox.count()) > 0
/** 一覧と手元をそろえる。同時に呼ばれたら1回にまとめる */
export const reconcile = (say?: (s: string) => void): Promise<void> => (working ??= (navigator.locks ? (navigator.locks.request('zemi-account', () => align(say)) as Promise<void>) : align(say)).finally(() => { working = null }))
async function align(say: (s: string) => void = () => {}) {
  if (!(await active())) return
  await syncOnce(index)
  const base = (await getSettings()).syncBase, def = (await configOf(index))!.audio
  // ごみ箱の期限が過ぎたものは、保存先からも消す
  for (const r of await entries()) if (r.gone && !r.erased && r.gone < Date.now() - SPACE_DAYS * 86400_000) await eraseCloud(r, base)
  const rows = new Map((await entries()).map((r) => [r.id.slice(3), r]))
  if (!(await shared.spaces.get(MAIN))) await shared.spaces.put((await getSpace(MAIN))!)
  for (const s0 of await shared.spaces.toArray()) {
    if (s0.erased) continue
    const row = s0.cloud ? rows.get(s0.cloud) : undefined
    // 削除と取り消しは、どの端末でもそろえる（この端末からだけ外したものは除く）
    if (row && !s0.only && !s0.off) { if (row.gone && !s0.deletedAt) await shared.spaces.update(s0.id, { deletedAt: row.gone }); else if (!row.gone && !row.erased && s0.deletedAt) await reviveSpace(s0.id) }
    const s = (await shared.spaces.get(s0.id))!
    if (s.deletedAt || s.off) continue
    const c = await within(s.id, configOf)
    if (row?.erased || (!c && (await within(s.id, stateOf)).gone)) { if (c) await within(s.id, (d) => stop(d, false)); await shared.spaces.update(s.id, { off: true }); continue } // 別の端末で、同期ごとやめた
    if (c) { if (!row) { const cloud = (await derive(c.key)).space; await shared.spaces.update(s.id, { cloud }); await index.common.put({ id: rowId(cloud), name: s.name, color: s.color, key: c.key, audio: c.audio, at: Date.now() } as Entry) } continue }
    say(`「${s.name}」を同期に加えています`)
    if (row?.key) { await link(s.id, row); continue }
    const { key, cloud } = await within(s.id, (d) => enable(d, { audio: def, ahead: isDesk, name: s.name, color: s.color }))
    await shared.spaces.update(s.id, { cloud }); await index.common.put({ id: rowId(cloud), name: s.name, color: s.color, key, audio: def, at: Date.now() } as Entry)
  }
  const mine = new Set((await shared.spaces.toArray()).map((s) => s.cloud)), skip = await skips()
  for (const r of await entries()) if (r.key && !r.gone && !r.erased && !mine.has(r.id.slice(3)) && !skip.has(r.id.slice(3))) { say(`「${r.name}」を受け取っています`); await link((await createSpace({ name: r.name, color: r.color ?? 0 })).id, r) }
  await syncOnce(index); aligned = (await stateOf(index)).head
  await shared.settings.put({ key: 'syncPeers', value: (await devices()).length })
}
async function eraseCloud(r: Entry, base: string) {
  if (r.key) await api(base, await derive(r.key)).erase().catch((e) => { if (!(e instanceof SyncError && e.status === 401)) throw e })
  await patch(r.id.slice(3), { erased: true, key: undefined })
}

// ───── ワークスペースの操作（同期していれば、一覧にも伝える）
export async function renameSpace(id: string, p: Pick<Space, 'name' | 'color'>) { await editSpace(id, p); const c = (await getSpace(id))?.cloud; if (c) await patch(c, p) }
/** everywhere なら、つないだすべての端末から消える。30日間は元に戻せる */
export async function removeSpace(id: string, everywhere: boolean) {
  if ((await listSpaces()).length < 2) throw new Error('最後の1つは削除できません')
  // 開いているものを消すと画面が開き直すので、伝える分を先に書いておく
  const s = (await getSpace(id))!; await shared.spaces.put({ ...s, only: !(everywhere && s.cloud) })
  if (everywhere && s.cloud) await patch(s.cloud, { gone: Date.now() })
  await dropSpace(id)
}
export async function bringBack(id: string) { const s = await shared.spaces.get(id); if (s?.cloud && !s.only) await patch(s.cloud, { gone: undefined }); await reviveSpace(id) }
export async function eraseNow(id: string) {
  const s = await shared.spaces.get(id)
  if (s?.cloud && !s.only) { const r = (await entries()).find((x) => x.id === rowId(s.cloud!)); if (r && !r.erased) await eraseCloud(r, (await getSettings()).syncBase) }
  await forgetSpace(s)
  await eraseSpace(id)
}
/** この端末からだけ外したものが、また自動で現れないようにする */
async function forgetSpace(s: Space | undefined) { if (s?.only && s.cloud) { const k = await skips(); k.add(s.cloud); await setSkips(k) } }
export async function expireLocal() { for (const s of await shared.spaces.toArray()) if (s.deletedAt && !s.erased && s.deletedAt < Date.now() - SPACE_DAYS * 86400_000) { await forgetSpace(s); await eraseSpace(s.id) } }

/** このワークスペースを、この端末では同期しない */
export async function optOut(id: string) { await shared.spaces.update(id, { off: true }); await within(id, (d) => stop(d, false)) }
/** 同期をやめ、保存先からも消す。ほかの端末では、それぞれ手元に残る */
export async function optOutAll(id: string) { const s = await getSpace(id); await shared.spaces.update(id, { off: true }); await within(id, (d) => stop(d, true)); if (s?.cloud) await patch(s.cloud, { erased: true, key: undefined }); await shared.spaces.update(id, { cloud: undefined }); await reconcile() }
export async function optIn(id: string) { const s = await getSpace(id), r = s?.cloud ? (await entries()).find((x) => x.id === rowId(s.cloud!)) : undefined; await within(id, (d) => d.sync.clear()); await shared.spaces.update(id, { off: false, ...(r?.key ? {} : { cloud: undefined }) }); await reconcile() }
/** ほかの端末にだけあるワークスペース */
export async function elsewhere() { const mine = new Set((await shared.spaces.toArray()).filter((s) => !s.erased).map((s) => s.cloud)); return (await entries()).filter((r) => r.key && !r.gone && !r.erased && !mine.has(r.id.slice(3))) }
export async function takeIn(cloud: string) { const k = await skips(); k.delete(cloud); await setSkips(k); await reconcile() }
/** この端末の同期をすべてやめる。中身は残る */
export async function leave() { for (const s of await listSpaces()) if (await within(s.id, configOf)) await within(s.id, (d) => stop(d, false)); await leaveList(index); for (const s of await shared.spaces.toArray()) await shared.spaces.update(s.id, { cloud: undefined, off: undefined }); await shared.settings.bulkDelete(['syncSkip', 'syncPeers']) }
