/** いつ同期するか。開いたとき、戻ってきたとき、変更したあと、開いているあいだは20秒ごと（変化の確認だけ） */
import { liveQuery } from 'dexie'
import { db, type ZemiDB } from '../db/schema'
import { listSpaces, spaceId } from '../db/spaces'
import { within } from '../db/workspace'
import { recorder } from '../rec/recorder'
import { active, behind, expireLocal, index, reconcile } from './account'
import { configOf, receiveAll, syncOnce } from './engine'

interface Want { /** 開いていないワークスペースも */ all?: boolean; /** ワークスペースの一覧も */ list?: boolean }
let on = false, want: Want | null = null, count = 0, why = ''
const subs = new Set<() => void>()
const set = (v: boolean) => { on = v; subs.forEach((f) => f()) }
export const busySync = { subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }, get: () => on, /** 直前に失敗した理由 */ why: () => why }

/** 進行中に頼まれた分は、まとめて続けて行う */
export async function tick(o: Want = {}): Promise<void> {
  want = { all: want?.all || o.all, list: want?.list || o.list }
  if (on) return
  if (!navigator.onLine || !(await active()) || on) { if (!on) want = null; return }
  set(true)
  try { while (want) { const w: Want = want; want = null; await once(w) } why = '' } catch (e) { want = null; why = e instanceof Error ? e.message : String(e); console.warn(e) } finally { set(false) }
}
async function once(w: Want) {
  if (w.all) await reconcile()
  else if (w.list) { await syncOnce(index); if (await behind()) await reconcile() }
  // 録音中は、音声の受け渡しを控えて録音を優先する
  const run = async (d: ZemiDB) => { const c = await configOf(d), idle = recorder.getSnapshot().state === 'idle'; if (!c) return; await syncOnce(d, { blobs: idle }); if (idle && c.ahead) await receiveAll(d) }
  await run(db)
  // 届いた録音があれば、文字起こしの続きや聞き直しに回す
  if (recorder.getSnapshot().state === 'idle') void import('../ai/transcribe').then((m) => m.kick()).catch((e) => console.warn(e))
  if (w.all) for (const s of await listSpaces()) if (s.id !== spaceId) await within(s.id, run).catch((e) => console.warn(e))
}
export async function startSync() {
  await expireLocal()
  // 同期していないあいだの控えは使わないので、ためない
  if (!(await configOf(db))) await db.outbox.clear()
  let t: ReturnType<typeof setTimeout> | undefined
  liveQuery(() => db.outbox.count()).subscribe({ next: (n) => { if (!n) return; clearTimeout(t); t = setTimeout(() => void tick(), 4000) }, error: () => {} })
  // 名前の変更や削除は、すぐほかの端末へ伝える
  let l: ReturnType<typeof setTimeout> | undefined
  liveQuery(() => index.outbox.count()).subscribe({ next: (n) => { if (!n) return; clearTimeout(l); l = setTimeout(() => void tick({ list: true }), 1000) }, error: () => {} })
  document.addEventListener('visibilitychange', () => void tick({ list: document.visibilityState === 'visible' }))
  addEventListener('online', () => void tick({ all: true }))
  setInterval(() => { if (document.visibilityState === 'visible') void tick({ list: true, all: ++count % 30 === 0 }) }, 20_000)
  void tick({ all: true })
}
