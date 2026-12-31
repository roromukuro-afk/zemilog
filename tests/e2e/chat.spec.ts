import { expect, test, type Page } from '@playwright/test'
/** Claude アプリの代わり: コピーされた依頼文を受け取り、返事をコピーした状態にする */
const setup = async (page: Page) => {
  await page.addInitScript(() => { const w = window as any; w.__clip = sessionStorage.getItem('clip') ?? ''; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { w.__clip = t; sessionStorage.setItem('clip', t) }, readText: async () => w.__clip } }) })
  await page.context().route('https://claude.ai/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>claude</title>' }))
  await page.goto('/#/settings'); await expect.poll(() => page.evaluate(() => crossOriginIsolated).catch(() => false)).toBe(true); await page.locator('input[type=file][accept*=zip]').setInputFiles('test-results/flow.zip'); await expect(page.getByText(/録音3件/)).toBeVisible()
}
const clip = (page: Page) => page.evaluate(() => (window as any).__clip as string), reply = (page: Page, s: string) => page.evaluate((x) => { (window as any).__clip = x; sessionStorage.setItem('clip', x) }, s)
const NODES = '承知しました。\n\n```json\n{"summary":"透明性の論文を読んだ。","nodes":[{"id":1,"parent":0,"type":"issue","text":"説明すると効果は下がるか","lines":[2]},{"id":2,"parent":1,"type":"evidence","text":"ほとんど下がらないという報告がある","lines":[0]}]}\n```'

test('キーなし: Claudeアプリに頼んで、返事を取り込むと論点になる', async ({ page }) => {
  await setup(page); await page.getByRole('button', { name: 'キーなしで、Claudeアプリに頼む' }).click(); await expect(page.getByRole('button', { name: 'Claudeアプリ', pressed: true })).toBeVisible(); await page.goto('/#/r/f2'); await page.getByRole('button', { name: '論点に整理' }).click()
  const dlg = page.getByRole('dialog', { name: 'Claudeに頼む' }); await expect(dlg).toContainText('第2回 透明性の実証研究」を論点に整理'); await page.waitForTimeout(300); await page.screenshot({ path: 'shots/ask.png' })
  const [tab] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'コピーしてClaudeを開く' }).click()]); expect(tab.url()).toBe('https://claude.ai/new'); await tab.close(); const t = await clip(page); expect(t).toContain('佐藤: 前は説明すると'); expect(t).toContain('答えの形')
  await page.getByRole('button', { name: 'コピーした返事を取り込む' }).click(); await expect(dlg.getByRole('alert')).toContainText('依頼文のほうです'); await reply(page, 'すみません、分かりませんでした。'); await page.getByRole('button', { name: 'コピーした返事を取り込む' }).click(); await expect(dlg.getByRole('alert')).toContainText('見つかりませんでした'); await page.screenshot({ path: 'shots/ask2.png' })
  await reply(page, NODES); await page.getByRole('button', { name: 'コピーした返事を取り込む' }).click(); await expect(dlg).toHaveCount(0); await expect(page.locator('.nd', { hasText: '説明すると効果は下がるか' }).first()).toBeVisible(); await expect(page.locator('.nd .nd')).toContainText('ほとんど下がらない')
})
test('キーなし: 途中で画面が読み直されても、返事を預かって続きから使える', async ({ page }) => {
  await setup(page); await page.getByRole('button', { name: 'キーなしで、Claudeアプリに頼む' }).click(); await page.goto('/#/r/f2'); await page.getByRole('button', { name: '論点に整理' }).click(); await expect(page.getByRole('dialog', { name: 'Claudeに頼む' })).toBeVisible()
  await page.reload(); await expect(page.getByRole('dialog', { name: 'Claudeに頼む' })).toContainText('論点に整理'); await reply(page, NODES); await page.getByRole('button', { name: 'コピーした返事を取り込む' }).click(); await expect(page.getByText(/返事を預かりました/)).toBeVisible(); await expect(page).toHaveURL(/r\/f2/)
  await page.getByRole('button', { name: '論点に整理' }).click(); await expect(page.locator('.nd .nd')).toContainText('ほとんど下がらない'); await expect(page.getByRole('dialog')).toHaveCount(0); await page.reload(); await expect(page.locator('.nd').first()).toBeVisible(); await expect(page.getByRole('dialog')).toHaveCount(0)
})
test('記録をまるごと渡して相談し、返事を資料にする', async ({ page }) => {
  await setup(page); await page.goto('/#/'); await page.getByRole('link', { name: 'ナッジの透明性' }).first().click(); await page.getByRole('button', { name: 'ページの操作' }).click(); await page.getByRole('button', { name: 'Claudeに渡して相談する' }).click(); const dlg = page.getByRole('dialog', { name: 'Claudeに渡す' }); await expect(dlg).toContainText('字'); await page.waitForTimeout(300); await page.screenshot({ path: 'shots/pack.png' })
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'ファイルで渡す' }).click()]); expect(d.suggestedFilename()).toBe('ゼミログ_ナッジの透明性.txt')
  await dlg.getByRole('switch', { name: '発言の全文を含める' }).click(); await page.waitForTimeout(200); await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'コピーしてClaudeを開く' }).click()]); const t = await clip(page); expect(t).not.toContain('佐藤: 前は'); expect(t).toContain('説明つきナッジの効果に関する実験的検討')
  await reply(page, '```markdown\n# 次回の問い\n\n1. 納得感をどう測るか\n2. 説明の詳しさを変えるか\n```'); await page.getByRole('button', { name: 'コピーした返事を資料にする' }).click(); await expect(page.locator('.md').first()).toContainText('納得感をどう測るか'); await expect(page.getByText('次回の問い').first()).toBeVisible()
})
