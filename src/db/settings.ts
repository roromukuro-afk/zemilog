import { useLiveQuery } from 'dexie-react-hooks'
import { db } from './schema'
import { shared } from './spaces'

export interface Settings {
  engine: 'local' | 'gemini'
  autoTranscribe: boolean
  /** chat は、キーを使わず利用者の Claude アプリに手渡しで頼む */
  llm: 'none' | 'chat' | 'claude' | 'gemini'
  geminiKey: string; claudeKey: string
  geminiAsrModel: string; geminiModel: string; claudeModel: string
  micMode: 'room' | 'near'
  bitrate: number
  modelBase: string
  /** 同期の受け口（server/sync.mjs） */
  syncBase: string
  hideFillers: boolean
  learnVoices: boolean
  /** パソコンで、届いた録音を高精度に聞き直す */
  relisten: boolean
  theme: 'auto' | 'light' | 'dark'
  consentNote: boolean
  /** open=画面をつけたまま録る / off=画面を消して録る */
  recMode: 'open' | 'off'
  /** 画面を消したときに録れるかの実測結果（秒数つき） */
  bgTest: { ok: boolean; sec: number; at: number } | null
  autoDim: boolean
  notifyStop: boolean
}
export const DEFAULTS: Settings = {
  engine: 'local', autoTranscribe: true, llm: 'none',
  geminiKey: '', claudeKey: '',
  geminiAsrModel: 'gemini-transcribe-1', geminiModel: 'gemini-flash-latest', claudeModel: 'claude-opus-5-6',
  micMode: 'room', bitrate: 48000, modelBase: 'https://huggingface.co', syncBase: 'https://br-billowing-sound-bss1i010-sync.compute.c-7.ap-southeast-1.aws.neon.tech',
  hideFillers: false, learnVoices: true, relisten: true, theme: 'auto', consentNote: true,
  recMode: 'open', bgTest: null, autoDim: true, notifyStop: false,
}
/** 書き出しに含めない項目（APIキー） */
export const SECRET_KEYS = ['geminiKey', 'claudeKey']
/** 端末ごとの値。別の端末へは持ち込まない */
export const DEVICE_KEYS = ['recMode', 'bgTest', 'notifyStop', 'syncOwner', 'syncDevice', 'syncSkip', 'syncPeers', 'relisten']

/** ワークスペースごとに変えられる設定。ほかはすべて共通 */
export const OWN_KEYS: (keyof Settings)[] = ['engine', 'llm', 'autoTranscribe', 'learnVoices']
export const isShared = (key: string) => key in DEFAULTS && !OWN_KEYS.includes(key as keyof Settings)

const merge = (rows: { key: string; value: unknown }[]): Settings =>
  ({ ...DEFAULTS, ...Object.fromEntries(rows.filter((r) => r.key in DEFAULTS).map((r) => [r.key, r.value])) }) as Settings
/** 共通の設定は共通の置き場所を優先する（以前の版では、すべて同じ所に置いていた） */
export const getSettings = async () => { const [own, all] = await Promise.all([db.settings.toArray(), shared.settings.toArray()]); return merge([...own, ...all.filter((r) => isShared(r.key))]) }
export const setSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => (isShared(key) ? shared.settings.put({ key, value }) : db.settings.put({ key, value }))
/** 以前の版で保存した共通の設定を、共通の置き場所へ写す */
export async function shareSettings() {
  const have = new Set((await shared.settings.toCollection().primaryKeys()) as string[]), rows = (await db.settings.toArray()).filter((r) => isShared(r.key) && !have.has(r.key))
  if (rows.length) await shared.settings.bulkPut(rows)
}
export const useSettings = () => useLiveQuery(getSettings, [], DEFAULTS)
