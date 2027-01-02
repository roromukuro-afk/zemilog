/** 高精度の聞き取り（Haas-ja-v1.5, Apache-2.0）。特徴量と、時間の長さも一緒に予測する読み取り手順 */
import { fft } from './fbank'

const DIM = 128, N = 512, WIN = 400, HOP = 160, SR = 16000
const toMel = (f: number) => (f < 1000 ? (f * 3) / 200 : 15 + (Math.log(f / 1000) / Math.log(6.4)) * 27)
const toHz = (m: number) => (m < 15 ? (m * 200) / 3 : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)))
let bank: { at: number; w: Float64Array }[] | null = null
const win = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)))
function banks() {
  const e = Array.from({ length: DIM + 2 }, (_, i) => toHz((toMel(SR / 2) * i) / (DIM + 1)))
  return Array.from({ length: DIM }, (_, b) => {
    const [l, c, r] = e.slice(b, b + 3), w: number[] = []; let at = -1
    for (let i = 0; i <= N / 2; i++) { const f = (i * SR) / N, v = Math.min((f - l) / (c - l), (r - f) / (r - c)); if (v > 0) { if (at < 0) at = i; w.push((v * 2) / (r - l)) } else if (at >= 0) break }
    return { at: Math.max(0, at), w: Float64Array.from(w) }
  })
}
/** 並びは [128, frames]。区間ごとに、帯域ごとの平均と散らばりをそろえる */
export function haasFeatures(x: Float32Array): { data: Float32Array; frames: number } {
  bank ??= banks()
  const T = Math.floor(x.length / HOP), out = new Float32Array(DIM * T), re = new Float64Array(N), im = new Float64Array(N), off = (N - WIN) / 2 - N / 2
  for (let t = 0; t < T; t++) {
    re.fill(0); im.fill(0)
    for (let i = 0; i < WIN; i++) { const k = t * HOP + off + i; if (k >= 0 && k < x.length) re[i + (N - WIN) / 2] = (x[k] - (k ? 0.97 * x[k - 1] : 0)) * win[i] }
    fft(re, im)
    for (let b = 0; b < DIM; b++) { const { at, w } = bank[b]; let s = 0; for (let i = 0; i < w.length; i++) s += w[i] * (re[at + i] ** 2 + im[at + i] ** 2); out[b * T + t] = Math.log(s + 2 ** -24) }
  }
  for (let b = 0; b < DIM; b++) {
    const r = out.subarray(b * T, (b + 1) * T); let m = 0, v = 0
    for (const a of r) m += a; m /= T; for (const a of r) v += (a - m) ** 2
    const d = Math.sqrt(v / Math.max(1, T - 1)) + 1e-5; for (let i = 0; i < T; i++) r[i] = (r[i] - m) / d
  }
  return { data: out, frames: T }
}
export const BLANK = 3072
export interface HaasRun<S> {
  encode(data: Float32Array, frames: number): Promise<{ data: Float32Array; stride: number; frames: number }>
  /** 直前の字を渡し、次の字を決めるための状態を得る */
  predict(token: number, s: S | null): Promise<S>
  /** 3073字分と、進む長さ5通りの点数 */
  join(frame: Float32Array, s: S): Promise<Float32Array>
}
export async function haasDecode<S>(x: Float32Array, run: HaasRun<S>, tokens: string[]): Promise<string> {
  const f = haasFeatures(x)
  if (f.frames < 10) return ''
  const e = await run.encode(f.data, f.frames), frame = new Float32Array(1024)
  let s = await run.predict(BLANK, null), t = 0, here = 0, out = ''
  while (t < e.frames) {
    for (let i = 0; i < 1024; i++) frame[i] = e.data[i * e.stride + t]
    const g = await run.join(frame, s); let y = 0, d = 0
    for (let i = 1; i <= BLANK; i++) if (g[i] > g[y]) y = i
    for (let i = 1; i < 5; i++) if (g[BLANK + 1 + i] > g[BLANK + 1 + d]) d = i
    if (y !== BLANK && here < 10) { out += tokens[y] ?? ''; s = await run.predict(y, s); here++ } else d = Math.max(1, d)
    if (d) { t += d; here = 0 }
  }
  return fromBytes(out).replace(/<unk>/g, '').replace(/▁/g, ' ').trim()
}
/** 珍しい字は1バイトずつ <0xE8> の形で出てくるので、字に戻す */
export const fromBytes = (s: string) => s.replace(/(?:<0x[0-9A-F]{2}>)+/g, (m) => new TextDecoder().decode(Uint8Array.from(m.match(/[0-9A-F]{2}(?=>)/g)!, (h) => parseInt(h, 16))).replace(/\ufffd/g, ''))
