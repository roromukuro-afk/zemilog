/** いつ同期するか。開いたとき、戻ってきたとき、変更したあと、開いているあいだは1分ごと（変化の確認だけ） */
import { liveQuery } from 'dexie'
import { db } from '../db/schema'
import { listSpaces, spaceId } from '../db/spaces'
import { within } from '../db/workspace'
import { recorder } from '../rec/recorder'
import { configOf, receiveAll, syncOnce } from './engine'

let on = false, again = false, count = 0
const subs = new Set<() => void>()
const set = (v: boolean) => { on = v; subs.forEach((f) => f()) }
export const busySync = { subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }, get: () => on }

export async function tick(all = false): Promise<void> {
  if (on) { again = true; return }
  if (!navigator.onLine) return
  const c = await configOf(db)
  if (!c && !all) return
  set(true)
  try {
    do {
      again = false
      // 録音中は、音声の受け渡しを控えて録音を優先する
      const idle = recorder.getSnapshot().state === 'idle'
      if (c) { await syncOnce(db, { blobs: idle }); if (idle && (await configOf(db))?.ahead) await receiveAll(db) }
    } while (again)
    if (all) for (const s of await listSpaces()) if (s.id !== spaceId) await within(s.id, async (d) => { if (await configOf(d)) await syncOnce(d, { blobs: recorder.getSnapshot().state === 'idle' }) }).catch((e) => console.warn(e))
  } catch (e) { console.warn(e) } finally { set(false) }
}
export async function startSync() {
  // 同期していないあいだの控えは使わないので、ためない
  if (!(await configOf(db))) await db.outbox.clear()
  let t: ReturnType<typeof setTimeout> | undefined
  liveQuery(() => db.outbox.count()).subscribe({ next: (n) => { if (!n) return; clearTimeout(t); t = setTimeout(() => void tick(), 4000) }, error: () => {} })
  document.addEventListener('visibilitychange', () => void tick())
  addEventListener('online', () => void tick())
  setInterval(() => { if (document.visibilityState === 'visible') void tick(++count % 10 === 0) }, 60_000)
  void tick(true)
}
