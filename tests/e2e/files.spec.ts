import { expect, test, type Page } from '@playwright/test'
const start = async (page: Page) => { await page.goto('/#/refs'); await page.evaluate(() => new Promise<void>((ok) => { const r = indexedDB.open('zemilog'); r.onsuccess = () => { const t = r.result.transaction('settings', 'readwrite'); t.objectStore('settings').put({ key: 'modelBase', value: 'http://localhost:5191' }); t.oncomplete = () => { r.result.close(); ok() } } })); await expect.poll(() => page.evaluate(() => crossOriginIsolated).catch(() => false)).toBe(true) }
const add = async (page: Page, f: string) => { await page.goto('/#/refs'); await page.getByRole('button', { name: '文献・資料を追加' }).first().click(); await page.locator('.sheet input[type=file]').setInputFiles(`tests/fixtures/${f}`); await page.locator('main a.item[href*="#/file/"]').click() }

test('PDF: 文字を選んで線を引き、メモを付け、一覧・文献・検索から戻れる', async ({ page }) => {
  await start(page); await add(page, 'sample.pdf')
  const span = page.locator('.textLayer span', { hasText: 'ナッジの透明性を高めても' }).first(); await expect(span).toBeVisible(); const b = (await span.boundingBox())!
  // 文字の層が、描かれた文字と重なっている
  expect(b.width).toBeGreaterThan(80); await page.mouse.move(b.x + 1, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + b.width * .5, b.y + b.height / 2, { steps: 6 }); await page.mouse.up()
  await page.getByRole('button', { name: '黄の線を引く' }).click(); await page.getByRole('button', { name: 'メモを書く' }).click(); await page.getByLabel('この箇所のメモ').fill('次回のゼミで議論する'); await page.screenshot({ path: 'shots/hl1.png' }); await page.getByRole('button', { name: '閉じる' }).click()
  const hl = page.locator('.hls i'); await expect(hl).toHaveCount(1); const h = (await hl.boundingBox())!; expect(Math.abs(h.x - b.x)).toBeLessThan(6); expect(Math.abs(h.y - b.y)).toBeLessThan(8); expect(h.width).toBeGreaterThan(b.width * .35)
  await page.mouse.click(h.x + h.width / 2, h.y + h.height / 2); await expect(page.getByRole('dialog', { name: '1ページの線' })).toContainText('ナッジの透明性'); await page.getByRole('button', { name: '桃にする' }).click(); await expect(hl).toHaveClass(/i1/); await page.getByRole('button', { name: '閉じる' }).click(); await page.screenshot({ path: 'shots/hl2.png' })
  await page.goto('/#/search'); await page.getByLabel('検索語').fill('次回のゼミで議論'); await expect(page.getByRole('heading', { name: 'PDFに引いた線' })).toBeVisible()
  await page.goto('/#/refs'); await page.locator('main a.item').first().click(); await expect(page.getByRole('heading', { name: '線を引いた箇所' })).toBeVisible(); await page.locator('a.act', { hasText: 'ナッジの透明性' }).click(); await expect(page.getByRole('dialog', { name: '1ページの線' })).toBeVisible()
  await page.getByRole('button', { name: '線を消す' }).click(); await expect(hl).toHaveCount(0); await page.getByRole('button', { name: '元に戻す' }).click(); await expect(hl).toHaveCount(1)
})
for (const [name, file] of [['板書写真', 'board.jpg'], ['スキャンPDF', 'scan.pdf']]) test(`文字の読み取り: ${name}を端末内で読み、検索できる`, async ({ page }) => {
  await start(page); await add(page, file); if (file.endsWith('pdf')) await expect(page.getByText(/文字の情報がない/)).toBeVisible()
  await page.getByRole('button', { name: '文字を読み取る' }).click(); await expect(page.getByText(/字を読み取りました/)).toBeVisible({ timeout: 45000 })
  if (file.endsWith('jpg')) { console.log('OCR>', (await page.getByLabel('読み取った文字').inputValue()).replace(/\n+/g, ' / ')); await page.screenshot({ path: 'shots/ocr.png', fullPage: true }) }
  await page.goto('/#/search'); await page.getByLabel('検索語').fill('二つの条件'); await expect(page.getByRole('heading', { name: '文献・資料ファイル' })).toBeVisible()
})
test('手書き風の板書: 傾いた行も、キーなしで端末内だけで読む', async ({ page }) => {
  const out: string[] = []; page.on('request', (r) => { if (!/localhost|127\.0\.0\.1|^(blob|data):/.test(r.url())) out.push(r.url()) })
  await start(page); await add(page, 'whiteboard.jpg'); await expect(page.getByRole('button', { name: 'AIで読み取る' })).toHaveCount(0); await page.getByRole('button', { name: '文字を読み取る' }).click(); await expect(page.getByText(/字を読み取りました/)).toBeVisible({ timeout: 45000 })
  const t = await page.getByLabel('読み取った文字').inputValue(); console.log('OCR>', t.replace(/\n+/g, ' / ')); for (const w of ['自己決定を損なうか', '透明性を高めると効果は下がる', '選択の自由は残る', '質問紙の案を作る']) expect(t).toContain(w); expect(out).toEqual([]); await page.screenshot({ path: 'shots/wb.png' })
})
test('文献: 題名で探して、その場で登録できる', async ({ page }) => {
  const cors = { 'access-control-allow-origin': '*' }
  await page.route('https://cir.nii.ac.jp/**', (r) => r.fulfill({ headers: cors, json: { items: r.request().url().includes('articles') ? [{ title: 'ナッジと自己決定援助', 'dc:creator': ['小早川, 俊哉'], 'dc:type': 'Article', 'prism:publicationName': '星槎道都大学研究紀要 = Bulletin / 編', 'prism:number': '3', 'prism:startingPage': '49', 'prism:endingPage': '54', 'prism:publicationDate': '2022', link: { '@id': 'https://cir.nii.ac.jp/crid/1' } }] : [] } })); await page.route('https://api.crossref.org/**', (r) => r.abort())
  await start(page); await page.getByRole('button', { name: '文献・資料を追加' }).first().click(); await page.getByLabel(/題名・著者/).fill('ナッジ 自己決定'); await page.getByRole('button', { name: '探す' }).click(); await page.locator('.sheet .item', { hasText: '自己決定援助' }).getByRole('button', { name: '登録' }).click(); await page.screenshot({ path: 'shots/find.png' }); await page.getByRole('button', { name: '開く' }).click()
  await expect(page.getByRole('heading', { name: 'ナッジと自己決定援助' })).toBeVisible(); await expect(page.getByText('小早川 俊哉')).toBeVisible(); await expect(page.getByText(/星槎道都大学研究紀要/)).toBeVisible()
})
