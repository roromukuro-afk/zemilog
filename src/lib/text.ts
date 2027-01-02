/** 文字起こしテキストの整形・検査・学習 */

const JA = '[\\u3040-\\u30ff\\u3400-\\u9fff々〆ー、。？！「」]'
const FILLER = /(?:えーっと|えーと|えっと|えー+|あのー+|あのう|うーんと?|んーと?|そのー+|まあ+その|ええと)[、,]?\s*/g

/** 認識器が句読点を語の途中に置く癖（「で、すね」「ござ。います」）と余分な空白を直す */
export function tidy(s: string): string {
  let t = s
    .replace(new RegExp(`(${JA})\\s+(?=${JA})`, 'g'), '$1')
    .replace(/ござ([、。])います/g, 'ございます$1')
    .replace(/([でま])([、。？])(す|した|しょう)(よね|ね)/g, '$1$3$4$2')
    .replace(/([でま])([、。？])(す|した|しょう)(よ|か)?(?=[、。？]|$)/g, '$1$3$4$2')
    .replace(/([てで])([、。])(います|いました|いる|いた)(?=[、。]|$)/g, '$1$3$2')
    .replace(/？か(?=と|、と)/g, 'か')
    .replace(/、+(?=[。？！])/g, '')
    .replace(/([。？！])[、。]+/g, '$1')
    .replace(/、{2,}/g, '、')
    .replace(/(です|ます)([よね]?ね)、?では。/g, '$1$2。では、')
  t = t.replace(/^[、。\s]+/, '').trim()
  return t
}
export const stripFillers = (s: string) => s.replace(FILLER, '').replace(/^[、。]+/, '')

type Script = 'kanji' | 'kata' | 'hira' | 'latin' | 'other'
export function script(ch: string): Script {
  if (/[\u3400-\u9fff々〆]/.test(ch)) return 'kanji'
  if (/[\u30a0-\u30ffー]/.test(ch)) return 'kata'
  if (/[\u3040-\u309f]/.test(ch)) return 'hira'
  if (/[A-Za-z0-9０-９Ａ-Ｚａ-ｚ]/.test(ch)) return 'latin'
  return 'other'
}
const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('ja', { granularity: 'word' }) : null
export const words = (s: string): string[] => (seg ? [...seg.segment(s)].map((x) => x.segment) : s.split(/(?<=[^\p{L}\p{N}])|(?=[^\p{L}\p{N}])/u))

export interface Replacement { wrong: string; right: string; at: number }
/** 編集前後を比べ、「何を何に直したか」を語のまとまりで取り出す */
export function replacements(before: string, after: string): Replacement[] {
  if (before === after) return []
  const a = words(before), b = words(after)
  const n = a.length, m = b.length
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const hunks: { a0: number; a1: number; b0: number; b1: number }[] = []
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { i++; j++; continue }
    const h = { a0: i, a1: i, b0: j, b1: j }
    while ((i < n || j < m) && !(i < n && j < m && a[i] === b[j])) {
      if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) i++
      else j++
    }
    h.a1 = i; h.b1 = j
    hunks.push(h)
  }
  const pos: number[] = [0]
  for (const w of a) pos.push(pos[pos.length - 1] + w.length)
  const out: Replacement[] = []
  for (const h of hunks) {
    let { a0, a1, b0, b1 } = h
    if (a0 === a1 || b0 === b1) {
      // 純粋な挿入・削除は、隣の語を巻き込まないと誤りの形が決まらない
      if (!compound(a[a0 - 1], (a[a0] ?? '') + (b[b0] ?? '')) ) continue
      a0--; b0--
    }
    // 複合語（外敵|妥当|性 など）は、同じ字種が続くかぎり前後へ広げる
    while (a0 > 0 && b0 > 0 && a[a0 - 1] === b[b0 - 1] && compound(a[a0 - 1], a[a0] ?? '') && joined(a, a0, a1) < 10) { a0--; b0-- }
    while (a1 < n && b1 < m && a[a1] === b[b1] && compound(a[a1], a[a1 - 1] ?? '', true) && joined(a, a0, a1) < 10) { a1++; b1++ }
    const wrong = a.slice(a0, a1).join(''), right = b.slice(b0, b1).join('')
    if (wrong && wrong !== right) out.push({ wrong, right, at: pos[a0] })
  }
  return out
}
const joined = (a: string[], i: number, j: number) => a.slice(i, j).join('').length
function compound(edge: string | undefined, next: string, tail = false) {
  if (!edge || !next) return false
  const e = script(tail ? edge[0] : edge[edge.length - 1]), x = script(tail ? next[next.length - 1] : next[0])
  const solid = (s: Script) => s === 'kanji' || s === 'kata' || s === 'latin'
  return solid(e) && solid(x)
}
/** 他の場面でも通用する置換か（助詞や句読点だけの修正は学習しない） */
export function learnable({ wrong, right }: Replacement): boolean {
  const w = wrong.replace(/[\s、。？！]/g, ''), r = right.replace(/[\s、。？！]/g, '')
  if (w.length < 2 || !r || w === r || w.length > 24 || r.length > 30) return false
  if ([...w].every((c) => script(c) === 'hira')) return false
  return !/[、。？！\n]/.test(wrong + right)
}

export interface RuleLike { wrong: string; right: string }
/** 学習済みの置換を適用。長い語を優先し、直した後の語を二重に直さない */
export function applyRules<T extends RuleLike>(text: string, low: [number, number][], rules: T[]): { text: string; low: [number, number][]; used: T[] } {
  const rs = rules.filter((r) => r.wrong && r.wrong !== r.right).sort((a, b) => b.wrong.length - a.wrong.length)
  if (!rs.length) return { text, low, used: [] }
  let out = ''
  const used = new Set<T>()
  const map: { from: number; to: number; len: number }[] = []
  for (let i = 0; i < text.length;) {
    // 既に正しい形になっている箇所は触らない（例: 「ナッジ」→「ナッジ理論」を繰り返さない）
    const hit = rs.find((r) => text.startsWith(r.wrong, i) && !inRight(text, i, r))
    if (hit) {
      map.push({ from: i, to: i + hit.wrong.length, len: hit.right.length - hit.wrong.length })
      out += hit.right; used.add(hit); i += hit.wrong.length
    } else out += text[i++]
  }
  const shift = (p: number) => map.reduce((s, m) => s + (p >= m.to ? m.len : 0), p)
  const lows = low.filter(([a, b]) => !map.some((m) => a < m.to && b > m.from)).map(([a, b]) => [shift(a), shift(b)] as [number, number])
  return { text: out, low: lows, used: [...used] }
}
function inRight(text: string, i: number, r: RuleLike) {
  for (let k = r.right.indexOf(r.wrong); k >= 0; k = r.right.indexOf(r.wrong, k + 1))
    if (i - k >= 0 && text.startsWith(r.right, i - k)) return true
  return false
}

export function editDistance(a: string, b: string, max = Infinity): number {
  let d = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const n = [i]
    let lo = i
    for (let j = 1; j <= b.length; j++) {
      n[j] = Math.min(d[j] + 1, n[j - 1] + 1, d[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      lo = Math.min(lo, n[j])
    }
    if (lo > max) return lo
    d = n
  }
  return d[b.length]
}

export interface Suspect { start: number; end: number; kind: 'low' | 'term' | 'repeat' | 'ai' | 'ear'; right?: string; reason: string }
/** 不自然な箇所を探す: 認識の自信が低い語・用語集とわずかに違う語・同じ語句の繰り返し */
export function findSuspects(text: string, low: [number, number][], glossary: string[]): Suspect[] {
  const out: Suspect[] = []
  const hit = (a: number, b: number) => out.some((s) => a < s.end && b > s.start)
  for (const term of glossary) {
    const n = term.length
    if (n < 3 || !/[\u30a0-\u30ff\u3400-\u9fffA-Za-z]/.test(term)) continue
    const max = n >= 8 ? 2 : 1
    for (let i = 0; i < text.length; i++) {
      if (text.startsWith(term, i)) { i += n - 1; continue }
      let best: { len: number; d: number } | null = null
      for (const len of [n, n - 1, n + 1]) {
        const sub = text.slice(i, i + len)
        if (sub.length < len || sub.length < 3 || text.includes(term) && overlaps(text, term, i, i + len)) continue
        if (/[\s、。？！]/.test(sub) || script(sub[0]) === 'hira' && script(term[0]) !== 'hira') continue
        if (len !== n && (sub[0] !== term[0] || sub.at(-1) !== term.at(-1))) continue
        const d = editDistance(sub, term, max)
        if (d > 0 && d <= max && (!best || d < best.d)) best = { len, d }
      }
      if (best && wordEdge(text, i, i + best.len) && !hit(i, i + best.len)) {
        out.push({ start: i, end: i + best.len, kind: 'term', right: term, reason: `用語集の「${term}」とわずかに違います` })
        i += best.len - 1
      }
    }
  }
  for (const m of text.matchAll(/([\p{L}\p{N}ー]{2,8}?)(?:[、\s]?\1){2,}/gu)) {
    const a = m.index!, b = a + m[0].length
    if (!hit(a, b)) out.push({ start: a, end: b, kind: 'repeat', right: m[1], reason: '同じ語句が繰り返されています' })
  }
  for (const [s, e] of low) {
    let a = s, b = Math.min(e, text.length)
    // 1文字だけ示しても直しにくいので、同じ字種のまとまりへ広げる
    const k = script(text[a] ?? '')
    if (k === 'kanji' || k === 'kata') {
      while (a > 0 && script(text[a - 1]) === k && b - a < 10) a--
      while (b < text.length && script(text[b]) === k && b - a < 10) b++
    }
    if (b > a && !hit(a, b)) out.push({ start: a, end: b, kind: 'low', reason: '認識の自信が低い箇所です' })
  }
  return out.sort((x, y) => x.start - y.start)
}
const overlaps = (text: string, term: string, a: number, b: number) => {
  for (let k = text.indexOf(term); k >= 0; k = text.indexOf(term, k + 1)) if (a < k + term.length && b > k) return true
  return false
}
/** 長い漢字・カタカナ語の一部だけを拾わない */
function wordEdge(text: string, a: number, b: number) {
  const same = (x: string | undefined, y: string) => !!x && script(x) !== 'hira' && script(x) !== 'other' && script(x) === script(y)
  return !(script(text[a]) === 'kata' && same(text[a - 1], text[a])) && !(script(text[b - 1]) === 'kata' && same(text[b], text[b - 1]))
}

export const fmtTime = (s: number) => {
  s = Math.max(0, Math.floor(s))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`
}
export const fmtDur = (s: number) => {
  const m = Math.round(s / 60)
  return s < 60 ? `${Math.round(s)}秒` : m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`
}
export const fmtDate = (t: number, withTime = false) =>
  new Date(t).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) })
export const fmtSize = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`)
