import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { exportBackup, importBackup } from '../../src/db/backup'
import { addPage, touchPage } from '../../src/db/ops'
import { db, uid, type Utterance } from '../../src/db/schema'
import { mtOf, quietly } from '../../src/db/stamp'
import { restore, trashMark, trashNode, trashRecording } from '../../src/db/trash'
import { seedFlow } from '../fixtures/flow-data'
const tick = () => new Promise((r) => setTimeout(r, 4)), clear = () => quietly(() => Promise.all(db.tables.map((t) => t.clear())))
/** 端末を切り替える: 今の端末の中身を取っておき、別の端末の中身に入れ替える */
type Box = Map<string, unknown[]>
const keep = async (): Promise<Box> => new Map(await Promise.all(db.tables.map(async (t) => [t.name, await t.toArray()] as const))), use = async (b: Box | null) => { await clear(); await tick(); await quietly(async () => { if (b) for (const [n, rows] of b) await db.table(n).bulkPut(rows as never[]) }) }
const zip = async () => (await exportBackup({ audio: false, files: false, voices: true })).blobs
beforeEach(clear)
const text = async (id: string) => (await db.utterances.get(id))?.text

it('iPhone と PC の両方で直しても、どちらの直しも残る。何度やり取りしても同じ結果に落ち着く', async () => {
  const { page } = await seedFlow(); await tick(); const first = await zip(), phone = await keep()
  await use(null); await importBackup(first); await tick() // PC に読み込む
  await db.utterances.update('f1u0', { text: 'PCで直した' }); await db.utterances.delete('f1u5'); await db.nodes.add({ id: 'n-pc', recordingId: 'f1', pageId: page, parentId: null, type: 'issue', text: 'PCで足した論点', uttIds: [], order: 1, origin: 'manual' }); await touchPage(page, { title: 'PCで変えた題' }); await tick(); const fromPc = await zip(), pc = await keep()
  await use(phone); await tick(); await db.utterances.update('f1u1', { text: 'iPhoneで直した' }); await trashMark('fm'); await addPage(null, 'iPhoneで作ったテーマ'); await tick(); const fromPhone = await zip()
  await importBackup(fromPc); const check = async () => { expect(await text('f1u0')).toBe('PCで直した'); expect(await text('f1u1')).toBe('iPhoneで直した'); expect(await text('f1u5')).toBeUndefined(); expect(await db.nodes.get('n-pc')).toBeTruthy(); expect(await db.marks.get('fm')).toBeUndefined(); expect((await db.pages.toArray()).map((p) => p.title).sort()).toEqual(['PCで変えた題', 'iPhoneで作ったテーマ', '調査の設計'].sort()) }
  await check(); await importBackup(first); await check() // 古いファイルを読み直しても戻らない
  await use(pc); await importBackup(fromPhone); await check()
})
it('文字起こしのやり直しを持ち込んでも、古い発言と二重にならない', async () => {
  await seedFlow(); await tick(); const old = await zip(), phone = await keep(); await use(null); await importBackup(old); await tick()
  await db.transaction('rw', db.utterances, async () => { await db.utterances.where('recordingId').equals('f1').delete(); await db.utterances.add({ id: uid(), recordingId: 'f1', start: 0, end: 5, spk: 'S1', text: 'やり直した結果', raw: '', low: [] } as Utterance) }); await tick(); const pc = await zip()
  await use(phone); await importBackup(pc); expect((await db.utterances.where('recordingId').equals('f1').toArray()).map((u) => u.text)).toEqual(['やり直した結果'])
})
it('片方でだけ文字起こしが済んでいれば、もう片方で題を変えても結果を失わない', async () => {
  await seedFlow(); await db.recordings.update('f1', { asr: 'none', speakers: [] }); await tick(); const a = await zip(), phone = await keep(); await use(null); await importBackup(a); await tick(); await db.recordings.update('f1', { asr: 'done', speakers: [{ id: 'S1', color: 0, seconds: 9, name: '田中' }] }); await tick(); const pc = await zip()
  await use(phone); await tick(); await db.recordings.update('f1', { title: '後から変えた題' }); await importBackup(pc); expect(await db.recordings.get('f1')).toMatchObject({ title: '後から変えた題', asr: 'done', speakers: [{ name: '田中' }] })
})
it('録音ごと消したものは、バックアップから取り戻せる。個別に消したものは、ごみ箱から戻すと次からも残る', async () => {
  await seedFlow(); await tick(); const b = await zip(); await trashRecording('f1'); await tick(); expect(await db.tombs.count()).toBe(0); await importBackup(b); expect(await db.utterances.where('recordingId').equals('f1').count()).toBe(6)
  await db.nodes.add({ id: 'n1', recordingId: 'f1', pageId: null, parentId: null, type: 'claim', text: '主張', uttIds: [], order: 1, origin: 'manual' }); await tick(); const c = await zip(), t = await trashNode('n1'); await tick(); await importBackup(c); expect(await db.nodes.get('n1')).toBeUndefined(); await restore(t); await tick(); await importBackup(c); expect(await db.nodes.get('n1')).toBeTruthy(); expect(await db.tombs.get('nodes:n1')).toBeUndefined()
})
it('設定は端末ごとに保ち、印のない以前のデータも読める', async () => {
  await seedFlow(); await db.settings.put({ key: 'theme', value: 'dark' }); await db.utterances.toCollection().modify((u) => { delete (u as { mt?: number }).mt }); const b = await zip(); await clear(); await db.settings.put({ key: 'theme', value: 'light' }); await importBackup(b); expect((await db.settings.get('theme'))!.value).toBe('light'); expect(await db.utterances.count()).toBe(16)
  const u = (await db.utterances.get('f1u0'))!; await db.utterances.update('f1u0', { text: '直した' }); expect(mtOf((await db.utterances.get('f1u0'))!)).toBeGreaterThan(mtOf(u)); await importBackup(b); expect(await text('f1u0')).toBe('直した')
})
