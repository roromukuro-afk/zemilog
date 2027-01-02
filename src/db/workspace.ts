/** ワークスペースの作成・改名・削除と、テーマの引っ越し */
import Dexie from 'dexie'
import { subtree } from './ops'
import { pending } from './backup'
import { dropBin, ensureBin } from './bin'
import { db, uid, ZemiDB, type Concept, type Id, type Part, type Ref } from './schema'
import { OWN_KEYS, shareSettings } from './settings'
import { dbName, firstSpace, getSpace, INFO, listSpaces, MAIN, recoverSpaces, remember, shared, spaceId, type Space } from './spaces'
import { quietly } from './stamp'

/** 別のワークスペースを開いて用事を済ませ、閉じる。今開いているものなら、そのまま使う */
export async function within<T>(id: string, f: (d: ZemiDB) => Promise<T>): Promise<T> {
  if (id === spaceId) return f(db)
  const d = new ZemiDB(dbName(id))
  try { return await f(d) } finally { d.close() }
}
/** データベースの中にも名前を書いておく（一覧が失われたときのため） */
const sign = (s: Space) => within(s.id, (d) => d.settings.put({ key: INFO, value: { name: s.name, color: s.color } }))

export async function createSpace(p: { name: string; color: number; id?: string; people?: boolean }): Promise<Space> {
  const s: Space = { id: p.id ?? uid(), name: p.name.trim() || '名前のないワークスペース', color: p.color, createdAt: Date.now() }
  await shared.spaces.put(s); await sign(s)
  // 文字起こしの方法とAIの使い方は、今のワークスペースと同じにして始める
  const own = (await db.settings.bulkGet(OWN_KEYS as string[])).filter((r) => !!r)
  await within(s.id, async (d) => {
    await d.settings.bulkPut(own)
    if (p.people) { await d.members.bulkPut(await db.members.toArray()); await d.terms.bulkPut((await db.terms.toArray()).filter((t) => !t.pageId)); await d.rules.bulkPut((await db.rules.toArray()).filter((r) => !r.pageId)) }
  })
  return s
}
export async function editSpace(id: string, p: Partial<Pick<Space, 'name' | 'color'>>) { const s = { ...(await getSpace(id))!, ...p }; await shared.spaces.put(s); await sign(s); await within(id, (d) => d.common.update('space', { name: s.name, color: s.color })) }
/** すぐには消さず、30日間は元に戻せる */
export async function dropSpace(id: string) { if ((await listSpaces()).length < 2) throw new Error('最後の1つは削除できません'); await shared.spaces.put({ ...(await getSpace(id))!, deletedAt: Date.now() }) }
export const reviveSpace = (id: string) => shared.spaces.where('id').equals(id).modify((s) => { delete s.deletedAt; delete s.only })
export const droppedSpaces = async () => (await shared.spaces.toArray()).filter((s) => s.deletedAt && !s.erased)
export async function eraseSpace(id: string) { if (id === spaceId) return; await Dexie.delete(dbName(id)); if (id === MAIN) await shared.spaces.put({ ...firstSpace(), deletedAt: 1, erased: true }); else await shared.spaces.delete(id) }

/** 起動時の手入れ。開こうとしたワークスペースがなくなっていれば、最初のものに戻す */
export async function tendSpaces(): Promise<void> {
  if (spaceId === MAIN) await shareSettings()
  if (!(await shared.spaces.get(MAIN))) await shared.spaces.put({ id: MAIN, name: 'マイワークスペース', color: 0, createdAt: 0 })
  await recoverSpaces((id) => within(id, async (d) => (await d.settings.get(INFO))?.value as { name?: string; color?: number } | undefined))
  const me = await getSpace(spaceId)
  if (!me || me.deletedAt) { remember(((await listSpaces())[0] ?? (await createSpace({ name: firstSpace().name, color: 0 }))).id); location.hash = '#/'; location.reload() }
}
export interface SpaceStat { recordings: number; pages: number; waiting: number; sync: boolean }
export const statOf = (id: string): Promise<SpaceStat> => within(id, async (d) => ({ recordings: await d.recordings.count(), pages: await d.pages.count(), waiting: (await pending(d)).recordings, sync: !!(await d.sync.get('config')) }))
export const statsOf = async () => Object.fromEntries(await Promise.all((await listSpaces()).map(async (s) => [s.id, await statOf(s.id).catch(() => ({ recordings: 0, pages: 0, waiting: 0, sync: false }))] as const)))

const same = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s・･\-_]/g, '')
/** テーマと子ページを、録音・文献・論点・資料ごと別のワークスペースへ移す。写し終えて照合できるまで、元は消さない */
export async function moveTheme(pageId: Id, to: string, o: { keep?: boolean; say?: (s: string) => void } = {}): Promise<{ recordings: number; refs: number }> {
  if (to === spaceId) throw new Error('同じワークスペースです')
  const all = await db.pages.toArray(), ids = subtree(all, pageId), recs = await db.recordings.where('pageId').anyOf(ids).toArray(), rid = recs.map((r) => r.id)
  if (recs.some((r) => r.status === 'recording')) throw new Error('録音中のものがあります。終わってから移してください。')
  if (recs.some((r) => r.asr === 'running' || r.asr === 'queued')) throw new Error('文字起こし中のものがあります。終わってから移してください。')
  const by = <T,>(t: 'parts' | 'utterances' | 'marks' | 'nodes' | 'segments') => db.table(t).where('recordingId').anyOf(rid).toArray() as Promise<T[]>
  const [parts, utterances, marks, nodes, segments, refs, docs, evolutions, reviews, rules, terms, members, allRefs] = await Promise.all([by<{ id: Id }>('parts'), by<{ id: Id }>('utterances'), by<{ id: Id; fileId?: Id; refId?: Id }>('marks'), by<{ id: Id }>('nodes'), by<{ id: Id }>('segments'), db.refs.where('pageIds').anyOf(ids).distinct().toArray(), db.docs.filter((d) => (!!d.pageId && ids.includes(d.pageId)) || (!!d.recordingId && rid.includes(d.recordingId))).toArray(), db.evolutions.bulkGet(ids), db.reviews.where('pageId').anyOf(ids).toArray(), db.rules.filter((r) => !!r.pageId && ids.includes(r.pageId)).toArray(), db.terms.filter((t) => !!t.pageId && ids.includes(t.pageId)).toArray(), db.members.toArray(), db.refs.toArray()])
  // 録音中に見ていた文献や、比較表に入っている文献も、つながりが切れないように一緒に写す
  const need = new Set([...refs.map((r) => r.id), ...marks.map((m) => m.refId), ...reviews.flatMap((r) => r.refIds)]), take = allRefs.filter((r) => need.has(r.id)), files = (await db.files.bulkGet([...new Set([...take.flatMap((r) => r.fileIds), ...marks.map((m) => m.fileId).filter((x): x is Id => !!x)])])).filter((f) => !!f)
  const highlights = await db.highlights.where('fileId').anyOf(files.map((f) => f.id)).toArray(), who = new Set(recs.flatMap((r) => [...r.participants, ...r.speakers.map((s) => s.memberId)])), people = members.filter((m) => who.has(m.id))
  const mentions = await db.mentions.where('targetId').anyOf([...rid, ...take.map((r) => r.id), ...ids]).toArray(), cs = (await db.concepts.bulkGet([...new Set(mentions.map((m) => m.conceptId))])).filter((c): c is Concept => !!c), cid = new Set(cs.map((c) => c.id)), edges = await db.edges.filter((e) => cid.has(e.from) && cid.has(e.to)).toArray()
  const bins = [...parts, ...files].map((x) => x.id)
  // 別の端末で録った音声は、先に手元へ受け取る。受け取れないものを置き去りにして消さない
  for (const [i, x] of (parts as Part[]).entries()) { o.say?.(`音声を確かめています（${i + 1}/${parts.length}）`); if (!x.blob && x.size > 0) { await ensureBin(x.id); if (!(await db.bin.where('id').equals(x.id).count())) throw new Error('この端末にない音声があります。録音した端末で移すか、その端末の同期で「音声も預ける」を入れてください。') } }
  for (const f of files) await ensureBin(f.id)
  await within(to, async (d) => {
    for (const [i, id] of bins.entries()) { o.say?.(`音声とファイルを移しています（${i + 1}/${bins.length}）`); for (const seq of (await db.bin.where('id').equals(id).primaryKeys()) as [string, number][]) { const row = await db.bin.get(seq); if (row) await d.bin.put(row) } }
    o.say?.('記録を移しています')
    // 同じ名前の用語が移り先にあれば、それにまとめる
    const there = await d.concepts.toArray(), map = new Map(cs.map((c) => [c.id, there.find((x) => same(x.label) === same(c.label))?.id ?? c.id])), top = Math.max(0, ...(await d.pages.toArray()).filter((p) => !p.parentId).map((p) => p.order))
    await quietly(() => d.transaction('rw', d.tables, async () => {
      await d.pages.bulkPut(all.filter((p) => ids.includes(p.id)).map((p) => (p.id === pageId ? { ...p, parentId: null, order: top + 1 } : p)))
      await d.recordings.bulkPut(recs); for (const [t, rows] of Object.entries({ parts, utterances, marks, nodes, segments, files, highlights, reviews, rules, terms, evolutions: evolutions.filter((e) => !!e) })) await d.table(t).bulkPut(rows)
      const old = new Map((await d.refs.bulkGet(take.map((r) => r.id))).filter((r): r is Ref => !!r).map((r) => [r.id, r]))
      await d.refs.bulkPut(take.map((r) => ({ ...r, pageIds: [...new Set([...(old.get(r.id)?.pageIds ?? []), ...r.pageIds.filter((p) => ids.includes(p))])] })))
      const has = new Set((await d.members.toCollection().primaryKeys()) as Id[]); await d.members.bulkPut(people.filter((m) => !has.has(m.id)))
      await d.docs.bulkPut(docs); await d.concepts.bulkPut(cs.filter((c) => map.get(c.id) === c.id))
      await d.mentions.bulkPut(mentions.map((m) => ({ ...m, conceptId: map.get(m.conceptId)!, id: `${map.get(m.conceptId)!}:${m.targetId}` }))); await d.edges.bulkPut(edges.map((e) => ({ ...e, from: map.get(e.from)!, to: map.get(e.to)! })).filter((e) => e.from !== e.to))
    }))
    // 照合: 行の数と、音声・ファイルの大きさがすべて一致すること
    for (const [t, rows] of [['pages', ids.map((id) => ({ id }))], ['recordings', recs], ['parts', parts], ['utterances', utterances], ['marks', marks], ['nodes', nodes], ['files', files], ['refs', take], ['docs', docs], ['highlights', highlights]] as [string, { id: Id }[]][]) if ((await d.table(t).where('id').anyOf(rows.map((r) => r.id)).count()) !== rows.length) throw new Error('移し先で確認できないものがあったため、元のデータを残して中止しました')
    const size = async (x: ZemiDB, id: Id) => { let n = 0; await x.bin.where('id').equals(id).each((r) => { n += r.data.byteLength }); return n }
    for (const id of bins) if ((await size(d, id)) !== (await size(db, id))) throw new Error('音声やファイルを写しきれなかったため、元のデータを残して中止しました。空き容量を確かめてください')
  })
  if (!o.keep) {
    o.say?.('元のワークスペースを片づけています')
    // ほかのテーマでも使っている文献は、元にも残す
    const used = new Set([...(await db.marks.toArray()).filter((m) => m.refId && !rid.includes(m.recordingId)).map((m) => m.refId!), ...(await db.reviews.toArray()).filter((r) => !reviews.some((x) => x.id === r.id)).flatMap((r) => r.refIds)])
    const left = take.filter((r) => r.pageIds.length > 0 && !used.has(r.id) && r.pageIds.every((p) => ids.includes(p))), goneFiles = new Set([...left.flatMap((r) => r.fileIds), ...marks.map((m) => m.fileId)]), drop = files.filter((f) => goneFiles.has(f.id)).map((f) => f.id)
    await quietly(() => db.transaction('rw', db.tables, async () => {
      for (const [t, rows] of Object.entries({ parts, utterances, marks, nodes, segments, docs, reviews, rules, terms })) await db.table(t).bulkDelete((rows as { id: Id }[]).map((r) => r.id))
      await db.recordings.bulkDelete(rid); await db.refs.bulkDelete(left.map((r) => r.id)); await db.files.bulkDelete(drop); await db.highlights.where('fileId').anyOf(drop).delete(); await db.evolutions.bulkDelete(ids); await db.mentions.where('targetId').anyOf([...rid, ...left.map((r) => r.id), ...ids]).delete()
      await db.pages.bulkDelete(ids)
    }))
    for (const r of refs) if (!left.includes(r)) await db.refs.where('id').equals(r.id).modify((x) => { x.pageIds = x.pageIds.filter((p) => !ids.includes(p)) })
    await dropBin([...parts.map((p) => p.id), ...drop])
  }
  return { recordings: recs.length, refs: take.length }
}
