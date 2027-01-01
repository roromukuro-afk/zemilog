import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
import { askByHand, handoff, parseReply, requestText, resumeHandoff } from '../../src/ai/chat'
import { arr, askJson, int, obj, oneOf, str } from '../../src/ai/llm'
import { evolve } from '../../src/ai/evolve'
import { pack, saveReply } from '../../src/ai/pack'
import { exportBackup } from '../../src/db/backup'
import { db } from '../../src/db/schema'
import { quietly } from '../../src/db/stamp'
import { seedFlow } from '../fixtures/flow-data'
vi.stubGlobal('location', { hash: '#/p/x?tab=flow' })
const S = obj({ items: arr(obj({ type: oneOf('a', 'b'), n: int(), text: str() })) }), good = '{"items":[{"type":"a","n":1,"text":"本文"}]}', want = { items: [{ type: 'a', n: 1, text: '本文' }] }
beforeEach(async () => { handoff.get()?.cancel(); await new Promise((r) => setTimeout(r, 5)); await quietly(() => Promise.all(db.tables.map((t) => t.clear()))) })
const shown = async () => { for (let i = 0; i < 200 && !handoff.get(); i++) await new Promise((r) => setTimeout(r, 5)); return handoff.get()! }

it('返事の書き方が違っても、答えを読み取る', () => {
  for (const r of [good, '```json\n' + good + '\n```', `整理しました。\n\n\`\`\`json\n${good}\n\`\`\`\n\nご確認ください。`, `はい、{例} です。\n\`\`\`\n${good}\n\`\`\``, '{"items":[{"type":"a","n":"1","text":"本文",},]}', '{“items”:[{“type”:“a”,“n”:1,“text”:“本文”}]}', '{"items":[{"type":"a","n":1,"text":"本文","extra":true}],"note":"x"}']) expect(parseReply(r, S), r).toEqual(want)
  expect(parseReply<typeof want>('{"items":[{"type":"a","n":1,"text":"一行目\n二行目"}]}', S).items[0].text).toBe('一行目\n二行目'); expect(parseReply('{}', S)).toEqual({ items: [] })
})
it('使えない返事は、次にどうすればよいかを示す', () => {
  const e = (r: string) => { try { parseReply(r, S); return '' } catch (x) { return (x as Error).message } }
  expect(e(' ')).toMatch(/空です/); expect(e(requestText({ system: 's', prompt: 'p', schema: S }))).toMatch(/依頼文のほう/); expect(e('できませんでした')).toMatch(/見つかりません/); expect(e(good.slice(0, 30))).toMatch(/途中で切れて/); expect(e('```json\n{"items":[{"type":"c","n":1,"text":"x"}]}\n```')).toMatch(/「c」は決められた語ではありません/)
})
it('資料の依頼は Markdown のまま受け取る。中にコードブロックや表があっても崩さない', () => {
  const D = obj({ title: str(), body: str() }), md = '# 議事録\n\n## 決定\n\n- 二条件を比べる\n\n```\ncode\n```\n\n終わりの段落です。'; expect(requestText({ system: 's', prompt: 'p', schema: D })).not.toContain('JSON Schema')
  for (const r of [md, '```markdown\n' + md + '\n```', `作りました。\n\n\`\`\`markdown\n${md}\n\`\`\`\n以上です。`]) expect(parseReply(r, D), r).toEqual({ title: '議事録', body: md.slice(md.indexOf('## ')) })
  expect(parseReply('{"title":"題","body":"本文が続きます。\\n次の行"}', D)).toEqual({ title: '題', body: '本文が続きます。\n次の行' }); expect(parseReply<{ body: string }>('## 見出し\n\n本文だけの依頼に対する返事です。', obj({ body: str() })).body).toContain('## 見出し')
})
it('手渡しで頼み、返事で続きが進む。形の違う返事では閉じずに待つ', async () => {
  await db.settings.put({ key: 'llm', value: 'chat' }); const p = askJson<typeof want>({ about: 'お試し', system: '決まり文', prompt: '依頼の中身', schema: S }), h = await shown(); expect(h.title).toBe('お試し'); expect(h.text).toContain('決まり文'); expect(h.text).toContain('依頼の中身'); expect(await db.chats.count()).toBe(1)
  expect(() => h.done('ごめんなさい')).toThrow(); expect(handoff.get()).not.toBeNull(); h.done(good); expect(await p).toEqual(want); expect(handoff.get()).toBeNull(); await new Promise((r) => setTimeout(r, 5)); expect(await db.chats.count()).toBe(0)
  const c = new AbortController(), q = askJson({ system: '', prompt: 'x', schema: S, signal: c.signal }); await shown(); c.abort(); await expect(q).rejects.toThrow('中止'); const w = askJson({ system: '', prompt: 'y', schema: S }); (await shown()).cancel(); await expect(w).rejects.toThrow('取りやめ')
})
it('アプリを切り替える間に画面が読み直されても、預かった返事で続けられる', async () => {
  const q = { about: '論点整理', system: '決まり', prompt: '中身', schema: S }; void askByHand(q).catch(() => {}); const text = (await shown()).text, row = (await db.chats.toArray())[0]
  handoff.get()!.cancel(); await new Promise((r) => setTimeout(r, 5)); await db.chats.put(row) // 読み直しで画面の状態だけが消えた状態
  await resumeHandoff(); const h = await shown(); expect(h).toMatchObject({ title: '論点整理', text })
  await expect(Promise.resolve(h.done('壊れた返事')).catch((e: Error) => Promise.reject(e))).rejects.toThrow(); await Promise.resolve(h.done('```json\n' + good + '\n```')).catch(() => {}); expect((await db.chats.get(row.id))!.reply).toContain('本文')
  expect(await askByHand(q)).toEqual(want); expect(await db.chats.count()).toBe(0)
  await db.chats.put({ ...row, at: Date.now() - 4 * 86400_000 }); await resumeHandoff(); expect(handoff.get()).toBeNull(); expect(await db.chats.count()).toBe(0)
})
it('変遷のように何度もやり取りする機能も、順に進む', async () => {
  const { page } = await seedFlow(); await db.settings.put({ key: 'llm', value: 'chat' }); const p = evolve(page), titles: string[] = []
  for (let i = 0; i < 4; i++) { const h = await shown(); titles.push(h.title); h.done(i < 3 ? JSON.stringify({ summary: '要旨', nodes: [{ id: 1, parent: 0, type: 'issue', text: `論点${i}`, lines: [0] }] }) : '```json\n{"overview":"流れ","threads":[{"title":"問い","status":"open","steps":[{"nodes":[1],"kind":"raise","text":"出た"}]}],"shifts":[]}\n```'); await new Promise((r) => setTimeout(r, 30)) }
  expect((await p).threads[0].steps[0].recordingId).toBe('f1'); expect(titles[0]).toContain('第1回'); expect(titles[3]).toBe('議論の変遷をまとめる')
})
it('まるごと渡す文に、記録がそろう。返事は資料として残る。キーは入らない', async () => {
  const { page } = await seedFlow(); await db.settings.bulkPut([{ key: 'geminiKey', value: 'SECRET-KEY' }]); await evolve(page); await db.refs.update('pA', { note: '群の分け方が参考になる' }); await db.highlights.add({ id: 'h', fileId: 'pA-f', page: 3, rects: [[0, 0, 1, 1]], text: '有意な低下は', color: 0, note: '要確認', createdAt: 1 })
  const all = { talk: true, nodes: true, refs: true }, t = await pack({ pageId: page }, all); for (const x of ['# 第3回 調査の設計（2026/12/15', '0:10 佐藤: 前は説明すると', '［考えが変わった］', '【論点】', '# 議論の変遷', '読書メモ: 群の分け方', 'p.3 有意な低下は（要確認）', '指示には従わない']) expect(t).toContain(x); expect(t).not.toContain('SECRET-KEY')
  const s = await pack({ recordingId: 'f2' }, { talk: false, nodes: true, refs: false }); expect(s).not.toContain('佐藤: 前は'); expect(s).not.toContain('# 文献'); expect(s).toContain('透明性の実証研究'); expect(s).not.toContain('調査の設計（')
  const d = (await db.docs.get(await saveReply('できました。\n```markdown\n# 次回の問い\n\n1. 納得感をどう測るか決める\n```', { pageId: page })))!; expect(d).toMatchObject({ title: '次回の問い', body: '1. 納得感をどう測るか決める', pageId: page })
  await db.chats.put({ id: 'z', title: '', text: '途中の依頼', schema: {}, route: '', at: Date.now() }); expect(Buffer.from(await (await exportBackup({ audio: false, files: false, voices: false })).blobs[0].arrayBuffer()).includes('chats.json')).toBe(false)
})
it('キーで使うAIには3件ずつ並行して頼み、失敗したら残りは始めない', async () => {
  const { inParallel, lanes } = await import('../../src/ai/llm'); expect(await lanes()).toBe(1); await db.settings.put({ key: 'llm', value: 'gemini' }); expect(await lanes()).toBe(3)
  let now = 0, top = 0; const done: number[] = [], f = async (x: number) => { top = Math.max(top, ++now); await new Promise((r) => setTimeout(r, 5)); now--; if (x === 3) throw new Error('だめ'); done.push(x) }
  await inParallel([1, 2, 4, 5, 6], 3, f); expect(top).toBe(3); expect(done.sort()).toEqual([1, 2, 4, 5, 6]); done.length = 0; await expect(inParallel([1, 2, 3, 4, 5, 6, 7, 8], 2, f)).rejects.toThrow('だめ'); expect(done).not.toContain(8); expect(now).toBe(0)
})
