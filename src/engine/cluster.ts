/** 話者埋め込みのクラスタリング（余弦類似度・平均連結の凝集型） */
export type Vec = Float32Array | number[]

export function normalize(v: Vec): Float32Array {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  const k = 1 / (Math.sqrt(s) || 1)
  return Float32Array.from(v as ArrayLike<number>, (x) => x * k)
}
export function cosine(a: Vec, b: Vec) {
  let d = 0, x = 0, y = 0
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i] }
  return d / (Math.sqrt(x * y) || 1)
}
export function weightedMean(vs: Vec[], ws: number[]): Float32Array {
  const out = new Float32Array(vs[0].length)
  vs.forEach((v, i) => { const u = normalize(v); for (let d = 0; d < out.length; d++) out[d] += u[d] * ws[i] })
  return normalize(out)
}

export interface ClusterOptions {
  /** これ以上似ていれば同じ話者とみなす */
  threshold: number
  /** 人数が分かっている場合の上限。これを超える間は、しきい値未満でも併合を続ける */
  maxClusters?: number
  weights?: number[]
  /** 同じ値を持つ要素どうしは別人（同じ窓・同じ区間の中の別話者）なので併合しない */
  group?: (number | string)[]
}

/** 各要素のクラスタ番号（0始まり・出現順）を返す */
export function cluster(vs: Vec[], opt: ClusterOptions): number[] {
  const n = vs.length
  if (!n) return []
  const w = opt.weights?.slice() ?? new Array(n).fill(1)
  const u = vs.map(normalize)
  const sim = new Float32Array(n * n)
  const blocked = new Uint8Array(n * n)
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const s = cosine(u[i], u[j])
      sim[i * n + j] = sim[j * n + i] = s
      if (opt.group && opt.group[i] === opt.group[j]) blocked[i * n + j] = blocked[j * n + i] = 1
    }
  const alive = Array.from({ length: n }, (_, i) => i)
  const parent = Array.from({ length: n }, (_, i) => i)
  // 各行の最良候補を覚えておき、全探索を避ける
  const best = new Int32Array(n).fill(-1)
  const rebest = (i: number) => {
    let b = -1, bs = -Infinity
    for (const j of alive) if (j !== i && !blocked[i * n + j] && sim[i * n + j] > bs) { bs = sim[i * n + j]; b = j }
    best[i] = b
  }
  alive.forEach(rebest)
  while (alive.length > 1) {
    let a = -1, bs = -Infinity
    for (const i of alive) if (best[i] >= 0 && sim[i * n + best[i]] > bs) { bs = sim[i * n + best[i]]; a = i }
    if (a < 0) break
    const over = opt.maxClusters !== undefined && alive.length > opt.maxClusters
    if (bs < opt.threshold && !over) break
    const b = best[a]
    const wa = w[a], wb = w[b]
    for (const k of alive) {
      if (k === a || k === b) continue
      const s = (sim[a * n + k] * wa + sim[b * n + k] * wb) / (wa + wb)
      sim[a * n + k] = sim[k * n + a] = s
      if (blocked[b * n + k]) blocked[a * n + k] = blocked[k * n + a] = 1
    }
    w[a] = wa + wb
    parent[b] = a
    alive.splice(alive.indexOf(b), 1)
    for (const k of alive) if (k === a || best[k] === a || best[k] === b) rebest(k)
  }
  const root = (i: number): number => (parent[i] === i ? i : root(parent[i]))
  const ids = new Map<number, number>()
  return vs.map((_, i) => {
    const r = root(i)
    if (!ids.has(r)) ids.set(r, ids.size)
    return ids.get(r)!
  })
}
