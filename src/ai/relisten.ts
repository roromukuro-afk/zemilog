/**
 * すでにある文字起こしを、別の聞き取りで確かめる。発言の区切りと番号はそのままなので、論点・メモ・資料からのつながりは切れない。
 * 1区間ずつ保存し、途中で閉じても続きから再開する。
 */
import { partBlob } from '../db/bin'
import { db, type Ear, type Id, type Recording, type Utterance } from '../db/schema'
import { getSettings } from '../db/settings'
import { listen } from '../engine/client'
import { FULL_SET, modelReady, PRECISE_SET } from '../engine/models'
import { spread } from '../lib/align'
import { isDesk } from '../lib/device'
import { earOf, hear } from '../lib/ears'
import { decodeRange, encodeForUpload, TARGET_SR } from '../lib/media'
import { geminiTranscribe } from './gemini'
import { activeRules, glossary } from './transcribe'

const WINDOW = 240
export interface Hearing { id: Id; ear: Ear; p: number }
let now: Hearing | null = null
const subs = new Set<() => void>()
const set = (h: Hearing | null) => { now = h; subs.forEach((f) => f()) }
/** いま聞き直しているもの（この画面だけ） */
export const hearing = { subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }, get: () => now }
export const preciseReady = () => modelReady(PRECISE_SET)
const done = (u: Utterance, ear: Ear, engine?: string) => earOf(u, engine) === ear || !!u.alts?.some((a) => a.by === ear)

/** 1つの録音を、指定した聞き取りで聞き直す。直した数（本文が変わった発言）を返す */
export async function relisten(id: Id, ear: 'sense' | 'haas' | 'gemini', o: { signal?: AbortSignal } = {}): Promise<number> {
  const rec = await db.recordings.get(id)
  if (!rec) return 0
  const st = await getSettings(), rules = await activeRules(rec.pageId), parts = (await db.parts.where('recordingId').equals(id).sortBy('idx')).filter((p) => p.duration > 0.3)
  if (ear === 'gemini' && !st.geminiKey) throw new Error('Gemini の APIキーが未設定です')
  const words = ear === 'gemini' ? await glossary(rec.pageId) : [], total = rec.duration || 1; let changed = 0
  set({ id, ear, p: 0 })
  try {
    for (const p of parts) {
      let blob: Blob | null = null
      for (let t = 0; t < p.duration; t += WINDOW) {
        o.signal?.throwIfAborted()
        const from = p.offset + t, to = Math.min(p.offset + p.duration, from + WINDOW), list = (await db.utterances.where('recordingId').equals(id).sortBy('start')).filter((u) => u.start >= from - 0.01 && u.start < to && u.text)
        const todo = list.filter((u) => !done(u, ear, rec.asrEngine))
        if (!todo.length) continue
        blob ??= await partBlob(p)
        if (!blob) throw new Error('この端末に音声がありません。録音した端末の 設定 > 同期 で「音声も預ける」を入れると届きます')
        const end = Math.min(p.offset + p.duration, Math.max(to, ...todo.map((u) => u.end)) + 0.3), a = Math.max(p.offset, Math.min(from, todo[0].start) - 0.3), pcm = await decodeRange(blob, a - p.offset, end - p.offset, o.signal)
        const step = (q: number) => set({ id, ear, p: (from + q * (to - from)) / total })
        let texts: string[]
        if (ear === 'gemini') { const said = await geminiTranscribe(st.geminiKey, st.geminiAsrModel, await encodeForUpload(pcm), pcm.length / TARGET_SR, words, o.signal); texts = spread(todo.map((u) => u.text), said.map((s) => s.text).join('\n')).texts }
        else texts = await listen(pcm, todo.map((u) => [Math.max(0, u.start - a - 0.1), u.end - a + 0.15]), ear, { signal: o.signal, onProgress: step })
        // 聞いているあいだに直されたかもしれないので、今の行に重ねる
        await db.transaction('rw', db.utterances, async () => { for (const [i, u] of todo.entries()) await db.utterances.where('id').equals(u.id).modify((x) => { const was = x.text, q = hear(x, ear, texts[i], rules, rec.asrEngine); for (const [k, v] of Object.entries(q)) if (v === undefined) delete (x as unknown as Record<string, unknown>)[k]; else (x as unknown as Record<string, unknown>)[k] = v; if (!x.alts?.some((z) => z.by === ear) && earOf(x, rec.asrEngine) !== ear) x.alts = [...(x.alts ?? []), { by: ear, text: '' }]; if (x.text !== was) changed++ }) })
        step(1)
      }
    }
    await db.recordings.where('id').equals(id).modify((r) => { r.ears = [...new Set([...(r.ears ?? []), ear])] })
    return changed
  } finally { set(null) }
}
/** パソコンに高精度の聞き取りが入っていれば、まだ聞き直していない録音を新しい順に1つ選ぶ。音声が届いていないものは後回し */
export async function nextToHear(): Promise<Recording | undefined> {
  if (!isDesk || !(await getSettings()).relisten || !(await preciseReady())) return
  const list = (await db.recordings.where('asr').equals('done').toArray()).filter((r) => r.status === 'saved' && r.source !== 'text' && !r.ears?.includes('haas')).sort((a, b) => b.createdAt - a.createdAt)
  for (const r of list) { const ps = (await db.parts.where('recordingId').equals(r.id).toArray()).filter((p) => p.duration > 0.3); let ok = ps.length > 0; for (const p of ps) if (!p.blob && !(await db.bin.where('id').equals(p.id).count()) && !(await db.cloud.get(p.id))) ok = false; if (ok) return r }
}
export const canSense = () => modelReady(FULL_SET)
