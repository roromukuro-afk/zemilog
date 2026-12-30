import { cluster, weightedMean, type Vec } from './cluster'

export const SR = 16000
const WIN = 160000, FRAMES = 589, F_SHIFT = 270, F_SIZE = 991
const frameSec = F_SHIFT / SR
/** pyannote segmentation-3.0 の冪集合クラス → 話者3人のビット */
const POWERSET = [0b000, 0b001, 0b010, 0b100, 0b011, 0b101, 0b110]

export interface Turn { start: number; end: number; spk: number }
export interface Models {
  segment(x: Float32Array): Promise<Float32Array>
  embed(x: Float32Array): Promise<Float32Array>
}
export interface DiarizeResult { turns: Turn[]; centroids: Float32Array[]; seconds: number[] }

export interface DiarizeOptions {
  maxSpeakers?: number
  threshold?: number
  hopSec?: number
  onProgress?: (p: number) => void
  signal?: AbortSignal
}

interface WinSpk { win: number; k: number; emb: Vec; sec: number }

export async function diarize(x: Float32Array, m: Models, opt: DiarizeOptions = {}): Promise<DiarizeResult> {
  const hop = Math.round((opt.hopSec ?? 5) * SR)
  const nWin = Math.max(1, Math.ceil((x.length - WIN) / hop) + 1)
  const masks: Uint8Array[] = []
  const items: WinSpk[] = []
  const weak: { win: number; k: number; emb: Vec | null }[] = []
  for (let w = 0; w < nWin; w++) {
    opt.signal?.throwIfAborted()
    const o = w * hop
    const buf = new Float32Array(WIN)
    buf.set(x.subarray(o, Math.min(x.length, o + WIN)))
    const y = await m.segment(buf)
    const mask = new Uint8Array(FRAMES)
    for (let f = 0; f < FRAMES; f++) {
      let b = 0
      for (let c = 1; c < 7; c++) if (y[f * 7 + c] > y[f * 7 + b]) b = c
      mask[f] = POWERSET[b]
    }
    masks.push(mask)
    for (let k = 0; k < 3; k++) {
      const bit = 1 << k
      let solo = 0, any = 0
      for (let f = 0; f < FRAMES; f++) { if (mask[f] === bit) solo++; if (mask[f] & bit) any++ }
      if (any * frameSec < 0.2) continue
      const useSolo = solo * frameSec >= 0.6
      const parts: Float32Array[] = []
      let len = 0
      for (let f = 0; f < FRAMES; f++) {
        if (useSolo ? mask[f] !== bit : !(mask[f] & bit)) continue
        const s = o + f * F_SHIFT + ((F_SIZE - F_SHIFT) >> 1)
        const seg = x.subarray(Math.min(s, x.length), Math.min(s + F_SHIFT, x.length))
        parts.push(seg); len += seg.length
      }
      if (len < SR * 0.2) { continue }
      const wav = new Float32Array(len)
      let p = 0
      for (const s of parts) { wav.set(s, p); p += s.length }
      const emb = await m.embed(wav)
      const sec = len / SR
      // 短すぎる声紋は不安定なので、クラスタの種にはせず後から割り当てる
      if (sec >= 1.2 && useSolo) items.push({ win: w, k, emb, sec })
      else weak.push({ win: w, k, emb })
    }
    opt.onProgress?.((w + 1) / nWin)
  }
  if (!items.length && weak.length) {
    for (const s of weak.splice(0)) if (s.emb) items.push({ win: s.win, k: s.k, emb: s.emb, sec: 0.5 })
  }
  let labels = cluster(items.map((i) => i.emb), {
    threshold: opt.threshold ?? 0.5,
    maxClusters: opt.maxSpeakers,
    weights: items.map((i) => i.sec),
    group: items.map((i) => i.win),
  })
  let n = labels.length ? Math.max(...labels) + 1 : 0
  const centroidOf = (c: number) => {
    const g = items.filter((_, i) => labels[i] === c)
    return weightedMean(g.map((i) => i.emb), g.map((i) => i.sec))
  }
  let centroids = Array.from({ length: n }, (_, c) => centroidOf(c))
  let seconds = centroids.map((_, c) => items.reduce((s, it, i) => s + (labels[i] === c ? it.sec : 0), 0))
  // 重なりを除いてごく短時間しか現れないクラスタは、最も近い話者へ寄せる
  if (n > 1) {
    const keep = seconds.map((s) => s >= 2.5)
    if (keep.some(Boolean) && !keep.every(Boolean)) {
      const map = centroids.map((v, c) => (keep[c] ? c : nearest(v, centroids, keep)))
      const order = [...new Set(map)].sort((a, b) => a - b)
      labels = labels.map((l) => order.indexOf(map[l]))
      n = order.length
      centroids = Array.from({ length: n }, (_, c) => centroidOf(c))
      seconds = centroids.map((_, c) => items.reduce((s, it, i) => s + (labels[i] === c ? it.sec : 0), 0))
    }
  }
  const assign = new Map<string, number>()
  items.forEach((it, i) => assign.set(`${it.win}:${it.k}`, labels[i]))
  for (const s of weak) if (n && s.emb) {
    // 同じ窓で既に使われている話者は避ける
    const used = new Set(items.filter((i) => i.win === s.win).map((i) => assign.get(`${i.win}:${i.k}`)))
    const ok = centroids.map((_, c) => !used.has(c))
    assign.set(`${s.win}:${s.k}`, nearest(s.emb, centroids, ok.some(Boolean) ? ok : ok.map(() => true)))
  }
  // 窓をまたいで投票し、フレームごとの主たる話者を決める
  const total = Math.ceil(x.length / F_SHIFT) + 1
  const votes = new Float32Array(total * Math.max(1, n))
  const cover = new Uint8Array(total)
  masks.forEach((mask, w) => {
    const base = Math.round((w * hop) / F_SHIFT)
    for (let f = 0; f < FRAMES; f++) {
      const g = base + f
      if (g >= total) break
      cover[g]++
      // 窓の端は文脈が足りないので重みを下げる
      const edge = Math.min(1, (Math.min(f, FRAMES - 1 - f) + 30) / 90)
      for (let k = 0; k < 3; k++) if (mask[f] & (1 << k)) {
        const c = assign.get(`${w}:${k}`)
        if (c !== undefined) votes[g * n + c] += edge
      }
    }
  })
  const lab = new Int16Array(total).fill(-1)
  for (let g = 0; g < total && n; g++) {
    let b = 0
    for (let c = 1; c < n; c++) if (votes[g * n + c] > votes[g * n + b]) b = c
    if (votes[g * n + b] >= 0.34 * Math.max(1, cover[g]) * 0.9) lab[g] = b
  }
  return { turns: toTurns(lab, x.length / SR), centroids, seconds }
}

function nearest(v: Vec, cs: Vec[], ok: boolean[]) {
  let b = -1, bs = -Infinity
  cs.forEach((c, i) => {
    if (!ok[i]) return
    let s = 0
    for (let d = 0; d < c.length; d++) s += c[d] * v[d]
    if (s > bs) { bs = s; b = i }
  })
  return b
}

const HALF = F_SIZE / 2 / SR
function toTurns(lab: Int16Array, dur: number): Turn[] {
  let t: Turn[] = []
  for (let g = 0; g < lab.length; g++) {
    if (lab[g] < 0) continue
    const s = g * frameSec + HALF - frameSec / 2, e = s + frameSec
    const l = t[t.length - 1]
    if (l && l.spk === lab[g] && s - l.end < 0.02) l.end = e
    else t.push({ start: s, end: e, spk: lab[g] })
  }
  // 相づちより短い揺れは前後の話者に吸収する
  t = t.filter((a, i) => {
    const len = a.end - a.start
    if (len >= 0.35) return true
    const p = t[i - 1], q = t[i + 1]
    if (p && q && p.spk === q.spk && a.start - p.end < 0.1 && q.start - a.end < 0.1) return false
    return len >= 0.2 && !(p && a.start - p.end < 0.05) && !(q && q.start - a.end < 0.05)
  })
  const out: Turn[] = []
  for (const a of t) {
    const l = out[out.length - 1]
    if (l && l.spk === a.spk && a.start - l.end < 0.35) l.end = a.end
    else out.push({ ...a })
  }
  for (const a of out) { a.start = Math.max(0, a.start); a.end = Math.min(dur, a.end) }
  return out.filter((a) => a.end > a.start)
}

export interface Chunk { start: number; end: number; spk: number }
/** 認識に適した長さ（最長 maxSec）へ、話者の切れ目と間を優先してまとめる */
export function toChunks(turns: Turn[], x: Float32Array, maxSec = 18): Chunk[] {
  const out: Chunk[] = []
  for (const t of turns) {
    const l = out[out.length - 1]
    const gap = l ? t.start - l.end : Infinity
    if (l && l.spk === t.spk && t.end - l.start <= maxSec && (gap < 0.7 || (gap < 1.2 && l.end - l.start < 2.5))) l.end = t.end
    else out.push({ ...t })
  }
  const cut: Chunk[] = []
  for (const c of out) {
    let s = c.start
    while (c.end - s > maxSec) {
      const at = quietest(x, s + maxSec * 0.55, s + maxSec)
      cut.push({ start: s, end: at, spk: c.spk })
      s = at
    }
    cut.push({ start: s, end: c.end, spk: c.spk })
  }
  // 語頭・語尾が欠けないよう、隣と重ならない範囲で余白を足す
  return cut.map((c, i) => {
    const p = cut[i - 1], q = cut[i + 1]
    const lead = p ? Math.max(0, Math.min(0.15, (c.start - p.end) / 2)) : 0.15
    const tail = q ? Math.max(0, Math.min(0.2, (q.start - c.end) / 2)) : 0.2
    return { spk: c.spk, start: Math.max(0, c.start - lead), end: Math.min(x.length / SR, c.end + tail) }
  })
}
function quietest(x: Float32Array, a: number, b: number) {
  const step = 0.02 * SR, w = 0.12 * SR
  let best = b, be = Infinity
  for (let s = Math.round(a * SR); s + w < Math.min(x.length, b * SR); s += step) {
    let e = 0
    for (let i = s; i < s + w; i += 2) e += x[i] * x[i]
    if (e < be) { be = e; best = (s + w / 2) / SR }
  }
  return best
}
