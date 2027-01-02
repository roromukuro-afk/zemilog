// 検証用サーバー: 5190=アプリ（GitHub Pages と同じく特別なヘッダーなし） / 5191=音声モデルと外部APIの代役 / 5192=同期の受け口
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { startSync } from '../fixtures/sync-server.mjs'
const root = path.resolve(import.meta.dirname, '../..'), MODELS = process.env.ZEMI_MODELS ?? ''
const mime = { html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json', json: 'application/json' }
http.createServer((q, r) => {
  let p = decodeURIComponent(new URL(q.url, 'http://x').pathname)
  if (p.endsWith('/')) p += 'index.html'
  const f = path.join(root, 'dist', p)
  if (!f.startsWith(path.join(root, 'dist')) || !fs.existsSync(f)) { r.writeHead(404); return r.end() }
  r.writeHead(200, { 'content-type': mime[f.split('.').pop()] ?? 'application/octet-stream', 'cache-control': 'no-cache' }); fs.createReadStream(f).pipe(r)
}).listen(5190)
const find = (n, d = MODELS) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (fs.statSync(f).isDirectory()) { const x = find(n, f); if (x) return x } else if (f.endsWith(n)) return f } }
const local = (p) => p.includes('haas-ja') ? find('haas/' + p.split('/').pop()) : p.includes('PP-OCRv5') ? find(p.includes('_det_') ? 'mobile_det/inference.onnx' : 'mobile_rec/inference.' + p.split('.').pop()) : p.includes('pyannote') ? find('segmentation-3-0/model.int8.onnx') : p.includes('campplus') ? find('zh_en_16k-common_advanced.onnx') : p.endsWith('tokens.txt') ? find('2024-07-17/tokens.txt') : find('2024-07-17/model.int8.onnx')
http.createServer((q, r) => {
  r.setHeader('access-control-allow-origin', '*'); r.setHeader('access-control-allow-headers', '*')
  if (q.method === 'OPTIONS') return r.end()
  const f = MODELS && local(q.url)
  if (!f) { r.writeHead(404); return r.end() }
  r.writeHead(200, { 'content-length': fs.statSync(f).size }); fs.createReadStream(f).pipe(r)
}).listen(5191)
await startSync(5192, { open: true })
