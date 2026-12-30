import { expect, it } from 'vitest'
import fs from 'node:fs'
import { classify, cooccur, draftStructure, extractTerms } from '../../src/ai/terms'
const talk = JSON.parse(fs.readFileSync(new URL('../fixtures/seminar.json', import.meta.url), 'utf8')) as { text: string }[]
it('専門用語を取り出し、一般語を除く', () => {
  const t = extractTerms(talk.map((u) => u.text), 24).map((x) => x.term)
  if (process.env.SHOW) console.log(t.join(' '))
  for (const w of ['ナッジ', '透明性', '自己決定', '外的妥当性']) expect(t).toContain(w)
  for (const w of ['今日', '論文', '結果', '来週']) expect(t).not.toContain(w)
  expect(cooccur(extractTerms(talk.map((u) => u.text), 24), talk.length).length).toBeGreaterThan(5)
})
it('発言の役割を見分ける', () => {
  expect(classify('質問紙の案は、来週までに私が作っておきます。')).toBe('todo')
  expect(classify('説明ありと説明なしの二つの条件を比較することにしましょう。')).toBe('decision')
  expect(classify('本人が選んだと言えるのでしょうか。')).toBe('question')
  expect(classify('でも、多くの人は設定が変えられること自体に気づいていないですよね。')).toBe('counter')
  expect(classify('はい、そうです。')).toBeNull()
})
it('論点・決定・宿題の下書きができる', () => {
  const d = draftStructure(talk)
  if (process.env.SHOW) console.log(JSON.stringify(d, null, 1))
  expect(d.some((x) => x.type === 'issue' && x.children.length)).toBe(true)
  expect(d.filter((x) => x.type === 'todo').length).toBeGreaterThanOrEqual(2)
  expect(d.some((x) => x.type === 'decision')).toBe(true)
})
