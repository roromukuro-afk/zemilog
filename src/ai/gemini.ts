/** Gemini API（generateContent）の薄い呼び出し口 */
const BASE = 'https://generativelanguage.googleapis.com/v1beta'
export class ApiError extends Error { constructor(m: string, public status: number, public retryAfter = 0) { super(m) } }

export interface GPart {
  text?: string; thought?: boolean
  audioTranscription?: { text?: string; speakerLabel?: string; words?: { word: string; startOffset?: string; endOffset?: string }[] }
}
export interface GResponse { candidates?: { content?: { parts?: GPart[] }; finishReason?: string }[]; promptFeedback?: { blockReason?: string } }

export async function generate(key: string, model: string, body: object, signal?: AbortSignal): Promise<GResponse> {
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
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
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
