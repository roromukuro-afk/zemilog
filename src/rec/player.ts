/** 分割された録音を1本の時間軸として再生する */
import { partBlob } from '../db/bin'
import { db, type Id, type Part } from '../db/schema'

export interface PlayerSnap { id: Id | null; playing: boolean; t: number; duration: number; rate: number; /** 音声を読み出している・受け取っているあいだ */ wait: boolean }
/** 0.05秒の無音（8kHz モノラル WAV） */
const SILENT = `data:audio/wav;base64,${btoa('RIFF\xb4\x01\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x40\x1f\x00\x00\x01\x00\x08\x00data\x90\x01\x00\x00' + '\x80'.repeat(400))}`
class Player {
  private audio: HTMLAudioElement | null = null
  private parts: Part[] = []
  private cur = -1
  private url = ''
  private snap: PlayerSnap = { id: null, playing: false, t: 0, duration: 0, rate: 1, wait: false }
  /** 音声を受け取れなかったときの知らせ先 */
  fail: (why: string) => void = () => {}
  private subs = new Set<() => void>()
  private wantPlay = false
  private unlocked = false
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f) } }
  getSnapshot = () => this.snap
  private set(p: Partial<PlayerSnap>) { this.snap = { ...this.snap, ...p }; this.subs.forEach((f) => f()) }

  private el() {
    if (this.audio) return this.audio
    const a = (this.audio = new Audio())
    a.preload = 'auto'
    a.ontimeupdate = () => { const p = this.parts[this.cur]; if (p && !a.seeking && a.src === this.url) this.set({ t: p.offset + a.currentTime }) }
    a.onended = () => { if (a.src === this.url) void this.next() }
    a.onplay = () => this.set({ playing: true })
    a.onpause = () => { if (!a.ended) this.set({ playing: false }) }
    return a
  }
  private loading: { id: Id; done: Promise<void> } | null = null
  /** 同じ録音の読み込みが重なっても1回にまとめる（再生の開始と画面の表示が、同時に呼ぶことがある） */
  load(id: Id): Promise<void> {
    if (this.loading?.id === id) return this.loading.done
    if (this.snap.id === id && this.parts.length) return Promise.resolve()
    const done = this.read(id).finally(() => { if (this.loading?.done === done) this.loading = null })
    this.loading = { id, done }
    return done
  }
  private async read(id: Id) {
    this.stop()
    const rec = await db.recordings.get(id), parts = (await db.parts.where('recordingId').equals(id).sortBy('idx')).filter((p) => p.duration > 0)
    if (this.loading?.id !== id) return // 待つ間に別の録音へ移った
    this.parts = parts
    this.set({ id, t: 0, duration: rec?.duration ?? 0, playing: false })
  }
  private async open(i: number, at: number) {
    const a = this.el(), p = this.parts[i]
    if (i !== this.cur) {
      this.set({ wait: true })
      const blob = await partBlob(p).catch((e) => { this.fail(e instanceof Error ? e.message : String(e)); return null }).finally(() => this.set({ wait: false }))
      if (!blob) { this.wantPlay = false; return }
      this.cur = i
      if (this.url) URL.revokeObjectURL(this.url)
      this.url = URL.createObjectURL(blob)
      a.src = this.url
      await new Promise<void>((r) => { a.onloadedmetadata = () => r(); a.onerror = () => r() })
    }
    a.playbackRate = this.snap.rate
    a.currentTime = Math.max(0, Math.min(at, p.duration))
  }
  async seek(t: number) {
    if (!this.parts.length) return
    t = Math.max(0, Math.min(t, this.snap.duration))
    this.set({ t })
    let i = this.parts.findIndex((p) => t < p.offset + p.duration)
    if (i < 0) i = this.parts.length - 1
    await this.open(i, Math.max(0, t - this.parts[i].offset))
    if (this.wantPlay) await this.el().play().catch(() => this.set({ playing: false }))
  }
  /**
   * iPhone は、ボタンを押した直後に始めた再生しか許さない。音声の読み出しを待つ前に、
   * 無音を一度鳴らしてこの audio 要素の再生を許可させておく。
   */
  private unlock() {
    if (this.unlocked) return
    this.unlocked = true
    const a = this.el()
    a.src = SILENT; this.cur = -1
    void a.play().catch(() => { this.unlocked = false })
  }
  /** 別の録音の途中から再生する。押した直後に再生の許可を取ってから読み込む */
  start(id: Id, t: number) { this.unlock(); void this.load(id).then(() => { if (this.snap.id === id) void this.play(t) }) }
  async play(from?: number) {
    this.unlock()
    this.wantPlay = true
    await this.seek(from ?? (this.snap.t >= this.snap.duration - 0.3 ? 0 : this.snap.t))
  }
  pause() { this.wantPlay = false; this.audio?.pause(); this.set({ playing: false }) }
  toggle() { if (this.snap.playing) this.pause(); else void this.play() }
  rate(r: number) { if (this.audio) this.audio.playbackRate = r; this.set({ rate: r }) }
  private async next() {
    if (this.cur + 1 < this.parts.length) { await this.open(this.cur + 1, 0); if (this.wantPlay) await this.el().play().catch(() => {}) }
    else { this.wantPlay = false; this.set({ playing: false, t: this.snap.duration }) }
  }
  stop() {
    this.pause(); this.cur = -1; this.parts = []
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = ''
    this.set({ id: null, t: 0 })
  }
}
export const player = new Player()
