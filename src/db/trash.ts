/**
 * ごみ箱。消したものは行ごとここへ移し、30日間は元に戻せる。
 * 音声やPDFの中身（bin / chunks）は動かさず、完全に消すときに片づける。
 */
import { dropBin, putBin } from './bin'
import { db, uid, type Id, type Ref } from './schema'
import { subtree } from './ops'
import { quietly } from './stamp'

export const KEEP_DAYS = 30
type TableName = 'pages' | 'recordings' | 'parts' | 'utterances' | 'marks' | 'nodes' | 'segments' | 'mentions' | 'files' | 'refs' | 'docs' | 'concepts' | 'edges' | 'highlights' | 'evolutions' | 'reviews'
type Row = { id: string }
export interface TrashItem {
  id: Id; kind: '録音' | 'テーマ' | '文献' | '資料' | '用語' | '論点' | 'メモ' | '線' | '比較表'; title: string; at: number
  rows: Partial<Record<TableName, Row[]>>
  /** 消したときに外したつながり（元の値）。戻すときに付け直す */
  links: { table: TableName | 'rules' | 'terms'; id: Id; field: string; value: unknown }[]
}
const TABLES = () => [db.trash, db.pages, db.recordings, db.parts, db.utterances, db.marks, db.nodes, db.segments, db.mentions, db.files, db.refs, db.docs, db.concepts, db.edges, db.highlights, db.evolutions, db.reviews, db.rules, db.terms, db.chunks, db.bin]

/** 丸ごと消すもの。ほかの端末やバックアップに残っていれば、読み込んだときに戻せる */
const WHOLE = new Set<TrashItem['kind']>(['録音', 'テーマ', '文献', '資料', '比較表'])
async function move(kind: TrashItem['kind'], title: string, rows: TrashItem['rows'], links: TrashItem['links'] = []): Promise<Id> {
  const item: TrashItem = { id: uid(), kind, title: title || '（題名なし）', at: Date.now(), rows, links }
  await db.trash.add(item)
  const go = async () => { for (const [t, list] of Object.entries(rows)) await db.table(t).bulkDelete(list.map((r) => r.id)) }
  await (WHOLE.has(kind) ? quietly(go) : go())
  return item.id
}
export async function trashRecording(id: Id): Promise<Id> {
  // 以前の版で保存した音声は行の中に入っているため、先に取り出しておく
  for (const p of await db.parts.where('recordingId').equals(id).toArray()) if (p.blob) { await putBin(p.id, p.blob); await db.parts.where('id').equals(p.id).modify((x) => { delete x.blob }) }
  return db.transaction('rw', TABLES(), async () => {
    const rec = await db.recordings.get(id), of = (t: 'parts' | 'utterances' | 'marks' | 'nodes' | 'segments') => (db[t] as typeof db.parts).where('recordingId').equals(id).toArray() as Promise<Row[]>
    if (!rec) throw new Error('録音が見つかりません')
    const marks = await db.marks.where('recordingId').equals(id).toArray(), photos = marks.map((m) => m.fileId).filter((x): x is Id => !!x)
    return move('録音', rec.title, {
      recordings: [rec], parts: await of('parts'), utterances: await of('utterances'), marks, nodes: await of('nodes'), segments: await of('segments'),
      mentions: await db.mentions.where('targetId').equals(id).toArray(), files: (await db.files.bulkGet(photos)).filter((f) => !!f),
    })
  })
}
/** ページと子孫を消す。録音・文献・資料は消さずに「未分類」へ移し、戻したときに元のページへ付け直す */
export async function trashPage(id: Id): Promise<Id> {
  return db.transaction('rw', TABLES(), async () => {
    const all = await db.pages.toArray(), ids = subtree(all, id), page = all.find((p) => p.id === id)
    if (!page) throw new Error('ページが見つかりません')
    const links: TrashItem['links'] = []
    for (const t of ['recordings', 'docs', 'nodes', 'rules', 'terms', 'reviews'] as const) for (const r of (await db.table(t).toArray()) as { id: Id; pageId: Id | null }[]) if (r.pageId && ids.includes(r.pageId)) { links.push({ table: t, id: r.id, field: 'pageId', value: r.pageId }); await db.table(t).update(r.id, { pageId: null }) }
    for (const r of await db.refs.where('pageIds').anyOf(ids).distinct().toArray()) { links.push({ table: 'refs', id: r.id, field: 'pageIds', value: r.pageIds }); await db.refs.update(r.id, { pageIds: r.pageIds.filter((p) => !ids.includes(p)) }) }
    return move('テーマ', page.title, { pages: all.filter((p) => ids.includes(p.id)), evolutions: (await db.evolutions.bulkGet(ids)).filter((e) => !!e), mentions: await db.mentions.where('targetId').anyOf(ids).toArray() }, links)
  })
}
export async function trashRef(id: Id): Promise<Id> {
  const r = await db.refs.get(id)
  if (!r) throw new Error('文献が見つかりません')
  for (const f of await db.files.bulkGet(r.fileIds)) if (f?.blob) { await putBin(f.id, f.blob); await db.files.where('id').equals(f.id).modify((x) => { delete x.blob }) }
  return db.transaction('rw', TABLES(), async () => {
    const links: TrashItem['links'] = []
    for (const m of await db.marks.where('refId').equals(id).toArray()) { links.push({ table: 'marks', id: m.id, field: 'refId', value: id }); await db.marks.where('id').equals(m.id).modify((x) => { delete x.refId }) }
    return move('文献', r.title, { refs: [r], highlights: await db.highlights.where('fileId').anyOf(r.fileIds).toArray(), files: (await db.files.bulkGet(r.fileIds)).filter((f) => !!f), mentions: await db.mentions.where('targetId').equals(id).toArray() }, links)
  })
}
export const trashDoc = (id: Id) => db.transaction('rw', TABLES(), async () => { const d = (await db.docs.get(id))!; return move('資料', d.title, { docs: [d] }) })
export const trashReview = (id: Id) => db.transaction('rw', TABLES(), async () => { const r = (await db.reviews.get(id))!; return move('比較表', r.title, { reviews: [r] }) })
export const trashMark = (id: Id) => db.transaction('rw', TABLES(), async () => { const m = (await db.marks.get(id))!; return move('メモ', m.text || m.label, { marks: [m], files: m.fileId ? (await db.files.bulkGet([m.fileId])).filter((f) => !!f) : [] }) })
export const trashNode = (id: Id) => db.transaction('rw', TABLES(), async () => {
  const n = (await db.nodes.get(id))!, links: TrashItem['links'] = []
  // 下の項目は残し、ひとつ上へつなぎ替える
  for (const c of await db.nodes.where('parentId').equals(id).toArray()) { links.push({ table: 'nodes', id: c.id, field: 'parentId', value: id }); await db.nodes.update(c.id, { parentId: n.parentId }) }
  return move('論点', n.text, { nodes: [n] }, links)
})
export const trashHighlight = (id: Id) => db.transaction('rw', TABLES(), async () => { const h = (await db.highlights.get(id))!; return move('線', h.text, { highlights: [h] }) })
export const trashConcept = (id: Id) => db.transaction('rw', TABLES(), async () => {
  const c = (await db.concepts.get(id))!
  return move('用語', c.label, { concepts: [c], edges: await db.edges.filter((e) => e.from === id || e.to === id).toArray(), mentions: await db.mentions.where('conceptId').equals(id).toArray() })
})

/** 元の場所へ戻す。戻し先のページや親がもう無いときは、見える場所（未分類・いちばん上）へ置く */
export async function restore(id: Id) {
  await db.transaction('rw', TABLES(), async () => {
    const t = await db.trash.get(id)
    if (!t) return
    const back = async () => { for (const [name, list] of Object.entries(t.rows)) await db.table(name).bulkPut(list) }
    await (WHOLE.has(t.kind) ? quietly(back) : back())
    for (const l of t.links) if (await db.table(l.table).get(l.id)) await db.table(l.table).update(l.id, { [l.field]: l.value })
    const pages = new Set((await db.pages.toCollection().primaryKeys()) as Id[])
    for (const p of t.rows.pages ?? []) { const x = (await db.pages.get(p.id))!; if (x.parentId && !pages.has(x.parentId)) await db.pages.update(p.id, { parentId: null }) }
    for (const n of ['recordings', 'docs', 'nodes'] as const) for (const r of t.rows[n] ?? []) { const x = r as Row & { pageId: Id | null }; if (x.pageId && !pages.has(x.pageId)) await db.table(n).update(r.id, { pageId: null }) }
    for (const r of (t.rows.refs ?? []) as Ref[]) await db.refs.update(r.id, { pageIds: r.pageIds.filter((p) => pages.has(p)) })
    if (t.kind === '論点') for (const r of t.rows.nodes ?? []) { const x = (await db.nodes.get(r.id))!; if (x.parentId && !(await db.nodes.get(x.parentId))) await db.nodes.update(r.id, { parentId: null }) }
    await db.trash.delete(id)
  })
}
export async function purge(ids: Id[]) {
  const list = (await db.trash.bulkGet(ids)).filter((t) => !!t)
  for (const t of list) {
    const own = [...(t.rows.parts ?? []), ...(t.rows.files ?? [])].map((r) => r.id)
    await dropBin(own)
    for (const p of t.rows.recordings ?? []) await db.chunks.where('recordingId').equals(p.id).delete()
    await db.trash.delete(t.id)
  }
}
export const purgeExpired = async () => purge((await db.trash.where('at').below(Date.now() - KEEP_DAYS * 86400_000).primaryKeys()) as Id[])
