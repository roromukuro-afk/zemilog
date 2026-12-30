/* オフライン表示・端末内エンジン用の隔離ヘッダー・音声の共有受け取り */
const VERSION = '__VERSION__'
const FILES = ['__FILES__']
const CACHE = `zemilog-${VERSION}`
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())) })
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // 音声モデルと共有待ちの音声は残し、古い画面だけを消す
    for (const k of await caches.keys()) if (/^zemilog-[0-9a-f]{8,}$/.test(k) && k !== CACHE) await caches.delete(k)
    await self.clients.claim()
  })())
})
const isolate = (r) => {
  if (!r || r.type === 'opaque' || r.status === 0) return r
  const h = new Headers(r.headers)
  h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Resource-Policy', 'same-origin')
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h })
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  if (u.origin !== location.origin) return
  if (e.request.method === 'POST' && u.pathname.endsWith('/share')) {
    e.respondWith((async () => {
      const c = await caches.open('zemilog-share')
      let i = 0
      for (const f of (await e.request.formData()).getAll('audio')) await c.put(`./shared-${Date.now()}-${i++}`, new Response(f, { headers: { 'content-type': f.type || 'audio/mp4', 'x-name': encodeURIComponent(f.name) } }))
      return Response.redirect('./?shared=1', 303)
    })())
    return
  }
  if (e.request.method !== 'GET') return
  e.respondWith((async () => {
    const c = await caches.open(CACHE)
    if (e.request.mode === 'navigate') {
      try { const r = await fetch(e.request); if (r.ok) await c.put('./', r.clone()); return isolate(r) } catch { return isolate(await c.match('./')) ?? Response.error() }
    }
    const hit = await c.match(e.request, { ignoreSearch: true })
    if (hit) return isolate(hit)
    const r = await fetch(e.request)
    if (r.ok && r.status === 200 && /\/(assets|ort|pdfjs|fonts|ocr)\//.test(u.pathname)) await c.put(e.request, r.clone())
    return isolate(r)
  })())
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  e.waitUntil((async () => { const w = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0]; if (w) await w.focus(); else await self.clients.openWindow('./#/rec') })())
})
