/** 音声ファイルの読み取り・変換。mediabunny（WebCodecs）を使い、使えない環境では Web Audio に切り替える。 */
import type { AudioCodec, InputAudioTrack } from 'mediabunny'
const mb = () => import('mediabunny')

export const TARGET_SR = 16000

async function openTrack(blob: Blob): Promise<{ track: InputAudioTrack; close: () => void } | null> {
  const { Input, BlobSource, ALL_FORMATS } = await mb()
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryAudioTrack()
    return track ? { track, close: () => input.dispose() } : null
  } catch { input.dispose(); return null }
}

export async function probeDuration(blob: Blob): Promise<number> {
  const t = await openTrack(blob).catch(() => null)
  if (t) {
    try { return await t.track.computeDuration() } finally { t.close() }
  }
  return (await decodeWithWebAudio(blob)).length / TARGET_SR
}

/** 圧縮済みの音声を順に書き出す。時刻が前後する断片（Safari は停止時に作ることがある）は、捨てずに後ろへずらす */
async function copyPackets(src: { blob: Blob; offset: number }[], kind: 'mp4' | 'ogg' | 'webm'): Promise<{ blob: Blob; duration: number }> {
  const { Output, BufferTarget, Mp4OutputFormat, OggOutputFormat, WebMOutputFormat, EncodedPacketSink, EncodedAudioPacketSource } = await mb()
  const target = new BufferTarget()
  const output = new Output({ format: kind === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : kind === 'ogg' ? new OggOutputFormat() : new WebMOutputFormat(), target })
  let out: InstanceType<typeof EncodedAudioPacketSource> | null = null
  let next = 0
  for (const { blob, offset } of src) {
    const t = await openTrack(blob)
    if (!t) continue
    try {
      const codec = (await t.track.getCodec()) as AudioCodec | null, config = await t.track.getDecoderConfig()
      if (!codec) continue
      if (!out) { out = new EncodedAudioPacketSource(codec); output.addAudioTrack(out); await output.start() }
      for await (const p of new EncodedPacketSink(t.track).packets()) {
        const ts = Math.max(next, offset + p.timestamp)
        await out.add(p.clone({ timestamp: ts }), { decoderConfig: config ?? undefined })
        next = ts + p.duration
      }
    } finally { t.close() }
  }
  if (!out) throw new Error('音声が見つかりません')
  await output.finalize()
  return { blob: new Blob([target.buffer!], { type: `audio/${kind}` }), duration: next }
}
const kindOf = (type: string) => (/mp4|m4a|aac/.test(type) ? 'mp4' : type.includes('ogg') ? 'ogg' : 'webm')

/** MediaRecorder の出力は長さや索引を持たないため、再圧縮なしで詰め直して頭出しできるようにする */
export const makeSeekable = (blob: Blob) => copyPackets([{ blob, offset: 0 }], kindOf(blob.type))

/** 任意レートのモノラル音声を、低域通過つきで 16kHz へ逐次変換する */
export class Resampler {
  private hist = new Float32Array(0)
  private pos = 0
  private readonly half: number
  private readonly ratio: number
  private readonly cut: number
  constructor(inRate: number, outRate = TARGET_SR) {
    this.ratio = inRate / outRate
    this.cut = Math.min(1, 1 / this.ratio) * 0.94
    this.half = Math.ceil(12 / this.cut)
    this.hist = new Float32Array(this.half)
    this.pos = this.half
  }
  push(x: Float32Array, last = false): Float32Array {
    if (this.ratio === 1) return x.slice()
    const tail = last ? this.half + 1 : 0
    const buf = new Float32Array(this.hist.length + x.length + tail)
    buf.set(this.hist); buf.set(x, this.hist.length)
    const out: number[] = []
    let p = this.pos
    while (p + this.half < buf.length) {
      const c = Math.floor(p), f = p - c
      let s = 0, w = 0
      for (let k = -this.half + 1; k <= this.half; k++) {
        const d = k - f, a = Math.PI * d * this.cut
        const win = 0.5 + 0.5 * Math.cos((Math.PI * d) / (this.half + 1))
        const h = (Math.abs(a) < 1e-9 ? 1 : Math.sin(a) / a) * win
        s += buf[c + k] * h; w += h
      }
      out.push(s / w)
      p += this.ratio
    }
    const keep = Math.max(0, Math.floor(p) - this.half)
    this.hist = buf.slice(keep)
    this.pos = p - keep
    return Float32Array.from(out)
  }
}

let cached: { blob: Blob; pcm: Float32Array } | null = null
async function decodeWithWebAudio(blob: Blob): Promise<Float32Array> {
  if (cached?.blob === blob) return cached.pcm
  const ctx = new OfflineAudioContext(1, 1, TARGET_SR)
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer())
  const pcm = new Float32Array(buf.length)
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c)
    for (let i = 0; i < d.length; i++) pcm[i] += d[i] / buf.numberOfChannels
  }
  cached = { blob, pcm }
  return pcm
}
export const releaseDecodeCache = () => { cached = null }

/** [start, end) 秒を 16kHz モノラルで取り出す。長いファイルでも必要な範囲だけを読む */
export async function decodeRange(blob: Blob, start: number, end: number, signal?: AbortSignal): Promise<Float32Array> {
  const t = await openTrack(blob).catch(() => null)
  if (t) {
    try {
      if (await t.track.canDecode()) {
        const { AudioSampleSink } = await mb()
        const sink = new AudioSampleSink(t.track)
        const out = new Float32Array(Math.max(0, Math.ceil((end - start) * TARGET_SR)))
        let rs: Resampler | null = null
        let at = 0, first = true
        const write = (y: Float32Array) => { const n = Math.min(y.length, out.length - at); if (n > 0) out.set(y.subarray(0, n), at); at += Math.max(0, n) }
        for await (const s of sink.samples(start, end)) {
          signal?.throwIfAborted()
          const n = s.numberOfFrames
          const mono = new Float32Array(n), ch = new Float32Array(n)
          for (let c = 0; c < s.numberOfChannels; c++) {
            s.copyTo(ch, { planeIndex: c, format: 'f32-planar' })
            for (let i = 0; i < n; i++) mono[i] += ch[i] / s.numberOfChannels
          }
          rs ??= new Resampler(s.sampleRate)
          let x = mono
          if (first) {
            first = false
            const skip = Math.round((start - s.timestamp) * s.sampleRate)
            if (skip > 0) x = mono.subarray(Math.min(n, skip))
            else if (skip < 0) at = Math.min(out.length, Math.round((-skip / s.sampleRate) * TARGET_SR))
          }
          s.close()
          write(rs.push(x))
        }
        if (rs) write(rs.push(new Float32Array(0), true))
        return out.subarray(0, at)
      }
    } catch (e) {
      if (signal?.aborted) throw e
      console.warn('WebCodecs での復号に失敗したため Web Audio を使います', e)
    } finally { t.close() }
  }
  const pcm = await decodeWithWebAudio(blob)
  return pcm.slice(Math.floor(start * TARGET_SR), Math.min(pcm.length, Math.ceil(end * TARGET_SR)))
}

export function wavBlob(x: Float32Array, sr = TARGET_SR): Blob {
  const b = new DataView(new ArrayBuffer(44 + x.length * 2))
  const str = (o: number, s: string) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF'); b.setUint32(4, 36 + x.length * 2, true); str(8, 'WAVEfmt '); b.setUint32(16, 16, true)
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, sr, true); b.setUint32(28, sr * 2, true)
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, 'data'); b.setUint32(40, x.length * 2, true)
  for (let i = 0; i < x.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true)
  return new Blob([b.buffer], { type: 'audio/wav' })
}

/**
 * クラウドへ送る音声。通信量の少ない順に、Ogg Opus → 録音形式のままの AAC → WAV を選ぶ。
 * iPhone（iOS 25 以前）は音声の圧縮ができないため、録音済みの AAC を再圧縮せずに切り出す。
 */
export async function encodeForUpload(x: Float32Array, src?: { blob: Blob; start: number; end: number }): Promise<Blob> {
  const { canEncodeAudio, Output, OggOutputFormat, AdtsOutputFormat, BufferTarget, AudioSampleSource, AudioSample, EncodedPacketSink, EncodedAudioPacketSource } = await mb()
  if (typeof AudioEncoder !== 'undefined' && (await canEncodeAudio('opus', { numberOfChannels: 1, sampleRate: TARGET_SR, bitrate: 32000 }).catch(() => false))) {
    const target = new BufferTarget()
    const output = new Output({ format: new OggOutputFormat(), target })
    const s = new AudioSampleSource({ codec: 'opus', bitrate: 32000 })
    output.addAudioTrack(s)
    await output.start()
    for (let i = 0; i < x.length; i += TARGET_SR) {
      const a = new AudioSample({ data: x.slice(i, i + TARGET_SR), format: 'f32', numberOfChannels: 1, sampleRate: TARGET_SR, timestamp: i / TARGET_SR })
      await s.add(a); a.close()
    }
    await output.finalize()
    return new Blob([target.buffer!], { type: 'audio/ogg' })
  }
  if (src) {
    const t = await openTrack(src.blob).catch(() => null)
    try {
      if (t && (await t.track.getCodec()) === 'aac') {
        const target = new BufferTarget()
        const output = new Output({ format: new AdtsOutputFormat(), target })
        const s = new EncodedAudioPacketSource('aac'), config = await t.track.getDecoderConfig()
        output.addAudioTrack(s)
        await output.start()
        let n = 0
        for await (const p of new EncodedPacketSink(t.track).packets()) {
          if (p.timestamp + p.duration <= src.start) continue
          if (p.timestamp >= src.end) break
          await s.add(p.clone({ timestamp: Math.max(0, p.timestamp - src.start) }), { decoderConfig: config ?? undefined }); n++
        }
        await output.finalize()
        if (n) return new Blob([target.buffer!], { type: 'audio/aac' })
      }
    } catch (e) { console.warn('AAC のまま切り出せなかったため WAV で送ります', e) } finally { t?.close() }
  }
  return wavBlob(x)
}

/** 分割された録音を、再圧縮なしで1つのファイルにつなぐ */
export async function joinParts(parts: { blob: Blob; offset: number }[]): Promise<Blob> {
  return parts.length === 1 ? parts[0].blob : (await copyPackets(parts, kindOf(parts[0].blob.type))).blob
}
export const extFor = (mime: string) =>
  mime.includes('mp4') || mime.includes('m4a') ? 'm4a' : mime.includes('webm') ? 'webm' : mime.includes('ogg') ? 'ogg' : mime.includes('mpeg') ? 'mp3' : mime.includes('wav') ? 'wav' : 'audio'
