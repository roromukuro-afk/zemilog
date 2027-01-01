import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
import { db, type Ref } from '../../src/db/schema'
import { quietly } from '../../src/db/stamp'
import { cellKey, citations, compare, fillCells, locate, newReview, sourceOf, termTable, toCsv, writeReview } from '../../src/ai/review'
import { restore, trashPage, trashReview } from '../../src/db/trash'
import { seedFlow } from '../fixtures/flow-data'
const ask = vi.hoisted(() => vi.fn()); vi.mock('../../src/ai/llm', async (o) => ({ ...(await o<object>()), askJson: ask }))
const IDS = ['pA', 'pB', 'pC'], make = async () => { const { page } = await seedFlow(), r = newReview({ pageId: page, title: '比較', refIds: IDS }); await db.reviews.add(r); return { id: r.id, page } }, refs = async () => (await db.refs.bulkGet(IDS)) as Ref[]
beforeEach(async () => { ask.mockReset(); await quietly(() => Promise.all(db.tables.map((t) => t.clear()))) })
const useAI = () => db.settings.bulkPut([{ key: 'llm', value: 'gemini' }, { key: 'geminiKey', value: 'k' }])

it('引用が原文にあるかを照合し、ページを返す。改行・全角半角・ページまたぎは許し、作り話は通さない', () => {
  const p = [{ fileId: 'f', page: 1, text: 'これは 序論の\n文章です。効果は１２％' }, { fileId: 'f', page: 2, text: '下がった。We found no signi-\nficant change (p < .05).' }]
  expect(locate('これは序論の文章です', p)?.page).toBe(1); expect(locate('We found no significant change', p)?.page).toBe(2); expect(locate('効果は12%下がった', p)?.page).toBe(1); expect(locate('効果は大きく上がった', p)).toBeNull(); expect(locate('効果', p)).toBeNull()
})
it('AIなし: 本文の文をそのまま抜き出し、ページを付ける。本文のない文献は空のまま知らせる', async () => {
  const { id } = await make(), r = await fillCells(id), c = (await db.reviews.get(id))!.cells; expect(ask).not.toHaveBeenCalled(); expect(r.empty.map((x) => x.id)).toEqual(['pC'])
  expect(c['pA:aim']).toMatchObject({ page: 1, by: 'cue' }); expect(c['pA:aim'].text).toContain('目的とする'); expect(c['pA:method'].page).toBe(2); expect(c['pA:data'].text).toContain('182名'); expect(c['pA:result'].text).toContain('有意な低下は見られなかった'); expect(c['pA:limit'].text).toContain('限界')
  expect(c['pB:result'].text).toContain('わずかに弱まる'); expect(c['pB:limit'].text).toContain('今後の課題'); expect(Object.keys(c).some((k) => k.startsWith('pC') || k.endsWith(':use'))).toBe(false)
})
it('AIあり: 空欄だけを埋め、原文にない引用は付けずに印を残す', async () => {
  const { id } = await make(); await useAI(); await db.reviews.where('id').equals(id).modify((r) => { r.cells['pA:aim'] = { text: '自分の記入', by: 'me', ok: true } })
  ask.mockImplementation(async (q: { prompt: string }) => ({ cells: q.prompt.includes('182名') ? [{ col: 'data', text: '患者182名', quote: '患者182名を無作為に3群に分け' }, { col: 'result', text: '効果は倍増', quote: '効果は二倍になった' }, { col: 'limit', text: '', quote: '' }] : [{ col: 'data', text: '大学生412名', quote: '大学生４１２名を対象に' }] }))
  const r = await fillCells(id), c = (await db.reviews.get(id))!.cells; expect(ask).toHaveBeenCalledTimes(2); expect(ask.mock.calls[0][0].prompt).not.toContain('- aim:'); expect(ask.mock.calls[0][0].prompt).toContain('ナッジの透明性')
  expect(r).toMatchObject({ filled: 3, lost: 1 }); expect(c['pA:aim'].text).toBe('自分の記入'); expect(c['pA:data']).toMatchObject({ page: 2, fileId: 'pA-f' }); expect(c['pA:result']).toMatchObject({ lost: true }); expect(c['pA:result'].quote).toBeUndefined(); expect(c['pA:limit']).toMatchObject({ none: true, text: '' }); await fillCells(id); expect(ask).toHaveBeenCalledTimes(2); // 読み終えた文献を何度も聞き直さない
   expect(c['pB:data'].page).toBe(2)
})
it('比べた結果は、根拠の文献を確かめてから残す。自分の書き込みは消さない', async () => {
  const { id } = await make(); await fillCells(id); await useAI(); await db.reviews.where('id').equals(id).modify((r) => { r.findings = [{ id: 'mine', kind: 'gap', text: '自分の気づき', refIds: [], by: 'me' }] })
  ask.mockResolvedValue({ findings: [{ kind: 'differ', text: '文献1は低下なし、文献[2]は低下あり。文献2件で結果が分かれる', papers: [1, 2] }, { kind: 'agree', text: '1件だけの一致', papers: [1] }, { kind: 'gap', text: '日本の調査がない', papers: [2, 99] }] }); expect(await compare(id)).toBe(2)
  expect((await db.reviews.get(id))!.findings.map((f) => [f.text, f.refIds])).toEqual([['自分の気づき', []], ['架空・見本 2015は低下なし、見本 2019は低下あり。文献2件で結果が分かれる', ['pA', 'pB']], ['日本の調査がない', ['pB']]])
  ask.mockResolvedValue({ body: '## 透明性と効果\n\n結果は分かれる（架空・見本 2015）。' }); const d = (await db.docs.get(await writeReview(id)))!; expect(d.body).toContain('## 透明性と効果'); expect(d.body).toMatch(/\| 文献 \| 目的・問い \| 方法 \| 対象・データ \|/); expect(d.body).toContain('## 参考文献'); expect(ask.mock.calls.at(-1)![0].prompt).toContain('（架空・見本 2015）')
})
it('文献どうしの引用関係と、用語の出方を本文から調べる', async () => {
  await make(); const s = await Promise.all((await refs()).map(sourceOf)); expect(citations(s)).toEqual([{ from: 'pB', to: 'pA' }]); const t = termTable(s, [{ label: '透明性', aliases: [] }]); expect(t.find((x) => x.term === 'ナッジ')!.counts[0]).toBeGreaterThan(1); expect(t.every((x) => x.counts.filter(Boolean).length >= 2)).toBe(true)
})
it('表計算ソフト用の書き出しは、数式として動く文字を無害にする', async () => {
  const { id } = await make(), r = (await db.reviews.get(id))!; r.cells[cellKey('pA', 'aim')] = { text: '=1+1', quote: '原文"です"', page: 3, by: 'me' }; const csv = toCsv(r, await refs()); expect(csv.startsWith('\ufeff"文献","年","題名","目的・問い"')).toBe(true); expect(csv).toContain(`"'=1+1","原文""です""（p.3）"`)
})
it('比較表とテーマを消して戻しても、つながりが元に戻る', async () => {
  const { id, page } = await make(), a = await trashReview(id); expect(await db.reviews.count()).toBe(0); await restore(a); const b = await trashPage(page); expect((await db.reviews.get(id))!.pageId).toBeNull(); await restore(b); expect((await db.reviews.get(id))!.pageId).toBe(page)
})
