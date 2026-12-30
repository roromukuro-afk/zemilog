/** 分割された録音を1本の時間軸として再生する */
import { db, type Id, type Part } from '../db/schema'

export interface PlayerSnap { id: Id | null; playing: boolean; t: number; duration: number; rate: number }
class Player {
  private audio: HTMLAudioElement | null = null
  private parts: Part[] = []
  private cur = -1
  private url = ''
  private snap: PlayerSnap = { id: null, playing: false, t: 0, duration: 0, rate: 1 }
  private subs = new Set<() => void>()
  private wantPlay = false
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f) } }
  getSnapshot = () => this.snap
  private set(p: Partial<PlayerSnap>) { this.snap = { ...this.snap, ...p }; this.subs.forEach((f) => f()) }

  private el() {
    if (this.audio) return this.audio
    const a = (this.audio = new Audio())
    a.preload = 'auto'
    a.ontimeupdate = () => { const p = this.parts[this.cur]; if (p && !a.seeking) this.set({ t: p.offset + a.currentTime }) }
    a.onended = () => { void this.next() }
    a.onplay = () => this.set({ playing: true })
    a.onpause = () => { if (!a.ended) this.set({ playing: false }) }
    return a
  }
  async load(id: Id) {
    if (this.snap.id === id && this.parts.length) return
    this.stop()
    const rec = await db.recordings.get(id)
    this.parts = (await db.parts.where('recordingId').equals(id).sortBy('idx')).filter((p) => p.blob && p.duration > 0)
    this.set({ id, t: 0, duration: rec?.duration ?? 0, playing: false })
  }
  private async open(i: number, at: number) {
    const a = this.el(), p = this.parts[i]
    if (i !== this.cur) {
      this.cur = i
      if (this.url) URL.revokeObjectURL(this.url)
      this.url = URL.createObjectURL(p.blob!)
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
  async play(from?: number) {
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
