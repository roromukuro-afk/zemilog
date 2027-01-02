// 同期の受け口を手元で動かす。データベースは本物の Postgres（PGlite）、保管庫は署名の形だけを確かめる代役
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
export async function startSync(port, { open = false } = {}) {
  const pg = new PGlite(), store = new Map(), calls = { sql: 0, s3: 0, down: false }
  await pg.exec(fs.readFileSync(path.resolve(import.meta.dirname, '../../server/schema.sql'), 'utf8'))
  const body = async (q) => { const c = []; for await (const x of q) c.push(x); return Buffer.concat(c) }
  const back = http.createServer(async (q, r) => {
    const b = await body(q)
    if (q.url === '/sql') { calls.sql++; try { const { query, params } = JSON.parse(b), x = await pg.query(query, params, { rowMode: 'array' }); r.end(JSON.stringify({ rows: x.rows.map((c) => c.map((v) => (v === null || typeof v === 'string' ? v : JSON.stringify(v)))) })) } catch (e) { r.writeHead(400); r.end(e.message) } return }
    calls.s3++
    if (!/^AWS4-HMAC-SHA256 Credential=ID\/\d{8}\/test\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(q.headers.authorization ?? '')) { r.writeHead(403); return r.end('bad signature') }
    if (q.method === 'PUT') { store.set(q.url, b); return r.end() }
    if (q.method === 'DELETE') { store.delete(q.url); r.writeHead(204); return r.end() }
    const v = store.get(q.url); if (!v) { r.writeHead(404); return r.end() } r.end(v)
  })
  await new Promise((ok) => back.listen(0, ok)); const base = `http://127.0.0.1:${back.address().port}`
  Object.assign(process.env, { SQL_URL: `${base}/sql`, DATABASE_URL: 'postgres://x', AWS_ENDPOINT_URL_S3: `${base}/s3`, AWS_REGION: 'test', AWS_ACCESS_KEY_ID: 'ID', AWS_SECRET_ACCESS_KEY: 'SECRET', ...(open ? { ZEMI_OPEN: '1' } : {}) })
  const { default: handler } = await import('../../server/sync.mjs')
  const front = http.createServer(async (q, r) => {
    if (calls.down) return q.destroy()
    // 何度も試験するとたまるので、古いものから片づける（本番と同じ上限に達しないように）
    if (open && q.method === 'POST' && /^\/s\/\w+$/.test(q.url)) await pg.exec('delete from spaces where id in (select id from spaces order by created_at desc offset 35)')
    const b = await body(q), x = await handler.fetch(new Request(`http://x${q.url}`, { method: q.method, headers: q.headers, body: b.length ? b : undefined }))
    r.writeHead(x.status, Object.fromEntries(x.headers)); r.end(Buffer.from(await x.arrayBuffer()))
  })
  await new Promise((ok) => front.listen(port, ok))
  return { url: `http://localhost:${front.address().port}`, pg, store, calls, close: async () => { front.closeAllConnections(); back.closeAllConnections(); front.close(); back.close(); await pg.close() } }
}
