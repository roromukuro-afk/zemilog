/** ほかのアプリの文字起こしを取り込む。新しい回として残すか、すでにある録音の聞き取りと突き合わせる */
import { db, uid, type Id, type Speaker, type Utterance } from '../db/schema'
import { newRecording } from '../db/ops'
import { spread } from '../lib/align'
import { hear } from '../lib/ears'
import { applyRules, tidy } from '../lib/text'
import { timeline, type Talk } from '../lib/transcript'
import { activeRules } from './transcribe'

async function build(t: Talk, recordingId: Id, pageId: Id | null, duration?: number) {
  const rules = await activeRules(pageId), members = await db.members.toArray(), at = timeline(t.said, duration), names = t.who.length ? t.who : ['']
  const speakers: Speaker[] = names.map((n, i) => { const m = members.find((x) => x.name === n); return { id: `S${i + 1}`, color: m?.color ?? i % 8, seconds: 0, ...(n ? { name: n } : {}), ...(m ? { memberId: m.id } : {}) } })
  const utts: Utterance[] = t.said.map((s, i) => { const raw = tidy(s.text), r = applyRules(raw, [], rules), sp = speakers[Math.max(0, names.indexOf(s.who ?? ''))]; sp.seconds += at[i].end - at[i].start; return { id: uid(), recordingId, ...at[i], spk: sp.id, text: r.text, raw, low: [], by: 'other', ...(r.used.length ? { learned: r.used.map(({ wrong, right }) => ({ wrong, right })) } : {}) } })
  return { speakers, utts }
}
/** 音声のない、文字だけの回として残す */
export async function bringTalk(t: Talk, o: { title: string; pageId: Id | null; createdAt?: number }): Promise<Id> {
  const rec = newRecording({ title: o.title, pageId: o.pageId, source: 'text', asr: 'done', ears: ['other'], ...(o.createdAt ? { createdAt: o.createdAt } : {}) }), { speakers, utts } = await build(t, rec.id, o.pageId)
  await db.transaction('rw', db.recordings, db.utterances, async () => { await db.recordings.add({ ...rec, speakers, duration: t.timed ? utts.at(-1)!.end : 0 }); await db.utterances.bulkAdd(utts) })
  return rec.id
}
/** まだ文字起こししていない録音に、そのまま付ける */
export async function attachTalk(id: Id, t: Talk) {
  const rec = (await db.recordings.get(id))!, { speakers, utts } = await build(t, id, rec.pageId, rec.duration)
  await db.transaction('rw', db.recordings, db.utterances, async () => { await db.utterances.where('recordingId').equals(id).delete(); await db.utterances.bulkAdd(utts); await db.recordings.update(id, { speakers, asr: 'done', asrError: undefined, asrProgress: undefined, asrStage: undefined, ears: ['other'] }) })
}
/** いまの文字起こしと突き合わせる。別の話だと分かれば取り込まない */
export async function compareTalk(id: Id, t: Talk, name: string): Promise<number> {
  const rec = (await db.recordings.get(id))!, utts = (await db.utterances.where('recordingId').equals(id).sortBy('start')).filter((u) => u.text), { texts, like } = spread(utts.map((u) => u.text), t.said.map((s) => s.text).join('\n'))
  if (like < 0.35) throw new Error('この録音とは別の話のようです。新しい回として取り込んでください')
  const rules = await activeRules(rec.pageId); let n = 0
  await db.transaction('rw', db.utterances, db.recordings, async () => {
    for (const [i, u] of utts.entries()) if (texts[i]) { n++; await db.utterances.update(u.id, { alts: hear(u, 'other', texts[i], rules, rec.asrEngine, name).alts }) }
    await db.recordings.where('id').equals(id).modify((r) => { r.ears = [...new Set([...(r.ears ?? []), 'other' as const])] })
  })
  return n
}
