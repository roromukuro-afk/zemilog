import 'fake-indexeddb/auto'
import fs from 'node:fs'
import { beforeEach, expect, it } from 'vitest'
import { db, uid, type Segment } from '../../src/db/schema'
import { getSettings } from '../../src/db/settings'
import { quietly } from '../../src/db/stamp'
import { newRecording, addPage, movePage, subtree, childrenOf } from '../../src/db/ops'
import { applyRulesToAll, assemble, linkSpeakers, matchMembers, retidy } from '../../src/ai/transcribe'
import { applyToKnowledge, buildNetwork, mergeConcepts, structure, relinkConcept } from '../../src/ai/analyze'
import { createDoc } from '../../src/ai/docs'
import { cluster } from '../../src/engine/cluster'
import { parseTranscription } from '../../src/ai/gemini'
import { exportBackup, importBackup } from '../../src/db/backup'
import { trashPage } from '../../src/db/trash'
const out = JSON.parse(fs.readFileSync(new URL('../fixtures/engine-output.json', import.meta.url), 'utf8')) as Segment['result']
const jitter = (v: number[], s: number) => v.map((x, i) => x + Math.sin(i * 7.3 + s) * 0.012)
beforeEach(async () => { await quietly(() => Promise.all(db.tables.map((t) => t.clear()))) })
async function seed(pageId: string | null = null) {
  const r = newRecording({ title: '第3回', pageId, duration: 117 })
  await db.recordings.add(r)
  await db.segments.add({ id: 's0', recordingId: r.id, partId: 'p', start: 0, end: 117, result: out })
  return r.id
}
it('クラスタリング: 同じ窓の話者は混ぜず、人数の上限を守る', () => {
  const a = [1, 0, 0], b = [0, 1, 0], c = [0, .2, 1]
  expect(cluster([a, b, a, c, b], { threshold: .5 })).toEqual([0, 1, 0, 2, 1])
  expect(new Set(cluster([a, b, c], { threshold: .5, maxClusters: 2 })).size).toBe(2)
  expect(cluster([a, a], { threshold: .5, group: ['w', 'w'] })).toEqual([0, 1])
})
it('区間をまたいで同じ話者をつなぐ（区間ごとに番号が入れ替わっても）', () => {
  const [a, b, c] = out.centroids as number[][]
  const s = (id: string, cs: number[][]) => ({ id, result: { utts: cs.map((_, k) => ({ start: k, end: k + 1, k, text: 'x', low: [] })), centroids: cs, seconds: cs.map(() => 30) } })
  const { map, speakers } = linkSpeakers([s('x', [a, b, c]), s('y', [jitter(c, 1), jitter(a, 2)]), s('z', [jitter(b, 3)])])
  expect(speakers).toHaveLength(3)
  expect(map.get('y:1')).toBe(map.get('x:0')); expect(map.get('y:0')).toBe(map.get('x:2')); expect(map.get('z:0')).toBe(map.get('x:1'))
})
it('覚えた声に名前を付け、似ていない声には付けない', async () => {
  const [a, b] = out.centroids as number[][]
  const sp = [{ id: 'S1', color: 0, seconds: 30, centroid: a }, { id: 'S2', color: 1, seconds: 30, centroid: b }] as Parameters<typeof matchMembers>[0]
  matchMembers(sp, [{ id: 'm', name: '佐藤', color: 4, voice: jitter(b, 5) }])
  expect(sp[1].name).toBe('佐藤'); expect(sp[0].name).toBeUndefined()
})
it('学習した修正が次の文字起こしに反映され、低信頼の位置も保たれる', async () => {
  await db.rules.bulkAdd([{ id: uid(), wrong: 'ナッチ', right: 'ナッジ', pageId: null, hits: 0, enabled: true, createdAt: 1 }, { id: uid(), wrong: '自主済み', right: '自主ゼミ', pageId: 'other', hits: 0, enabled: true, createdAt: 1 }])
  const id = await seed()
  await assemble(id)
  const us = await db.utterances.where('recordingId').equals(id).sortBy('start')
  expect(us[0].text).toContain('ナッジと自己決定'); expect(us[0].raw).toContain('ナッチ')
  expect(us[0].text).toContain('自主済み') // 他テーマ専用の修正は使わない
  expect(us.map((u) => u.text).join('')).not.toMatch(/で、すね|ござ。/)
  expect((await db.rules.where('wrong').equals('ナッチ').first())!.hits).toBeGreaterThan(1)
  for (const u of us) for (const [a, b] of u.low) expect(u.text.slice(a, b).trim().length).toBeGreaterThan(0)
  expect((await db.recordings.get(id))!.speakers).toHaveLength(3)
})
it('整形しても低信頼の語を追える', () => {
  const r = retidy('そこが今日の論点で、すねナッチの追出する', [[12, 14], [16, 17]])
  expect(r.low.map(([a, b]) => r.text.slice(a, b))).toEqual(['ナッ', '追'])
})
it('AIなしで論点・つながり・議事録を作り、統合できる', async () => {
  const p = await addPage(null, 'ナッジと自己決定'), id = await seed(p)
  await db.rules.add({ id: uid(), wrong: 'ナッチ', right: 'ナッジ', pageId: null, hits: 0, enabled: true, createdAt: 1 })
  await assemble(id)
  const rec = (await db.recordings.get(id))!
  const s = await structure(rec)
  expect(s.ai).toBe(false); expect(s.count).toBeGreaterThan(8)
  await db.nodes.add({ id: 'mine', recordingId: id, pageId: p, parentId: null, type: 'claim', text: '手で足した', uttIds: [], order: 99, origin: 'manual' })
  await structure(rec); expect(await db.nodes.get('mine')).toBeTruthy()
  const n = await buildNetwork(rec); expect(n.concepts).toBeGreaterThan(5)
  const cs = await db.concepts.toArray(), nudge = cs.find((c) => c.label === 'ナッジ')!, tr = cs.find((c) => c.label === '透明性')!
  expect(nudge && tr).toBeTruthy()
  await mergeConcepts(tr.id, nudge.id)
  expect((await db.concepts.get(nudge.id))!.aliases).toContain('透明性')
  expect(await db.edges.filter((e) => e.from === tr.id || e.to === tr.id).count()).toBe(0)
  await relinkConcept(nudge.id)
  const d = (await db.docs.get(await createDoc('minutes', { recordingId: id })))!
  expect(d.body).toMatch(/## 決定事項[\s\S]*比較する[\s\S]*## 宿題[\s\S]*- \[ \]/)
  expect((await db.docs.get(await createDoc('note', { pageId: p })))!.body).toContain('第3回')
})
it('ページの親子: 循環を拒み、削除しても録音は残る', async () => {
  const a = await addPage(null, 'A'), b = await addPage(a, 'B'), c = await addPage(b, 'C')
  await expect(movePage(a, c)).rejects.toThrow()
  await movePage(c, a)
  const ps = await db.pages.toArray(); expect(childrenOf(ps, a).map((p) => p.title)).toEqual(['B', 'C']); expect(subtree(ps, a)).toHaveLength(3)
  const id = await seed(b); await trashPage(a)
  expect(await db.pages.count()).toBe(0); expect((await db.recordings.get(id))!.pageId).toBeNull()
})
it('Gemini の応答を発言に区切る', () => {
  const w = (word: string, s: number, e: number) => ({ word, startOffset: `${s}s`, endOffset: `${e}s` })
  const r = parseTranscription({ candidates: [{ content: { parts: [
    { audioTranscription: { text: '始めます。今日は', speakerLabel: 'spk_1', words: [w('始めます。', 0.2, 1), w('今日は', 3, 3.6), w('deep', 3.6, 3.9), w('learning', 4, 4.4)] } },
    { audioTranscription: { text: 'はい', speakerLabel: 'spk_2', words: [w('はい', 1.5, 1.9)] } }] } }] }, 10)
  expect(r).toEqual([{ start: .2, end: 1, spk: 'spk_1', text: '始めます。' }, { start: 1.5, end: 1.9, spk: 'spk_2', text: 'はい' }, { start: 3, end: 4.4, spk: 'spk_1', text: '今日はdeep learning' }])
  expect(parseTranscription({ candidates: [{ content: { parts: [{ text: '時刻なし' }, { text: '二人目です' }] } }] }, 9)[1].start).toBeGreaterThan(3)
})
it('バックアップ: APIキーと声の特徴を含めず、別の端末で元に戻せる', async () => {
  await db.settings.bulkPut([{ key: 'geminiKey', value: 'SECRET' }, { key: 'bitrate', value: 32000 }])
  await db.members.add({ id: 'm', name: '佐藤', color: 0, voice: [1, 2], voiceSec: 9, createdAt: 1 })
  const id = await seed(await addPage(null, 'T')); await assemble(id)
  await db.parts.add({ id: 'p', recordingId: id, idx: 0, offset: 0, duration: 1, mime: 'audio/webm', size: 3, state: 'closed', blob: new Blob([new Uint8Array([1, 2, 3])]) })
  const { blobs: [z] } = await exportBackup({ audio: true, files: true, voices: false })
  expect(Buffer.from(await z.arrayBuffer()).includes('SECRET')).toBe(false)
  await quietly(() => Promise.all(db.tables.map((t) => t.clear())))
  expect(await importBackup(z)).toMatchObject({ recordings: 1, pages: 1 })
  expect(await db.settings.get('geminiKey')).toBeUndefined(); expect((await getSettings()).bitrate).toBe(32000)
  expect((await db.members.get('m'))!.voice).toBeUndefined(); expect(await db.utterances.count()).toBeGreaterThan(10); expect((await db.parts.get('p'))!.size).toBe(3)
})

it('覚えた修正は、作成済みの論点と用語にも及ぶ', async () => {
  const id = await seed(); await assemble(id)
  const rec = (await db.recordings.get(id))!
  await structure(rec); await buildNetwork(rec)
  expect((await db.concepts.toArray()).some((c) => c.label === 'ナッチ')).toBe(true)
  await applyToKnowledge(id, [{ wrong: 'ナッチ', right: 'ナッジ' }])
  expect((await db.concepts.toArray()).map((c) => c.label)).toContain('ナッジ'); expect((await db.nodes.toArray()).some((n) => n.text.includes('ナッチ'))).toBe(false)
})

it('テーマ用の修正は子ページの録音に効き、過去の文字起こしにも反映できる', async () => {
  const a = await addPage(null, 'A'), b = await addPage(a, 'B'), other = await addPage(null, 'X')
  const id = await seed(b); await assemble(id); await db.recordings.update(id, { asr: 'done' })
  await db.rules.bulkAdd([{ id: 'r1', wrong: 'ナッチ', right: 'ナッジ', pageId: a, hits: 0, enabled: true, createdAt: 1 }, { id: 'r2', wrong: '自主済み', right: '自主ゼミ', pageId: other, hits: 0, enabled: true, createdAt: 1 }])
  expect(await applyRulesToAll()).toBeGreaterThan(2)
  const t = (await db.utterances.toArray()).map((u) => u.text).join('')
  expect(t).not.toContain('ナッチ'); expect(t).toContain('自主済み'); expect((await db.rules.get('r1'))!.hits).toBeGreaterThan(2); expect(await applyRulesToAll()).toBe(0)
})
