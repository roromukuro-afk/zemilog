import { chromium, expect, test, type BrowserContextOptions, type Page } from '@playwright/test'
import fs from 'node:fs'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
const open = async (o: BrowserContextOptions = {}, init?: () => void) => {
  // 簡易版ヘッドレスは通知の許可を正しく返さないため、通常版を使う
  const b = await chromium.launch({ channel: 'chromium', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  const c = await b.newContext({ baseURL: 'http://localhost:5190', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ja-JP', permissions: ['microphone', 'notifications'], ...o })
  // 画面の表示状態と、画面を消さない機能を外から動かせるようにする
  await c.addInitScript(() => {
    const w = window as any; w.__vis = 'visible'; w.__locks = []; w.__streams = []; w.__notes = []
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => w.__vis, configurable: true })
    w.__hide = (h: boolean) => { w.__vis = h ? 'hidden' : 'visible'; document.dispatchEvent(new Event('visibilitychange')) }
    const g = MediaDevices.prototype.getUserMedia; MediaDevices.prototype.getUserMedia = async function (x) { const s = await g.call(this, x); w.__streams.push(s); return s }
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => { if (w.__noLock) throw new DOMException('x', 'NotAllowedError'); const s: any = new EventTarget(); s.released = false; s.release = async () => { if (!s.released) { s.released = true; s.dispatchEvent(new Event('release')) } }; w.__locks.push(s); return s } }, configurable: true })
    ServiceWorkerRegistration.prototype.showNotification = async (t: string) => { w.__notes.push(t) }
  })
  if (init) await c.addInitScript(init)
  const page = await c.newPage(); await page.goto('/#/rec'); await expect.poll(() => page.evaluate(() => crossOriginIsolated).catch(() => false)).toBe(true); await expect(page.getByRole('heading', { name: '録音の準備' })).toBeVisible()
  return { b, page }
}
const start = async (page: Page) => { await page.getByRole('button', { name: '録音を始める' }).click(); await expect(page.getByText('録音中', { exact: true })).toBeVisible() }

test('開きっぱなし: 画面を消さず、さわらないと暗くなり、さわると戻る', async () => {
  const { b, page } = await open(); await page.screenshot({ path: 'shots/setup.png' })
  await expect(page.getByRole('radio', { name: /開きっぱなしで録る/ })).toBeChecked(); await start(page)
  await expect(page.getByText('画面はついたままになります')).toBeVisible()
  // OS に解除されても取り直す
  await page.evaluate(() => (window as any).__locks[0].release()); await expect.poll(() => page.evaluate(() => (window as any).__locks.length)).toBe(2); await expect(page.getByText('画面はついたままになります')).toBeVisible()
  await page.waitForTimeout(15000); await page.mouse.click(200, 350); await page.waitForTimeout(8000); await expect(page.locator('.pocket')).toHaveCount(0) // 触れば延びる
  await expect(page.locator('.pocket')).toBeVisible({ timeout: 16000 }); await expect(page.locator('.pocket')).toContainText('録音中'); await page.screenshot({ path: 'shots/dim.png' })
  await page.locator('.pocket').click({ position: { x: 40, y: 700 } }); await expect(page.locator('.pocket')).toHaveCount(0)
  await page.getByRole('button', { name: '暗くする' }).click(); await page.locator('.pocket').click({ position: { x: 40, y: 700 } }); await expect(page.locator('.pocket')).toBeVisible() // 手で暗くしたときは1回では戻らない
  await b.close()
})
test('画面が消えるのを止められない端末では、設定のしかたを示す', async () => {
  const { b, page } = await open({}, () => { (window as any).__noLock = true }); await start(page); await expect(page.getByText(/自動で消えるのを止められませんでした/)).toBeVisible(); await b.close()
})
test('iPhone: 画面を消す方法は出さず、離れると通知し、戻ると再開する', async () => {
  const { b, page } = await open({ userAgent: IPHONE }); await expect(page.getByRole('radio')).toHaveCount(1); await expect(page.getByText(/画面を消したり別のアプリに切り替えたりすると/)).toBeVisible()
  await page.getByRole('switch', { name: '録音が止まったら通知で知らせる' }).click(); await expect(page.getByRole('switch', { name: '録音が止まったら通知で知らせる' })).toBeChecked(); await start(page); await page.waitForTimeout(2500)
  await page.evaluate(() => { const w = window as any; w.__hide(true); w.__streams.at(-1).getAudioTracks()[0].dispatchEvent(new Event('mute')) }); await expect.poll(() => page.evaluate(() => (window as any).__notes[0])).toBe('録音が止まっています')
  await page.waitForTimeout(2500); await page.evaluate(() => { const w = window as any; w.__hide(false); w.__streams.at(-1).getAudioTracks()[0].dispatchEvent(new Event('unmute')) })
  await expect(page.getByText(/は録音できていません/)).toBeVisible(); await expect(page.getByText('録音中', { exact: true })).toBeVisible(); await b.close()
})
for (const good of [true, false]) test(`端末テスト: 画面を消した間に${good ? '録れていれば選べる' : '止まれば開きっぱなしにする'}`, async () => {
  const { b, page } = await open(); await page.getByRole('radio', { name: /画面を消して録る/ }).click(); await page.getByRole('button', { name: 'テストを始める' }).click(); await expect(page.getByText('テスト録音中')).toBeVisible(); await page.waitForTimeout(1500)
  await page.evaluate((g) => { const w = window as any; w.__hide(true); if (!g) w.__streams.at(-1).getAudioTracks()[0].enabled = false }, good); await page.waitForTimeout(18000); await page.evaluate(() => { const w = window as any; w.__streams.at(-1).getAudioTracks()[0].enabled = true; w.__hide(false) })
  await expect(page.getByText(good ? 'この端末は、画面を消しても録音できます。' : 'この端末では、画面を消すと録音が止まります。')).toBeVisible({ timeout: 15000 }); await page.screenshot({ path: `shots/bg-${good}.png` })
  await page.getByRole('dialog').getByRole('button', { name: '閉じる' }).last().click(); await expect(page.getByRole('radio', { name: good ? /画面を消して録る/ : /開きっぱなしで録る/ })).toBeChecked()
  if (good) { await start(page); await expect(page.getByText('画面を消しても録音します')).toBeVisible(); expect(await page.evaluate(() => (window as any).__locks.length)).toBe(0) }
  await b.close()
})
