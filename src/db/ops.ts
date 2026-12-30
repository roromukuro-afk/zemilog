import { db, uid, type Id, type Page, type Recording, type Ref } from './schema'

export async function addPage(parentId: Id | null, title: string): Promise<Id> {
  const sib = await db.pages.filter((p) => p.parentId === parentId).toArray()
  const now = Date.now()
  const parent = parentId ? await db.pages.get(parentId) : null
  const p: Page = {
    id: uid(), parentId, title, status: 'active', body: '', createdAt: now, updatedAt: now,
    color: parent ? parent.color : (await db.pages.filter((x) => !x.parentId).count()) % 8,
    order: Math.max(0, ...sib.map((s) => s.order)) + 1,
  }
  await db.pages.add(p)
  return p.id
}
export const touchPage = (id: Id, patch: Partial<Page>) => db.pages.update(id, { ...patch, updatedAt: Date.now() })

export function childrenOf(pages: Page[], id: Id | null) {
  return pages.filter((p) => p.parentId === id).sort((a, b) => a.order - b.order)
}
/** 自分と子孫すべての id */
export function subtree(pages: Page[], id: Id): Id[] {
  const out = [id]
  for (let i = 0; i < out.length; i++) for (const p of pages) if (p.parentId === out[i] && !out.includes(p.id)) out.push(p.id)
  return out
}
export function ancestors(pages: Page[], id: Id | null): Page[] {
  const out: Page[] = []
  let cur = pages.find((p) => p.id === id)
  while (cur && !out.includes(cur)) { out.unshift(cur); cur = pages.find((p) => p.id === cur!.parentId) }
  return out
}
/** 自分の子孫の下へは移動できない */
export async function movePage(id: Id, parentId: Id | null) {
  const pages = await db.pages.toArray()
  if (parentId && subtree(pages, id).includes(parentId)) throw new Error('自分の子ページの下には移動できません')
  const order = Math.max(0, ...childrenOf(pages, parentId).map((p) => p.order)) + 1
  await touchPage(id, { parentId, order })
}
export async function reorderPage(id: Id, dir: -1 | 1) {
  const pages = await db.pages.toArray()
  const me = pages.find((p) => p.id === id)
  if (!me) return
  const sib = childrenOf(pages, me.parentId)
  const i = sib.indexOf(me), j = i + dir
  if (j < 0 || j >= sib.length) return
  ;[sib[i], sib[j]] = [sib[j], sib[i]]
  await db.transaction('rw', db.pages, () => Promise.all(sib.map((p, k) => db.pages.update(p.id, { order: k + 1 }))))
}
export async function moveRecording(id: Id, pageId: Id | null) {
  await db.recordings.update(id, { pageId })
  await db.nodes.where('recordingId').equals(id).modify({ pageId })
}
export const emptyRef = (p: Partial<Ref> = {}): Ref => ({
  id: uid(), pageIds: [], type: 'article', title: '', authors: [], year: '', container: '', volume: '', issue: '', pages: '',
  publisher: '', doi: '', url: '', abstract: '', tags: [], status: 'unread', note: '', citeKey: '', fileIds: [],
  createdAt: Date.now(), updatedAt: Date.now(), ...p,
})
export const newRecording = (p: Partial<Recording>): Recording => ({
  id: uid(), pageId: null, title: '', createdAt: Date.now(), duration: 0, status: 'saved', source: 'mic', participants: [],
  gaps: [], asr: 'none', speakers: [], ...p,
})
/** 話者の表示名 */
export function speakerName(r: Pick<Recording, 'speakers'>, id: string | undefined) {
  if (!id) return ''
  const i = r.speakers.findIndex((s) => s.id === id)
  return i < 0 ? '話者?' : r.speakers[i].name || `話者${i + 1}`
}
