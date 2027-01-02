/** 同じ話を別々に起こした2つの文章を重ね、片方の区切りに合わせてもう片方を切り分ける */
const PLAIN = /[\p{L}\p{N}]/u
function plain(s: string) { const c: string[] = [], at: number[] = []; for (let i = 0; i < s.length; i++) { const x = s[i].normalize('NFKC').toLowerCase(); if (PLAIN.test(x)) { c.push(x[0]); at.push(i) } } return { c, at } }

/** 両方に1度だけ現れる並びを目印にし、順番が崩れない最長の組だけを残す */
function anchors(a: string[], b: string[], k: number): [number, number][] {
  const count = (x: string[]) => { const m = new Map<string, number>(); for (let i = 0; i + k <= x.length; i++) { const g = x.slice(i, i + k).join(''); m.set(g, m.has(g) ? -1 : i) } return m }
  const A = count(a), B = count(b), pair: [number, number][] = []
  for (const [g, i] of A) { const j = B.get(g); if (i >= 0 && j !== undefined && j >= 0) pair.push([i, j]) }
  pair.sort((x, y) => x[0] - y[0])
  const tail: number[] = [], prev = new Int32Array(pair.length).fill(-1)
  for (let n = 0; n < pair.length; n++) { let lo = 0, hi = tail.length; while (lo < hi) { const m = (lo + hi) >> 1; if (pair[tail[m]][1] < pair[n][1]) lo = m + 1; else hi = m } if (lo) prev[n] = tail[lo - 1]; tail[lo] = n }
  const out: [number, number][] = []; for (let n = tail.at(-1) ?? -1; n >= 0; n = prev[n]) out.push(pair[n]); return out.reverse()
}
/** 目印のあいだの短い部分は、1字ずつ最もよく合う重ね方を求める */
function fill(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number, map: Int32Array): number {
  const n = a1 - a0, m = b1 - b0
  if (!n) return 0
  if (!m || n * m > 4_000_000) { for (let i = 0; i < n; i++) map[a0 + i] = b0 + Math.round((i * m) / n); return 0 }
  const W = m + 1, D = new Uint16Array((n + 1) * W)
  for (let i = 1; i <= n; i++) D[i * W] = i; for (let j = 1; j <= m; j++) D[j] = j
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i * W + j] = Math.min(D[(i - 1) * W + j - 1] + (a[a0 + i - 1] === b[b0 + j - 1] ? 0 : 1), D[(i - 1) * W + j] + 1, D[i * W + j - 1] + 1)
  let i = n, j = m, hit = 0
  while (i > 0) { if (j > 0 && D[i * W + j] === D[(i - 1) * W + j - 1] + (a[a0 + i - 1] === b[b0 + j - 1] ? 0 : 1)) { if (a[a0 + i - 1] === b[b0 + j - 1]) hit++; i--; j--; map[a0 + i] = b0 + j } else if (D[i * W + j] === D[(i - 1) * W + j] + 1) { i--; map[a0 + i] = b0 + j } else j-- }
  return hit
}
/** parts の区切りで other を分ける。like は重なり具合（0〜1。別の話なら0に近い） */
export function spread(parts: string[], other: string): { texts: string[]; like: number } {
  const all = parts.join(''), A = plain(all), B = plain(other)
  if (!A.c.length || !B.c.length) return { texts: parts.map(() => ''), like: 0 }
  const map = new Int32Array(A.c.length); let hit = 0, a0 = 0, b0 = 0
  for (const [i, j] of [...anchors(A.c, B.c, 6), [A.c.length, B.c.length] as [number, number]]) { if (i < a0 || j < b0) continue; hit += fill(A.c, B.c, a0, i, b0, j, map); a0 = i; b0 = j; if (i < A.c.length) { map[i] = j; hit++; a0 = i + 1; b0 = j + 1 } }
  // 区切りの位置を写す。句読点は前の発言に付ける
  const cut: number[] = []; let n = 0, k = 0
  for (const p of parts) { while (k < A.at.length && A.at[k] < n) k++; cut.push(k < A.at.length ? B.at[Math.min(map[k], B.at.length - 1)] : other.length); n += p.length }
  cut[0] = 0; cut.push(other.length)
  for (let i = 1; i < cut.length; i++) cut[i] = Math.max(cut[i], cut[i - 1])
  return { texts: parts.map((p, i) => (plain(p).c.length ? other.slice(cut[i], cut[i + 1]).replace(/\s*\n\s*/g, '').trim() : '')), like: (2 * hit) / (A.c.length + B.c.length) }
}
