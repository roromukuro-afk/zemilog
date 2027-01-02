/** 2つ以上の聞き取りを比べ、食い違う所だけを取り出す。一致した字の誤りは約2%、食い違った字は約3割が誤り（会話の音声での実測） */
import type { Alt, Ear, Utterance } from '../db/schema'
import { applyRules, replacements, tidy, type RuleLike, type Suspect } from './text'

export const EARS: Record<Ear, string> = { sense: '端末内', haas: '高精度', gemini: 'Gemini', other: 'ほかのアプリ' }
/** 本文にするときの優先順。手で直した発言は、どの聞き取りでも置き換えない */
const RANK: Record<Ear, number> = { other: 0, sense: 1, gemini: 2, haas: 3 }
export const earOf = (u: Pick<Utterance, 'by'>, engine?: string): Ear => u.by ?? (engine === 'gemini' ? 'gemini' : 'sense')

const KANA: [RegExp, string][] = [[/[事]/g, 'こと'], [/[時]/g, 'とき'], [/[所]/g, 'ところ'], [/[方]/g, 'ほう'], [/[物]/g, 'もの'], [/[為]/g, 'ため'], [/言([いうっわえお])/g, 'い$1'], [/[良]い/g, 'いい'], [/よい/g, 'いい'], [/風に/g, 'ふうに'], [/出来/g, 'でき'], [/分か/g, 'わか'], [/下さ/g, 'くださ'], [/頂/g, 'いただ'], [/致/g, 'いた'], [/全て/g, 'すべて'], [/色々/g, 'いろいろ'], [/様な/g, 'ような'], [/様に/g, 'ように'], [/貴方/g, 'あなた'], [/何か/g, 'なにか'], [/達/g, 'たち'], [/此処/g, 'ここ'], [/無い/g, 'ない'], [/有る/g, 'ある'], [/居る/g, 'いる'], [/又は/g, 'または'], [/更に/g, 'さらに'], [/既に/g, 'すでに'], [/殆ど/g, 'ほとんど'], [/子供/g, '子ども']]
const NUM = '〇一二三四五六七八九'
/** 書き方だけの違い（句読点、かな漢字、数字、言いよどみ）をならす */
export function even(s: string) {
  let t = s.normalize('NFKC').toLowerCase().replace(/えーっと|えーと|えっと|ええと|えと|あのー+|あのう|えー+|うーん|んー+|まぁ|まあ/g, '')
  for (const [a, b] of KANA) t = t.replace(a, b)
  return t.replace(/[〇一二三四五六七八九]/g, (c) => String(NUM.indexOf(c))).replace(/(\d)?十(\d)?/g, (_, a, b) => `${a ?? 1}${b ?? 0}`).replace(/[^\p{L}\p{N}]/gu, '').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/ー+/g, '')
}
const weak = (w: string, r: string) => { const a = even(w), b = even(r); return a === b || !b || (/^[ぁ-んー]*$/.test(w) && /^[ぁ-んー]*$/.test(r) && Math.max(a.length, b.length) <= 3) || r.length > w.length * 3 + 8 }

/** 食い違う所と、もう一方の聞き取り。複数の聞き取りが同じ答えなら、そのことも伝える */
export function differ(text: string, alts: Alt[]): Suspect[] {
  const out: (Suspect & { by: string[] })[] = []
  for (const a of alts) for (const q of replacements(text, a.text)) {
    // 前後の句読点は、食い違いに含めない
    const lead = /^[^\p{L}\p{N}]*/u.exec(q.wrong)![0].length, r = { at: q.at + lead, wrong: q.wrong.slice(lead).replace(/[^\p{L}\p{N}]+$/u, ''), right: q.right.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') }
    // 両方に共通する助詞や活用語尾は外す（漢字・カタカナは、複合語の形が分かるよう残す）
    while (r.wrong.length > 1 && r.right.length > 1 && r.wrong.at(-1) === r.right.at(-1) && /[ぁ-ん]/.test(r.wrong.at(-1)!)) { r.wrong = r.wrong.slice(0, -1); r.right = r.right.slice(0, -1) }
    while (r.wrong.length > 1 && r.right.length > 1 && r.wrong[0] === r.right[0] && /[ぁ-ん]/.test(r.wrong[0])) { r.wrong = r.wrong.slice(1); r.right = r.right.slice(1); r.at++ }
    if (!r.wrong || weak(r.wrong, r.right) || r.wrong.length > 24) continue
    const end = r.at + r.wrong.length, same = out.find((s) => s.start === r.at && s.end === end && s.right === r.right), who = a.name ?? EARS[a.by]
    if (same) same.by.push(who); else if (!out.some((s) => r.at < s.end && end > s.start)) out.push({ start: r.at, end, kind: 'ear', right: r.right, reason: '', by: [who] })
  }
  return out.map(({ by, ...s }) => ({ ...s, reason: by.length > 1 ? `ほかの${by.length}つの聞き取り（${by.join('、')}）は、どちらも「${s.right}」です` : `別の聞き取り（${by[0]}）では「${s.right}」です` })).sort((a, b) => a.start - b.start)
}
/**
 * 本文より弱い聞き取りとの食い違いは、大半が相手側の誤り。知っている語（用語集や、同じ録音にくり返し出る語）に近づくものだけを、はじめに見せる
 */
export function likely(s: Suspect, by: Ear, alts: Alt[], known: string[], all: string): boolean {
  if (s.kind !== 'ear' || alts.some((a) => RANK[a.by] >= RANK[by] && a.text.includes(s.right!)) || alts.filter((a) => a.text.includes(s.right!)).length > 1) return true
  const r = s.right!; if (r.length < 2 || /^[ぁ-ん]+$/.test(r)) return false
  return known.some((k) => k.length >= 2 && (r.includes(k) || (k.includes(r) && r.length >= 3))) || all.split(r).length > 3
}
/** 新しい聞き取りを1つの発言に重ねる。より確かな聞き取りなら本文を入れ替え、元の本文は比べる相手として残す */
export function hear<R extends RuleLike>(u: Utterance, by: Ear, heard: string, rules: R[], engine?: string, name?: string): Partial<Utterance> {
  const clean = tidy(heard), now = earOf(u, engine), rest = (u.alts ?? []).filter((a) => a.by !== by)
  if (!clean) return { alts: rest.length ? rest : undefined }
  const r = applyRules(clean, [], rules)
  if (u.edited || RANK[by] <= RANK[now]) return { alts: [...rest, { by, text: r.text, ...(name ? { name } : {}) }] }
  return { text: r.text, raw: clean, low: [], by, fixes: undefined, learned: r.used.length ? r.used.map(({ wrong, right }) => ({ wrong, right })) : undefined, alts: [...rest.filter((a) => a.by !== now), { by: now, text: u.text }] }
}
