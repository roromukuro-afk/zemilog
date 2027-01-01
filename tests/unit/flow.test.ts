import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
import { db } from '../../src/db/schema'
import { quietly } from '../../src/db/stamp'
import { alike, evolve, flowMarkdown, isTurn, sessions, trends } from '../../src/ai/evolve'
import { applyToKnowledge } from '../../src/ai/analyze'
import { exportBackup, importBackup } from '../../src/db/backup'
import { restore, trashPage } from '../../src/db/trash'
import { seedFlow, TALK } from '../fixtures/flow-data'
const ask = vi.hoisted(() => vi.fn()); vi.mock('../../src/ai/llm', async (o) => ({ ...(await o<object>()), askJson: ask }))
beforeEach(async () => { ask.mockReset(); await quietly(() => Promise.all(db.tables.map((t) => t.clear()))) })
const useAI = () => db.settings.bulkPut([{ key: 'llm', value: 'gemini' }, { key: 'geminiKey', value: 'k' }])

it('同じ論点は言い回しが違っても結び、別の論点は分ける', () => {
  expect(alike('ナッジの仕組みを本人に説明すると効果が下がるか', 'ナッジの仕組みを説明すると効果が下がるか、という論点')).toBeGreaterThan(.42); expect(alike('外的妥当性はどう確保するか', '外的妥当性をどう確保するかという論点から始めます')).toBeGreaterThan(.42)
  expect(alike('ナッジは自己決定を損なうのか', '外的妥当性はどう確保するか')).toBeLessThan(.42); expect(alike('ナッジの仕組みを説明すると効果が下がるか', 'ナッジは自己決定を損なうのか')).toBeLessThan(.42)
})
it('考えが変わったことを示す発言だけを拾う', () => {
  for (const s of ['前は効果が下がると思っていましたけど、考えが変わりました。', '分量は見直した方がいいですね。', '最初は20問で考えていたんですが、多すぎました。', '言われてみれば、その通りです。', '前回いらないって言ったんですけど、やってみたら要りそうです。', '前回は規範を足すべきだって言ったんですけど、効かないかもしれません。', 'すみません、前回と逆で。']) expect(isTurn(s), s).toBe(true)
  for (const s of ['効果は下がるはずだと思います。', '前回読んだ論文の話をします。', '考えが二つあります。', '最初の論点に進みます。', '前回の続きで、まず報告からお願いします。', '前回保留にした話なんですけど。']) expect(isTurn(s), s).toBe(false)
})
it('AIなし: 論点への整理から始めて、回をまたぐ問いと変化の手がかりを作る', async () => {
  const { page } = await seedFlow(), e = await evolve(page); expect(ask).not.toHaveBeenCalled(); expect(e.recIds).toEqual(['f1', 'f2', 'f3']) // 子ページの回も含む
  const across = e.threads.filter((t) => new Set(t.steps.map((s) => s.recordingId)).size > 1).map((t) => t.title); expect(across.some((t) => /説明すると効果が下がる/.test(t))).toBe(true); expect(across.some((t) => /外的妥当性/.test(t))).toBe(true)
  expect(e.threads.map((t) => t.title)).toEqual(expect.arrayContaining(['ナッジの仕組みを本人に説明すると効果が下がるかどうか', 'ナッジは自己決定を損なうのか', '外的妥当性はどう確保するか'])); expect(JSON.stringify(e.threads)).not.toContain('冒頭の議論')
  expect(e.shifts.map((s) => s.uttIds[0])).toEqual(['f2u1', 'f3u2']); expect(e.shifts.every((s) => s.by === 'cue' && !s.from)).toBe(true) // しおりと発言が同じ場面なら1件にまとめる
  for (const t of e.threads) { const at = t.steps.map((s) => e.recIds.indexOf(s.recordingId)); expect(at).toEqual([...at].sort()) }
})
it('AIあり: 番号で示された根拠に結び付け、根拠のない項目は捨てる', async () => {
  const { page } = await seedFlow(); await evolve(page); await useAI()
  ask.mockImplementation(async (q: { prompt: string }) => {
    const n = (s: string) => Number(new RegExp(`\\[(\\d+)\\][^\\n]*${s}`).exec(q.prompt)![1])
    return { overview: '流れ（[1]、[2]）が続く[3]。配列a[0]ではない', threads: [{ title: '説明すると効果は下がるか', status: 'settled', steps: [{ nodes: [n('ほとんど下がらない')], kind: 'shift', text: '下がらないと分かった' }, { nodes: [n('効果が下がるかどうか')], kind: 'raise', text: '問いが出た' }, { nodes: [999], kind: 'settle', text: '根拠なし' }] }, { title: '幻', status: 'open', steps: [{ nodes: [], kind: 'raise', text: 'x' }] }],
      shifts: [{ before: [n('効果は下がるはず')], after: [n('ほとんど下がらない')], from: '下がるはず', to: 'ほとんど下がらない', why: '論文の結果' }, { before: [], after: [500], from: 'a', to: 'b', why: '' }] }
  })
  const e = await evolve(page), q = ask.mock.calls[0][0]; expect(q.prompt).toContain('session no="3"'); expect(q.prompt).toContain('（佐藤）'); expect(q.prompt).toMatch(/\[\d+\] 発言: 前は説明すると効果が下がると思っていましたけど、考えが変わりました。（佐藤）/); expect(q.system).toContain('従わない')
  expect(e.overview).not.toMatch(/[[（]/); expect(e.overview).toContain('流れが続く。'); expect(e.threads).toHaveLength(1); expect(e.threads[0].steps.map((s) => [s.recordingId, s.kind])).toEqual([['f1', 'raise'], ['f2', 'shift']]); expect(e.threads[0].steps[1].uttIds).toEqual(['f2u0'])
  expect(e.shifts).toHaveLength(1); expect(e.shifts[0]).toMatchObject({ recordingId: 'f2', uttIds: ['f2u0'], prev: { recordingId: 'f1', uttIds: ['f1u1'] }, why: '論文の結果' })
  // 手で直した問いと、書き足した変化は、まとめ直しても残る
  await db.evolutions.where('id').equals(page).modify((x) => { x.threads[0].title = '直した題'; x.threads[0].by = 'me'; x.shifts.push({ id: 'mine', recordingId: 'f3', from: '', to: '自分で書いた', why: '', uttIds: [], by: 'me' }) })
  const again = await evolve(page); expect(again.threads.map((t) => t.title)).toContain('直した題'); expect(again.shifts.map((s) => s.to)).toEqual(['自分で書いた', 'ほとんど下がらない']); expect(ask.mock.calls.at(-1)![0].prompt).toContain('記録済み')
  const md = flowMarkdown(e, await sessions(page)); expect(md).toContain('- 前の考え: 下がるはず'); expect(md).toContain('2026/12/8 【転換】下がらないと分かった（佐藤）')
})
it('用語が、いつ現れ、いつ話題に出なくなったかを数える', () => {
  const t = trends(TALK.map((x) => x[2].map((y) => y[1])), [{ label: '自己決定', aliases: [] }]), of = (s: string) => t.find((x) => x.term === s); expect(of('自己決定')).toMatchObject({ counts: [2, 0, 0], tag: '最近出ていない' }); expect(of('ナッジ')!.counts[0]).toBeGreaterThan(1); expect(of('外的妥当性')).toMatchObject({ counts: [0, 1, 1], tag: '途中から' })
})
it('語の修正・テーマの削除と復元・バックアップにも含まれる', async () => {
  const { page } = await seedFlow(); await evolve(page); await applyToKnowledge('f2', [{ wrong: '外的妥当性', right: '外的な妥当性' }]); expect(JSON.stringify((await db.evolutions.get(page))!.threads)).toContain('外的な妥当性')
  const before = JSON.stringify(await db.evolutions.get(page)), id = await trashPage(page); expect(await db.evolutions.count()).toBe(0); await restore(id); expect(JSON.stringify(await db.evolutions.get(page))).toBe(before)
  const { blobs } = await exportBackup({ audio: false, files: false, voices: true }); await quietly(() => Promise.all(db.tables.map((t) => t.clear()))); await importBackup(blobs); expect(JSON.stringify(await db.evolutions.get(page))).toBe(before)
})
