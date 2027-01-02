import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'

const errors = new WeakMap<Page, string[]>()
test.beforeEach(async ({ page }) => {
  const list: string[] = []; errors.set(page, list)
  page.on('pageerror', (e) => list.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) list.push(m.text()) })
})
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]) })
async function open(page: Page, hash = '') { await page.goto('/#/' + hash); await expect(page.locator('.app, .recscr').first()).toBeVisible(); await expect.poll(() => page.evaluate(() => crossOriginIsolated).catch(() => false)).toBe(true) }
async function load(page: Page, hash = '') {
  await open(page, 'settings')
  await page.locator('input[type=file][accept*=zip]').setInputFiles('test-results/fixture.zip')
  await expect(page.getByText(/録音1件/)).toBeVisible()
  await page.evaluate((h) => { location.hash = '/' + h }, hash)
}
const dl = async (page: Page, act: () => Promise<void>) => { const [d] = await Promise.all([page.waitForEvent('download'), act()]); return fs.readFileSync((await d.path())!) }

test('テーマの親子ページを作り、移し、消せる', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '最初のテーマを作る' }).click()
  await page.getByLabel(/テーマ名/).fill('行動経済学'); await page.getByRole('button', { name: '作成' }).click()
  await expect(page.getByRole('heading', { name: '行動経済学' })).toBeVisible()
  for (const t of ['先行研究', '調査計画']) { await page.getByRole('button', { name: '子ページ', exact: true }).click(); await page.getByLabel(/題名/).fill(t); await page.getByRole('button', { name: '作成' }).click(); await expect(page.getByRole('heading', { name: t })).toBeVisible(); await page.getByRole('link', { name: '行動経済学' }).click(); await expect(page.getByRole('heading', { name: '行動経済学' })).toBeVisible() }
  await page.getByRole('link', { name: '調査計画' }).click(); await page.getByRole('button', { name: 'ページの操作' }).click(); await page.getByRole('button', { name: '別のテーマの下へ移す' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '先行研究' }).click()
  await expect(page.locator('.crumb')).toContainText('先行研究')
  await page.goto('/#/'); await expect(page.locator('.tree').first()).toContainText('調査計画')
  await page.getByRole('button', { name: '先行研究の子ページを閉じる' }).click(); await expect(page.getByText('調査計画')).toHaveCount(0)
  await page.getByRole('link', { name: '先行研究' }).click(); await page.getByLabel('テーマの説明').fill('**問い**を整理する'); await page.getByRole('button', { name: '書き終える' }).click(); await expect(page.locator('.md strong')).toHaveText('問い')
  await page.reload(); await expect(page.locator('.md strong')).toHaveText('問い')
  await page.getByRole('button', { name: 'ページの操作' }).click(); await page.getByRole('button', { name: '削除' }).click(); await expect(page.getByText('子ページ1件も削除')).toBeVisible(); await page.getByRole('dialog').getByRole('button', { name: '削除' }).click()
  await expect(page.getByRole('heading', { name: '行動経済学' })).toBeVisible(); await expect(page.getByText('先行研究', { exact: true })).toHaveCount(0)
})

test('文字起こしを直すと学習し、同じ誤りと次の指摘に反映する', async ({ page }) => {
  await load(page, 'r/rec1')
  await expect(page.locator('.u')).not.toHaveCount(0)
  await expect(page.getByText('不自然かもしれない箇所')).toBeVisible()
  const first = page.locator('.u').first(); await first.locator('.x').click({ position: { x: 200, y: 8 } })
  const ta = first.getByLabel('発言の内容'); await ta.fill((await ta.inputValue()).replace('ナッチ', 'ナッジ').replace('自主済み', '自主ゼミ')); await first.getByRole('button', { name: '保存' }).click()
  const sheet = page.getByRole('dialog', { name: 'この修正を覚えますか？' }); await expect(sheet).toContainText('自主済み → 自主ゼミ'); await expect(sheet).toContainText('この録音にあと3か所')
  await page.screenshot({ path: 'shots/learn.png' })
  await sheet.getByRole('button', { name: '覚える' }).click()
  await expect(page.getByText('ナッチ')).toHaveCount(0); await expect(page.locator('.u mark.learn').first()).toBeVisible()
  // 低信頼の印から直す → 複合語で覚える
  await page.locator('mark', { hasText: '外敵妥当性' }).click(); await page.getByLabel('正しい表記').fill('外的妥当性'); await page.getByRole('button', { name: '直す', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '覚える' }).click(); await expect(page.locator('.u', { hasText: '外的妥当性' })).toBeVisible()
  // 印を消す
  const n = await page.locator('mark.low').count(); await page.locator('mark.low').first().click(); await page.getByRole('button', { name: 'このままでよい' }).click(); await expect(page.locator('mark.low')).toHaveCount(n - 1)
  await page.goto('/#/settings/rules'); await expect(page.locator('.item')).toHaveCount(3)
  // 用語集に近い語を示す
  await page.goto('/#/settings/terms'); await page.getByLabel(/^用語/).fill('先行研究、事前指示書'); await page.getByRole('button', { name: '加える' }).click(); await expect(page.locator('.chip', { hasText: '先行研究' })).toBeVisible()
  await page.goto('/#/r/rec1'); await expect(page.locator('mark.term', { hasText: '先考研究' })).toBeVisible()
})

test('発言を分ける・つなぐ・話者を直す・声を覚える', async ({ page }) => {
  await load(page, 'r/rec1')
  await expect(page.locator('.u').nth(5)).toBeVisible()
  const count = await page.locator('.u').count(), u = page.locator('.u').nth(1)
  await u.getByRole('button', { name: 'この発言を編集' }).click(); const ta = u.getByLabel('発言の内容'); await ta.evaluate((e: HTMLTextAreaElement) => { e.focus(); e.setSelectionRange(10, 10) })
  await u.getByRole('button', { name: 'ここで分ける' }).click(); await expect(page.locator('.u')).toHaveCount(count + 1)
  await page.locator('.u').nth(2).getByRole('button', { name: 'この発言を編集' }).click(); await page.getByRole('button', { name: '前とつなぐ' }).click(); await expect(page.locator('.u')).toHaveCount(count)
  await page.locator('.u .who').first().click(); await page.getByRole('button', { name: '新しい人' }).click(); await page.getByLabel('名前').fill('佐藤'); await page.getByRole('button', { name: '追加', exact: true }).click()
  await expect(page.locator('.u .who', { hasText: '佐藤' }).first()).toBeVisible(); expect(await page.locator('.u .who', { hasText: '佐藤' }).count()).toBeGreaterThan(3)
  await page.getByRole('button', { name: /話者 3人/ }).click(); await page.getByRole('dialog').getByRole('button', { name: /話者2/ }).click(); await page.screenshot({ path: 'shots/speakers.png' }); await page.getByRole('dialog').getByRole('button', { name: '話者3', exact: true }).click()
  await page.getByRole('button', { name: '閉じる' }).click(); await expect(page.getByRole('button', { name: /話者 2人/ })).toBeVisible()
  await page.goto('/#/settings/members'); await expect(page.getByText(/声を.*ぶん覚えています/)).toBeVisible()
})

test('論点・宿題・用語のつながり・資料の書き出し', async ({ page }) => {
  await load(page, 'r/rec1')
  await page.getByRole('button', { name: '論点に整理' }).click(); await expect(page.locator('.nd').first()).toBeVisible(); await page.screenshot({ path: 'shots/nodes.png' })
  await page.locator('.nd', { hasText: '質問紙の案' }).last().locator('.nb').click(); await expect(page.getByText('もとの発言')).toBeVisible(); await page.getByRole('button', { name: '閉じる' }).click()
  await page.getByRole('button', { name: '項目を足す' }).click(); await page.getByLabel('内容').fill('手で加えた論点'); await page.getByRole('button', { name: '加える' }).click(); await expect(page.locator('.nd', { hasText: '手で加えた論点' })).toBeVisible()
  await page.getByRole('tab', { name: '文字', exact: true }).click(); await page.getByRole('button', { name: '用語のつながり' }).click(); await page.getByRole('button', { name: '見る' }).click()
  const cv = page.locator('.graph canvas'); await expect(cv).toHaveAttribute('aria-label', /透明性/); await page.waitForTimeout(500); await page.screenshot({ path: 'shots/graph.png' })
  await page.goto('/#/'); await expect(page.getByText('残っている宿題')).toBeVisible()
  await page.goto('/#/r/rec1?tab=docs'); await page.getByRole('button', { name: '資料を作る' }).click(); await page.getByRole('button', { name: /^議事録/ }).click()
  await expect(page.locator('.app .md h2', { hasText: '決定事項' })).toBeVisible(); await page.screenshot({ path: 'shots/doc.png' })
  const save = (name: RegExp) => dl(page, async () => { await page.getByRole('button', { name: '書き出す', exact: true }).click(); await page.getByRole('button', { name }).click() })
  const docx = await save(/^Word/); fs.writeFileSync('shots/out.docx', docx); expect(strFromU8(unzipSync(docx)['word/document.xml'])).toContain('決定事項')
  const pdf = await save(/^PDF/); fs.writeFileSync('shots/out.pdf', pdf); expect(pdf.subarray(0, 5).toString()).toBe('%PDF-'); expect(pdf.length).toBeGreaterThan(15000)
  const pptx = await save(/^PowerPoint/); fs.writeFileSync('shots/out.pptx', pptx); expect(Object.keys(unzipSync(pptx)).filter((k) => /slides\/slide\d+\.xml$/.test(k)).length).toBeGreaterThan(3)
  expect((await save(/^Markdown/)).toString()).toContain('## 宿題')
})

test('文献: DOI・PDF・Word・画像を登録して本文を検索できる', async ({ page }) => {
  await page.route('https://api.crossref.org/**', (r) => r.fulfill({ json: { message: { type: 'journal-article', title: ['Deep learning'], author: [{ family: 'LeCun', given: 'Yann' }], issued: { 'date-parts': [[2015]] }, 'container-title': ['Nature'], volume: '521', DOI: '10.1038/nature14539' } }, headers: { 'access-control-allow-origin': '*' } }))
  await load(page, 'refs')
  await page.getByRole('button', { name: '文献・資料を追加' }).click(); await page.getByLabel(/題名・著者/).fill('https://doi.org/10.1038/nature14539'); await page.getByRole('button', { name: '登録する' }).click()
  await expect(page.getByRole('heading', { name: 'Deep learning' })).toBeVisible(); await expect(page.getByText('LeCun, Yann')).toBeVisible(); await page.getByLabel('読書メモ').fill('逆伝播の説明が分かりやすい')
  await page.goto('/#/refs')
  const up = async (f: string | { name: string; mimeType: string; buffer: Buffer }) => { await page.getByRole('button', { name: '文献・資料を追加' }).click(); await page.locator('.sheet input[type=file]').setInputFiles(f); await expect(page.locator('.sheet')).toHaveCount(0) }
  await up('tests/fixtures/sample.pdf'); await page.locator('.item', { hasText: 'sample.pdf' }).click(); await expect.poll(() => page.locator('.pdfp canvas').first().evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(300); await page.waitForTimeout(400); await page.screenshot({ path: 'shots/pdf.png' })
  await page.goto('/#/refs'); await up('tests/fixtures/sample.docx'); await page.locator('.item', { hasText: 'sample.docx' }).click(); await expect(page.locator('.md')).toContainText('調査計画書')
  await page.goto('/#/refs'); await up({ name: '板書.png', mimeType: 'image/png', buffer: fs.readFileSync('public/icon-512.png') }); await page.locator('.item', { hasText: '板書' }).click(); await expect(page.locator('img.photo')).toBeVisible()
  await page.goto('/#/refs'); await page.getByRole('button', { name: '文献・資料を追加' }).click(); await page.locator('.sheet input[type=file]').setInputFiles([{ name: '一.txt', mimeType: 'text/plain', buffer: Buffer.from('壱') }, { name: '二.txt', mimeType: 'text/plain', buffer: Buffer.from('弐') }]); await expect(page.locator('.item .n', { hasText: /^[一二]$/ })).toHaveCount(2)
  await page.goto('/#/search'); await page.getByLabel('検索語').fill('選択アーキテクチャ'); await expect(page.getByRole('heading', { name: '文献・資料ファイル' })).toBeVisible()
  await page.getByLabel('検索語').fill('透明性'); await expect(page.getByRole('heading', { name: /^録音/ })).toBeVisible(); await page.screenshot({ path: 'shots/search.png' })
  await page.locator('.item', { hasText: '確保' }).first().click(); await expect(page.locator('mark.hit').first()).toBeInViewport()
  await page.goto('/#/search'); await page.getByLabel('検索語').fill('逆伝播'); await expect(page.locator('.item', { hasText: 'Deep learning' })).toBeVisible()
})

test('360px幅と暗い画面で、どの画面も横にはみ出さない', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 }); await load(page, 'r/rec1')
  await page.getByRole('button', { name: '論点に整理' }).click(); await expect(page.locator('.nd').first()).toBeVisible()
  for (const [i, h] of ['', 'refs', 'ref/ref1', 'r/rec1', 'r/rec1?tab=marks', 'r/rec1?tab=nodes', 'rec', 'search', 'settings', 'settings/terms'].entries()) {
    await page.goto('/#/' + h); await page.waitForTimeout(250)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), h).toBeLessThanOrEqual(0)
    if (i === 6) await page.goto('/#/settings').then(() => page.getByRole('button', { name: '暗い', exact: true }).click())
  }
  await page.goto('/#/r/rec1'); await page.waitForTimeout(300); await page.screenshot({ path: 'shots/dark.png' })
})

test('字幕: 見本を見ながら SRT・VTT を書き出し、ブラウザーの字幕機能で読める', async ({ page }, info) => {
  await load(page, 'r/rec1'); await expect(page.locator('.u').nth(5)).toBeVisible(); const open = async () => { await page.getByRole('button', { name: '録音の操作' }).click(); await page.getByRole('button', { name: '字幕を書き出す' }).click() }
  const save = async () => { const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /枚の字幕を書き出す/ }).click()]), f = info.outputPath(d.suggestedFilename()); await d.saveAs(f); return { name: d.suggestedFilename(), body: fs.readFileSync(f, 'utf8') } }
  await open(); await expect(page.getByLabel('字幕の見本')).toContainText('それでは'); await page.waitForTimeout(300); await page.screenshot({ path: 'shots/sub.png' }); const a = await save(); expect(a.name).toBe('第3回 ナッジと自己決定.srt'); expect(a.body).toMatch(/^1\r\n00:00:00,\d{3} --> 00:00:\d\d,\d{3}\r\n話者1：/); fs.copyFileSync(info.outputPath(a.name), 'test-results/sample.srt')
  await expect(page.getByRole('dialog')).toHaveCount(0); await open(); await page.getByRole('button', { name: /^VTT/ }).click(); await page.getByRole('button', { name: '入れない' }).click(); await page.getByRole('button', { name: '14字' }).click(); await expect(page.getByLabel('字幕の見本')).not.toContainText('話者1：'); const b = await save(); expect(b.name).toMatch(/\.vtt$/)
  const cues = await page.evaluate((v) => new Promise<{ t: string; s: number; e: number }[]>((ok) => { const m = document.createElement('video'), t = document.createElement('track'); t.src = URL.createObjectURL(new Blob([v], { type: 'text/vtt' })); t.default = true; t.onload = () => ok([...t.track.cues!].map((c) => ({ t: (c as VTTCue).text, s: c.startTime, e: c.endTime }))); m.append(t); document.body.append(m); t.track.mode = 'showing' }), b.body)
  expect(cues.length).toBe(b.body.split(' --> ').length - 1); expect(cues.length).toBeGreaterThan(20); expect(cues.at(-1)!.e).toBeLessThan(120); cues.slice(1).forEach((c, i) => expect(c.s).toBeGreaterThanOrEqual(cues[i].e))
})
