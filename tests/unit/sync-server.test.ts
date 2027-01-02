// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
// @ts-expect-error 型のない試験用サーバー
import { startSync } from '../fixtures/sync-server.mjs'
let s: { url: string; store: Map<string, unknown>; calls: { sql: number }; close(): Promise<void>; pg: { query(q: string): Promise<{ rows: unknown[] }> } }
beforeAll(async () => { s = await startSync(0) }); afterAll(() => s.close())
const A = 'a'.repeat(32), B = 'b'.repeat(32), I = (n: number) => n.toString(16).padStart(32, '0')
const call = async (method: string, path: string, o: { token?: string; owner?: string; body?: unknown } = {}) => { const r = await fetch(s.url + path, { method, headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.owner ? { 'x-owner': o.owner } : {}) }, body: o.body instanceof Uint8Array ? (o.body as BodyInit) : o.body ? JSON.stringify(o.body) : undefined }); return { status: r.status, text: await r.text().then((t) => { try { return JSON.parse(t) } catch { return t } }) } }

it('最初の持ち主だけが作れ、ほかの鍵では読めない', async () => {
  expect((await call('POST', `/s/${A}`, { token: 'ta', owner: 'me' })).status).toBe(200); expect((await call('POST', `/s/${B}`, { token: 'tb', owner: 'other' })).status).toBe(403); expect((await call('POST', `/s/${B}`, { token: 'tb', owner: 'me' })).status).toBe(200); expect((await call('POST', `/s/${A}`, { token: 'ta', owner: 'me' })).status).toBe(200) // やり直しても同じ
  for (const [m, p] of [['GET', `/s/${A}/head`], ['GET', `/s/${A}/pull?after=0`], ['DELETE', `/s/${A}`], ['PUT', `/s/${A}/blob/${I(1)}/0`]]) { expect((await call(m, p, { token: 'tb', body: m === 'PUT' ? new Uint8Array(3) : undefined })).status, p).toBe(401); expect((await call(m, p, { body: m === 'PUT' ? new Uint8Array(3) : undefined })).status).toBe(401) }
  expect((await call('POST', `/s/${A}/push`, { token: 'tb', body: { after: 0, items: [{ id: I(1), data: 'x' }] } })).status).toBe(401); expect(JSON.stringify((await s.pg.query('select * from spaces')).rows)).not.toContain('"ta"')
})
it('遅れている端末の送信は断り、受け取りは送信のまとまりごとに返す。変化の確認ではデータベースを起こさない', async () => {
  const v0 = (await call('GET', `/s/${A}/head`, { token: 'ta' })).text.v, p = (after: number, ...ids: number[]) => call('POST', `/s/${A}/push`, { token: 'ta', body: { after, items: ids.map((n) => ({ id: I(n), data: `d${n}@${after}` })) } })
  expect((await p(0, 1, 2)).text.rev).toBe(1); expect((await p(0, 3)).status).toBe(409); expect((await p(1, 2, 3)).text.rev).toBe(2); const race = await Promise.all([p(2, 4), p(2, 5), p(2, 6)]); expect(race.map((r) => r.status).sort()).toEqual([200, 409, 409])
  const all = (await call('GET', `/s/${A}/pull?after=0`, { token: 'ta' })).text; expect(all).toMatchObject({ rev: 3, upto: 3 }); expect(all.items.length).toBe(4); expect(all.items.find((x: string[]) => x[0] === I(2))[1]).toBe('d2@1'); expect((await call('GET', `/s/${A}/pull?after=2`, { token: 'ta' })).text.items.length).toBe(1); expect((await call('GET', `/s/${A}/pull?after=3`, { token: 'ta' })).text).toEqual({ rev: 3, upto: 3, items: [] })
  const n = s.calls.sql, v1 = (await call('GET', `/s/${A}/head`, { token: 'ta' })).text.v; expect(v1).not.toBe(v0); expect(s.calls.sql).toBe(n); expect((await call('GET', `/s/${B}/pull?after=0`, { token: 'tb' })).text.items).toEqual([])
})
it('大きな送信は分けて返し、取りこぼさない', async () => {
  let after = 0; for (let i = 0; i < 4; i++) after = (await call('POST', `/s/${B}/push`, { token: 'tb', body: { after, items: [1, 2].map((k) => ({ id: I(100 + i * 2 + k), data: 'z'.repeat(1_200_000) })) } })).text.rev
  const got = new Set<string>(); let at = 0, n = 0; for (;;) { const r = (await call('GET', `/s/${B}/pull?after=${at}`, { token: 'tb' })).text; for (const x of r.items) got.add(x[0]); at = r.upto; n++; if (r.upto === r.rev) break } expect(got.size).toBe(8); expect(n).toBe(2); expect((await call('POST', `/s/${B}/push`, { token: 'tb', body: { after: at, items: [{ id: I(1), data: 'z'.repeat(10_000_000) }] } })).status).toBe(413)
})
it('音声を預けて受け取り、消せる。コードは一度だけ使える。全部消すと最初の状態に戻る', async () => {
  const b = crypto.getRandomValues(new Uint8Array(50_000)); expect((await call('PUT', `/s/${A}/blob/${I(9)}/0`, { token: 'ta', body: b })).status).toBe(200); const r = await fetch(`${s.url}/s/${A}/blob/${I(9)}/0`, { headers: { authorization: 'Bearer ta' } }); expect(new Uint8Array(await r.arrayBuffer())).toEqual(b); expect((await call('GET', `/s/${B}/blob/${I(9)}/0`, { token: 'tb' })).status).toBe(404)
  await call('DELETE', `/s/${A}/blob/${I(9)}`, { token: 'tb' }); expect((await call('GET', `/s/${A}/blob/${I(9)}/0`, { token: 'ta' })).status).toBe(200); await call('DELETE', `/s/${A}/blob/${I(9)}`, { token: 'ta' }); expect((await call('GET', `/s/${A}/blob/${I(9)}/0`, { token: 'ta' })).status).toBe(404)
  expect((await call('POST', `/s/${A}/pair`, { token: 'zz', body: { id: I(7), data: 'q' } })).status).toBe(401); await call('POST', `/s/${A}/pair`, { token: 'ta', body: { id: I(7), data: 'q' } }); expect((await call('GET', `/pair/${I(7)}`)).text).toEqual({ data: 'q' }); expect((await call('GET', `/pair/${I(7)}`)).status).toBe(404)
  await call('POST', `/s/${A}/pair`, { token: 'ta', body: { id: I(8), data: 'q' } }); await s.pg.query("update pairs set until = now() - interval '1 second'"); expect((await call('GET', `/pair/${I(8)}`)).status).toBe(404)
  await call('PUT', `/s/${A}/blob/${I(9)}/0`, { token: 'ta', body: b }); expect((await call('DELETE', `/s/${A}`, { token: 'ta' })).status).toBe(200); expect((await call('GET', `/s/${A}/head`, { token: 'ta' })).status).toBe(401); expect([...s.store.keys()].filter((k) => k.includes(A))).toEqual([]); expect((await s.pg.query('select * from owner')).rows.length).toBe(1); await call('DELETE', `/s/${B}`, { token: 'tb' }); expect((await s.pg.query('select * from owner')).rows.length).toBe(0)
})
it('まちがった宛先や形の悪い依頼は受け付けない', async () => { for (const p of ['/', '/s/xyz', `/s/${A}/nope`, '/pair/../x', `/q/${A}`]) expect((await call('GET', p, { token: 'ta' })).status).toBe(404); expect((await fetch(`${s.url}/s/${A}`, { method: 'OPTIONS' })).headers.get('access-control-allow-headers')).toContain('authorization') })
