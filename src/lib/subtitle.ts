/** 文字起こしから字幕（SRT・WebVTT）を作る */
import { script, stripFillers, words } from './text'

export interface Cue { start: number; end: number; text: string }
export interface SubOptions {
  /** 1行の最大文字数（全角換算）。1枚は2行まで */
  line: number
  /** 話者名を、変わったときだけ／毎回／入れない */
  names: 'change' | 'all' | 'none'
  fillers: boolean
}
interface Said { start: number; end: number; name: string; text: string }

const LONG = 7, SHORT = .7
/** 全角を1、半角を0.5として数える */
export const width = (s: string) => [...s].reduce((n, c) => n + (/[\u0020-\u007e\uff61-\uff9f]/.test(c) ? .5 : 1), 0)
const TAIL = /[\s、。]+$/

/** 区切ってよい場所と、その自然さ（文末 ＞ 読点 ＞ 文節の切れ目 ＞ 語の切れ目） */
function breaks(s: string): { at: number; good: number }[] {
  const out: { at: number; good: number }[] = []
  let at = 0
  for (const w of words(s).slice(0, -1)) {
    at += w.length
    const a = s[at - 1], b = s[at]
    if (/[、。？！?!)）」』\sー]/.test(b)) continue // 行頭に置かない
    if (/[(（「『]/.test(a)) continue // 行末に置かない
    const A = script(a), B = script(b)
    out.push({ at, good: /[。？！?!]/.test(a) ? 3 : /[、\s]/.test(a) ? 2 : /[)）」』]/.test(a) || /[(（「『]/.test(b) ? 1 : A === 'hira' && B !== 'hira' && B !== 'other' ? 1 : B === 'hira' ? -1.5 : A === B ? -.8 : -.4 })
  }
  return out
}
/** max を超えず、残りも tail に収まる範囲で、目安の長さに近く自然な切れ目を選ぶ。なければ文字の途中で切る */
function cutAt(s: string, max: number, target: number, tail = Infinity): number {
  let best = -1, score = -Infinity
  for (const { at, good } of breaks(s)) {
    const w = width(s.slice(0, at).replace(TAIL, ''))
    if (w > max) break
    if (width(s.slice(at).trim()) > tail) continue
    const v = good - (Math.abs(w - target) / target) * 3
    if (v > score) { score = v; best = at }
  }
  if (best > 0) return best
  let n = 0, w = 0
  for (const c of s) { w += width(c); if (w > max && n) break; n += c.length }
  return n
}
/** 1枚分の文字を2行に折る */
function fold(s: string, line: number): string {
  const w = width(s)
  if (w <= line) return s
  const i = cutAt(s, line, w / 2, line), rest = s.slice(i).trim()
  return rest ? `${s.slice(0, i).trimEnd()}\n${rest}` : s
}

export function toCues(said: Said[], o: SubOptions): Cue[] {
  const out: Cue[] = [], cap = o.line * 2 - 4 // どちらの行も上限に収まる切れ目を選べるよう、余裕をみる
  let prev: string | null = null
  for (const u of [...said].sort((a, b) => a.start - b.start)) {
    let rest = (o.fillers ? stripFillers(u.text) : u.text).replace(/\s*\n\s*/g, ' ').trim()
    if (!rest.replace(TAIL, '')) continue
    const label = o.names === 'none' ? '' : `${u.name}：`, first = o.names === 'all' || u.name !== prev, total = width(rest) || 1, dur = Math.max(.1, u.end - u.start)
    let done = 0
    prev = u.name
    for (let i = 0; rest; i++) {
      const pre = first && (i === 0 || o.names === 'all') ? label : '', room = Math.max(6, cap - width(pre)), w = width(rest.replace(TAIL, ''))
      // 長さだけでなく、出しっぱなしの時間も見て枚数を決める
      const n = Math.max(Math.ceil(w / room), w > 12 ? Math.ceil((dur * width(rest)) / total / LONG) : 1), k = n > 1 ? cutAt(rest, room, Math.min(room, w / n)) : rest.length
      const piece = rest.slice(0, k); rest = rest.slice(k).trimStart()
      const a = u.start + (dur * done) / total; done += width(piece)
      const text = piece.trim().replace(TAIL, '')
      if (text) out.push({ start: a, end: Math.min(u.end, u.start + (dur * done) / total), text: fold(pre + text, o.line) })
    }
  }
  // 重なりをなくし、短すぎるものは次が始まるまでの間で読める長さにのばす
  for (let i = 0; i < out.length; i++) { const c = out[i]; if (i) c.start = Math.max(c.start, out[i - 1].start + SHORT); c.end = Math.max(c.end, c.start + Math.max(1.2, width(c.text) / 9)) }
  for (let i = 0; i < out.length - 1; i++) out[i].end = Math.min(out[i].end, out[i + 1].start)
  return out
}

const stamp = (s: number, dot: string) => { const t = Math.round(s * 1000), p = (n: number, l = 2) => String(n).padStart(l, '0'); return `${p(Math.floor(t / 3600_000))}:${p(Math.floor(t / 60_000) % 60)}:${p(Math.floor(t / 1000) % 60)}${dot}${p(t % 1000, 3)}` }
export const toSrt = (cs: Cue[]) => cs.map((c, i) => `${i + 1}\r\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\r\n${c.text.replace(/\n/g, '\r\n')}\r\n`).join('\r\n')
export const toVtt = (cs: Cue[]) => `WEBVTT\n\n${cs.map((c) => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${c.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}\n`).join('\n')}`
