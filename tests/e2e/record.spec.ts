import { chromium, expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { wavBlob } from '../../src/lib/media'

// 話し声の代わりに、強弱のある音を疑似マイクへ流す
const wav = path.resolve('test-results/mic.wav')
test.beforeAll(async () => { fs.mkdirSync('test-results', { recursive: true }); const x = Float32Array.from({ length: 48000 * 8 }, (_, i) => Math.sin(i * .03) * .3 * (Math.sin(i / 9000) > 0 ? 1 : .2)); fs.writeFileSync(`${wav}.${process.pid}`, Buffer.from(await wavBlob(x, 48000).arrayBuffer())); fs.renameSync(`${wav}.${process.pid}`, wav) })
// 日本語の長いパスでは Chromium が Service Worker を保存できないため、短い場所に置く
const profile = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zemi-'))
const launch = async (dir: string) => { const c = await chromium.launchPersistentContext(dir, { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`], viewport: { width: 390, height: 844 }, permissions: ['microphone'], locale: 'ja-JP', baseURL: 'http://localhost:5190' }); const page = c.pages()[0] ?? (await c.newPage()); return { c, page } }
const rows = (page: Page, store: string) => page.evaluate((s) => new Promise<any[]>((ok) => { const r = indexedDB.open('zemilog'); r.onsuccess = () => { const q = r.result.transaction(s).objectStore(s).getAll(); q.onsuccess = () => { r.result.close(); ok(q.result) } } }), store)
const start = async (page: Page) => { await page.goto('/#/rec'); await expect.poll(() => page.evaluate(() => crossOriginIsolated).catch(() => false)).toBe(true); await page.getByRole('button', { name: '録音を始める' }).click(); await expect(page.getByText('録音中', { exact: true })).toBeVisible() }

test('録音: しおり・メモ・一時停止・ポケットモード・別画面でも継続', async ({}, info) => {
  const { c, page } = await launch(profile())
  await start(page); await page.waitForTimeout(1500)
  await page.getByRole('button', { name: '疑問' }).click(); await page.getByLabel('メモ', { exact: true }).fill('出典を確認'); await page.getByRole('button', { name: 'メモを残す' }).click(); await expect(page.locator('.marks li')).toHaveCount(2)
  await page.getByRole('button', { name: '一時停止' }).click(); const t = await page.locator('.clock').innerText(); await page.waitForTimeout(2200); expect(await page.locator('.clock').innerText()).toBe(t)
  await page.getByRole('button', { name: '再開' }).click()
  await page.getByRole('button', { name: '暗くする' }).click(); await page.screenshot({ path: 'shots/pocket.png' }); const b = await page.getByRole('button', { name: /長押しで/ }).boundingBox(); await page.mouse.move(b!.x + 50, b!.y + 50); await page.mouse.down(); await page.waitForTimeout(1500); await page.mouse.up(); await expect(page.locator('.pocket')).toHaveCount(0)
  await page.getByRole('button', { name: '録音を続けたまま他の画面へ' }).click(); await expect(page.locator('.recbar')).toContainText('録音中'); await page.waitForTimeout(1500); await page.locator('.recbar a').click()
  await page.getByRole('button', { name: '終わる' }).click(); await page.getByRole('dialog').getByRole('button', { name: '終わる' }).click(); await expect(page.locator('.play')).toBeVisible()
  const [rec] = await rows(page, 'recordings'), parts = (await rows(page, 'parts')).sort((a, b) => a.idx - b.idx)
  expect(rec.status).toBe('saved'); expect(parts).toHaveLength(2); expect(parts.every((p) => p.state === 'closed' && p.duration > .5)).toBe(true); expect(await rows(page, 'chunks')).toHaveLength(0)
  expect(Math.abs(rec.duration - (parts[1].offset + parts[1].duration))).toBeLessThan(.01); expect(parts[1].offset).toBeGreaterThan(1.4)
  // 区間をまたいで再生できる
  await page.evaluate((o) => (document.querySelector('.strip') as HTMLElement).focus(), 0); await page.getByRole('button', { name: '再生', exact: true }).click(); await expect.poll(async () => Number(await page.locator('.strip').getAttribute('aria-valuenow')), { timeout: 15000 }).toBeGreaterThanOrEqual(Math.floor(parts[1].offset) + 1)
  await page.getByRole('button', { name: '録音の操作' }).click(); const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '音声を書き出す' }).click()]); const f = info.outputPath('joined.webm'); await d.saveAs(f); expect(fs.statSync(f).size).toBeGreaterThan(5000); fs.copyFileSync(f, 'shots/joined.webm')
  await c.close()
})

test('録音中にブラウザーが落ちても、開き直せば復旧する', async () => {
  const dir = profile(); let { c, page } = await launch(dir)
  await start(page); await page.waitForTimeout(9500)
  expect((await rows(page, 'chunks')).length).toBeGreaterThanOrEqual(2)
  // 正常終了の処理を通さずにプロセスごと落とす
  const cdp = await c.newCDPSession(page), gone = new Promise((r) => c.once('close', r))
  void (cdp as any).send('Browser.crash').catch(() => {}); await Promise.race([gone, new Promise((r) => setTimeout(r, 4000))])
  ;({ c, page } = await launch(dir)); await page.goto('/')
  await expect(page.getByText('前回途中で終わった録音1件を復旧しました')).toBeVisible()
  const [rec] = await rows(page, 'recordings'), [part] = await rows(page, 'parts')
  expect(rec).toMatchObject({ status: 'saved', recovered: true }); expect(part.duration).toBeGreaterThan(7); expect(await rows(page, 'chunks')).toHaveLength(0)
  await c.close()
})

test('マイクが止まった区間を記録し、自動で再開する', async () => {
  const { c, page } = await launch(profile())
  await page.addInitScript(() => { const g = MediaDevices.prototype.getUserMedia; (window as any).__s = []; MediaDevices.prototype.getUserMedia = async function (o) { const s = await g.call(this, o); (window as any).__s.push(s); return s } })
  await start(page); await page.waitForTimeout(2500)
  // iPhone の画面ロックと同じ mute → unmute を起こす
  await page.evaluate(() => { const t = (window as any).__s.at(-1).getAudioTracks()[0]; t.dispatchEvent(new Event('mute')) }); await expect(page.getByRole('alert')).toContainText('マイクが止まっています'); await page.waitForTimeout(2500)
  await page.evaluate(() => { const t = (window as any).__s.at(-1).getAudioTracks()[0]; t.dispatchEvent(new Event('unmute')) }); await expect(page.getByText(/は録音できていません/)).toBeVisible(); await page.screenshot({ path: 'shots/gap.png' })
  await page.waitForTimeout(1500)
  // 切断 → 自動で取り直す
  await page.evaluate(() => { const t = (window as any).__s.at(-1).getAudioTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')) }); await expect.poll(() => page.evaluate(() => (window as any).__s.length)).toBe(2); await page.waitForTimeout(2000)
  await page.getByRole('button', { name: '終わる' }).click(); await page.getByRole('dialog').getByRole('button', { name: '終わる' }).click(); await expect(page.locator('.play')).toBeVisible()
  const [rec] = await rows(page, 'recordings'), parts = (await rows(page, 'parts')).sort((a, b) => a.idx - b.idx);  expect(rec.gaps[0].end - rec.gaps[0].start).toBeGreaterThan(2); expect(parts.length).toBeGreaterThanOrEqual(3); await expect(page.getByText('録音できていない区間')).toBeVisible()
  await c.close()
})

test('仕上げの保存に失敗しても、録音は残って再生できる', async () => {
  const { c, page } = await launch(profile())
  // まとめたファイルの保存だけを失敗させる（iPhone の Safari で起こりうる）
  await page.addInitScript(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...a: any) { if (this.name === 'bin') throw new DOMException('Error preparing Blob/File data', 'UnknownError'); return put.apply(this, a) } })
  await start(page); await page.waitForTimeout(6000)
  await page.getByRole('button', { name: '終わる' }).click(); await page.getByRole('dialog').getByRole('button', { name: '終わる' }).click(); await expect(page.locator('.play')).toBeVisible()
  const [rec] = await rows(page, 'recordings'), [part] = await rows(page, 'parts'); expect(rec.status).toBe('saved'); expect(part.state).toBe('open'); expect((await rows(page, 'chunks')).length).toBeGreaterThan(0)
  await page.getByRole('button', { name: '再生', exact: true }).click(); await expect.poll(async () => Number(await page.locator('.strip').getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(2)
  await c.close()
})
