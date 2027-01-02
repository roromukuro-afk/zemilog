import 'fake-indexeddb/auto'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { dropBin, getBin, partBlob, putBin } from '../../src/db/bin'
import { pending } from '../../src/db/backup'
import { db, ZemiDB, type Part, type Recording } from '../../src/db/schema'
import { setSetting } from '../../src/db/settings'
import { shared } from '../../src/db/spaces'
import { quietly } from '../../src/db/stamp'
import { purge, restore, trashPage, trashRecording } from '../../src/db/trash'
import { createSpace, editSpace, moveTheme, within } from '../../src/db/workspace'
import { codeKeys, derive, newCode, newKey, readCode, sealJson, unsealJson } from '../../src/sync/crypt'
import { active, connect, entries, index, offer, optIn, optOut, reconcile, removeSpace, start } from '../../src/sync/account'
import { accept, configOf, enable, join, missing, receiveAll, stateOf, stop, syncOnce } from '../../src/sync/engine'
import { seedFlow } from '../fixtures/flow-data'
// @ts-expect-error 型のない試験用サーバー
import { startSync } from '../fixtures/sync-server.mjs'
let s: { url: string; store: Map<string, Buffer>; calls: { sql: number; s3: number; down: boolean }; close(): Promise<void>; pg: { query(q: string): Promise<{ rows: Record<string, unknown>[] }> } }
let n = 0, b: ZemiDB
beforeAll(async () => { s = await startSync(0) }); afterAll(() => s.close())
beforeEach(async () => {
  s.calls.down = false; await s.pg.query('delete from spaces'); await s.pg.query('delete from owner'); s.store.clear(); await Promise.all([...shared.tables, ...index.tables].map((t) => t.clear())); await quietly(() => Promise.all(db.tables.map((t) => t.clear()))); await db.outbox.clear(); await setSetting('syncBase', s.url); b = new ZemiDB(`zemilog-b${n++}`)
})
const A = { audio: true, ahead: false, name: '社会学ゼミ', color: 3 }
const pair = async () => { const { key } = await enable(db, A); await syncOnce(db); await join(b, { key, audio: true }, false); await syncOnce(b); await syncOnce(db) }
const both = async () => { await syncOnce(db); await syncOnce(b); await syncOnce(db) }
const same = async () => { for (const t of ['pages', 'recordings', 'utterances', 'marks', 'refs', 'files', 'nodes', 'concepts', 'members', 'docs', 'trash', 'common'] as const) { const clean = (r: object[]) => r.map((x) => { const { mt: _, ...y } = x as { mt?: number; rows?: object }; if (y.rows) y.rows = { ...y.rows, segments: undefined }; return y }); expect(clean(await b.table(t).toArray()), t).toEqual(clean(await db.table(t).toArray())) } }
const audio = async (rec: string, d = db, size = 9_000_000) => { await d.parts.add({ id: `p-${rec}`, recordingId: rec, idx: 0, offset: 0, duration: 10, mime: 'audio/mp4', size, state: 'closed' }); await putBin(`p-${rec}`, new Blob([new Uint8Array(size).fill(7)]), d) }

it('鍵: ワークスペースごとに別で、保存先に渡す名前から中身や鍵は分からない。コードは読み間違いを許す', async () => {
  const k = newKey(), a = await derive(k), c = await derive(newKey()); expect(a.space).toMatch(/^[0-9a-f]{32}$/); expect(a.space).not.toBe(c.space); expect((await derive(k)).token).toBe(a.token)
  const x = await sealJson(a.enc, { t: 'あ'.repeat(500) }, 'n1'); expect(x.length).toBeLessThan(300); expect(await unsealJson(a.enc, x, 'n1')).toEqual({ t: 'あ'.repeat(500) }); await expect(unsealJson(a.enc, x, 'n2')).rejects.toThrow(); await expect(unsealJson(c.enc, x, 'n1')).rejects.toThrow()
  const code = newCode(); expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/); expect(readCode('ｋ7ｑｆ 9m2x-3tro')).toBe('K7QF9M2X3TR0'); expect(readCode('K7QF-9M2X')).toBeNull(); expect((await codeKeys('K7QF-9M2X-3TR0')).id).toBe((await codeKeys('k7qf9m2x3tro')).id)
})
it('コードで別の端末につなぐと同じ中身になる。保存先には読める形で何も残らない', async () => {
  await seedFlow(); await db.members.add({ id: 'm', name: '田中', color: 0, voiceSec: 0, createdAt: 1 }); await audio('f1'); await pair(); await same(); expect(await b.utterances.count()).toBe(16); expect((await shared.spaces.get(b.name.slice(8)))!.name).toBe('社会学ゼミ')
  const all = JSON.stringify((await s.pg.query('select * from items')).rows) + [...s.store].map(([k, v]) => k + v.toString('latin1')).join(); for (const w of ['ナッジ', '田中', 'pages', 'f1u0', (await configOf(db))!.key]) expect(all).not.toContain(w)
  expect((await db.outbox.count()) + (await b.outbox.count())).toBe(0); const q = s.calls.sql; await both(); expect(s.calls.sql).toBe(q) // 変わっていなければ、データベースを起こさない
})
it('音声は使うときに受け取る。預けない設定なら送らない', async () => {
  await seedFlow(); await audio('f1'); await audio('f2', db, 100); await pair(); expect(await getBin('p-f1', '', b)).toBeNull(); expect((await missing(b)).map((m) => m.size).sort()).toContain(9_000_000); const p = (await b.parts.get('p-f1'))!, [x, y] = await Promise.all([partBlob(p, b), partBlob(p, b)]); expect(x!.size).toBe(9_000_000); expect(y!.size).toBe(9_000_000); expect(new Uint8Array(await x!.arrayBuffer()).every((v) => v === 7)).toBe(true); await receiveAll(b); expect(await missing(b)).toEqual([]); expect((await b.bin.where('id').equals('pA-f').count())).toBeGreaterThan(0)
  expect((await pending(b)).recordings).toBe(2); await shared.settings.put({ key: 'syncPeers', value: 2 }); expect((await pending(b)).recordings).toBe(0); await shared.settings.delete('syncPeers'); await b.bin.where('id').equals('p-f1').delete(); expect((await pending(b)).recordings).toBe(1)
  const c = (await createSpace({ name: '別', color: 1 })).id; await within(c, async (d) => { await d.recordings.add({ ...(await db.recordings.get('f1'))!, id: 'z' }); await audio('z', d, 50); await enable(d, { ...A, audio: false }); await syncOnce(d); expect(await d.cloud.count()).toBe(0); expect((await d.outbox.count())).toBe(0) })
})
it('両方で直した内容はどちらも残る。同じ行なら新しいほう。送信が重なっても失わない', async () => {
  const { page } = await seedFlow(); await pair(); await db.utterances.update('f1u0', { text: 'A で直した' }); await b.utterances.update('f1u1', { text: 'B で直した' }); await db.pages.update(page, { title: '古い' }); await new Promise((r) => setTimeout(r, 5)); await b.pages.update(page, { title: '新しい' })
  await Promise.all([syncOnce(db), syncOnce(b)]); await both(); await same(); expect((await db.utterances.get('f1u1'))!.text).toBe('B で直した'); expect((await b.utterances.get('f1u0'))!.text).toBe('A で直した'); expect((await db.pages.get(page))!.title).toBe('新しい')
  await b.pages.update(page, { title: '先に直したが後で送る' }); await new Promise((r) => setTimeout(r, 5)); await db.pages.update(page, { title: '最後に直した' }); await syncOnce(db); await syncOnce(b); await both(); expect([(await db.pages.get(page))!.title, (await b.pages.get(page))!.title]).toEqual(['最後に直した', '最後に直した'])
})
it('消した録音は両方から消え、どちらのごみ箱からでも戻せる。完全に消すと保存先の音声も消える', async () => {
  await seedFlow(); await audio('f1'); await pair(); const blobs = () => [...s.store.keys()].filter((k) => k.includes('/b/')).length, all = blobs(); const t = await trashRecording('f1'); await both(); await same(); expect(await b.recordings.get('f1')).toBeUndefined(); expect((await b.trash.toArray()).map((x) => x.id)).toEqual([t])
  await restore(t); await both(); await same(); expect(await b.utterances.where('recordingId').equals('f1').count()).toBeGreaterThan(3); expect((await partBlob((await b.parts.get('p-f1'))!, b))!.size).toBe(9_000_000)
  const t2 = await trashRecording('f1'); await both(); await purge([t2]); await both(); expect(await b.trash.count()).toBe(0); expect(blobs()).toBe(all - 3); expect(await b.cloud.get('p-f1')).toBeUndefined(); expect((await getBin('p-f1', '', b))!.size).toBe(9_000_000) // 行き違いに備えて、1日は残す
  const sw = (await b.sync.get('sweep')) as unknown as { id: 'sweep'; bins: { id: string; at: number }[] }; await b.sync.put({ id: 'sweep', bins: sw.bins.map((x) => ({ ...x, at: 0 })) }); await syncOnce(b); expect(await getBin('p-f1', '', b)).toBeNull(); expect(await getBin('pA-f', '', db)).not.toBeNull()
})
it('消した行と直した行が行き違ったら、あとにしたほうを採る', async () => {
  const { page } = await seedFlow(); await pair(); await db.marks.bulkAdd([{ id: 'k1', recordingId: 'f1', t: 1, kind: 'memo', label: '', text: 'x', createdAt: 1 }, { id: 'k2', recordingId: 'f1', t: 1, kind: 'memo', label: '', text: 'y', createdAt: 1 }]); await both(); const w = () => new Promise((r) => setTimeout(r, 5))
  await db.marks.delete('k1'); await w(); await b.marks.update('k1', { text: '消されたあとに直した' }); await b.marks.update('k2', { text: '直したあとに消された' }); await w(); await db.marks.delete('k2'); await syncOnce(db); await syncOnce(b); await both(); expect((await db.marks.get('k1'))!.text).toBe('消されたあとに直した'); expect(await b.marks.get('k2')).toBeUndefined(); expect(await db.marks.get('k2')).toBeUndefined(); await same()
  const t = await trashPage(page); await both(); await same(); expect((await b.recordings.get('f1'))!.pageId).toBeNull(); await restore(t); await both(); await same(); expect((await b.recordings.get('f1'))!.pageId).not.toBeNull()
})
it('録音中・文字起こし中のものは、終わるまで送らない。受け取った録音を録音中と取り違えない', async () => {
  await seedFlow(); await pair(); const r: Recording = { ...(await db.recordings.get('f1'))!, id: 'live', status: 'recording', asr: 'none' }; await db.recordings.add(r); await db.marks.add({ id: 'lm', recordingId: 'live', t: 1, kind: 'memo', label: '', text: '録音中', createdAt: 1 }); const open: Part = { id: 'lp', recordingId: 'live', idx: 0, offset: 0, duration: 1, mime: 'audio/mp4', size: 3, state: 'open' }; await db.parts.add(open)
  await both(); expect(await b.recordings.get('live')).toBeUndefined(); expect(await b.marks.get('lm')).toBeUndefined(); expect(await b.parts.get('lp')).toBeUndefined(); await putBin('lp', new Blob(['abc'])); await db.parts.update('lp', { state: 'closed' }); await db.recordings.update('live', { status: 'saved', asr: 'running', asrProgress: .2 }); await both(); expect(await b.recordings.get('live')).toMatchObject({ status: 'saved', asr: 'none' }); expect(await b.marks.get('lm')).toBeTruthy(); expect((await partBlob((await b.parts.get('lp'))!, b))!.size).toBe(3)
  const q = (await stateOf(db)).cursor; for (let i = 0; i < 5; i++) { await db.recordings.update('live', { asrProgress: i / 5 }); await syncOnce(db) } expect((await stateOf(db)).cursor).toBe(q); await b.recordings.update('live', { title: 'B で改題' }); await both(); expect(await db.recordings.get('live')).toMatchObject({ title: 'B で改題', asr: 'running' }); await db.recordings.update('live', { asr: 'done', asrProgress: undefined }); await both(); expect(await b.recordings.get('live')).toMatchObject({ title: 'B で改題', asr: 'done' })
})
it('通信が切れても続きから送り、途中で変えた行も送り直す', async () => {
  const { page } = await seedFlow(); await pair(); s.calls.down = true; await db.pages.update(page, { title: '圏外で直した' }); await expect(syncOnce(db)).rejects.toThrow('つながりません'); expect((await stateOf(db)).error).toContain('つながりません'); expect(await db.outbox.count()).toBe(1); s.calls.down = false; const p = syncOnce(db); await db.pages.update(page, { title: '送っている途中で直した' }); await p; await both(); expect((await b.pages.get(page))!.title).toBe('送っている途中で直した'); expect((await stateOf(db)).error).toBeUndefined()
})
it('ワークスペースごとに別の鍵・別の設定。片方だけやめられ、保存先ごと消すとほかの端末は手元に残して止まる', async () => {
  await seedFlow(); await pair(); const c = (await createSpace({ name: '個人研究', color: 1 })).id; await within(c, async (d) => { expect(await configOf(d)).toBeUndefined(); await d.pages.add({ id: 'only', parentId: null, title: 'ここだけ', color: 0, status: 'active', body: '', order: 1, createdAt: 1, updatedAt: 1 }); await enable(d, { ...A, audio: false }); await syncOnce(d); expect((await configOf(d))!.key).not.toBe((await configOf(db))!.key); await both(); expect(await db.pages.get('only')).toBeUndefined() })
  const key = (await configOf(db))!.key; await editSpace('main', { name: '改名した' }); await both(); expect((await shared.spaces.get(b.name.slice(8)))!.name).toBe('改名した')
  await stop(b, false); expect(await configOf(b)).toBeUndefined(); expect(await b.pages.count()).toBeGreaterThan(0); await db.pages.add({ id: 'later', parentId: null, title: 'x', color: 0, status: 'active', body: '', order: 1, createdAt: 1, updatedAt: 1 }); await syncOnce(db); await syncOnce(b); expect(await b.pages.get('later')).toBeUndefined()
  await join(b, { key, audio: true }, false); await syncOnce(b); expect(await b.pages.get('later')).toBeTruthy(); await stop(db, true); expect(await configOf(db)).toBeUndefined(); await syncOnce(b); expect(await configOf(b)).toBeUndefined(); expect((await stateOf(b)).gone).toBe(true); expect(await b.recordings.count()).toBe(3); expect([...s.store.keys()].length).toBe(1); await within(c, async (d) => { await syncOnce(d); expect((await stateOf(d)).error).toBeUndefined() })
})
it('別の端末で使い始めた保存先には、コードなしでは置けない。使い終えたコードは使えない', async () => {
  await start(true); const code = await offer(), own = (await shared.settings.get('syncOwner'))!.value; await shared.settings.delete('syncOwner'); await expect(start(true)).rejects.toThrow('別の端末で使い始めています'); await connect(code); expect((await shared.settings.get('syncOwner'))!.value).toBe(own); await enable(b, A); await expect(accept(code)).rejects.toThrow('使えません'); await expect(accept('abc')).rejects.toThrow('12文字')
})
it('始めると今あるものすべてが、そのあと作ったものも自動で同期に加わる。外したものは加わらない', async () => {
  await seedFlow(); const own = (await createSpace({ name: '外すもの', color: 1 })).id; await shared.spaces.update(own, { off: true }); expect(await active()).toBe(false); await reconcile(); expect(await configOf(db)).toBeUndefined() // 始めるまでは何も送らない
  await start(true); await reconcile(); expect(await configOf(db)).toBeTruthy(); expect(await within(own, configOf)).toBeUndefined(); const late = (await createSpace({ name: 'あとから', color: 2 })).id; await reconcile(); expect(await within(late, configOf)).toBeTruthy(); expect((await entries()).map((r) => r.name).sort()).toEqual(['あとから', 'マイワークスペース'])
  await Promise.all([reconcile(), reconcile(), reconcile()]); expect((await entries()).length).toBe(2); await optIn(own); expect((await entries()).length).toBe(3); await optOut(late); await reconcile(); expect(await within(late, configOf)).toBeUndefined(); const was = (await shared.spaces.get(late))!.cloud; await optIn(late); expect((await shared.spaces.get(late))!.cloud).toBe(was); expect((await entries()).length).toBe(3) // 戻すときは、同じ置き場所につなぎ直す
  const all = JSON.stringify((await s.pg.query('select * from items')).rows); for (const w of ['あとから', own, (await configOf(db))!.key]) expect(all).not.toContain(w)
  await removeSpace(own, true); await reconcile(); expect((await entries()).find((r) => r.name === '外すもの')!.gone).toBeTruthy(); await removeSpace(late, true); await expect(removeSpace('main', true)).rejects.toThrow('最後の1つ')
})
it('中身のあるワークスペースにつなぐと、両方の中身が1つになる', async () => {
  await seedFlow(); await b.pages.add({ id: 'bp', parentId: null, title: 'PCで作ったテーマ', color: 0, status: 'active', body: '', order: 1, createdAt: 1, updatedAt: 1 }); await pair(); await same(); expect(await db.pages.get('bp')).toBeTruthy(); expect(await b.recordings.count()).toBe(3)
})
it('受け取っていない音声は、テーマを移すときに先に受け取る。届かないものがあれば移さない', async () => {
  const { page } = await seedFlow(); await audio('f1'); await pair(); await db.bin.where('id').equals('p-f1').delete(); const to = (await createSpace({ name: '移し先', color: 2 })).id; await moveTheme(page, to, { keep: true }); await within(to, async (d) => expect((await getBin('p-f1', '', d))!.size).toBe(9_000_000)); await db.bin.where('id').equals('p-f1').delete(); await db.cloud.delete('p-f1'); await expect(moveTheme(page, to)).rejects.toThrow('この端末にない音声'); expect(await db.recordings.count()).toBe(3)
})
it('控えは書き込みと一緒に成功・失敗し、同期していないときの内容は変わらない', async () => {
  await db.outbox.clear(); await expect(db.transaction('rw', db.pages, async () => { await db.pages.add({ id: 'q', parentId: null, title: 'x', color: 0, status: 'active', body: '', order: 1, createdAt: 1, updatedAt: 1 }); throw new Error('やめる') })).rejects.toThrow('やめる'); expect(await db.outbox.count()).toBe(0); await db.marks.bulkAdd([1, 2, 3].map((i) => ({ id: `w${i}`, recordingId: 'r', t: i, kind: 'memo' as const, label: '', text: '', createdAt: 1 }))); await db.marks.where('recordingId').equals('r').modify({ text: 'z' }); await db.outbox.clear(); await db.marks.where('recordingId').equals('r').delete(); expect((await db.outbox.toArray()).map((o) => o.key).sort()).toEqual(['marks:w1', 'marks:w2', 'marks:w3']); await db.pages.clear(); await dropBin(['none']); expect((await pending()).recordings).toBe(0)
})
