/** 「画面を消しても録れるか」を、いま使っている端末で実際に録って確かめる */
import { decodeRange, probeDuration } from '../lib/media'
import { pickMime } from './recorder'

export interface Verdict { ok: boolean; hidden: number; coverage: number; why: string }
/**
 * 音声の長さと、画面を消していた間の音の有無から判定する。
 * マイクが止まると「録音が短くなる」か「完全な無音が入る」のどちらかになる。
 */
export function judge(pcm: Float32Array, sr: number, wall: number, h0: number, h1: number): Verdict {
  const hidden = h1 - h0, got = pcm.length / sr
  if (hidden < 15) return { ok: false, hidden, coverage: 0, why: 'short' }
  if (wall - got > Math.max(2, hidden * 0.12)) return { ok: false, hidden, coverage: Math.max(0, 1 - (wall - got) / hidden), why: 'stopped' }
  const w = Math.round(sr / 10), a = Math.round((h0 + 1.5) * sr), b = Math.min(pcm.length, Math.round((h1 - 1.5) * sr))
  let live = 0, n = 0
  for (let i = a; i + w <= b; i += w) {
    let e = 0
    for (let k = i; k < i + w; k++) e += pcm[k] * pcm[k]
    n++; if (Math.sqrt(e / w) > 2e-5) live++
  }
  const coverage = n ? live / n : 0
  return { ok: coverage >= 0.95, hidden, coverage, why: coverage >= 0.95 ? '' : 'silent' }
}

export class BgTest {
  private stream: MediaStream | null = null
  private mr: MediaRecorder | null = null
  private chunks: Blob[] = []
  private t0 = 0
  private h0 = 0
  private h1 = 0
  onState: (s: 'ready' | 'hidden' | 'back') => void = () => {}
  blob: Blob | null = null
  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } })
    const mime = pickMime()
    this.mr = new MediaRecorder(this.stream, mime ? { mimeType: mime } : {})
    this.mr.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data) }
    this.mr.start(1000); this.t0 = performance.now()
    document.addEventListener('visibilitychange', this.vis); this.onState('ready')
  }
  private vis = () => {
    const t = (performance.now() - this.t0) / 1000
    if (document.visibilityState === 'hidden') { this.h0 = t; this.onState('hidden') }
    else if (this.h0) { this.h1 = t; this.onState('back') }
  }
  async finish(): Promise<Verdict> {
    // 復帰直後のデータまで受け取ってから止める
    await new Promise((r) => setTimeout(r, 1800))
    const wall = (performance.now() - this.t0) / 1000, mr = this.mr!
    if (mr.state !== 'inactive') await new Promise<void>((r) => { mr.onstop = () => r(); mr.stop(); setTimeout(r, 3000) })
    this.dispose()
    this.blob = new Blob(this.chunks, { type: mr.mimeType || 'audio/webm' })
    if (!this.blob.size) return { ok: false, hidden: this.h1 - this.h0, coverage: 0, why: 'stopped' }
    const d = await probeDuration(this.blob).catch(() => 0)
    return judge(await decodeRange(this.blob, 0, d || wall + 5), 16000, wall, this.h0, this.h1)
  }
  dispose() { document.removeEventListener('visibilitychange', this.vis); this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null }
}
