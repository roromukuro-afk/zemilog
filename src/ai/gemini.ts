/** Gemini API（generateContent）の薄い呼び出し口 */
const BASE = 'https://generativelanguage.googleapis.com/v1beta'
export class ApiError extends Error { constructor(m: string, public status: number, public retryAfter = 0) { super(m) } }

export interface GPart {
  text?: string; thought?: boolean
  audioTranscription?: { text?: string; speakerLabel?: string; words?: { word: string; startOffset?: string; endOffset?: string }[] }
}
export interface GResponse { candidates?: { content?: { parts?: GPart[] }; finishReason?: string }[]; promptFeedback?: { blockReason?: string } }

const backAt = (sec: number) => { if (!sec) return '翌日'; const d = new Date(Date.now() + sec * 1000); return `${d.toDateString() === new Date().toDateString() ? '今日' : '明日'}の${d.getHours()}時${d.getMinutes() > 30 ? '半過ぎ' : 'ごろ'}` }
export async function generate(key: string, model: string, body: object, signal?: AbortSignal, tries = 4): Promise<GResponse> {
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body),
      })
    } catch (e) {
      if (signal?.aborted) throw e
      if (attempt < 3) { await wait(2000 * 2 ** attempt, signal); continue }
      throw new Error('Gemini に接続できません。通信状況を確認してください。')
    }
    if (res.ok) return res.json()
    const j = await res.json().catch(() => null)
    const msg: string = j?.error?.message ?? res.statusText
    // 1日の上限は、待っても当日は戻らない。戻る時刻を添えてすぐに知らせる
    const wait1 = res.status === 429 ? Number(/^([\d.]+)s$/.exec((j?.error?.details as { retryDelay?: string }[] | undefined)?.find((d) => d.retryDelay)?.retryDelay ?? '')?.[1] ?? 0) : 0
    if (wait1 > 600 || /PerDay/.test(JSON.stringify(j?.error?.details ?? ''))) throw new ApiError(`Gemini の今日の利用上限に達しました（無料枠は1日の回数が決まっています）。${backAt(wait1)}に戻ります。急ぐときは、設定で「Claudeアプリ」を選ぶとキーなしで続けられます。`, 429, wait1 || 3600)
    if ((res.status === 429 || res.status >= 500) && attempt < tries) {
      const hint = /retry in ([\d.]+)s/i.exec(msg)
      await wait(Math.min(65000, hint ? Number(hint[1]) * 1000 + 500 : 3000 * 2 ** attempt), signal)
      continue
    }
    if (res.status === 400 && /api key/i.test(msg) || res.status === 401 || res.status === 403) throw new ApiError('Gemini の APIキーが正しくないか、権限がありません。設定を確認してください。', res.status)
    if (res.status === 404) throw new ApiError(`Gemini のモデル「${model}」が見つかりません。設定でモデル名を確認してください。`, 404)
    if (res.status === 429) throw new ApiError('Gemini の利用上限に達しました。時間をおいてから再開してください。', 429)
    throw new ApiError(`Gemini のエラー: ${msg}`, res.status)
  }
}
/** 1日の上限に達したモデル */
const used = new Set<string>()
const busy = new Map<string, number>(), free = (m: string) => (busy.get(m) ?? 0) < Date.now()
/** 代わりに使うモデル。新しい順に2つと、混みにくい軽量版 */
export function spares(model: string, list: string[]): string[] {
  const n = list.filter((m) => /^gemini-[\d.]+-flash$/.test(m)).sort((a, b) => parseFloat(b.slice(7)) - parseFloat(a.slice(7)))
  if (model === 'gemini-flash-latest') n.shift() // latest の実体なので、同じく混んでいる
  return [...n.filter((m) => m !== model && free(m)).slice(0, 2), ...list.filter((m) => m === 'gemini-flash-lite-latest' && m !== model)]
}
/** 文章用。混雑や上限なら空いているモデルに切り替える。hedge ミリ秒たっても返事がなければ別のモデルにも頼み、先に返ったほうを使う */
export async function generateText(key: string, model: string, body: object, o: { signal?: AbortSignal; hedge: number; limit?: number; onSwitch?: (m: string, daily: boolean) => void }): Promise<GResponse> {
  const alt = async () => spares(model, await listModels(key).catch(() => [])), order = free(model) ? [model] : await alt()
  if (!order.length) order.push(model)
  let daily = false
  let more: Promise<unknown> | null = order.length > 1 ? Promise.resolve() : null, next = 0, done = false, last: unknown, timer: ReturnType<typeof setTimeout> | undefined
  const live = new Map<string, AbortController>()
  return new Promise<GResponse>((ok, ng) => {
    const finish = (f: () => void) => { if (done) return; done = true; clearTimeout(timer); o.signal?.removeEventListener('abort', cancel); f(); live.forEach((c) => c.abort()) }
    const cancel = () => finish(() => ng(new DOMException('中止しました', 'AbortError')))
    const avoid = (m: string) => busy.set(m, Date.now() + 5 * 60_000)
    const go = async () => {
      if (next >= order.length) await (more ??= alt().then((x) => order.push(...x)))
      if (done) return
      if (next >= order.length) { if (!live.size) finish(() => ng(last instanceof ApiError && last.status === 429 ? last : new ApiError('Gemini が混み合っています。数分おいてからもう一度お試しください。', 503))); return }
      const m = order[next++], c = new AbortController(), t = setTimeout(() => c.abort(), o.limit ?? 180_000); live.set(m, c)
      clearTimeout(timer); timer = setTimeout(() => void go(), next > 1 ? Math.min(o.hedge, 15_000) : o.hedge) // 2つ目からは混雑とみて早めに次へ
      generate(key, m, body, c.signal, 0).then((r) => finish(() => { live.delete(m); live.forEach((_, x) => avoid(x)); if (m !== model) o.onSwitch?.(m, daily || used.has(model)); ok(r) }), (e) => {
        live.delete(m); if (done) return
        const code = e instanceof ApiError ? e.status : 0
        if (!(c.signal.aborted || code === 429 || code >= 500 || (code === 404 && m !== model))) return finish(() => ng(e))
        if (code === 404) busy.set(m, Date.now() + 86400_000); else if (e instanceof ApiError && e.retryAfter) { daily = true; used.add(m); setTimeout(() => used.delete(m), Math.min(e.retryAfter * 1000, 86400_000)); busy.set(m, Date.now() + e.retryAfter * 1000) } else avoid(m) // 提供が終わったモデルと、1日の上限に達したモデルは当面使わない
        last = e; void go()
      }).finally(() => clearTimeout(t))
    }
    if (o.signal?.aborted) return cancel()
    o.signal?.addEventListener('abort', cancel, { once: true }); void go()
  })
}
const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((ok, ng) => {
  const t = setTimeout(ok, ms)
  signal?.addEventListener('abort', () => { clearTimeout(t); ng(new DOMException('中止しました', 'AbortError')) }, { once: true })
})
export const textOf = (r: GResponse) => (r.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('')

export async function listModels(key: string): Promise<string[]> {
  const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': key } })
  if (!res.ok) throw new ApiError(res.status === 400 || res.status === 403 ? 'APIキーが正しくありません' : `接続エラー（${res.status}）`, res.status)
  const j = (await res.json()) as { models?: { name: string; supportedGenerationMethods?: string[] }[] }
  return (j.models ?? []).filter((m) => m.supportedGenerationMethods?.includes('generateContent')).map((m) => m.name.replace('models/', ''))
}

export interface CloudUtt { start: number; end: number; spk: string; text: string }
const sec = (s?: string) => (s ? parseFloat(s) : NaN)

export async function geminiTranscribe(key: string, model: string, audio: Blob, seconds: number, vocab: string[], signal?: AbortSignal): Promise<CloudUtt[]> {
  const cfg: Record<string, unknown> = { languageCodes: ['ja-JP'], diarization: true, wordTimestamp: true }
  // 3.5 系は用語ヒントと話者分離を同時に使えない
  if (vocab.length && !/3\.5-transcribe/.test(model)) cfg.customVocabulary = vocab.slice(0, 500)
  const r = await generate(key, model, {
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: audio.type, data: await base64(audio) } }] }],
    generationConfig: { audioTranscriptionConfig: cfg },
  }, signal)
  if (r.promptFeedback?.blockReason) throw new Error('Gemini がこの音声の処理を拒否しました')
  return parseTranscription(r, seconds)
}
/** 話者ごとの part を、間と長さで読みやすい発言に区切る */
export function parseTranscription(r: GResponse, seconds: number): CloudUtt[] {
  const out: CloudUtt[] = []
  const parts = r.candidates?.[0]?.content?.parts ?? []
  const totalChars = parts.reduce((s, p) => s + (p.audioTranscription?.text ?? p.text ?? '').length, 0) || 1
  let chars = 0
  for (const p of parts) {
    if (p.thought) continue
    const a = p.audioTranscription
    const text = (a?.text ?? p.text ?? '').trim()
    if (!text) continue
    const spk = a?.speakerLabel ?? 'spk_1'
    const ws = a?.words?.filter((w) => w.word) ?? []
    if (ws.length && Number.isFinite(sec(ws[0].startOffset ?? '0s'))) {
      let cur: CloudUtt | null = null
      const latin = (s: string) => /[A-Za-z0-9]$/.test(s)
      for (const w of ws) {
        const s: number = sec(w.startOffset ?? '0s'), e: number = sec(w.endOffset ?? w.startOffset ?? '0s')
        const brk: boolean = !cur || s - cur.end > 1.2 || (/[。？！?!]$/.test(cur.text) && (s - cur.end > 0.5 || cur.text.length > 90)) || cur.text.length > 220
        if (brk) { cur = { start: s, end: e, spk, text: w.word.trim() }; out.push(cur) }
        else { cur!.text += (latin(cur!.text) && /^[A-Za-z0-9]/.test(w.word) ? ' ' : '') + w.word.trim(); cur!.end = e }
      }
    } else {
      // 時刻が付かない応答では、文字数の割合で位置を推定する
      const s = (chars / totalChars) * seconds
      out.push({ start: s, end: ((chars + text.length) / totalChars) * seconds, spk, text })
    }
    chars += text.length
  }
  return out.sort((x, y) => x.start - y.start)
}
export async function base64(b: Blob): Promise<string> {
  const u = new Uint8Array(await b.arrayBuffer())
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}
