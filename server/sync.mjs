/**
 * ゼミログの同期の受け口（Neon Functions）。
 * 届くものはすべて端末で暗号化済み。ここでは、誰のものかの確認と、順番をそろえた受け渡しだけを行う。
 * - 行（items）は Postgres、音声やファイル（blobs）は Object Storage に置く。
 * - 変化の有無（head）と音声の受け取りは Object Storage だけで済ませ、データベースを起こさない。
 */
import { createHash, createHmac, randomUUID } from 'node:crypto'

const E = process.env, BUCKET = 'zemilog', MAX_SPACES = 50, MAX_BYTES = 200e9, MAX_BODY = 9.5e6
const hash = (x) => createHash('sha256').update(x).digest('hex'), mac = (k, x) => createHmac('sha256', k).update(x).digest()
class Stop extends Error { constructor(status, text) { super(text); this.status = status } }

/** 結果は、1行1列の JSON で受け取る */
async function sql(query, ...params) {
  const r = await fetch(E.SQL_URL ?? `https://${new URL(E.DATABASE_URL).hostname.replace(/^[^.]+\./, 'api.')}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': E.DATABASE_URL, 'Neon-Raw-Text-Output': 'true', 'Neon-Array-Mode': 'true' }, body: JSON.stringify({ query, params: params.map(String) }) })
  if (!r.ok) throw new Error(`sql ${r.status} ${(await r.text()).slice(0, 300)}`)
  const x = (await r.json()).rows[0]?.[0]
  return x == null ? null : JSON.parse(x)
}
async function s3(method, key, body) {
  const u = new URL(`${E.AWS_ENDPOINT_URL_S3.replace(/\/$/, '')}/${BUCKET}/${key}`), at = new Date().toISOString().replace(/[-:]|\.\d+/g, ''), day = at.slice(0, 8), region = E.AWS_REGION, sum = hash(body ?? '')
  const names = 'host;x-amz-content-sha256;x-amz-date', scope = `${day}/${region}/s3/aws4_request`, canon = `${method}\n${u.pathname}\n\nhost:${u.host}\nx-amz-content-sha256:${sum}\nx-amz-date:${at}\n\n${names}\n${sum}`
  const sign = createHmac('sha256', mac(mac(mac(mac(`AWS4${E.AWS_SECRET_ACCESS_KEY}`, day), region), 's3'), 'aws4_request')).update(`AWS4-HMAC-SHA256\n${at}\n${scope}\n${hash(canon)}`).digest('hex')
  const r = await fetch(u, { method, body, headers: { 'x-amz-date': at, 'x-amz-content-sha256': sum, authorization: `AWS4-HMAC-SHA256 Credential=${E.AWS_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names}, Signature=${sign}` } })
  if (r.status === 404 && method !== 'PUT') return null
  if (!r.ok) throw new Error(`s3 ${method} ${r.status} ${(await r.text()).slice(0, 200)}`)
  return r
}
const setHead = async (space, auth) => { const v = randomUUID(); await s3('PUT', `h/${space}`, JSON.stringify({ auth, v })); return v }
/** データベースを使わない確認 */
async function head(space, auth) { const r = await s3('GET', `h/${space}`), h = r && (await r.json()); if (h?.auth !== auth) throw new Stop(401, 'unknown space'); return h.v }

const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } })
const NAME = /^[0-9a-f]{32}$/
async function route(q) {
  const u = new URL(q.url), [kind, space, what, id, seq] = u.pathname.slice(1).split('/'), m = q.method, auth = hash(q.headers.get('authorization')?.slice(7) ?? '')
  const body = async () => { const b = new Uint8Array(await q.arrayBuffer()); if (b.length > MAX_BODY) throw new Stop(413, 'too large'); return b }, read = async () => JSON.parse(new TextDecoder().decode(await body()))
  if (!NAME.test(space ?? '')) throw new Stop(404, 'not found')
  // つなぐコード。一度読んだら消える
  if (kind === 'pair' && m === 'GET') { const r = await sql('with d as (delete from pairs where id = $1 returning data, until) select json_build_object(\'data\', data)::text from d where until > now()', space); if (!r) throw new Stop(404, 'no code'); return json(r) }
  if (kind !== 's') throw new Stop(404, 'not found')
  if (!what && m === 'POST') {
    // 最初に使い始めた端末の持ち主だけが、新しいワークスペースを置ける
    const owner = hash(q.headers.get('x-owner') ?? ''), open = E.ZEMI_OPEN ? 'true' : 'false'
    const r = await sql(`with o as (insert into owner (auth) select $3 where $4::boolean is false on conflict do nothing returning 1), ok as (select 1 where $4::boolean or exists (select 1 from o) or exists (select 1 from owner where auth = $3)),
      s as (insert into spaces (id, auth) select $1, $2 from ok where (select count(*) from spaces) < ${MAX_SPACES} on conflict do nothing returning 1)
      select json_build_object('ok', (select count(*) from ok), 'made', (select count(*) from s), 'had', (select count(*) from spaces where id = $1 and auth = $2))::text`, space, auth, owner, open)
    if (!r.ok) throw new Stop(403, 'owned by another device'); if (!r.made && !r.had) throw new Stop(507, 'full')
    return json({ v: await setHead(space, auth) })
  }
  if (what === 'head' && m === 'GET') return json({ v: await head(space, auth) })
  if (what === 'pull' && m === 'GET') {
    // 1回の送信（同じ rev）は分けずに返す
    const r = await sql(`with s as (select rev from spaces where id = $1 and auth = $2), g as (select rev, sum(length(data)) n from items where space = $1 and rev > $3::bigint group by rev),
      c as (select rev, sum(n) over (order by rev) t, row_number() over (order by rev) k from g), top as (select max(rev) m from c where k = 1 or t < 5000000)
      select json_build_object('rev', (select rev from s), 'upto', (select m from top), 'items', (select coalesce(json_agg(json_build_array(id, data)), '[]'::json) from items where space = $1 and rev > $3::bigint and rev <= (select m from top) and exists (select 1 from s)))::text`, space, auth, u.searchParams.get('after') ?? '0')
    if (r.rev == null) throw new Stop(401, 'unknown space')
    return json({ rev: r.rev, upto: r.upto ?? r.rev, items: r.items })
  }
  if (what === 'push' && m === 'POST') {
    const { after, items } = await read(); if (!items.length || items.some((x) => !NAME.test(x.id))) throw new Stop(400, 'bad items')
    // 手元が最新のときだけ受け取る。遅れていれば 409 を返し、先に受け取ってもらう
    const r = await sql(`with s as (update spaces set rev = rev + 1 where id = $1 and auth = $2 and rev = $3::bigint returning rev),
      i as (insert into items (space, id, rev, data) select $1, x.id, s.rev, x.data from s, json_to_recordset($4::json) as x(id text, data text) on conflict (space, id) do update set rev = excluded.rev, data = excluded.data returning 1)
      select json_build_object('rev', (select rev from s), 'n', (select count(*) from i), 'now', (select rev from spaces where id = $1 and auth = $2))::text`, space, auth, after, JSON.stringify(items))
    if (r.now == null) throw new Stop(401, 'unknown space'); if (r.rev == null) throw new Stop(409, 'behind')
    return json({ rev: r.rev, v: await setHead(space, auth) })
  }
  if (what === 'pair' && m === 'POST') {
    const x = await read(); if (!NAME.test(x.id) || x.data.length > 20000) throw new Stop(400, 'bad code')
    const r = await sql(`with d as (delete from pairs where until < now()), i as (insert into pairs (id, data, until) select $3, $4, now() + interval '10 minutes' from spaces where id = $1 and auth = $2 returning 1) select json_build_object('n', (select count(*) from i))::text`, space, auth, x.id, x.data)
    if (!r.n) throw new Stop(401, 'unknown space'); return json({})
  }
  if (what === 'blob' && NAME.test(id ?? '')) {
    const key = `b/${space}/${id}`
    if (m === 'GET' && /^\d{1,5}$/.test(seq ?? '')) { await head(space, auth); const r = await s3('GET', `${key}/${seq}`); if (!r) throw new Stop(404, 'no blob'); return new Response(r.body, { headers: { 'content-type': 'application/octet-stream' } }) }
    if (m === 'PUT' && /^\d{1,5}$/.test(seq ?? '')) {
      const b = await body(), r = await sql(`with s as (select id from spaces where id = $1 and auth = $2), i as (insert into blobs (space, id, seq, size) select id, $3, $4::int, $5::bigint from s where (select coalesce(sum(size), 0) from blobs) + $5::bigint < ${MAX_BYTES} on conflict (space, id, seq) do update set size = excluded.size returning 1)
        select json_build_object('s', (select count(*) from s), 'i', (select count(*) from i))::text`, space, auth, id, seq, b.length)
      if (!r.s) throw new Stop(401, 'unknown space'); if (!r.i) throw new Stop(507, 'full')
      await s3('PUT', `${key}/${seq}`, b); return json({})
    }
    if (m === 'DELETE') {
      const list = await sql('select coalesce(json_agg(seq), \'[]\'::json)::text from blobs where space = $1 and id = $3 and exists (select 1 from spaces where id = $1 and auth = $2)', space, auth, id)
      for (const n of list) await s3('DELETE', `${key}/${n}`)
      if (list.length) await sql('with d as (delete from blobs where space = $1 and id = $2 returning 1) select json_build_object(\'n\', count(*))::text from d', space, id)
      return json({})
    }
  }
  if (!what && m === 'DELETE') {
    const list = await sql('select json_build_object(\'s\', (select count(*) from spaces where id = $1 and auth = $2), \'b\', (select coalesce(json_agg(json_build_array(id, seq)), \'[]\'::json) from blobs where space = $1))::text', space, auth)
    if (!list.s) throw new Stop(401, 'unknown space')
    for (let i = 0; i < list.b.length; i += 20) await Promise.all(list.b.slice(i, i + 20).map(([b, n]) => s3('DELETE', `b/${space}/${b}/${n}`)))
    await s3('DELETE', `h/${space}`)
    // 1つも残らなければ、持ち主の登録も消して最初の状態へ戻す
    await sql('with d as (delete from spaces where id = $1 returning 1), o as (delete from owner where not exists (select 1 from spaces where id <> $1)) select json_build_object(\'n\', count(*))::text from d', space)
    return json({})
  }
  throw new Stop(404, 'not found')
}
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PUT, DELETE', 'access-control-allow-headers': 'authorization, content-type, x-owner', 'access-control-max-age': '86400', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'no-store' }
const handler = {
  async fetch(q) {
    if (q.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
    let r
    try { r = await route(q) } catch (e) { if (!(e instanceof Stop)) console.error(e.message); r = json({ error: e instanceof Stop ? e.message : 'server error' }, e.status ?? 500) }
    for (const [k, v] of Object.entries(CORS)) r.headers.set(k, v)
    return r
  },
}
export default handler
