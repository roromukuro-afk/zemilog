/**
 * 録音の本体。長時間・画面オフ・異常終了を前提に作る。
 *  - 4秒ごとの断片をその場で IndexedDB に書く（落ちても直前まで残る）
 *  - 約10分ごと、できるだけ静かな瞬間に独立したファイルへ切り替える
 *  - マイクが止まった区間は必ず検出して記録し、戻ったら自動で録音を再開する
 */
import { chunksOf, putBin } from '../db/bin'
import { db, uid, type Gap, type Id, type Part } from '../db/schema'
import { newRecording } from '../db/ops'
import { getSettings } from '../db/settings'
import { isIOS } from '../lib/device'
import { makeSeekable } from '../lib/media'

const TIMESLICE = 4000
export const PART_SEC = Number(import.meta.env.VITE_PART_SEC ?? 600)
const LOCK = 'zemilog-recording'

export type RecState = 'idle' | 'starting' | 'recording' | 'paused' | 'stopping'
export interface RecSnapshot {
  state: RecState; id: Id | null; interrupted: string | null; silent: boolean; gaps: Gap[]; bytes: number; wake: boolean; keepOpen: boolean; battery: { level: number; charging: boolean } | null; lastGap: Gap | null; error: string | null
}
interface Live { part: Part; mr: MediaRecorder; seq: number; writes: Promise<unknown>; done: Promise<void>; startedAt: number }

export const pickMime = () => {
  const list = isIOS ? ['audio/mp4', 'audio/webm;codecs=opus'] : ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
  return list.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
}

class Recorder {
  private snap: RecSnapshot = { state: 'idle', id: null, interrupted: null, silent: false, gaps: [], bytes: 0, wake: false, keepOpen: true, battery: null, lastGap: null, error: null }
  private subs = new Set<() => void>()
  private stream: MediaStream | null = null
  private live: Live | null = null
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private buf = new Float32Array(1024)
  private acc = 0
  private mark = 0
  private idx = 0
  private gapStart: { at: number; reason: string } | null = null
  private lastData = 0
  private quietSince = 0
  private ctxTime = 0
  private wakeLock: WakeLockSentinel | null = null
  private release: (() => void) | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  private opts = { bitrate: 48000, near: false }
  private busy = false
  private notify = false
  private batteryOff: (() => void) | null = null

  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f) } }
  getSnapshot = () => this.snap
  private set(p: Partial<RecSnapshot>) { this.snap = { ...this.snap, ...p }; this.subs.forEach((f) => f()) }

  /** 録音の時間軸（一時停止中は進まない） */
  elapsed() { return this.acc + (this.snap.state === 'recording' || this.snap.state === 'starting' && this.mark ? (performance.now() - this.mark) / 1000 : 0) }
  /** 0〜1 の音量。波形表示と無音検知に使う */
  level() {
    if (!this.analyser) return 0
    this.analyser.getFloatTimeDomainData(this.buf)
    let s = 0
    for (const v of this.buf) s += v * v
    return Math.sqrt(s / this.buf.length)
  }

  async start(o: { pageId: Id | null; title: string; participants: Id[]; speakerCount?: number }): Promise<Id> {
    if (this.snap.state !== 'idle') throw new Error('すでに録音中です')
    this.set({ state: 'starting', error: null, gaps: [], lastGap: null, interrupted: null, bytes: 0, silent: false })
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('このブラウザーでは録音できません。https で開いているか確認してください。')
      const st = await getSettings()
      this.opts = { bitrate: st.bitrate, near: st.micMode === 'near' }
      this.notify = st.notifyStop
      this.set({ keepOpen: isIOS || st.recMode === 'open' })
      navigator.storage?.persist?.().catch(() => {})
      await this.openMic()
      const rec = newRecording({ ...o, status: 'recording', source: 'mic' })
      await db.recordings.add(rec)
      this.acc = 0; this.idx = 0; this.gapStart = null; this.mark = performance.now(); this.lastData = Date.now()
      this.set({ state: 'recording', id: rec.id })
      await this.openPart()
      this.hold()
      await this.lockScreen()
      document.addEventListener('visibilitychange', this.onVisible)
      addEventListener('pageshow', this.onVisible)
      addEventListener('beforeunload', this.onUnload)
      this.timer = setInterval(this.tick, 340)
      this.mediaSession(o.title)
      void this.watchBattery()
      return rec.id
    } catch (e) {
      this.cleanup()
      this.set({ state: 'idle', id: null, error: micError(e) })
      throw new Error(micError(e))
    }
  }

  async pause() {
    if (this.snap.state !== 'recording') return
    this.acc = this.elapsed()
    this.endGap()
    this.set({ state: 'paused' })
    // 再開後のずれを防ぐため、一時停止ごとに区間を閉じる
    await this.closePart()
    await this.persist()
  }
  async resume() {
    if (this.snap.state !== 'paused') return
    if (!this.micAlive()) await this.openMic()
    this.mark = performance.now(); this.lastData = Date.now()
    this.set({ state: 'recording' })
    await this.openPart()
    await this.lockScreen()
  }
  async stop(): Promise<Id | null> {
    const id = this.snap.id
    if (!id || this.snap.state === 'stopping') return id
    this.acc = this.elapsed()
    this.endGap()
    this.set({ state: 'stopping' })
    clearInterval(this.timer)
    // 後始末で何が起きても、画面を「保存しています」のまま止めない
    try {
      await this.closePart().catch((e) => console.error(e))
      await finalizeRecording(id, this.snap.gaps)
    } catch (e) {
      console.error(e)
      this.set({ error: '録音の仕上げに失敗しました。録った音声は残っているので、アプリを開き直すと復旧します。' })
    } finally {
      this.cleanup()
      this.set({ state: 'idle', id: null, interrupted: null })
    }
    return id
  }
  dismissGap() { this.set({ lastGap: null }) }

  // ---- マイク ----
  private micAlive() { const t = this.stream?.getAudioTracks()[0]; return !!t && t.readyState === 'live' }
  private async openMic() {
    this.stream?.getTracks().forEach((t) => { t.onended = t.onmute = t.onunmute = null; t.stop() })
    const near = this.opts.near
    this.stream = await navigator.mediaDevices.getUserMedia({
      // 会議室では遠くの声が削られないよう、通話向けの処理を切る
      audio: { channelCount: 1, echoCancellation: near, noiseSuppression: near, autoGainControl: true },
    })
    const t = this.stream.getAudioTracks()[0]
    t.onmute = () => this.beginGap('マイクが他のアプリや画面ロックで停止')
    t.onunmute = () => { void this.recover() }
    t.onended = () => { this.beginGap('マイクが切断'); void this.recover() }
    if (t.muted) this.beginGap('マイクが停止中')
    try {
      await this.ctx?.close().catch(() => {})
      this.ctx = new AudioContext()
      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 2048
      this.ctx.createMediaStreamSource(this.stream).connect(this.analyser)
      void this.ctx.resume()
    } catch { this.analyser = null }
  }

  // ---- 区間 ----
  private async openPart() {
    const id = this.snap.id!
    const mime = pickMime()
    const part: Part = { id: uid(), recordingId: id, idx: this.idx++, offset: this.elapsed(), duration: 0, mime, size: 0, state: 'open' }
    const mr = new MediaRecorder(this.stream!, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: this.opts.bitrate })
    part.mime = mr.mimeType || mime
    await db.parts.add(part)
    let finish!: () => void
    const live: Live = { part, mr, seq: 0, writes: Promise.resolve(), done: new Promise((r) => { finish = r }), startedAt: this.elapsed() }
    mr.ondataavailable = (e) => {
      this.lastData = Date.now()
      if (!e.data.size) return
      const seq = live.seq++
      live.writes = live.writes.then(async () => {
        await db.chunks.put({ partId: part.id, seq, recordingId: id, data: await e.data.arrayBuffer() })
        this.set({ bytes: this.snap.bytes + e.data.size })
      }).catch((err) => this.storageFailed(err))
      // タイマーが間引かれる背景中でも、データ到着を合図に切り替えと保存を進める
      void this.maintain()
    }
    mr.onstop = () => { void live.writes.finally(finish) }
    mr.onerror = () => { this.beginGap('録音エラー'); void this.recover() }
    mr.start(TIMESLICE)
    this.live = live
  }
  private async closePart(live = this.live) {
    if (!live) return
    if (this.live === live) this.live = null
    if (live.mr.state !== 'inactive') live.mr.stop()
    else void live.writes
    await Promise.race([live.done, new Promise((r) => setTimeout(r, 5000))])
    await finalizePart(live.part.id)
  }
  /** 新しい区間を先に始めてから古い区間を閉じ、継ぎ目を作らない */
  private async rotate() {
    const old = this.live
    try { await this.openPart() } catch (e) { this.live = old; console.warn('区間の切り替えに失敗', e); return }
    if (old) void this.closePart(old).catch((e) => console.error(e))
    await this.persist()
  }
  private maintain = async () => {
    if (this.busy || this.snap.state !== 'recording' || !this.live) return
    const len = this.elapsed() - this.live.startedAt
    if (len < PART_SEC || (len < PART_SEC + 25 && this.level() > 0.012)) return
    this.busy = true
    try { await this.rotate() } finally { this.busy = false }
  }

  // ---- 中断の検出と復帰 ----
  private beginGap(reason: string) {
    if (this.gapStart || this.snap.state !== 'recording') return
    this.gapStart = { at: this.elapsed(), reason }
    this.set({ interrupted: reason })
    if (document.visibilityState === 'hidden') void this.tell()
  }
  private endGap() {
    const g = this.gapStart
    this.gapStart = null
    if (!g) { if (this.snap.interrupted) this.set({ interrupted: null }); return }
    const gap = { start: g.at, end: this.elapsed(), reason: g.reason }
    if (gap.end - gap.start > 1) { this.set({ gaps: [...this.snap.gaps, gap], lastGap: gap, interrupted: null }); void this.persist() }
    else this.set({ interrupted: null })
  }
  private recover = async () => {
    if (this.busy || this.snap.state !== 'recording') return
    this.busy = true
    try {
      if (!this.micAlive()) {
        try { await this.openMic() } catch { return } // 画面が戻ったときに再試行する
      }
      if (this.stream!.getAudioTracks()[0].muted) return
      void this.ctx?.resume()
      await this.rotate()
      this.endGap()
    } finally { this.busy = false }
  }
  private onVisible = () => {
    if (document.visibilityState !== 'visible') {
      // iOS は画面を離れるとマイクを止める。JavaScript が動いているうちに知らせる
      if (isIOS && this.snap.state === 'recording') void this.tell()
      return
    }
    void this.untell()
    void this.lockScreen()
    void this.ctx?.resume()
    if (this.snap.state !== 'recording') return
    const idle = (Date.now() - this.lastData) / 1000
    if (idle > 9 && !this.gapStart) {
      this.gapStart = { at: Math.max(0, this.elapsed() - idle), reason: '画面を離れている間に停止' }
      this.set({ interrupted: '画面を離れている間に停止' })
    }
    if (this.gapStart || !this.micAlive()) void this.recover()
  }
  private tick = () => {
    if (this.snap.state !== 'recording') return
    // 音量計そのものが止まっているとき（出力先がない・OSに中断された）は、無音と取り違えない
    const now = this.ctx?.currentTime ?? 0, metering = !!this.analyser && now > this.ctxTime
    this.ctxTime = now
    if (!metering || this.level() > 0.00005) this.quietSince = 0
    else this.quietSince ||= Date.now()
    const silent = !!this.quietSince && Date.now() - this.quietSince > 15000
    if (silent !== this.snap.silent) this.set({ silent })
    if (document.visibilityState === 'visible' && Date.now() - this.lastData > 15000) {
      if (!this.gapStart) this.gapStart = { at: Math.max(0, this.elapsed() - 15), reason: '録音データが途切れました' }
      void this.recover()
    }
    void this.maintain()
  }

  // ---- 画面・OS ----
  /** 画面が消えないようにする。OS に解除されたら、表示中であれば取り直す */
  private lockScreen = async () => {
    if (!this.snap.keepOpen || document.visibilityState !== 'visible' || (this.wakeLock && !this.wakeLock.released)) return
    try {
      const w = (this.wakeLock = await navigator.wakeLock.request('screen'))
      if (this.snap.state === 'idle') { void w.release(); return }
      w.addEventListener('release', () => {
        if (this.wakeLock !== w) return
        this.set({ wake: false })
        setTimeout(() => { if (this.active()) void this.lockScreen() }, 800)
      })
      this.set({ wake: true })
    } catch { this.set({ wake: false }) }
  }
  private active() { return this.snap.state === 'recording' || this.snap.state === 'paused' }
  private async tell() {
    if (!this.notify || !('Notification' in window) || Notification.permission !== 'granted') return
    const r = await navigator.serviceWorker?.getRegistration()
    await r?.showNotification('録音が止まっています', { body: 'ここを押してゼミログに戻ると、録音を再開します。', tag: 'rec-stopped', icon: './icon-192.png', requireInteraction: true }).catch(() => {})
  }
  private async untell() {
    const r = await navigator.serviceWorker?.getRegistration()
    for (const n of (await r?.getNotifications?.({ tag: 'rec-stopped' }).catch(() => [])) ?? []) n.close()
  }
  /** 電池残量は Android の Chrome だけが教えてくれる */
  private async watchBattery() {
    type B = EventTarget & { level: number; charging: boolean }
    const b = await (navigator as Navigator & { getBattery?: () => Promise<B> }).getBattery?.().catch(() => null)
    if (!b || !this.active()) return
    const f = () => this.set({ battery: { level: b.level, charging: b.charging } })
    f(); b.addEventListener('levelchange', f); b.addEventListener('chargingchange', f)
    this.batteryOff = () => { b.removeEventListener('levelchange', f); b.removeEventListener('chargingchange', f) }
  }
  /** ロックを保持しているページは、ブラウザーの凍結対象から外れる */
  private hold() { void navigator.locks?.request(LOCK, () => new Promise<void>((r) => { this.release = r })) }
  private onUnload = (e: BeforeUnloadEvent) => { e.preventDefault() }
  private mediaSession(title: string) {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = new MediaMetadata({ title: `録音中: ${title || '自主ゼミ'}`, artist: 'ゼミログ' })
  }
  private async persist() { if (this.snap.id) await db.recordings.update(this.snap.id, { duration: this.elapsed(), gaps: this.snap.gaps }) }
  private async storageFailed(e: unknown) {
    console.error(e)
    this.set({ error: '端末の空き容量が足りず、保存できませんでした。ここまでの録音は残っています。' })
    if (this.snap.state === 'recording') await this.stop()
  }
  private cleanup() {
    clearInterval(this.timer)
    this.stream?.getTracks().forEach((t) => { t.onended = t.onmute = t.onunmute = null; t.stop() })
    this.stream = null; this.live = null; this.analyser = null; this.mark = 0; this.acc = 0; this.quietSince = 0; this.ctxTime = 0
    void this.ctx?.close().catch(() => {}); this.ctx = null
    const w = this.wakeLock; this.wakeLock = null; void w?.release().catch(() => {})
    this.batteryOff?.(); this.batteryOff = null; void this.untell()
    this.release?.(); this.release = null
    document.removeEventListener('visibilitychange', this.onVisible)
    removeEventListener('pageshow', this.onVisible)
    removeEventListener('beforeunload', this.onUnload)
  }
}
export const recorder = new Recorder()

/**
 * 断片を1つの再生可能なファイルへまとめる。
 * 途中で失敗しても断片は消さない。まとめられなかった区間は、断片のまま再生・文字起こしに使う。
 */
export async function finalizePart(partId: Id) {
  const part = await db.parts.get(partId)
  if (!part || part.state === 'closed') return
  const chunks = await chunksOf(partId)
  if (!chunks.length) { await db.parts.delete(partId); return }
  let blob = new Blob(chunks.map((c) => c.data), { type: part.mime.split(';')[0] || 'audio/mp4' })
  let duration = (chunks.length * TIMESLICE) / 1000
  try {
    const r = await makeSeekable(blob)
    if (r.duration > 0) { blob = r.blob; duration = r.duration }
  } catch (e) { console.warn('詰め直しに失敗したため、録音したままの形で保存します', e) }
  try {
    await putBin(partId, blob)
    await db.transaction('rw', db.parts, db.chunks, async () => {
      await db.parts.update(partId, { state: 'closed', duration, size: blob.size, mime: blob.type })
      await db.chunks.where('[partId+seq]').between([partId, 0], [partId, Infinity]).delete()
    })
  } catch (e) {
    console.error('区間をまとめられませんでした。断片のまま残します', e)
    await db.parts.update(partId, { duration, size: blob.size })
  }
}
async function finalizeRecording(id: Id, gaps?: Gap[], recovered = false) {
  for (const p of await db.parts.where('recordingId').equals(id).toArray()) await finalizePart(p.id).catch((e) => console.error(e))
  const parts = await db.parts.where('recordingId').equals(id).sortBy('idx')
  const duration = Math.max(0, ...parts.map((p) => p.offset + p.duration))
  const auto = (await getSettings()).autoTranscribe
  await db.recordings.update(id, { status: 'saved', duration, ...(gaps ? { gaps } : {}), ...(recovered ? { recovered } : {}), asr: parts.length && auto ? 'queued' : 'none' })
}
/** 前回の録音が異常終了していれば復旧する。別タブで録音中なら触らない */
export async function recoverInterrupted(): Promise<number> {
  const open = await db.recordings.where('status').equals('recording').toArray()
  if (!open.length) return 0
  const held = (await navigator.locks?.query())?.held?.some((l) => l.name === LOCK)
  if (held) return 0
  for (const r of open) await finalizeRecording(r.id, undefined, true)
  return open.length
}
export async function importAudio(file: File, o: { pageId: Id | null; title?: string; participants?: Id[]; speakerCount?: number }): Promise<Id> {
  const { probeDuration } = await import('../lib/media')
  const duration = await probeDuration(file)
  if (!duration) throw new Error('音声を読み取れませんでした')
  const rec = newRecording({
    pageId: o.pageId, title: o.title || file.name.replace(/\.[^.]+$/, ''), participants: o.participants ?? [], speakerCount: o.speakerCount,
    source: 'import', duration, createdAt: file.lastModified || Date.now(), asr: (await getSettings()).autoTranscribe ? 'queued' : 'none',
  })
  const partId = uid()
  await putBin(partId, file)
  await db.transaction('rw', db.recordings, db.parts, async () => {
    await db.recordings.add(rec)
    await db.parts.add({ id: partId, recordingId: rec.id, idx: 0, offset: 0, duration, mime: file.type || 'audio/mp4', size: file.size, state: 'closed' })
  })
  return rec.id
}
function micError(e: unknown) {
  const n = (e as DOMException)?.name
  if (n === 'NotAllowedError') return 'マイクの使用が許可されていません。ブラウザーの設定でこのサイトのマイクを許可してください。'
  if (n === 'NotFoundError') return 'マイクが見つかりません。'
  if (n === 'NotReadableError') return 'マイクを他のアプリが使用中です。通話や録音アプリを終了してからやり直してください。'
  return e instanceof Error ? e.message : '録音を開始できませんでした'
}
