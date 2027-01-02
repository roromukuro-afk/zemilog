import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { attachTalk, bringTalk, compareTalk } from '../../src/ai/bring'
import { db, type Utterance } from '../../src/db/schema'
import { quietly } from '../../src/db/stamp'
import { fromBytes, haasDecode, haasFeatures, BLANK } from '../../src/engine/haas'
import { spread } from '../../src/lib/align'
import { differ, hear, likely } from '../../src/lib/ears'
import { parseTalk, timeline } from '../../src/lib/transcript'
import { asksOf, keepPaper, reach } from '../../src/ai/expand'
import { addNode } from '../../src/ui/Nodes'
import { seedFlow } from '../fixtures/flow-data'
beforeEach(() => quietly(async () => { await Promise.all(db.tables.map((t) => t.clear())) }))
const u = (p: Partial<Utterance> = {}): Utterance => ({ id: 'u', recordingId: 'r', start: 0, end: 5, spk: 'S1', text: '外的妥当性が低い', raw: '外的妥当性が低い', low: [], ...p })

it('高精度の聞き取り: 特徴量をそろえ、時間の長さの予測に従って読み進める', async () => {
  const x = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i / 9) * .3), f = haasFeatures(x); expect(f.frames).toBe(100); for (const b of [0, 20, 127]) { const r = [...f.data.subarray(b * 100, (b + 1) * 100)], m = r.reduce((a, c) => a + c) / 100; expect(Math.abs(m)).toBeLessThan(1e-3) }
  // 1コマ目で2字、次は3コマ飛ばす
  const plan: Record<number, [number, number][]> = { 0: [[5, 0], [6, 1]], 1: [[BLANK, 3]], 4: [[7, 2]], 6: [[BLANK, 0]], 7: [[BLANK, 1]] }, seen: number[] = []; let n = 0, at = -1
  const s = await haasDecode(x, { encode: async () => ({ data: Float32Array.from({ length: 1024 * 8 }, (_, i) => i % 8), stride: 8, frames: 8 }), predict: async (t) => t, join: async (fr) => { if (fr[0] !== at) { at = fr[0]; n = 0; seen.push(at) } const [y, d] = plan[at][n++], g = new Float32Array(BLANK + 6); g[y] = 9; g[BLANK + 1 + d] = 9; return g } }, Object.assign([], { 5: '外', 6: '的', 7: '▁妥' })); expect(s).toBe('外的 妥'); expect(seen).toEqual([0, 1, 4, 6, 7]); expect(fromBytes('桜の<0xE8><0x95><0xBE>')).toBe('桜の蕾')
})
it('食い違う所だけを取り出す。書き方だけの違いは数えない', () => {
  const d = (a: string, ...b: string[]) => differ(a, b.map((text, i) => ({ by: (['sense', 'other'] as const)[i], text }))).map((s) => [a.slice(s.start, s.end), s.right])
  expect(d('外敵妥当性が低いと思います。', '外的妥当性が低いと思います')).toEqual([['外敵妥当性', '外的妥当性']]); expect(d('そういう事を言う時、えーと、三回やった。', 'そういうことをいうとき3回やった')).toEqual([]); expect(d('同じです', '同じです')).toEqual([])
  const [s] = differ('外敵妥当性が低い', [{ by: 'haas', text: '外的妥当性が低い' }, { by: 'other', text: '外的妥当性が低い', name: 'Zoom' }]); expect(s.reason).toContain('ほかの2つの聞き取り（高精度、Zoom）')
  const weak = { by: 'sense' as const, text: '概定妥当性が低い' }, [w] = differ('外的妥当性が低い', [weak]); expect(likely(w, 'haas', [weak], [], '')).toBe(false); expect(likely(w, 'haas', [weak], ['概定妥当性'], '')).toBe(true); expect(likely(w, 'sense', [{ ...weak, by: 'haas' }], [], '')).toBe(true)
})
it('より確かな聞き取りなら本文を入れ替えて元を残し、手で直した発言は変えない', () => {
  const a = hear(u({ text: '外敵妥当性が低い', fixes: [{ at: 0, wrong: '外敵', right: '外的', reason: '' }] }), 'haas', '外的妥当性が、低い。', [], 'local'); expect(a).toMatchObject({ text: '外的妥当性が、低い。', by: 'haas', alts: [{ by: 'sense', text: '外敵妥当性が低い' }], fixes: undefined })
  expect(hear(u({ edited: true }), 'haas', '外敵', [], 'local')).toEqual({ alts: [{ by: 'haas', text: '外敵' }] }); expect(hear(u({ by: 'haas' }), 'sense', '外敵', [])).toEqual({ alts: [{ by: 'sense', text: '外敵' }] }); expect(hear(u(), 'haas', '外敵妥当性', [{ wrong: '外敵', right: '外的' }]).text).toBe('外的妥当性'); expect(hear(u(), 'haas', '', [])).toEqual({ alts: undefined })
})
it('区切りの違う文章を、発言ごとに分け直す。長い録音でも短時間で終わる', () => {
  const r = spread(['今日はナッジの話をします。', '外敵妥当性が低いのでは。', 'はい。', '次は質問紙です。'], '今日はナッジの話をします。外的妥当性が低いのでは？\nはい。次は質問紙です。'); expect(r.texts).toEqual(['今日はナッジの話をします。', '外的妥当性が低いのでは？', 'はい。', '次は質問紙です。']); expect(r.like).toBeGreaterThan(.9)
  const parts = Array.from({ length: 1500 }, (_, i) => `第${i}番目の発言で、話題${(i * 7919) % 1000}について${'あいうえおかきくけこ'[i % 10]}と述べました。`), t = Date.now(), big = spread(parts, parts.map((p, i) => (i % 9 ? p : p.replace('述べ', '延べ'))).join('')); expect(Date.now() - t).toBeLessThan(4000); expect(big.texts.filter((x, i) => x.slice(0, 5) === parts[i].slice(0, 5)).length).toBeGreaterThan(1490); expect(spread(parts.slice(0, 50), '全く関係のない文章です。昨日の天気は晴れでした。'.repeat(40)).like).toBeLessThan(.35)
})
it('いろいろなアプリの文字起こしを読む', () => {
  const p = (s: string) => { const t = parseTalk(s); return { ...t, said: t.said.map((x) => [x.who ?? '', x.start ?? null, x.text]) } }
  expect(p('WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\n<v 田中 太郎>始めます。</v>\n\n2\n00:00:05.500 --> 00:00:07.000 align:start\n佐藤: はい')).toEqual({ timed: true, who: ['田中 太郎', '佐藤'], said: [['田中 太郎', 1, '始めます。'], ['佐藤', 5.5, 'はい']] })
  expect(p('1\r\n00:00:01,000 --> 00:00:02,000\r\n一行目\r\n二行目\r\n\r\n2\r\n01:00:03,500 --> 01:00:04,000\r\n次').said).toEqual([['', 1, '一行目 二行目'], ['', 3603.5, '次']])
  expect(p('話者 1 00:12\nナッジの話をします。\n\n話者 2 01:05\n外的妥当性が気になります。\n続きです。').said).toEqual([['話者 1', 12, 'ナッジの話をします。'], ['話者 2', 65, '外的妥当性が気になります。続きです。']])
  expect(p('[00:00:12] 田中: 始めます\n[00:00:20] 佐藤: はい\n[00:00:25] 田中: では').who).toEqual(['田中', '佐藤']); expect(p('田中：始めます\n佐藤：問い: 何でしょう\n田中：はい\n佐藤：では').said[1]).toEqual(['佐藤', null, '問い: 何でしょう'])
  const q = p('問い: ナッジは自律を損なうか\n今日はこの話をしました。'); expect(q.who).toEqual([]); expect(q.timed).toBe(false); expect(p('\n \n').said).toEqual([]); expect(parseTalk('あ'.repeat(70) + '。' + 'い'.repeat(70) + '。' + 'う'.repeat(70) + '。').said.length).toBe(3)
  const t = timeline([{ text: 'あ'.repeat(60) }, { text: 'い'.repeat(60) }], 100); expect(t[1].start).toBeCloseTo(50); expect(t[1].end).toBeCloseTo(100)
})
it('新しい回として残す・録音に付ける・突き合わせる。論点からのつながりは切れない', async () => {
  const { page } = await seedFlow(); await db.members.add({ id: 'm', name: '田中', color: 4, voiceSec: 0, createdAt: 1 }); const t = parseTalk('田中：ナッジの話をします。\n佐藤：はい。\n田中：始めます。\n佐藤：どうぞ。'), id = await bringTalk(t, { title: 'Zoomの回', pageId: page }), r = (await db.recordings.get(id))!; expect(r).toMatchObject({ source: 'text', asr: 'done', duration: 0 }); expect(r.speakers.map((s) => [s.name, s.memberId])).toEqual([['田中', 'm'], ['佐藤', undefined]]); expect(await db.utterances.where('recordingId').equals(id).count()).toBe(4)
  const list = await db.utterances.where('recordingId').equals('f1').sortBy('start'), other = parseTalk(list.map((x) => x.text).join('\n').replace('ナッジ', 'なっち')); expect(await compareTalk('f1', other, 'Zoom')).toBe(list.length); const now = await db.utterances.where('recordingId').equals('f1').sortBy('start'); expect(now.map((x) => x.id)).toEqual(list.map((x) => x.id)); expect(now.map((x) => x.text)).toEqual(list.map((x) => x.text)); expect(now.flatMap((x) => differ(x.text, x.alts!)).map((s) => s.right)).toEqual(['なっち']); await expect(compareTalk('f1', parseTalk('まったく別の話です。昨日は晴れでした。'.repeat(20)), 'x')).rejects.toThrow('別の話')
  await db.recordings.update('f2', { duration: 600, asr: 'none' }); await attachTalk('f2', t); const a = await db.utterances.where('recordingId').equals('f2').sortBy('start'); expect(a.length).toBe(4); expect(a.at(-1)!.end).toBeCloseTo(600); expect((await db.recordings.get('f2'))!.asr).toBe('done')
})
it('広げる: 前の回・文献の関連する箇所と、調べること・次回へ残ったことを見つける', async () => {
  const { page } = await seedFlow(), a = await reach((await db.recordings.get('f1'))!); expect(a.past[0].utt.text).toContain('ナッジ'); expect(a.past.every((p) => p.rec.id !== 'f1' && p.shared.some((t) => t !== '効果'))).toBe(true); expect(a.papers[0]).toMatchObject({ page: 1, ref: { id: 'pA' } }); expect(a.papers.some((p) => p.text.includes('引用文献'))).toBe(false); expect(a.asks.length).toBeGreaterThan(0); for (const x of a.asks) { expect(x.q.split(' ').length).toBeGreaterThan(1); expect(x.q).not.toContain('論点') }
  const rec = (await db.recordings.get('f1'))!, q = await addNode(rec, { type: 'question', text: 'ナッジは自律を損なうのか' }), c = await addNode(rec, { type: 'claim', text: '透明性があれば問題ない' }); await addNode(rec, { type: 'evidence', text: '実験で確かめた', parentId: c }); await addNode(rec, { type: 'todo', text: '論文を読む' }); await addNode(rec, { type: 'todo', text: '済んだ宿題', done: true }); const b = await reach(rec); expect(b.asks[0]).toMatchObject({ text: 'ナッジは自律を損なうのか', why: '答えがまだ出ていません' }); expect(b.asks.some((x) => x.text.includes('透明性があれば'))).toBe(false); expect(b.open.map((n) => n.text)).toEqual(['ナッジは自律を損なうのか', '論文を読む']); await addNode(rec, { type: 'answer', text: '損なわない', parentId: q }); expect((await reach(rec)).open.map((n) => n.text)).toEqual(['論文を読む'])
  expect(asksOf([], [], [])).toEqual([]); expect(asksOf([], [], ['効果'])).toEqual([]); expect(asksOf([], [], ['自己決定'])).toMatchObject([{ q: '自己決定', text: '自己決定' }]); const n = await db.refs.count(), m = { title: '新しい論文の題名について', doi: '10.1/X', year: '2024', authors: ['山田'] }, r = await keepPaper(m, page); expect(r.had).toBe(false); expect(await keepPaper({ ...m, doi: '10.1/x' }, null)).toEqual({ id: r.id, had: true }); expect(await db.refs.count()).toBe(n + 1); expect((await db.refs.get(r.id))!.pageIds).toEqual([page])
})
