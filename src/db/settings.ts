import { useLiveQuery } from 'dexie-react-hooks'
import { db } from './schema'

export interface Settings {
  engine: 'local' | 'gemini'
  autoTranscribe: boolean
  llm: 'none' | 'claude' | 'gemini'
  geminiKey: string; claudeKey: string
  geminiAsrModel: string; geminiModel: string; claudeModel: string
  micMode: 'room' | 'near'
  bitrate: number
  modelBase: string
  hideFillers: boolean
  learnVoices: boolean
  theme: 'auto' | 'light' | 'dark'
  consentNote: boolean
}
export const DEFAULTS: Settings = {
  engine: 'local', autoTranscribe: true, llm: 'none',
  geminiKey: '', claudeKey: '',
  geminiAsrModel: 'gemini-transcribe-1', geminiModel: 'gemini-flash-latest', claudeModel: 'claude-opus-5-6',
  micMode: 'room', bitrate: 48000, modelBase: 'https://huggingface.co',
  hideFillers: false, learnVoices: true, theme: 'auto', consentNote: true,
}
/** 書き出しに含めない項目（APIキー） */
export const SECRET_KEYS = ['geminiKey', 'claudeKey']

const merge = (rows: { key: string; value: unknown }[]): Settings =>
  ({ ...DEFAULTS, ...Object.fromEntries(rows.filter((r) => r.key in DEFAULTS).map((r) => [r.key, r.value])) }) as Settings
export const getSettings = async () => merge(await db.settings.toArray())
export const setSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => db.settings.put({ key, value })
export const useSettings = () => useLiveQuery(getSettings, [], DEFAULTS)
