/** Kaldi 互換の log-mel フィルタバンク（16kHz / 25ms / 10ms / 80次元）。 */
const SR = 16000, FRAME = 400, SHIFT = 160, NFFT = 512, NMEL = 80
const EPS = 1.1920929e-7

function makeWindow(type: 'hamming' | 'povey') {
  const w = new Float64Array(FRAME)
  const a = (2 * Math.PI) / (FRAME - 1)
  for (let i = 0; i < FRAME; i++)
    w[i] = type === 'hamming' ? 0.54 - 0.46 * Math.cos(a * i) : Math.pow(0.5 - 0.5 * Math.cos(a * i), 0.85)
  return w
}

const mel = (f: number) => 1127 * Math.log(1 + f / 700)

interface MelBin { start: number; weights: Float64Array }
function makeMelBanks(low = 20, high = SR / 2): MelBin[] {
  const nBins = NFFT / 2
  const width = SR / NFFT
  const lo = mel(low), hi = mel(high)
  const delta = (hi - lo) / (NMEL + 1)
  const out: MelBin[] = []
  for (let b = 0; b < NMEL; b++) {
    const l = lo + b * delta, c = l + delta, r = c + delta
    let first = -1
    const ws: number[] = []
    for (let i = 0; i < nBins; i++) {
      const m = mel(width * i)
      if (m > l && m < r) {
        if (first < 0) first = i
        ws.push(m <= c ? (m - l) / (c - l) : (r - m) / (r - c))
      } else if (first >= 0) break
    }
    out.push({ start: Math.max(first, 0), weights: Float64Array.from(ws) })
  }
  return out
}

/** 512点の基数2 FFT（回転因子とビット反転表は使い回す） */
const cosT = new Float64Array(NFFT / 2), sinT = new Float64Array(NFFT / 2), rev = new Uint16Array(NFFT)
for (let i = 0; i < NFFT / 2; i++) {
  cosT[i] = Math.cos((2 * Math.PI * i) / NFFT)
  sinT[i] = -Math.sin((2 * Math.PI * i) / NFFT)
}
for (let i = 0, bits = Math.log2(NFFT); i < NFFT; i++) {
  let r = 0
  for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
  rev[i] = r
}
export function fft(re: Float64Array, im: Float64Array) {
  for (let i = 0; i < NFFT; i++) {
    const j = rev[i]
    if (j > i) {
      const a = re[i]; re[i] = re[j]; re[j] = a
      const b = im[i]; im[i] = im[j]; im[j] = b
    }
  }
  for (let size = 2; size <= NFFT; size <<= 1) {
    const half = size >> 1, step = NFFT / size
    for (let i = 0; i < NFFT; i += size)
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const p = i + k, q = p + half
        const xr = re[q] * cosT[t] - im[q] * sinT[t]
        const xi = re[q] * sinT[t] + im[q] * cosT[t]
        re[q] = re[p] - xr; im[q] = im[p] - xi
        re[p] += xr; im[p] += xi
      }
  }
}

const windows = { hamming: makeWindow('hamming'), povey: makeWindow('povey') }
const banks = makeMelBanks()

export interface Features { data: Float32Array; frames: number; dim: number }

export function fbank(x: Float32Array, opts: { window: 'hamming' | 'povey'; scale: number }): Features {
  const frames = x.length < FRAME ? 0 : 1 + Math.floor((x.length - FRAME) / SHIFT)
  const out = new Float32Array(frames * NMEL)
  const win = windows[opts.window]
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT), pow = new Float64Array(NFFT / 2)
  for (let f = 0; f < frames; f++) {
    const o = f * SHIFT
    let mean = 0
    for (let i = 0; i < FRAME; i++) mean += x[o + i]
    mean /= FRAME
    let prev = (x[o] - mean) * opts.scale
    for (let i = 0; i < FRAME; i++) {
      const cur = (x[o + i] - mean) * opts.scale
      re[i] = (cur - 0.97 * prev) * win[i]
      prev = cur
    }
    re.fill(0, FRAME); im.fill(0)
    fft(re, im)
    for (let i = 0; i < NFFT / 2; i++) pow[i] = re[i] * re[i] + im[i] * im[i]
    for (let b = 0; b < NMEL; b++) {
      const { start, weights } = banks[b]
      let e = 0
      for (let i = 0; i < weights.length; i++) e += pow[start + i] * weights[i]
      out[f * NMEL + b] = Math.log(Math.max(e, EPS))
    }
  }
  return { data: out, frames, dim: NMEL }
}

/** 話者埋め込み用: 発話全体の平均を引いた fbank */
export function speakerFeatures(x: Float32Array): Features {
  const f = fbank(x, { window: 'povey', scale: 1 })
  const mean = new Float64Array(f.dim)
  for (let t = 0; t < f.frames; t++) for (let d = 0; d < f.dim; d++) mean[d] += f.data[t * f.dim + d]
  for (let d = 0; d < f.dim; d++) mean[d] /= Math.max(1, f.frames)
  for (let t = 0; t < f.frames; t++) for (let d = 0; d < f.dim; d++) f.data[t * f.dim + d] -= mean[d]
  return f
}

/** SenseVoice 用: LFR(7フレーム結合・6フレームずらし) + CMVN */
export function senseVoiceFeatures(x: Float32Array, cmvn: { negMean: ArrayLike<number>; invStd: ArrayLike<number> }): Features {
  const f = fbank(x, { window: 'hamming', scale: 32768 })
  const m = 7, n = 6, dim = f.dim * m
  if (!f.frames) return { data: new Float32Array(0), frames: 0, dim }
  const T = Math.ceil(f.frames / n)
  const out = new Float32Array(T * dim)
  const left = (m - 1) / 2
  for (let t = 0; t < T; t++)
    for (let k = 0; k < m; k++) {
      const src = Math.min(f.frames - 1, Math.max(0, t * n + k - left))
      for (let d = 0; d < f.dim; d++) {
        const j = k * f.dim + d
        out[t * dim + j] = (f.data[src * f.dim + d] + cmvn.negMean[j]) * cmvn.invStd[j]
      }
    }
  return { data: out, frames: T, dim }
}
