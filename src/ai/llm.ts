/** 文章生成AIの共通窓口。JSON Schema どおりの結果だけを返す */
import { getSettings, type Settings } from '../db/settings'
import { generateText, textOf } from './gemini'

export class NoLLM extends Error { constructor() { super('AIが未設定です。設定画面で Claude か Gemini の APIキーを登録すると使えます。') } }
export const llmReady = (s: Settings) => s.llm === 'chat' || (s.llm === 'claude' && !!s.claudeKey) || (s.llm === 'gemini' && !!s.geminiKey)

type Schema = Record<string, unknown>
export const obj = (properties: Record<string, Schema>): Schema => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
export const arr = (items: Schema): Schema => ({ type: 'array', items })
export const str = (description?: string): Schema => ({ type: 'string', ...(description ? { description } : {}) })
export const int = (description?: string): Schema => ({ type: 'integer', ...(description ? { description } : {}) })
export const oneOf = (...e: string[]): Schema => ({ type: 'string', enum: e })

/** 同時に頼む数。Claudeアプリへの手渡しは、1件ずつ順に行う */
export const lanes = async () => { const s = await getSettings(); return s.llm === 'gemini' || s.llm === 'claude' ? 3 : 1 }
/** 最大 k 件ずつ並行して進める。1件でも失敗したら新しいものは始めず、動いている分を待ってから失敗を伝える */
export async function inParallel<T>(list: T[], k: number, f: (x: T, i: number) => Promise<unknown>): Promise<void> {
  let next = 0, bad: { e: unknown } | null = null
  await Promise.all(Array.from({ length: Math.min(k, list.length) }, async () => { while (next < list.length && !bad) { const i = next++; try { await f(list[i], i) } catch (e) { bad ??= { e } } } }))
  if (bad) throw (bad as { e: unknown }).e
}
export interface Ask { /** 何の依頼か（手渡しのときに表示する） */ about?: string; images?: { mime: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }[]; system: string; prompt: string; schema: Schema; signal?: AbortSignal; effort?: 'low' | 'medium' | 'high'; onText?: (chars: number) => void }

export async function askJson<T>(q: Ask): Promise<T> {
  const s = await getSettings()
  if (!llmReady(s)) throw new NoLLM()
  if (s.llm === 'chat') return (await import('./chat')).askByHand<T>(q)
  return s.llm === 'claude' ? askClaude<T>(s, q) : askGemini<T>(s, q)
}

async function claude(apiKey: string) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  // キーは利用者本人のもので、この端末から Anthropic へ直接送る
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, ...(import.meta.env.VITE_ANTHROPIC_BASE ? { baseURL: import.meta.env.VITE_ANTHROPIC_BASE } : {}) })
  const explain = (e: unknown, model = ''): unknown =>
    e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError ? new Error('Claude の APIキーが正しくないか、権限がありません。')
      : e instanceof Anthropic.NotFoundError ? new Error(`Claude のモデル「${model}」が見つかりません。`)
        : e instanceof Anthropic.RateLimitError ? new Error('Claude の利用上限に達しました。時間をおいてお試しください。')
          : e instanceof Anthropic.APIConnectionError ? new Error('Claude に接続できません。通信状況を確認してください。')
            : e instanceof Anthropic.APIError ? new Error(`Claude のエラー: ${e.message}`) : e
  return { client, explain }
}
/** キーが使えるかだけを確かめる（モデルの一覧を取るだけで、料金はかからない） */
export async function checkClaude(key: string) {
  const { client, explain } = await claude(key)
  try { await client.models.list({ limit: 1 }) } catch (e) { throw explain(e) }
}
async function askClaude<T>(s: Settings, q: Ask): Promise<T> {
  const { client, explain } = await claude(s.claudeKey)
  try {
    const stream = client.beta.messages.stream({
      model: s.claudeModel, max_tokens: 64000, system: q.system,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: q.effort ?? 'medium', format: { type: 'json_schema', schema: q.schema } },
      messages: [{ role: 'user', content: [...(q.images ?? []).map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mime, data: i.data } })), { type: 'text' as const, text: q.prompt }] }],
    }, { signal: q.signal })
    stream.on('text', (_d, all) => q.onText?.(all.length))
    const m = await stream.finalMessage()
    if (m.stop_reason === 'refusal') throw new Error('AIがこの内容の処理を断りました。')
    if (m.stop_reason === 'max_tokens') throw new Error('出力が長くなりすぎました。範囲を狭めてお試しください。')
    if (m.stop_reason !== 'end_turn') throw new Error('AIの出力が途中で終わりました。もう一度お試しください。')
    return JSON.parse(m.content.map((b) => (b.type === 'text' ? b.text : '')).join('')) as T
  } catch (e) {
    if (q.signal?.aborted) throw e
    throw explain(e, s.claudeModel)
  }
}
let told = 0
const tell = (m: string, daily: boolean) => { if (Date.now() - told < 5 * 60_000) return; told = Date.now(); void import('../ui/kit').then((k) => k.toast(daily ? `標準のモデルが今日の無料枠を使い切ったため、${m} で処理しました` : `標準のモデルが混み合っているため、${m} で処理しました`)) }
async function askGemini<T>(s: Settings, q: Ask): Promise<T> {
  const r = await generateText(s.geminiKey, s.geminiModel, {
    systemInstruction: { parts: [{ text: q.system }] },
    contents: [{ role: 'user', parts: [...(q.images ?? []).map((i) => ({ inlineData: { mimeType: i.mime, data: i.data } })), { text: q.prompt }] }],
    generationConfig: { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: q.schema } } },
  }, { signal: q.signal, hedge: q.effort === 'low' ? 15_000 : 40_000, // 無料枠は回数で数えられるため、急いで重ねて頼みすぎない
    onSwitch: tell })
  if (r.promptFeedback?.blockReason) throw new Error('AIがこの内容の処理を断りました。')
  const fin = r.candidates?.[0]?.finishReason
  if (fin === 'MAX_TOKENS') throw new Error('出力が長くなりすぎました。範囲を狭めてお試しください。')
  const t = textOf(r)
  if (!t) throw new Error('AIから結果が返りませんでした。もう一度お試しください。')
  return JSON.parse(t) as T
}
