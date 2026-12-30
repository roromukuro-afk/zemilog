import { expect, it } from 'vitest'
import { toCues, toSrt, toVtt, width, type SubOptions } from '../../src/lib/subtitle'
const o: SubOptions = { line: 20, names: 'change', fillers: true }
const long = 'えーと、前回読んだ論文では、デフォルト設定を変えるだけで、年金の加入率が大きく上がるという結果が報告されていました。その結果は面白いんですけど、本人が選んだと言えるのでしょうか。'
it('長い発言を、2行・上限以内に分け、文字も時間も欠かさない', () => {
  for (const line of [14, 20, 28]) {
    const c = toCues([{ start: 10, end: 30, name: '田中', text: long }], { ...o, line, names: 'none' }); expect(c.length).toBeGreaterThan(2)
    for (const x of c) { const l = x.text.split('\n'); expect(l.length).toBeLessThanOrEqual(2); l.forEach((s) => expect(width(s)).toBeLessThanOrEqual(line)) }
    const bare = (s: string) => s.replace(/[\s、。]/g, ''); expect(bare(c.map((x) => x.text).join(''))).toBe(bare(long).replace('えーと', '')); expect(c[0].start).toBe(10); expect(c.at(-1)!.end).toBeCloseTo(30, 1)
    c.slice(1).forEach((x, i) => { expect(x.start).toBeGreaterThanOrEqual(c[i].end - 1e-9); expect(x.text).not.toMatch(/^[、。ーっ？]/) })
  }
})
it('話者名は、変わったときだけ・毎回・なしを選べる', () => {
  const s = [{ start: 0, end: 2, name: '田中', text: 'はい。' }, { start: 3, end: 5, name: '田中', text: 'そうです。' }, { start: 6, end: 8, name: '鈴木', text: 'なるほど。' }], t = (names: SubOptions['names']) => toCues(s, { ...o, names }).map((c) => c.text)
  expect(t('change')).toEqual(['田中：はい', 'そうです', '鈴木：なるほど']); expect(t('all')).toEqual(['田中：はい', '田中：そうです', '鈴木：なるほど']); expect(t('none')).toEqual(['はい', 'そうです', 'なるほど'])
})
it('声が重なっても表示は重ねず、一瞬の発言は読める長さにのばす', () => {
  const c = toCues([{ start: 0, end: 6, name: 'a', text: 'でも多くの人は気づいていないですよね' }, { start: 4, end: 4.2, name: 'b', text: 'うん' }, { start: 20, end: 20.1, name: 'a', text: 'はい' }, { start: 30, end: 31, name: 'a', text: 'えーと' }], { ...o, names: 'none' })
  expect(c.map((x) => [x.start, +x.end.toFixed(1)])).toEqual([[0, 4], [4, 5.2], [20, 21.2]]) // 「えーと」だけの発言は出さない
})
it('SRT と VTT の書式。1時間を超えても、記号が入っても崩れない', () => {
  const c = [{ start: 3661.2345, end: 3663, text: '田中：p < .05 & n > 30\n二行目' }, { start: 3663, end: 3664.9999, text: 'はい' }]
  expect(toSrt(c)).toBe('1\r\n01:01:01,235 --> 01:01:03,000\r\n田中：p < .05 & n > 30\r\n二行目\r\n\r\n2\r\n01:01:03,000 --> 01:01:05,000\r\nはい\r\n')
  expect(toVtt(c)).toBe('WEBVTT\n\n01:01:01.235 --> 01:01:03.000\n田中：p &lt; .05 &amp; n &gt; 30\n二行目\n\n01:01:03.000 --> 01:01:05.000\nはい\n')
})
