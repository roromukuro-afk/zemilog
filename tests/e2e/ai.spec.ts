import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
const setting = async (page: Page, kv: Record<string, unknown>) => { await page.goto('/#/settings'); await expect(page.getByRole('heading', { name: '設定' })).toBeVisible(); await expect.poll(() => page.evaluate(() => crossOriginIsolated).catch(() => false)).toBe(true); await page.evaluate((o) => new Promise<void>((ok) => { const r = indexedDB.open('zemilog'); r.onsuccess = () => { const t = r.result.transaction('settings', 'readwrite'); for (const [key, value] of Object.entries(o)) t.objectStore('settings').put({ key, value }); t.oncomplete = () => { r.result.close(); ok() } } }), kv); await page.reload() }
const load = async (page: Page) => { await page.locator('input[type=file][accept*=zip]').setInputFiles('test-results/fixture.zip'); await expect(page.getByText(/録音1件/)).toBeVisible(); await page.goto('/#/r/rec1'); await expect(page.locator('.u').nth(5)).toBeVisible() }
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }

test('Gemini: 取り込んだ音声を送り、話者と用語ヒントを反映する', async ({ page }) => {
  const sent: any[] = []
  await page.route('https://generativelanguage.googleapis.com/**', async (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors })
    if (sent.length === 0) { sent.push(null); return r.fulfill({ status: 503, headers: cors, json: { error: { message: 'overloaded' } } }) }
    sent.push({ url: r.request().url(), key: r.request().headers()['x-goog-api-key'], body: r.request().postDataJSON() })
    const w = (word: string, s: number, e: number) => ({ word, startOffset: `${s}s`, endOffset: `${e}s` })
    return r.fulfill({ headers: cors, json: { candidates: [{ finishReason: 'STOP', content: { parts: [{ audioTranscription: { speakerLabel: 'spk_1', text: 'ナッジの話です。', words: [w('ナッジ', 0.5, 1), w('の話です。', 1, 2)] } }, { audioTranscription: { speakerLabel: 'spk_2', text: '透明性ですね。', words: [w('透明性', 2.2, 3), w('ですね。', 3, 3.5)] } }] } }] } })
  })
  await setting(page, { engine: 'gemini', geminiKey: 'test-key' })
  await page.goto('/#/settings/terms'); await page.getByLabel(/^用語/).fill('ナッジ'); await page.getByRole('button', { name: '加える' }).click()
  await page.goto('/#/rec?import=1'); await page.locator('input[type=file]').setInputFiles('tests/fixtures/tone.m4a')
  await expect(page.locator('.u')).toHaveCount(2, { timeout: 20000 }); await expect(page.locator('.u').nth(1)).toContainText('透明性ですね。'); await expect(page.locator('.u .who').nth(1)).toHaveText('話者2')
  const q = sent[1]; expect(q.url).toContain('/models/gemini-transcribe-1:generateContent'); expect(q.key).toBe('test-key')
  expect(q.body.generationConfig.audioTranscriptionConfig).toEqual({ languageCodes: ['ja-JP'], diarization: true, wordTimestamp: true, customVocabulary: ['ナッジ'] })
  const a = q.body.contents[0].parts[0].inlineData; expect(['audio/ogg', 'audio/wav']).toContain(a.mimeType); expect(Buffer.from(a.data, 'base64').length).toBeGreaterThan(3000)
})
test('Gemini: キーが誤りなら理由を示し、設定へ案内する', async ({ page }) => {
  await page.route('https://generativelanguage.googleapis.com/**', (r) => r.fulfill({ status: 400, headers: cors, json: { error: { message: 'API key not valid.' } } }))
  await setting(page, { engine: 'gemini', geminiKey: 'bad' }); await page.goto('/#/rec?import=1'); await page.locator('input[type=file]').setInputFiles('tests/fixtures/tone.m4a')
  await expect(page.getByText(/APIキーが正しくない/)).toBeVisible({ timeout: 15000 }); await expect(page.getByRole('link', { name: '設定を開く' })).toBeVisible()
})
test('Claude: 校正案・論点・つながり・資料を作る', async ({ page }) => {
  const asked: any[] = []
  const reply = (o: unknown) => { const t = JSON.stringify(o), ev = (e: string, d: object) => `event: ${e}\ndata: ${JSON.stringify({ type: e, ...d })}\n\n`; return ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }) + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: t } }) + ev('content_block_stop', { index: 0 }) + ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } }) + ev('message_stop', {}) }
  await page.route('https://api.anthropic.com/**', async (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': '*' } })
    const b = r.request().postDataJSON(); asked.push({ b, h: r.request().headers() }); const p = JSON.stringify(b.output_config.format.schema.properties)
    const body = p.includes('fixes') ? { fixes: [{ line: 0, wrong: '自主済み', right: '自主ゼミ', reason: '文脈に合わない' }, { line: 0, wrong: '存在しない語', right: 'x', reason: '' }] }
      : p.includes('nodes') ? { summary: 'ナッジの透明性と自己決定を論じた。', nodes: [{ id: 1, parent: 0, type: 'issue', text: 'ナッジは自己決定を損なうか', lines: [2, 999] }, { id: 2, parent: 1, type: 'counter', text: '多くの人は設定を変えられると気づかない', lines: [4] }] }
      : p.startsWith('{"items"') ? { items: [{ type: 'decision', text: '二つの条件を比較する' }, { type: 'todo', text: '質問紙の案を作る' }] }
      : p.includes('relations') ? { concepts: [{ label: 'ナッジ', kind: 'concept', aliases: ['ナッチ'], note: '中心概念' }, { label: '自己決定', kind: 'concept', aliases: [], note: '' }], relations: [{ from: 'ナッジ', to: '自己決定', relation: '損なう恐れ' }] }
      : { title: 'ナッジと自己決定（議事録）', body: '## 決定事項\n\n- 二条件を比較する' }
    return r.fulfill({ headers: { ...cors, 'content-type': 'text/event-stream' }, body: reply(body) })
  })
  await setting(page, { llm: 'claude', claudeKey: 'sk-test' }); await page.getByRole('button', { name: 'AIの動作を試す' }).click(); await expect(page.getByText('動作しました。')).toBeVisible(); asked.length = 0; await load(page)
  await page.getByRole('button', { name: '不自然な箇所を直す' }).click(); const fix = page.locator('mark.ai', { hasText: '自主済み' }); await expect(fix).toBeVisible(); await fix.click(); await expect(page.getByText('文脈に合わない')).toBeVisible(); await page.getByRole('button', { name: '直す', exact: true }).click(); await page.getByRole('button', { name: '覚える' }).click()
  await page.getByRole('button', { name: '論点に整理' }).click(); await expect(page.locator('.nd .nd', { hasText: '気づかない' })).toBeVisible(); await expect(page.getByText('ナッジの透明性と自己決定を論じた。')).toBeVisible()
  await page.getByRole('tab', { name: '文字', exact: true }).click(); await page.getByRole('button', { name: '用語のつながり' }).click(); await page.getByRole('button', { name: '見る' }).click(); await expect(page.locator('.graph canvas')).toHaveAttribute('aria-label', /自己決定/)
  await page.goto('/#/r/rec1?tab=docs'); await page.getByRole('button', { name: '資料を作る' }).click(); await page.getByRole('button', { name: /^議事録/ }).click(); await expect(page.getByRole('heading', { name: 'ナッジと自己決定（議事録）' }).first()).toBeVisible()
  const { b, h } = asked[0]; expect(b.model).toBe('claude-opus-5-6'); expect(b).toMatchObject({ stream: true, fallbacks: 'default', output_config: { effort: 'medium', format: { type: 'json_schema' } } }); expect(b.thinking).toBeUndefined(); expect(h.authorization).toBe('Bearer sk-test'); expect(h['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
})
test('画像の文字をAIで読み取る: 画像を送り、結果を保存する（Claude・Gemini）', async ({ page }) => {
  const seen: any[] = [], out = JSON.stringify({ text: '【板書】ナッジ → 自己決定' }), ev = (e: string, d: object) => `event: ${e}\ndata: ${JSON.stringify({ type: e, ...d })}\n\n`
  await page.route('https://api.anthropic.com/**', (r) => { if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': '*' } }); seen.push(r.request().postDataJSON()); return r.fulfill({ headers: { ...cors, 'content-type': 'text/event-stream' }, body: ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }) + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: out } }) + ev('content_block_stop', { index: 0 }) + ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } }) + ev('message_stop', {}) }) })
  await page.route('https://generativelanguage.googleapis.com/**', (r) => { if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': '*' } }); seen.push(r.request().postDataJSON()); return r.fulfill({ headers: cors, json: { candidates: [{ content: { parts: [{ text: out }] }, finishReason: 'STOP' }] } }) })
  await setting(page, { llm: 'claude', claudeKey: 'sk-test', geminiKey: 'g-test' })
  await page.goto('/#/refs'); await page.getByRole('button', { name: '文献・資料を追加' }).first().click(); await page.locator('.sheet input[type=file]').setInputFiles('tests/fixtures/board.jpg'); await page.locator('main a.item[href*="#/file/"]').click()
  await page.getByRole('button', { name: 'AIで読み取る' }).click(); await expect(page.getByLabel('読み取った文字')).toHaveValue('【板書】ナッジ → 自己決定')
  const img = seen[0].messages[0].content; expect(img[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg' } }); expect(img[0].source.data).toMatch(/^\/9j\//); expect(img[1].type).toBe('text')
  const here = page.url(); await setting(page, { llm: 'gemini' }); await page.goto(here); await page.getByRole('button', { name: 'AIで読み取る' }).click(); await expect.poll(() => seen.length).toBe(2); await expect(page.getByText(/字を読み取りました/)).toBeVisible()
  const g = seen[1].contents[0].parts; expect(g[0].inlineData.mimeType).toBe('image/jpeg'); expect(g[0].inlineData.data).toMatch(/^\/9j\//)
})
test('キーの登録: 貼り付けを1回押せば、確認・設定・試運転まで済む', async ({ page }) => {
  const good = 'AIza' + 'a1_-Z'.repeat(7), bad = 'AIza' + 'b1_-Z'.repeat(7), claude = 'sk-ant-api03-' + 'x'.repeat(40); let clip = '買い物メモ'
  await page.exposeFunction('__clip', () => clip); await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { readText: () => (window as any).__clip() } }) })
  await page.route('https://generativelanguage.googleapis.com/**', (r) => { if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors }); if (r.request().headers()['x-goog-api-key'] !== good) return r.fulfill({ status: 400, headers: cors, json: {} }); return r.fulfill({ headers: cors, json: r.request().url().includes('/models?') ? { models: [{ name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] }] } : { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ items: [{ type: 'decision', text: '比較する' }, { type: 'todo', text: '質問紙の案' }] }) }] } }] } }) })
  await page.route('https://api.anthropic.com/**', (r) => (r.request().method() === 'OPTIONS' ? r.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': '*' } }) : r.fulfill({ status: 401, headers: cors, json: { type: 'error', error: { type: 'authentication_error', message: 'x' } } })))
  await setting(page, {}); const press = () => page.getByRole('button', { name: 'コピーしたキーで登録する' }).click(), chip = page.getByRole('button', { name: '使わない', pressed: true })
  await page.screenshot({ path: 'shots/key.png', fullPage: true }); await press(); await expect(page.getByText(/キーではないようです/)).toBeVisible()
  clip = bad; await press(); await expect(page.getByText(/APIキーが正しくありません/)).toBeVisible(); clip = claude; await press(); await expect(page.getByText(/Claude の APIキーが正しくない/)).toBeVisible(); await expect(chip).toBeVisible() // 誤ったキーは登録しない
  clip = good; await press(); await expect(page.getByText('Gemini のキーを登録しました')).toBeVisible(); await expect(page.getByText(/動作しました。決定「比較する」/)).toBeVisible(); await expect(page.getByRole('button', { name: 'コピーしたキーで登録する' })).toHaveCount(0); await expect(page.getByLabel('Gemini APIキー')).toHaveValue(good); await expect(page.getByRole('button', { name: '端末内で処理', pressed: true })).toBeVisible()
})
