import { createRoot } from 'react-dom/client'
import { App } from './App'
import { kick } from './ai/transcribe'
import { db } from './db/schema'
import { KEEP_TOMB } from './db/stamp'
import { purgeExpired } from './db/trash'
import { tendSpaces } from './db/workspace'
import { startSync } from './sync/run'
import { importAudio, recorder, recoverInterrupted } from './rec/recorder'
import { isDesk } from './lib/device'
import { errText, go, toast } from './ui/kit'
import './ui/style.css'

createRoot(document.getElementById('root')!).render(<App />)

// アイコンだけのボタンは、マウスを乗せると名前が出るようにする
if (isDesk) addEventListener('mouseover', (e) => { const b = (e.target as Element).closest?.('button[aria-label],a[aria-label]'); if (b && !b.hasAttribute('title') && !b.textContent?.trim()) b.setAttribute('title', b.getAttribute('aria-label')!) }, { passive: true })

async function boot() {
  await tendSpaces().catch((e) => console.warn(e))
  try { const say = sessionStorage.getItem('zemi-say'); if (say) { sessionStorage.removeItem('zemi-say'); toast(say, undefined, 7000) } } catch { /* 知らせを出せない環境 */ }
  const n = await recoverInterrupted()
  if (n) toast(`前回途中で終わった録音${n}件を復旧しました`, undefined, 6000)
  await takeShared()
  void kick()
  void startSync().catch((e) => console.warn(e))
  void purgeExpired().catch((e) => console.warn(e))
  void db.tombs.where('at').below(Date.now() - KEEP_TOMB).delete().catch((e) => console.warn(e))
}
/** ボイスレコーダーなど他のアプリの「共有」から渡された音声を受け取る */
async function takeShared() {
  if (!location.search.includes('shared=1') || !('caches' in window)) return
  history.replaceState(null, '', location.pathname + location.hash)
  const c = await caches.open('zemilog-share')
  let last = ''
  for (const k of await c.keys()) {
    const r = await c.match(k); await c.delete(k)
    if (!r) continue
    try { last = await importAudio(new File([await r.blob()], decodeURIComponent(r.headers.get('x-name') ?? '共有された音声'), { type: r.headers.get('content-type') ?? '' }), { pageId: null }) } catch (e) { toast(errText(e), undefined, 6000) }
  }
  if (last) { go(`r/${last}`); toast('音声を取り込みました。右上のメニューからテーマへ移せます') }
}
void boot()

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register('./sw.js').then(async () => {
    await navigator.serviceWorker.ready
    // 端末内エンジンの並列処理に必要な隔離モードは、Service Worker 経由の再読み込みで有効になる
    if (!crossOriginIsolated && !sessionStorage.getItem('coi') && recorder.getSnapshot().state === 'idle' && !location.search) { sessionStorage.setItem('coi', '1'); location.reload() }
  }).catch((e) => console.warn('オフライン機能を有効にできませんでした', e))
}
