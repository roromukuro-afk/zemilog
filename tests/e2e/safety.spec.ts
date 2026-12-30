import { expect, test, type Page } from '@playwright/test'
test.beforeEach(async ({ page }) => { await page.goto('/#/settings'); await expect.poll(() => page.evaluate(() => crossOriginIsolated).catch(() => false)).toBe(true); await page.locator('input[type=file][accept*=zip]').setInputFiles('test-results/fixture.zip'); await expect(page.getByText(/録音1件/)).toBeVisible() })
const go = (page: Page, h: string) => page.goto('/#/' + h)

test('ごみ箱: 消した録音・テーマを、その場でも後からでも戻せる', async ({ page }) => {
  await go(page, 'r/rec1'); await expect(page.locator('.u').nth(5)).toBeVisible(); const n = await page.locator('.u').count()
  const del = async () => { await page.getByRole('button', { name: '録音の操作' }).click(); await page.getByRole('button', { name: '録音を削除' }).click(); await page.getByRole('dialog').getByRole('button', { name: '削除', exact: true }).click() }
  await del(); await page.getByRole('button', { name: '元に戻す' }).click(); await go(page, 'r/rec1'); await expect(page.locator('.u')).toHaveCount(n)
  await page.locator('.play .go').click(); await expect.poll(async () => Number(await page.locator('.strip').getAttribute('aria-valuenow'))).toBeGreaterThan(0) // 音声も戻っている
  await del(); await expect(page.getByText('録音を消しました').last()).toBeVisible(); await expect(page).not.toHaveURL(/rec1/); await go(page, 'settings/trash'); await expect(page.locator('.item')).toContainText('第3回'); await page.screenshot({ path: 'shots/trash.png' }); await page.getByRole('button', { name: '元に戻す' }).last().click(); await expect(page.getByText('ごみ箱は空です。')).toBeVisible()
  await go(page, ''); await page.getByRole('link', { name: 'ナッジと自己決定' }).first().click(); await page.getByRole('button', { name: 'ページの操作' }).click(); await page.getByRole('button', { name: '削除' }).click(); await page.getByRole('dialog').getByRole('button', { name: '削除', exact: true }).click(); await expect(page.getByText('ページを消しました')).toBeVisible(); await go(page, 'settings/trash'); await expect(page.locator('.item')).toContainText('子ページ3件'); await page.locator('.item').getByRole('button', { name: '元に戻す' }).click(); await go(page, ''); await expect(page.locator('.tree').first()).toContainText('質問紙調査')
})
test('しおり・メモを録音をまたいで見返し、その場面から聞ける', async ({ page }) => {
  await go(page, ''); await page.getByRole('link', { name: /しおり・メモを見返す/ }).click(); await expect(page.locator('.mk')).toHaveCount(2); await expect(page.locator('.mk', { hasText: '重要' })).toContainText('ナッチの透明性'); await page.screenshot({ path: 'shots/marks.png' })
  await page.getByRole('button', { name: /^重要/ }).click(); await expect(page.locator('.mk')).toHaveCount(1); await page.locator('.mk').click(); await expect(page.locator('.u.now')).toBeInViewport(); await expect.poll(async () => Number(await page.locator('.strip').getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(37)
  await go(page, ''); await page.getByRole('link', { name: 'ナッジと自己決定' }).first().click(); await page.getByRole('tab', { name: /メモ/ }).click(); await expect(page.locator('.mk')).toHaveCount(2)
})
test('バックアップ: ホームで知らせ、保存できたときだけ済みにする', async ({ page }) => {
  // iPhone と同じく、押した直後でなければ共有画面を開けない状態にする
  await page.addInitScript(() => { const w = window as any; w.__shared = []; w.__deny = true; Object.defineProperty(navigator, 'canShare', { value: () => true }); Object.defineProperty(navigator, 'share', { value: async (d: any) => { if (!navigator.userActivation.isActive) throw new DOMException('x', 'NotAllowedError'); if (w.__deny) { w.__deny = false; throw new DOMException('x', 'AbortError') } w.__shared.push(d.files.map((f: File) => [f.name, f.size])) } }); Object.defineProperty(navigator, 'userActivation', { value: { get isActive() { return performance.now() - (w.__tap ?? -1e9) < 60 } } }); addEventListener('click', () => { w.__tap = performance.now() }, true) })
  await page.evaluate(async () => { const q = indexedDB.open('zemilog'); await new Promise((r) => { q.onsuccess = r }); const t = q.result.transaction('settings', 'readwrite'); t.objectStore('settings').delete('backupLog'); await new Promise((r) => { t.oncomplete = r }); q.result.close() })
  await page.reload(); await go(page, ''); const card = page.getByRole('region', { name: 'バックアップのお知らせ' }); await expect(card).toContainText('録音が1件あります'); await page.screenshot({ path: 'shots/backup.png' })
  const run = async () => { await card.getByRole('button', { name: /新しい分をバックアップ/ }).click(); await page.getByRole('button', { name: '保存・共有する' }).click() }
  await run(); await expect(card).toBeVisible(); expect(await page.evaluate(() => (window as any).__shared.length)).toBe(0) // やめたら済みにしない
  await run(); await expect(page.getByText('バックアップしました')).toBeVisible(); await expect(card).toHaveCount(0); const [[name, size]] = await page.evaluate(() => (window as any).__shared[0]); expect(name).toMatch(/^zemilog_\d{4}-\d\d-\d\d\.zip$/); expect(size).toBeGreaterThan(1e6)
})
test('以前の版で保存したデータも、そのまま使える', async ({ page }) => {
  // 版1の形（音声を Blob のまま行に持つ）に戻してから開き直す
  await page.evaluate(async () => { const q = indexedDB.open('zemilog'); await new Promise((r) => { q.onsuccess = r }); const t = q.result.transaction(['parts', 'bin'], 'readwrite'), p = t.objectStore('parts').get('p1'), b = t.objectStore('bin').getAll(); await new Promise((r) => { b.onsuccess = r }); t.objectStore('parts').put({ ...p.result, blob: new Blob(b.result.filter((x) => x.id === 'p1').map((x) => x.data), { type: 'audio/wav' }) }); t.objectStore('bin').clear(); await new Promise((r) => { t.oncomplete = r }); q.result.close() })
  await page.reload(); await go(page, 'r/rec1'); await page.locator('.play .go').click(); await expect.poll(async () => Number(await page.locator('.strip').getAttribute('aria-valuenow'))).toBeGreaterThan(0)
  await page.getByRole('button', { name: '録音の操作' }).click(); await page.getByRole('button', { name: '録音を削除' }).click(); await page.getByRole('dialog').getByRole('button', { name: '削除', exact: true }).click(); await page.getByRole('button', { name: '元に戻す' }).click(); await go(page, 'r/rec1'); await page.locator('.play .go').click(); await expect.poll(async () => Number(await page.locator('.strip').getAttribute('aria-valuenow'))).toBeGreaterThan(0)
})
