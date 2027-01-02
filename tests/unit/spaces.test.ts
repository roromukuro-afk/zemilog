import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { exportBackup, importBackup, peekBackup } from '../../src/db/backup'
import { getBin, putBin } from '../../src/db/bin'
import { addPage, emptyRef } from '../../src/db/ops'
import { db, uid } from '../../src/db/schema'
import { getSettings, setSetting, shareSettings } from '../../src/db/settings'
import { dbName, listSpaces, MAIN, recoverSpaces, shared } from '../../src/db/spaces'
import { quietly } from '../../src/db/stamp'
import { createSpace, dropSpace, editSpace, eraseSpace, moveTheme, reviveSpace, statOf, within } from '../../src/db/workspace'
import { upsertConcept } from '../../src/ai/analyze'
import { seedFlow } from '../fixtures/flow-data'
beforeEach(async () => { for (const s of await shared.spaces.toArray()) await eraseSpace(s.id); await Promise.all(shared.tables.map((t) => t.clear())); await quietly(() => Promise.all(db.tables.map((t) => t.clear()))) })
const part = async (rec: string, size = 9_000_000) => { await db.parts.add({ id: `p-${rec}`, recordingId: rec, idx: 0, offset: 0, duration: 10, mime: 'audio/mp4', size, state: 'closed' }); await putBin(`p-${rec}`, new Blob([new Uint8Array(size).fill(7)])) }

it('ワークスペースは互いに見えず、共通の設定だけを分け合う', async () => {
  await seedFlow(); await setSetting('geminiKey', 'KEY'); await setSetting('llm', 'gemini'); await db.members.add({ id: 'm', name: '田中', color: 0, voiceSec: 0, createdAt: 1 }); await db.rules.bulkAdd([{ id: 'r1', wrong: 'a', right: 'b', pageId: null, hits: 0, enabled: true, createdAt: 1 }, { id: 'r2', wrong: 'c', right: 'd', pageId: 'x', hits: 0, enabled: true, createdAt: 1 }])
  const a = await createSpace({ name: '個人研究', color: 3 }), b = await createSpace({ name: 'ゼミB', color: 1, people: true }); expect((await listSpaces()).map((s) => s.name)).toEqual(['マイワークスペース', '個人研究', 'ゼミB'])
  expect(await statOf(a.id)).toEqual({ recordings: 0, pages: 0, waiting: 0, sync: false }); expect((await statOf(MAIN)).recordings).toBe(3); expect(await within(a.id, (d) => d.members.count())).toBe(0); expect(await within(b.id, async (d) => [await d.members.count(), (await d.rules.toArray()).map((r) => r.id)])).toEqual([1, ['r1']])
  expect((await db.settings.toArray()).some((r) => r.key === 'geminiKey')).toBe(false); expect((await shared.settings.get('geminiKey'))!.value).toBe('KEY'); expect(await within(a.id, async (d) => (await d.settings.get('llm'))!.value)).toBe('gemini') // 使い方は写し、キーは共通の置き場所に1つだけ
  expect(await getSettings()).toMatchObject({ geminiKey: 'KEY', llm: 'gemini' })
})
it('以前の版の設定を引き継ぎ、共通の設定は共通の置き場所へ写す', async () => {
  await db.settings.bulkPut([{ key: 'theme', value: 'dark' }, { key: 'claudeKey', value: 'C' }, { key: 'engine', value: 'gemini' }]); expect(await getSettings()).toMatchObject({ theme: 'dark', claudeKey: 'C', engine: 'gemini' }); await shareSettings(); expect((await shared.settings.toArray()).map((r) => r.key).sort()).toEqual(['claudeKey', 'theme']); await setSetting('theme', 'light'); expect((await getSettings()).theme).toBe('light'); await shareSettings(); expect((await getSettings()).theme).toBe('light')
})
it('削除は30日間取り消せ、最初のものは消せない。一覧が失われても中身を拾い直す', async () => {
  const a = await createSpace({ name: '個人研究', color: 3 }); await editSpace(a.id, { name: '博論' }); await dropSpace(a.id); expect((await listSpaces()).map((s) => s.id)).toEqual([MAIN]); await reviveSpace(a.id); expect((await listSpaces()).map((s) => s.name)).toContain('博論'); await dropSpace(MAIN); await expect(dropSpace(a.id)).rejects.toThrow('最後の1つ'); await reviveSpace(MAIN)
  await shared.spaces.clear(); await recoverSpaces((id) => within(id, async (d) => (await d.settings.get('spaceInfo'))?.value as { name: string })); expect((await listSpaces()).find((s) => s.id === a.id)).toMatchObject({ name: '博論' }); await eraseSpace(a.id); expect((await indexedDB.databases()).some((x) => x.name === dbName(a.id))).toBe(false)
})
it('テーマを録音・文献・論点・用語ごと移す。ほかでも使う文献と用語は元にも残す', async () => {
  const { page } = await seedFlow(); for (const r of ['f1', 'f2', 'f3']) await part(r); const other = await addPage(null, '別のテーマ'); await db.refs.update('pB', { pageIds: [page, other] }); await db.refs.add(emptyRef({ id: 'lone', title: '無関係' })); await db.nodes.add({ id: 'n1', recordingId: 'f1', pageId: page, parentId: null, type: 'issue', text: '論点', uttIds: ['f1u0'], order: 1, origin: 'manual' }); await db.docs.add({ id: 'd1', pageId: page, recordingId: null, template: 'note', title: 'ノート', body: '', createdAt: 1, updatedAt: 1 }); await db.recordings.update('f1', { participants: ['m'] }); await db.members.add({ id: 'm', name: '田中', color: 0, voiceSec: 0, createdAt: 1 })
  const c = await upsertConcept('ナッジ'), c2 = await upsertConcept('透明性'); await db.mentions.bulkAdd([{ id: `${c.id}:f1`, conceptId: c.id, kind: 'recording', targetId: 'f1', uttIds: [], count: 1 }, { id: `${c2.id}:f1`, conceptId: c2.id, kind: 'recording', targetId: 'f1', uttIds: [], count: 1 }]); await db.edges.add({ id: 'e', from: c.id, to: c2.id, label: '', origin: 'manual', weight: 1 })
  const to = await createSpace({ name: '移し先', color: 2 }); await within(to.id, async (d) => { await d.concepts.add({ ...c, id: 'there', label: 'ナッジ' }); await d.pages.add({ ...(await db.pages.get(other))!, id: 'old', order: 5 }) }); const sub = (await db.pages.toArray()).find((p) => p.title === '調査の設計')!
  expect(await moveTheme(page, to.id)).toEqual({ recordings: 3, refs: 3 })
  await within(to.id, async (d) => { expect((await d.pages.get(page))).toMatchObject({ parentId: null, order: 6 }); expect((await d.pages.get(sub.id))!.parentId).toBe(page); expect(await d.recordings.count()).toBe(3); expect(await d.utterances.count()).toBe(16); expect((await getBin('p-f2', 'audio/mp4', d))!.size).toBe(9_000_000); expect((await d.refs.get('pB'))!.pageIds).toEqual([page]); expect(await d.refs.get('lone')).toBeUndefined(); expect((await d.files.get('pA-f'))!.text).toContain('182名'); expect(await d.members.count()).toBe(1); expect(await d.docs.count()).toBe(1); expect((await d.mentions.where('targetId').equals('f1').toArray()).map((m) => m.conceptId).sort()).toEqual([c2.id, 'there'].sort()); expect((await d.edges.toArray())[0].from).toBe('there') })
  expect((await db.pages.toArray()).map((p) => p.title)).toEqual(['別のテーマ']); expect(await db.recordings.count()).toBe(0); expect(await db.utterances.count()).toBe(0); expect((await db.refs.toArray()).map((r) => [r.id, r.pageIds]).sort()).toEqual([['lone', []], ['pB', [other]]]); expect(await getBin('p-f2', '')).toBeNull(); expect(await getBin('pB-f', '')).not.toBeNull(); expect(await getBin('pA-f', '')).toBeNull(); expect(await db.tombs.count()).toBe(0)
})
it('複製なら元はそのまま。録音中・文字起こし中・写しきれないときは動かさない', async () => {
  const { page } = await seedFlow(); await part('f1'); const to = await createSpace({ name: '移し先', color: 2 }); await moveTheme(page, to.id, { keep: true }); expect(await db.recordings.count()).toBe(3); expect((await statOf(to.id)).recordings).toBe(3)
  await db.recordings.update('f1', { asr: 'running' }); await expect(moveTheme(page, to.id)).rejects.toThrow('文字起こし中'); await db.recordings.update('f1', { asr: 'done', status: 'recording' }); await expect(moveTheme(page, to.id)).rejects.toThrow('録音中'); await db.recordings.update('f1', { status: 'saved' })
  const real = db.bin.get.bind(db.bin); let n = 0; db.bin.get = (async (k: [string, number]) => (++n === 2 ? undefined : real(k))) as typeof db.bin.get; const t2 = await createSpace({ name: '容量不足', color: 1 }); await expect(moveTheme(page, t2.id)).rejects.toThrow('元のデータを残して'); db.bin.get = real; expect(await db.recordings.count()).toBe(3); expect((await getBin('p-f1', ''))!.size).toBe(9_000_000)
})
it('バックアップは、どのワークスペースのものかを覚えている', async () => {
  await seedFlow(); await setSetting('theme', 'dark'); await setSetting('geminiKey', 'SECRET'); const s = { id: uid(), name: '個人研究', color: 3 }, { blobs } = await exportBackup({ audio: false, files: false, voices: true }, undefined, db, s), f = new File(blobs, 'a.zip'); expect((await peekBackup([f]))[0].space).toEqual(s); expect(Buffer.from(await blobs[0].arrayBuffer()).includes('SECRET')).toBe(false)
  const old = (await exportBackup({ audio: false, files: false, voices: true })).blobs; expect((await peekBackup([new File(old, 'b.zip')]))[0].space).toBeNull(); await createSpace(s); await shared.settings.clear(); await within(s.id, (d) => importBackup(f, d)); expect((await statOf(s.id)).recordings).toBe(3); expect((await shared.settings.get('theme'))!.value).toBe('dark'); await expect(peekBackup([new File(['x'], 'c.zip')])).rejects.toThrow()
})
