/** 文字起こしの進行管理。10分ごとの区間に分け、終わった区間は保存して中断後に続きから再開する */
import { partBlob } from '../db/bin'
import { db, uid, type Id, type Recording, type Segment, type Speaker, type Utterance } from '../db/schema'
import { ancestors } from '../db/ops'
import { getSettings, type Settings } from '../db/settings'
import { cluster, cosine, weightedMean } from '../engine/cluster'
import { embedClips, localTranscribe, stopEngine } from '../engine/client'
import { FULL_SET, SPEAKER_SET, modelReady } from '../engine/models'
import { decodeRange, encodeForUpload, releaseDecodeCache, TARGET_SR, wavBlob } from '../lib/media'
import { applyRules, tidy } from '../lib/text'
import { applyToKnowledge } from './analyze'
import { geminiTranscribe, type CloudUtt } from './gemini'

const SEG_SEC = 600
/** 録音全体で同一人物とみなす類似度 */
const LINK = 0.5
/** 登録済みメンバーの声とみなす類似度 */
const KNOWN = 0.55
/** 1回の送信の上限（base64 で約1.33倍になり、20MB まで受け付けられる） */
const MAX_UPLOAD = 13_500_000
/** Gemini で話者をつなぐときに使う区間あたりの声の長さ */
const CLIP_SEC = 12

let running: { id: Id; abort: AbortController } | null = null
let kicked = false, again = false, used = false, ear: AbortController | null = null
const wants: { id: Id; ear: 'sense' | 'haas' | 'gemini'; ok: (n: number) => void; ng: (e: unknown) => void; abort: AbortController }[] = []

export async function enqueue(id: Id, reset = false) {
  if (reset) await db.segments.where('recordingId').equals(id).delete()
  await db.recordings.update(id, { asr: 'queued', asrError: undefined, asrProgress: 0, ears: undefined })
  ear?.abort() // 新しい文字起こしを優先し、聞き直しはあとで続きから
  if (kicked) again = true
  void kick()
}
export async function cancel(id: Id) {
  if (running?.id === id) running.abort.abort()
  await db.recordings.update(id, { asr: 'none', asrProgress: undefined, asrStage: undefined })
}
/** 待ち行列を1件ずつ処理する。アプリ起動時にも呼び、途中だったものを再開する */
export async function kick() {
  if (kicked) return
  kicked = true
  // ほかのタブが処理しているあいだは順番を待つ（同じ録音を二重に起こさず、メモリも使いすぎない）
  const turn = async (f: () => Promise<void>) => { if (navigator.locks) await navigator.locks.request('zemi-asr', f); else await f() }
  try { await turn(async () => {
    await db.recordings.where('asr').equals('running').modify({ asr: 'queued' })
    for (;;) {
      const r = (await db.recordings.where('asr').equals('queued').sortBy('createdAt'))[0]
      if (!r) break
      await run(r)
    }
    // 頼まれた聞き直し、そのあと、届いた録音の高精度の聞き直し
    const { nextToHear, relisten } = await import('./relisten'), tried = new Set<Id>()
    for (;;) {
      if (await db.recordings.where('asr').equals('queued').count()) { again = true; break }
      const w = wants.shift(), r = w ? undefined : await nextToHear()
      if (!w && (!r || tried.has(r.id))) break
      if (r) tried.add(r.id)
      used = true; ear = w?.abort ?? new AbortController()
      try { const n = await relisten(w?.id ?? r!.id, w?.ear ?? 'haas', { signal: ear.signal }); w?.ok(n) } catch (e) { if (w) w.ng(e); else if (!ear.signal.aborted) { console.warn(e); break } } finally { ear = null }
    }
  }) } finally { kicked = false; if (used) { used = false; stopEngine(); releaseDecodeCache() } if (again || wants.length) { again = false; void kick() } }
}
/** 1つの録音を、別の聞き取りで確かめる。自動の聞き直しより先に行う */
export function askToHear(id: Id, by: 'sense' | 'haas' | 'gemini', signal?: AbortSignal): Promise<number> {
  return new Promise((ok, ng) => {
    const abort = new AbortController(), w = { id, ear: by, ok, ng, abort }
    signal?.addEventListener('abort', () => { const i = wants.indexOf(w); if (i >= 0) { wants.splice(i, 1); ng(signal.reason) } else abort.abort(signal.reason) }, { once: true })
    wants.push(w); if (kicked) { ear?.abort(); again = true } else void kick()
  })
}

async function run(rec: Recording) {
  used = true
  const st = await getSettings()
  const abort = new AbortController()
  running = { id: rec.id, abort }
  const report = (p: number, stage: string) => { if (!abort.signal.aborted) void db.recordings.update(rec.id, { asrProgress: p, asrStage: stage }) }
  let wake: WakeLockSentinel | null = null
  try {
    if (st.engine === 'local' && !(await modelReady(FULL_SET))) throw new Error('端末内モデルが未ダウンロードです。設定からダウンロードしてください。')
    if (st.engine === 'gemini' && !st.geminiKey) throw new Error('Gemini の APIキーが未設定です。設定から登録してください。')
    await db.recordings.update(rec.id, { asr: 'running', asrEngine: st.engine, asrProgress: 0, asrStage: '準備しています', asrError: undefined })
    wake = await navigator.wakeLock?.request('screen').catch(() => null)
    const plan = await makePlan(rec.id)
    if (!plan.length) throw new Error('音声データがありません')
    for (let i = 0; i < plan.length; i++) {
      const s = plan[i]
      const base = i / plan.length
      if (await db.segments.get(s.id)) { report(base, '再開しています'); continue }
      if (st.engine === 'local') guard(s.id)
      const label = plan.length > 1 ? `（${i + 1}/${plan.length}）` : ''
      const seg = await processSegment(rec, s, st, (p, stage) => report(base + p / plan.length, stage + label), abort.signal)
      await db.segments.put(seg)
      attempt(s.id, 0)
    }
    abort.signal.throwIfAborted()
    report(0.99, '話者をまとめています')
    await assemble(rec.id)
    await db.recordings.update(rec.id, { asr: 'done', asrProgress: 1, asrStage: undefined })
  } catch (e) {
    try { for (const k of Object.keys(localStorage)) if (k.startsWith('zemilog-try:')) localStorage.removeItem(k) } catch { /* 数えられない環境では何もしない */ }
    if (abort.signal.aborted) return
    console.error(e)
    await db.recordings.update(rec.id, { asr: 'error', asrError: explain(e), asrStage: undefined })
  } finally {
    running = null
    void wake?.release().catch(() => {})
  }
}

const LOW_MEMORY = 'この端末ではメモリが足りず、端末内の文字起こしを終えられませんでした。他のアプリを閉じてやり直すか、設定で Gemini に切り替えるか、データを書き出してパソコンのブラウザーで処理してください。録音は残っています。'
export function explain(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return /bad_alloc|out of memory|could not allocate|RangeError|memory access out of bounds|ERROR_CODE: 6/i.test(m) ? LOW_MEMORY : m
}

/** メモリ不足でページごと落ちると、再読み込みのたびに同じ処理で落ち続ける。2回続けて終わらなければ止める */
const tryKey = (id: string) => `zemilog-try:${id}`
function attempt(id: string, n: number) { try { if (n) localStorage.setItem(tryKey(id), String(n)); else localStorage.removeItem(tryKey(id)) } catch { /* 数えられなくても処理は続ける */ } }
function guard(id: string) {
  let n = 0
  try { n = Number(localStorage.getItem(tryKey(id)) ?? 0) } catch { /* 同上 */ }
  if (n >= 2) { attempt(id, 0); throw new Error(LOW_MEMORY) }
  attempt(id, n + 1)
}

interface Plan { id: string; partId: Id; offset: number; start: number; end: number }
async function makePlan(recordingId: Id): Promise<Plan[]> {
  const out: Plan[] = []
  for (const p of await db.parts.where('recordingId').equals(recordingId).sortBy('idx')) {
    if (p.duration < 0.3) continue
    // 短い余りは前の区間に含める
    const n = Math.max(1, Math.round(p.duration / SEG_SEC))
    const len = p.duration / n
    for (let i = 0; i < n; i++) out.push({ id: `${p.id}:${i}/${n}`, partId: p.id, offset: p.offset, start: i * len, end: (i + 1) * len })
  }
  return out
}

async function processSegment(rec: Recording, s: Plan, st: Settings, report: (p: number, stage: string) => void, signal: AbortSignal): Promise<Segment> {
  report(0, '音声を読み込んでいます')
  const part = (await db.parts.get(s.partId))!, source = await partBlob(part)
  if (!source) throw new Error('音声データを読み出せませんでした')
  // ファイル内で区切る場合は、前後の静かな位置へ寄せて語の途中で切らない
  const inner0 = s.start > 0.01, inner1 = s.end < part.duration - 0.01
  const a = inner0 ? await quietCut(source, s.start, signal) : s.start
  const b = inner1 ? await quietCut(source, s.end, signal) : s.end
  const pcm = await decodeRange(source, a, b, signal)
  const at = s.offset + a
  const base = { id: s.id, recordingId: rec.id, partId: s.partId, start: s.offset + a, end: s.offset + b }
  const hint = rec.speakerCount || (rec.participants.length > 1 ? rec.participants.length : undefined)
  if (st.engine === 'local') {
    const r = await localTranscribe(pcm, { maxSpeakers: hint, onProgress: report, signal })
    return {
      ...base,
      result: { utts: r.utts.map((u) => ({ ...u, start: at + u.start, end: at + u.end })), centroids: r.centroids.map((c) => [...c]), seconds: r.seconds },
    }
  }
  report(0.1, '音声を送信しています')
  // 1回に送れる大きさには上限があるため、圧縮できない端末では短く区切って送る
  const words = await glossary(rec.pageId), utts: CloudUtt[] = []
  const whole = await encodeForUpload(pcm, { blob: source, start: a, end: b })
  const pieces = Math.ceil(whole.size / MAX_UPLOAD), step = Math.ceil(pcm.length / pieces)
  for (let i = 0; i < pieces; i++) {
    const from = i * step, audio = pieces === 1 ? whole : wavBlob(pcm.subarray(from, from + step))
    report(0.25 + (i / pieces) * 0.6, '文字に起こしています')
    const got = await geminiTranscribe(st.geminiKey, st.geminiAsrModel, audio, Math.min(step, pcm.length - from) / TARGET_SR, words, signal)
    utts.push(...got.map((u) => ({ ...u, start: u.start + from / TARGET_SR, end: u.end + from / TARGET_SR, spk: pieces > 1 ? `${i}:${u.spk}` : u.spk })))
  }
  const labels = [...new Set(utts.map((u) => u.spk))]
  const secs = labels.map((l) => utts.filter((u) => u.spk === l).reduce((t, u) => t + u.end - u.start, 0))
  let centroids: (number[] | null)[] = labels.map(() => null)
  if (await modelReady(SPEAKER_SET)) {
    report(0.85, '声の特徴を調べています')
    const clips = labels.map((l) => gather(pcm, utts.filter((u) => u.spk === l)))
    const ok = clips.map((c) => c.length >= TARGET_SR)
    const e = await embedClips(clips.filter((_, i) => ok[i]), signal)
    let k = 0
    centroids = ok.map((o) => (o ? [...e[k++]] : null))
  }
  return { ...base, result: { utts: utts.map((u) => ({ start: at + u.start, end: at + u.end, k: labels.indexOf(u.spk), text: u.text, low: [] })), centroids, seconds: secs } }
}
function gather(pcm: Float32Array, utts: { start: number; end: number }[]) {
  const long = [...utts].sort((a, b) => b.end - b.start - (a.end - a.start))
  const out = new Float32Array(CLIP_SEC * TARGET_SR)
  let n = 0
  for (const u of long) {
    const c = pcm.subarray(Math.round((u.start + 0.1) * TARGET_SR), Math.round((u.end - 0.1) * TARGET_SR))
    const m = Math.min(c.length, out.length - n)
    if (m > 0) { out.set(c.subarray(0, m), n); n += m }
  }
  return out.slice(0, n)
}
async function quietCut(blob: Blob, t: number, signal: AbortSignal) {
  const from = Math.max(0, t - 6)
  const x = await decodeRange(blob, from, t + 6, signal)
  const w = Math.round(0.3 * TARGET_SR), step = w >> 2
  let best = t, be = Infinity
  for (let i = 0; i + w < x.length; i += step) {
    let e = 0
    for (let k = i; k < i + w; k += 2) e += x[k] * x[k]
    if (e < be) { be = e; best = from + (i + w / 2) / TARGET_SR }
  }
  return best
}

/** テーマを限った修正や用語は、その子ページの録音にも効かせる */
async function scope(pageId: Id | null) {
  const ids = new Set(ancestors(await db.pages.toArray(), pageId).map((p) => p.id))
  return (p: Id | null) => p === null || p === pageId || ids.has(p)
}
export async function glossary(pageId: Id | null): Promise<string[]> {
  const [terms, rules, concepts, own] = await Promise.all([db.terms.toArray(), db.rules.toArray(), db.concepts.toArray(), scope(pageId)])
  const list = [...terms.filter((t) => own(t.pageId)).map((t) => t.term), ...rules.filter((r) => r.enabled && own(r.pageId)).map((r) => r.right), ...concepts.filter((c) => c.origin !== 'auto').map((c) => c.label)]
  return [...new Set(list.map((s) => s.trim()).filter((s) => s.length >= 2))]
}
export async function activeRules(pageId: Id | null) {
  const own = await scope(pageId)
  return (await db.rules.toArray()).filter((r) => r.enabled && own(r.pageId))
}
/** 覚えた修正を、これまでの文字起こしすべてに反映する。直した発言の数を返す */
export async function applyRulesToAll(): Promise<number> {
  let n = 0
  for (const rec of await db.recordings.where('asr').equals('done').toArray()) {
    const rules = await activeRules(rec.pageId)
    if (!rules.length) continue
    const used = new Map<Id, number>()
    await db.utterances.where('recordingId').equals(rec.id).modify((u) => {
      const x = applyRules(u.text, u.low, rules)
      if (!x.used.length) return
      u.text = x.text; u.low = x.low; delete u.fixes; n++
      u.learned = [...(u.learned ?? []), ...x.used.map(({ wrong, right }) => ({ wrong, right }))]
      x.used.forEach((r) => used.set(r.id, (used.get(r.id) ?? 0) + 1))
    })
    for (const [id, k] of used) await db.rules.where('id').equals(id).modify((r) => { r.hits += k })
    await applyToKnowledge(rec.id, rules)
  }
  return n
}

/** 区間ごとの話者を録音全体でつなぎ、学習済みの修正を当てて発言として保存する */
export async function assemble(recordingId: Id) {
  const rec = (await db.recordings.get(recordingId))!
  const segs = (await db.segments.where('recordingId').equals(recordingId).toArray()).sort((a, b) => a.start - b.start)
  const { map, speakers } = linkSpeakers(segs, rec.speakerCount || (rec.participants.length > 1 ? rec.participants.length : undefined))
  const members = await db.members.toArray()
  matchMembers(speakers, members.filter((m) => m.voice?.length && (!rec.participants.length || rec.participants.includes(m.id))))
  const rules = await activeRules(rec.pageId)
  const used = new Map<Id, number>()
  const utts: Utterance[] = []
  for (const s of segs) for (const u of s.result.utts) {
    const clean = s.result.centroids.length && u.low.length ? retidy(u.text, u.low) : { text: tidy(u.text), low: [] as [number, number][] }
    if (!clean.text) continue
    const r = applyRules(clean.text, clean.low, rules)
    r.used.forEach((x) => used.set(x.id, (used.get(x.id) ?? 0) + 1))
    utts.push({
      id: uid(), recordingId, start: u.start, end: u.end, spk: map.get(`${s.id}:${u.k}`) ?? 'S1', text: r.text, raw: clean.text, low: r.low,
      ...(r.used.length ? { learned: r.used.map(({ wrong, right }) => ({ wrong, right })) } : {}),
    })
  }
  await db.transaction('rw', db.utterances, db.recordings, db.rules, async () => {
    await db.utterances.where('recordingId').equals(recordingId).delete()
    await db.utterances.bulkAdd(utts)
    await db.recordings.update(recordingId, { speakers })
    for (const [id, n] of used) await db.rules.where('id').equals(id).modify((r) => { r.hits += n })
  })
}
/** 整形で文字数が変わるため、低信頼の語は整形後の位置を探し直す */
export function retidy(text: string, low: [number, number][]) {
  const t = tidy(text)
  const out: [number, number][] = []
  let from = 0
  for (const [a, b] of low) {
    const w = text.slice(a, b).replace(/\s/g, '')
    if (!w) continue
    const guess = Math.max(from, Math.round((a / Math.max(1, text.length)) * t.length) - 4)
    let i = t.indexOf(w, guess)
    if (i < 0) i = t.indexOf(w, from)
    if (i < 0) continue
    out.push([i, i + w.length]); from = i + w.length
  }
  return { text: t, low: out }
}
export function linkSpeakers(segs: Pick<Segment, 'id' | 'result'>[], max?: number): { map: Map<string, string>; speakers: Speaker[] } {
  const items = segs.flatMap((s) => s.result.centroids.map((c, k) => ({ seg: s.id, k, c, sec: s.result.seconds[k] ?? 0 })))
  const known = items.filter((i) => i.c)
  const labels = cluster(known.map((i) => i.c!), { threshold: LINK, maxClusters: max, weights: known.map((i) => Math.max(0.5, i.sec)), group: known.map((i) => i.seg) })
  let next = labels.length ? Math.max(...labels) + 1 : 0
  const lab = new Map(known.map((i, n) => [`${i.seg}:${i.k}`, labels[n]]))
  // 声紋が取れなかった話者は、区間ごとに別人として扱う（後から手で統合できる）
  for (const i of items) if (!i.c) lab.set(`${i.seg}:${i.k}`, segs.length === 1 ? 1000 + i.k : 1000 + next++)
  const order: number[] = []
  for (const s of segs) for (const u of s.result.utts) { const l = lab.get(`${s.id}:${u.k}`); if (l !== undefined && !order.includes(l)) order.push(l) }
  const speakers: Speaker[] = order.map((l, i) => {
    const g = items.filter((x) => lab.get(`${x.seg}:${x.k}`) === l)
    const v = g.filter((x) => x.c)
    return {
      id: `S${i + 1}`, color: i % 8, seconds: g.reduce((s, x) => s + x.sec, 0),
      ...(v.length ? { centroid: [...weightedMean(v.map((x) => x.c!), v.map((x) => Math.max(0.5, x.sec)))] } : {}),
    }
  })
  return { map: new Map([...lab].filter(([, l]) => order.includes(l)).map(([k, l]) => [k, `S${order.indexOf(l) + 1}`])), speakers }
}
/** 似ている組から順に、1人1名で対応づける */
export function matchMembers(speakers: Speaker[], members: { id: Id; name: string; color: number; voice?: number[] }[]) {
  const pairs = speakers.flatMap((s) => members.map((m) => ({ s, m, v: s.centroid && m.voice ? cosine(s.centroid, m.voice) : 0 }))).filter((p) => p.v >= KNOWN).sort((a, b) => b.v - a.v)
  const done = new Set<unknown>()
  for (const { s, m } of pairs) {
    if (done.has(s) || done.has(m)) continue
    done.add(s); done.add(m)
    s.memberId = m.id; s.name = m.name; s.color = m.color
  }
}
/** 名前を付けた話者の声を覚え、次回から自動で名前を付ける */
export async function learnVoice(memberId: Id, sp: Speaker) {
  if (!sp.centroid || sp.seconds < 4 || !(await getSettings()).learnVoices) return
  const m = await db.members.get(memberId)
  if (!m) return
  const w = Math.min(m.voiceSec, 600)
  const voice = m.voice?.length ? weightedMean([m.voice, sp.centroid], [w, sp.seconds]) : Float32Array.from(sp.centroid)
  await db.members.update(memberId, { voice: [...voice], voiceSec: m.voiceSec + sp.seconds })
}
