/** 登録したキーとモデルで、本番と同じ呼び出しが通るかをその場で確かめる */
import { partBlob } from '../db/bin'
import { db } from '../db/schema'
import { getSettings } from '../db/settings'
import { decodeRange, encodeForUpload, TARGET_SR } from '../lib/media'
import { geminiTranscribe } from './gemini'
import { arr, askJson, obj, oneOf, str } from './llm'

export async function testText(signal?: AbortSignal): Promise<string> {
  const r = await askJson<{ items: { type: string; text: string }[] }>({
    about: '動作の確認', signal, effort: 'low', system: 'あなたは研究会の書記です。日本語で答えてください。',
    prompt: '次の会話から、宿題と決定を1つずつ取り出してください。\n[0] 佐藤: 二つの条件を比較することにしましょう。\n[1] 鈴木: 質問紙の案は来週までに作っておきます。',
    schema: obj({ items: arr(obj({ type: oneOf('decision', 'todo'), text: str() })) }),
  })
  const pick = (t: string) => r.items.find((x) => x.type === t)?.text
  if (!pick('todo') || !pick('decision')) throw new Error('応答はありましたが、内容を正しく取り出せませんでした。別のモデルをお試しください。')
  return `決定「${pick('decision')}」、宿題「${pick('todo')}」を取り出せました`
}
/** いちばん新しい録音の冒頭20秒で試す。録音がなければ無音で接続だけを確かめる */
export async function testSpeech(signal?: AbortSignal): Promise<string> {
  const s = await getSettings()
  if (!s.geminiKey) throw new Error('先に Gemini の APIキーを入れてください')
  const rec = (await db.recordings.where('status').equals('saved').sortBy('createdAt')).at(-1)
  const part = rec && (await db.parts.where('recordingId').equals(rec.id).sortBy('idx')).find((p) => p.duration > 1), blob = part && (await partBlob(part))
  const pcm = part && blob ? await decodeRange(blob, 0, Math.min(20, part.duration), signal) : new Float32Array(TARGET_SR * 3)
  const u = await geminiTranscribe(s.geminiKey, s.geminiAsrModel, await encodeForUpload(pcm), pcm.length / TARGET_SR, [], signal)
  if (!part) return '接続できました。録音があれば、実際の文字起こしも試せます'
  return u.length ? `「${rec.title}」の冒頭を起こせました: ${u.map((x) => x.text).join('').slice(0, 60)}` : '接続できましたが、冒頭20秒に話し声が見つかりませんでした'
}
