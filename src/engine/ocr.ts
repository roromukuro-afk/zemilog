/** 文字の読み取り（PP-OCRv5）。行を見つけ、傾きを直して1行ずつ読む。画像は RGBA の画素列で受け取る */
export interface Img { data: Uint8ClampedArray | Uint8Array; w: number; h: number }
type P = [number, number]
export interface Box { p: [P, P, P, P]; w: number; h: number }
export interface Line { text: string; score: number; box: Box }
export interface Runner {
  detect(x: Float32Array, h: number, w: number): Promise<Float32Array>
  read(x: Float32Array, w: number): Promise<{ data: Float32Array; frames: number; vocab: number }>
}

/** 縮小は面積平均、拡大は線形補間。BGR・CHW の順に並べ、平均と標準偏差でそろえる */
export function tensor(im: Img, w: number, h: number, mean: number[], std: number[], W = w): Float32Array<ArrayBuffer> {
  const out = new Float32Array(3 * h * W), sx = im.w / w, sy = im.h / h, nx = Math.max(1, Math.min(4, Math.round(sx))), ny = Math.max(1, Math.min(4, Math.round(sy))), d = im.data
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const fx = Math.min(im.w - 1, Math.max(0, (x + (i + .5) / nx) * sx - .5)), fy = Math.min(im.h - 1, Math.max(0, (y + (j + .5) / ny) * sy - .5))
      const x0 = fx | 0, y0 = fy | 0, x1 = Math.min(im.w - 1, x0 + 1), y1 = Math.min(im.h - 1, y0 + 1), ax = fx - x0, ay = fy - y0
      const A = (y0 * im.w + x0) * 4, B = (y0 * im.w + x1) * 4, C = (y1 * im.w + x0) * 4, D = (y1 * im.w + x1) * 4, a = (1 - ax) * (1 - ay), e = ax * (1 - ay), f = (1 - ax) * ay, k = ax * ay
      r += d[A] * a + d[B] * e + d[C] * f + d[D] * k; g += d[A + 1] * a + d[B + 1] * e + d[C + 1] * f + d[D + 1] * k; b += d[A + 2] * a + d[B + 2] * e + d[C + 2] * f + d[D + 2] * k
    }
    const n = nx * ny * 255, o = y * W + x
    out[o] = (b / n - mean[0]) / std[0]; out[h * W + o] = (g / n - mean[1]) / std[1]; out[2 * h * W + o] = (r / n - mean[2]) / std[2]
  }
  return out
}

function hull(ps: P[]): P[] {
  ps.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const c = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), half = (q: P[]) => { const s: P[] = []; for (const p of q) { while (s.length > 1 && c(s[s.length - 2], s[s.length - 1], p) <= 0) s.pop(); s.push(p) } s.pop(); return s }
  return ps.length < 3 ? ps : [...half(ps), ...half([...ps].reverse())]
}
/** 点の集まりを囲む、最も小さい（傾いた）長方形。grow だけ外側へ広げる */
function minRect(ps: P[], grow: (w: number, h: number) => number): Box | null {
  const q = hull(ps)
  if (q.length < 3) return null
  let best = Infinity, r: [number, number, number, number, number] | null = null
  for (let i = 0; i < q.length; i++) {
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % q.length]; let t = Math.atan2(by - ay, bx - ax)
    t -= Math.round(t / (Math.PI / 2)) * (Math.PI / 2) // −45°〜45°に収め、上下左右の向きを保つ
    const c = Math.cos(t), s = Math.sin(t); let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const [x, y] of q) { const u = x * c + y * s, v = -x * s + y * c; if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v }
    const a = (x1 - x0) * (y1 - y0)
    if (a < best - 1e-6) { best = a; r = [t, x0, x1, y0, y1] }
  }
  let [t, x0, x1, y0, y1] = r!
  const g = grow(x1 - x0, y1 - y0), c = Math.cos(t), s = Math.sin(t); x0 -= g; x1 += g; y0 -= g; y1 += g
  const at = (u: number, v: number): P => [u * c - v * s, u * s + v * c]
  return { p: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)], w: x1 - x0, h: y1 - y0 }
}
/** 文字らしさの地図から、行の枠を取り出す */
export function boxes(map: Float32Array, w: number, h: number, thresh = .3, keep = .6, unclip = 1.5): Box[] {
  const seen = new Uint8Array(w * h), out: Box[] = [], st: number[] = []
  for (let i = 0; i < map.length; i++) {
    if (seen[i] || map[i] <= thresh) continue
    let n = 0, sum = 0; const edge: P[] = []
    seen[i] = 1; st.push(i)
    while (st.length) {
      const k = st.pop()!, x = k % w, y = (k / w) | 0; n++; sum += map[k]
      let rim = false
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy
        if (X < 0 || Y < 0 || X >= w || Y >= h) { rim = true; continue }
        const j = Y * w + X
        if (map[j] <= thresh) { rim = true; continue }
        if (!seen[j]) { seen[j] = 1; st.push(j) }
      }
      if (rim) edge.push([x, y], [x + 1, y + 1])
    }
    if (n < 12 || sum / n < keep) continue
    const b = minRect(edge, (a, c) => (a * c * unclip) / (2 * (a + c)))
    if (b && Math.min(b.w, b.h) >= 5) out.push(b)
  }
  return out
}
/** 傾いた枠の中を、まっすぐな画像として切り出す。縦に長いものは縦書きとみて寝かせる */
export function crop(im: Img, b: Box, H = 48): Img {
  const tall = b.h > b.w * 1.5, p = tall ? [b.p[1], b.p[2], b.p[3], b.p[0]] : b.p, bw = tall ? b.h : b.w, bh = tall ? b.w : b.h
  const k = Math.max(1, bh / (H * 2)), w = Math.max(1, Math.round(bw / k)), h = Math.max(1, Math.round(bh / k)), out = new Uint8ClampedArray(w * h * 4), [[x0, y0], [x1, y1], , [x3, y3]] = p, n = Math.max(1, Math.min(4, Math.round(k)))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, l = 0
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const u = (x + (i + .5) / n) / w, v = (y + (j + .5) / n) / h, X = Math.min(im.w - 1, Math.max(0, Math.floor(x0 + (x1 - x0) * u + (x3 - x0) * v))), Y = Math.min(im.h - 1, Math.max(0, Math.floor(y0 + (y1 - y0) * u + (y3 - y0) * v))), o = (Y * im.w + X) * 4
      r += im.data[o]; g += im.data[o + 1]; l += im.data[o + 2]
    }
    const o = (y * w + x) * 4, m = n * n; out[o] = r / m; out[o + 1] = g / m; out[o + 2] = l / m; out[o + 3] = 255
  }
  return { data: out, w, h }
}
/** 配布元の設定ファイル（YAML）から文字の一覧を取り出す。0番は「文字なし」、最後は空白 */
export const parseDict = (yml: string) => ['', ...yml.split('character_dict:\n')[1].split('\n').filter((l) => l.startsWith('  - ')).map((l) => { const s = l.slice(4); return s.startsWith("'") ? s.slice(1, -1).replace(/''/g, "'") : s.startsWith('"') ? (JSON.parse(s) as string) : s }), ' ']
export function decode(d: Float32Array, frames: number, vocab: number, dict: string[]): { text: string; score: number } {
  let text = '', sum = 0, n = 0, prev = 0
  for (let t = 0; t < frames; t++) {
    let b = 0, v = -Infinity
    for (let i = 0, o = t * vocab; i < vocab; i++, o++) if (d[o] > v) { v = d[o]; b = i }
    if (b && b !== prev) { text += dict[b] ?? ''; sum += v; n++ }
    prev = b
  }
  return { text, score: n ? sum / n : 0 }
}
/** 読む順に並べ、同じ高さにあるものは1行につなぐ */
export function layout(ls: Line[]): string {
  const c = ls.map((l) => ({ ...l, x: l.box.p.reduce((a, p) => a + p[0], 0) / 4, y: l.box.p.reduce((a, p) => a + p[1], 0) / 4, tall: l.box.h > l.box.w * 1.5 }))
  if (c.filter((l) => l.tall).length > c.length / 2) return c.sort((a, b) => b.x - a.x || a.y - b.y).map((l) => l.text).join('\n') // 縦書きは右の行から
  const rows: (typeof c)[] = []
  for (const l of c.sort((a, b) => a.y - b.y)) { const r = rows.at(-1); if (r && Math.abs(r.reduce((a, x) => a + x.y, 0) / r.length - l.y) < Math.min(l.box.h, r[0].box.h) * .5) r.push(l); else rows.push([l]) }
  return rows.map((r) => r.sort((a, b) => a.x - b.x).map((l) => l.text).join('　')).join('\n')
}
export async function recognize(im: Img, run: Runner, dict: string[], o: { side?: number; keep?: number } = {}): Promise<Line[]> {
  const k = (o.side ?? 1280) / Math.max(im.w, im.h), w = Math.max(32, Math.round((im.w * k) / 32) * 32), h = Math.max(32, Math.round((im.h * k) / 32) * 32)
  const map = await run.detect(tensor(im, w, h, [.485, .456, .406], [.229, .224, .225]), h, w), out: Line[] = []
  for (const b of boxes(map, w, h)) {
    const p = b.p.map(([x, y]) => [x * im.w / w, y * im.h / h]) as Box['p'], len = (a: P, c: P) => Math.hypot(a[0] - c[0], a[1] - c[1]), box: Box = { p, w: len(p[0], p[1]), h: len(p[1], p[2]) }
    const c = crop(im, box), rw = Math.max(16, Math.min(3200, Math.round((48 * c.w) / c.h))), W = Math.max(320, rw), r = await run.read(tensor(c, rw, 48, [.5, .5, .5], [.5, .5, .5], W), W), t = decode(r.data, r.frames, r.vocab, dict)
    if (t.text.trim() && t.score >= (o.keep ?? .5)) out.push({ ...t, text: t.text.trim(), box })
  }
  return out
}
