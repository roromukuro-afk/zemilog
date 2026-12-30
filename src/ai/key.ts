/** コピーしたキーを見分け、使えることを確かめてから登録する。正しくないキーは保存しない */
import { getSettings, setSetting } from '../db/settings'
import { listModels } from './gemini'
import { checkClaude } from './llm'

export function readKey(text: string): { kind: 'gemini' | 'claude'; key: string } | null {
  const claude = /sk-ant-[\w-]{20,}/.exec(text)?.[0]
  if (claude) return { kind: 'claude', key: claude }
  const gemini = /AIza[\w-]{35}/.exec(text)?.[0] ?? (/^[\w.-]{30,300}$/.test(text.trim()) ? text.trim() : null)
  return gemini && !/^sk-/.test(gemini) ? { kind: 'gemini', key: gemini } : null
}
/** 一覧に既定のモデルがなければ、使える中から選ぶ */
export const pickModel = (now: string, list: string[]) => list.includes(now) || !list.length ? now : list.find((m) => m === 'gemini-flash-latest') ?? list.filter((m) => /^gemini-[\d.]+-flash$/.test(m)).sort((a, b) => parseFloat(b.slice(7)) - parseFloat(a.slice(7)))[0] ?? now
export async function registerKey(text: string): Promise<'Gemini' | 'Claude'> {
  const k = readKey(text)
  if (!k) throw new Error('コピーされているのはキーではないようです。キーの画面でコピーし直してから、もう一度押してください。')
  if (k.kind === 'claude') { await checkClaude(k.key); await setSetting('claudeKey', k.key); await setSetting('llm', 'claude'); return 'Claude' }
  const s = await getSettings(), model = pickModel(s.geminiModel, await listModels(k.key))
  await setSetting('geminiKey', k.key); await setSetting('geminiModel', model); await setSetting('llm', 'gemini')
  return 'Gemini'
}
