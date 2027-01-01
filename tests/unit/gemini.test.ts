import { afterEach, expect, it, vi } from 'vitest'
const MODELS = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview']
const DAY = { error: { message: 'You exceeded your current quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '20' }] }, { retryDelay: '65035s' }] } }
const setup = async (state: Record<string, number | 'hang' | 'day'>) => {
  vi.resetModules(); const asked: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (u: string, i?: RequestInit) => {
    if (u.includes('/models?')) return new Response(JSON.stringify({ models: MODELS.map((m) => ({ name: `models/${m}`, supportedGenerationMethods: ['generateContent'] })) }))
    const m = /models\/([^:]+):/.exec(u)![1], s = state[m] ?? 200; asked.push(m)
    if (s === 'hang') return new Promise<Response>((_, ng) => i!.signal!.addEventListener('abort', () => ng(new DOMException('x', 'AbortError'))))
    if (s === 'day') return new Response(JSON.stringify(DAY), { status: 429 })
    return new Response(JSON.stringify(s === 200 ? { candidates: [{ content: { parts: [{ text: m }] } }] } : { error: { message: 'x' } }), { status: s })
  }))
  return { asked, ...(await import('../../src/ai/gemini')) }
}
afterEach(() => vi.unstubAllGlobals())
it('混雑していたら空いているモデルへ切り替え、次からはそこで始める', async () => {
  const g = await setup({ 'gemini-flash-latest': 503, 'gemini-3.7-flash': 503 }), sw = vi.fn()
  expect(g.textOf(await g.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000, onSwitch: sw }))).toBe('gemini-3.6-flash'); expect(g.asked).toEqual(['gemini-flash-latest', 'gemini-3.7-flash', 'gemini-3.6-flash']); expect(sw).toHaveBeenCalledWith('gemini-3.6-flash', false)
  g.asked.length = 0; await g.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000 }); expect(g.asked).toEqual(['gemini-3.6-flash'])
})
it('返事が来ないときと、上限のときも切り替える', async () => {
  const g = await setup({ 'gemini-flash-latest': 'hang', 'gemini-3.7-flash': 429 }); expect(g.textOf(await g.generateText('k', 'gemini-flash-latest', {}, { hedge: 40 }))).toBe('gemini-3.6-flash')
  g.asked.length = 0; await g.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000 }); expect(g.asked).toEqual(['gemini-3.6-flash']) // 返事の遅かったモデルも、しばらく避ける
  const h = await setup({ 'gemini-flash-latest': 'hang' }); expect(h.textOf(await h.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000, limit: 40 }))).toBe('gemini-3.7-flash')
})
it('キーの誤りや利用者の中止では切り替えず、全部だめなら理由を示す', async () => {
  const a = await setup({ 'gemini-flash-latest': 403 }); await expect(a.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000 })).rejects.toThrow(/APIキー/); expect(a.asked).toHaveLength(1)
  const b = await setup({ 'gemini-flash-latest': 'hang' }), c = new AbortController(); setTimeout(() => c.abort(), 30); await expect(b.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000, signal: c.signal })).rejects.toThrow(); expect(b.asked).toHaveLength(1)
  const d = await setup(Object.fromEntries(MODELS.map((m) => [m, 503]))); await expect(d.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000 })).rejects.toThrow(/混み合っています/); expect(d.asked).toEqual(['gemini-flash-latest', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-flash-lite-latest'])
})
it('1日の上限に達したモデルは当日は避け、戻る時刻を知らせる。音声の文字起こしも、無駄に待たない', async () => {
  const g = await setup({ 'gemini-flash-latest': 'day', 'gemini-3.7-flash': 'day' }), sw = vi.fn(); await g.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000, onSwitch: sw }); expect(sw).toHaveBeenLastCalledWith('gemini-3.6-flash', true)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3600_000 }); g.asked.length = 0; await g.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000, onSwitch: sw }); expect(g.asked).toEqual(['gemini-3.6-flash']); expect(sw).toHaveBeenLastCalledWith('gemini-3.6-flash', true); vi.useRealTimers() // 1時間後も聞き直さない
  const t = Date.now(); await expect(g.generate('k', 'gemini-flash-latest', {})).rejects.toThrow(/今日の利用上限.*(今日|明日)の\d+時.*Claudeアプリ/); expect(Date.now() - t).toBeLessThan(500)
  const all = await setup(Object.fromEntries(MODELS.map((m) => [m, 'day' as const]))); await expect(all.generateText('k', 'gemini-flash-latest', {}, { hedge: 5000 })).rejects.toThrow(/今日の利用上限/)
})
