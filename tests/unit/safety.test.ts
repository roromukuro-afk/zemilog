import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { exportBackup, importBackup, markDone, pending } from '../../src/db/backup'
import { getBin, putBin } from '../../src/db/bin'
import { addPage, emptyRef, newRecording, touchPage } from '../../src/db/ops'
import { db, type Utterance } from '../../src/db/schema'
import { quietly } from '../../src/db/stamp'
import { purge, purgeExpired, restore, trashConcept, trashMark, trashNode, trashPage, trashRecording, trashRef } from '../../src/db/trash'
const clear = () => quietly(() => Promise.all(db.tables.map((t) => t.clear())))
beforeEach(clear)
// 項目の並び順の違いは無視して中身だけを比べる
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'mt').sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v)
const snapshot = async () => JSON.stringify(await Promise.all(db.tables.filter((t) => !['trash', 'bin', 'tombs', 'outbox'].includes(t.name)).map(async (t) => [t.name, (await t.toArray()).map(canon).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)])))
async function seed(id = 'r1', pageId: string | null = null, size = 9_000_000) {
  await db.recordings.add(newRecording({ id, title: `録音${id}`, pageId, duration: 60, speakers: [{ id: 'S1', color: 0, seconds: 60 }] }))
  await db.parts.add({ id: `p-${id}`, recordingId: id, idx: 0, offset: 0, duration: 60, mime: 'audio/mp4', size, state: 'closed' }); await putBin(`p-${id}`, new Blob([new Uint8Array(size).fill(id.charCodeAt(1))]))
  await db.utterances.add({ id: `u-${id}`, recordingId: id, start: 0, end: 5, spk: 'S1', text: '発言', raw: '発言', low: [] } as Utterance)
  await db.files.add({ id: `f-${id}`, name: '板書.jpg', mime: 'image/jpeg', size: 3, text: '', createdAt: 1 }); await putBin(`f-${id}`, new Blob([new Uint8Array([1, 2, 3])]))
  await db.marks.add({ id: `m-${id}`, recordingId: id, t: 3, kind: 'photo', label: '写真', text: '', fileId: `f-${id}`, createdAt: 1 })
}
it('録音を消して戻すと、音声・写真・発言まで元どおりになる', async () => {
  await seed('r1', await addPage(null, 'A')); const before = await snapshot()
  const id = await trashRecording('r1')
  expect(await db.recordings.count()).toBe(0); expect(await db.utterances.count()).toBe(0); expect(await db.files.count()).toBe(0)
  await restore(id); expect(await snapshot()).toBe(before); expect((await getBin('p-r1', 'audio/mp4'))!.size).toBe(9_000_000); expect(await db.trash.count()).toBe(0)
})
it('テーマを消して戻すと、子ページと録音・文献の所属も元に戻る', async () => {
  const a = await addPage(null, 'A'), b = await addPage(a, 'B'); await seed('r1', b); await db.refs.add(emptyRef({ id: 'x', title: '論文', pageIds: [b, 'other'] })); await addPage(null, 'other')
  const id = await trashPage(a); expect(await db.pages.count()).toBe(1); expect((await db.recordings.get('r1'))!.pageId).toBeNull(); expect((await db.refs.get('x'))!.pageIds).toEqual(['other'])
  await restore(id); expect((await db.recordings.get('r1'))!.pageId).toBe(b); expect((await db.pages.get(b))!.parentId).toBe(a); expect((await db.refs.get('x'))!.pageIds).toContain(b)
})
it('親テーマごと消えたあとで録音を戻すと、未分類に戻す', async () => {
  const a = await addPage(null, 'A'); await seed('r1', a); const r = await trashRecording('r1'), p = await trashPage(a); await purge([p]); await restore(r); expect((await db.recordings.get('r1'))!.pageId).toBeNull()
})
it('文献・用語・論点・メモも戻せる', async () => {
  await seed(); await db.refs.add(emptyRef({ id: 'x', title: '論文' })); await db.marks.add({ id: 'mk', recordingId: 'r1', t: 1, kind: 'ref', label: '文献', text: '', refId: 'x', createdAt: 1 })
  await db.concepts.bulkAdd([{ id: 'c', label: 'ナッジ', kind: 'concept', aliases: [], note: '', origin: 'manual', createdAt: 1 }, { id: 'd', label: '透明性', kind: 'concept', aliases: [], note: '', origin: 'manual', createdAt: 1 }]); await db.edges.add({ id: 'e', from: 'c', to: 'd', label: '', origin: 'manual', weight: 1 })
  const n = { recordingId: 'r1', pageId: null, uttIds: [], origin: 'manual' as const, type: 'claim' as const }; await db.nodes.bulkAdd([{ ...n, id: 'n1', parentId: null, text: '親', order: 1 }, { ...n, id: 'n2', parentId: 'n1', text: '子', order: 1 }])
  const before = await snapshot(); for (const id of [await trashRef('x'), await trashConcept('c'), await trashNode('n1'), await trashMark('m-r1')].reverse()) await restore(id)
  expect(await snapshot()).toBe(before)
})
it('30日を過ぎたものだけを完全に消し、容量を空ける', async () => {
  await seed('r1'); await seed('r2'); const old = await trashRecording('r1'); await trashRecording('r2'); await db.trash.update(old, { at: Date.now() - 31 * 86400_000 }); await purgeExpired()
  expect(await db.trash.count()).toBe(1); expect(await getBin('p-r1', '')).toBeNull(); expect(await getBin('f-r1', '')).toBeNull(); expect(await getBin('p-r2', '')).not.toBeNull()
})
it('バックアップ: 新しい分だけを書き出し、重ねて読み込むと全部そろう', async () => {
  const a = await addPage(null, '旧題'); await seed('r1', a)
  const p1 = await pending(); expect(p1).toMatchObject({ recordings: 1, files: 1 }); const b1 = await exportBackup({ audio: true, files: true, voices: true, only: p1.ids }); await markDone(b1.ids)
  expect((await pending()).recordings).toBe(0); await new Promise((r) => setTimeout(r, 5)); await touchPage(a, { title: '新題' }); await seed('r2', a)
  const p2 = await pending(); expect(p2.ids.sort()).toEqual(['f-r2', 'p-r2']); const b2 = await exportBackup({ audio: true, files: true, voices: true, only: p2.ids }); expect(b2.blobs[0].size).toBeLessThan(b1.blobs[0].size * 1.2)
  await clear(); expect(await importBackup([b2.blobs[0], b1.blobs[0]])).toEqual({ recordings: 2, pages: 1, refs: 0 }) // 選ぶ順番は問わない
  expect((await pending()).ids).toEqual([]); expect((await db.pages.toArray())[0].title).toBe('新題'); for (const r of ['r1', 'r2']) expect((await getBin(`p-${r}`, ''))!.size).toBe(9_000_000)
  await importBackup(b1.blobs[0]); expect((await db.pages.toArray())[0].title).toBe('新題') // 古いものを後から読んでも、新しい題を上書きしない
}, 20000)
it('大きいときは分割し、すべて選べば元に戻る', async () => {
  await seed('r1', null, 70 * 1048576); await seed('r2', null, 70 * 1048576)
  const { blobs, ids } = await exportBackup({ audio: true, files: true, voices: true }); expect(blobs).toHaveLength(2); expect(ids).toHaveLength(4); expect(Math.max(...blobs.map((b) => b.size))).toBeLessThan(121 * 1048576)
  await clear(); await importBackup(blobs.reverse()); expect(await db.parts.count()).toBe(2); expect((await getBin('p-r2', ''))!.size).toBe(70 * 1048576)
}, 30000)
