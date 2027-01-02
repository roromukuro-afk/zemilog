/**
 * ほかのアプリの文字起こしを読む。
 * 字幕（VTT・SRT）、会議アプリ（Zoom・Teams・Meet）、録音アプリ（CLOVA Note・Notta など）の書き出しと、ただの文章に対応する。
 */
export interface Said { text: string; start?: number; end?: number; who?: string }
export interface Talk { said: Said[]; /** 時刻が入っていたか */ timed: boolean; who: string[] }

const T = String.raw`(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?`
const sec = (m: (string | undefined)[], i = 1) => Number(m[i] ?? 0) * 3600 + Number(m[i + 1]) * 60 + Number(m[i + 2]) + (m[i + 3] ? Number(`0.${m[i + 3]}`) : 0)
const ARROW = new RegExp(`^\\[?${T}\\s*-->\\s*${T}\\]?\\s*(.*)$`), NAME = String.raw`[^\s:：\[\]()（）「」。、][^:：\[\]()（）「」。、]{0,23}`
/** 「田中 00:12」「話者 1 0:12」「[00:12] 田中」「00:12 田中」だけの行 */
const HEAD = [new RegExp(`^(${NAME}?)[\\s　]+[\\[(（]?${T}[\\])）]?$`), new RegExp(`^[\\[(（]?${T}[\\])）]?[\\s　]+(${NAME})$`), new RegExp(`^[\\[(（]?${T}[\\])）]?$`)]
/** 「[00:12] 田中: こんにちは」「00:12 こんにちは」 */
const LINE = new RegExp(`^[\\[(（]?${T}[\\])）]?[\\s　]*(?:(${NAME})[:：][\\s　]*)?(.+)$`), TALK = new RegExp(`^(${NAME})[:：][\\s　]*(.+)$`)
const clean = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/[\s　]+/g, ' ').trim()

export function parseTalk(src: string): Talk {
  const lines = src.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split('\n'), out: Said[] = []
  if (lines.some((l) => ARROW.test(l.trim()))) {
    for (let i = 0; i < lines.length; i++) {
      const m = ARROW.exec(lines[i].trim())
      if (!m) continue
      const body: string[] = m[9] && !/^(?:align|position|line|size|region|vertical):/.test(m[9]) ? [m[9]] : []
      while (i + 1 < lines.length && lines[i + 1].trim() && !ARROW.test(lines[i + 1].trim())) body.push(lines[++i])
      // 次の字幕の番号だけの行は本文ではない
      if (body.length > 1 && /^\d+$/.test(body.at(-1)!.trim()) && ARROW.test(lines[i + 1]?.trim() ?? '')) body.pop()
      const raw = body.join(' '), v = /<v(?:\.[^\s>]+)?\s+([^>]+)>/.exec(raw), t = clean(raw), n = v ? null : TALK.exec(t)
      const text = n ? n[2] : t; if (text) out.push({ text, start: sec(m), end: sec(m, 5), who: v?.[1].trim() ?? n?.[1].trim() })
    }
  } else {
    // 名前らしいのは、くり返し出てくる「○○:」だけ（本文中の「問い: …」を人の名前にしない）
    const seen = new Map<string, number>(); for (const l of lines) { const m = TALK.exec(l.trim()) ?? null, k = m?.[1] ?? LINE.exec(l.trim())?.[5]; if (k) seen.set(k.trim(), (seen.get(k.trim()) ?? 0) + 1) }
    // ほとんどの行が「名前: 本文」なら、1度しか話していない人も名前とみなす
    const rows = lines.filter((l) => l.trim()).length, mostly = [...seen.values()].reduce((n, c) => n + c, 0) > rows * 0.6 && seen.size <= Math.max(2, rows * 0.5)
    const name = (s?: string) => (s && (mostly || (seen.get(s.trim()) ?? 0) > 1 || /^(?:話者|参加者|発言者|speaker)\s*\S{0,3}$/i.test(s.trim())) ? s.trim() : undefined)
    let now: Partial<Said> = {}, fresh = true
    for (const l0 of lines) {
      const l = l0.trim(); if (!l) { fresh = true; continue }
      const a = HEAD[0].exec(l), b = a ? null : HEAD[1].exec(l), c = a || b ? null : HEAD[2].exec(l)
      if (a || c || (b && !/[。？！]$|です|ます/.test(b[5]))) { now = a ? { who: a[1].trim(), start: sec(a, 2) } : b ? { start: sec(b), who: b[5].trim() } : { ...now, start: sec(c!) }; fresh = true; continue }
      const m = LINE.exec(l), n = m ? null : TALK.exec(l)
      if (m) { const who = name(m[5]); out.push({ text: clean(who || !m[5] ? m[6] : `${m[5]}: ${m[6]}`), start: sec(m), who: who ?? now.who }); now = { who: who ?? now.who }; fresh = false; continue }
      if (n && name(n[1])) { out.push({ text: clean(n[2]), who: name(n[1]), start: now.start }); now = { who: name(n[1]) }; fresh = false; continue }
      // 見出しに続く本文。同じ段落の行はつなぐ
      const last = out.at(-1); if (!fresh && last && last.who === now.who && now.start === undefined) last.text += clean(l); else out.push({ text: clean(l), who: now.who, start: now.start }); now = { who: now.who }; fresh = false
    }
  }
  const said = out.filter((s) => s.text).flatMap(cutLong), timed = said.length > 0 && said.filter((s) => s.start !== undefined).length >= said.length * 0.5
  return { said, timed, who: [...new Set(said.map((s) => s.who).filter((w): w is string => !!w))] }
}
/** 1つの発言が長すぎると読みにくく、論点にもつなげにくいので、文の切れ目で分ける */
function cutLong(s: Said): Said[] {
  if (s.text.length <= 160) return [s]
  const out: string[] = ['']; for (const x of s.text.split(/(?<=[。？！?!])/)) { if (out.at(-1)!.length && out.at(-1)!.length + x.length > 120) out.push(''); out[out.length - 1] += x }
  const n = s.text.length, d = s.start !== undefined && s.end !== undefined ? s.end - s.start : undefined; let at = 0
  return out.filter(Boolean).map((text, i) => { const r: Said = { text, who: s.who }; if (s.start !== undefined && (d !== undefined || !i)) { r.start = s.start + (d ?? 0) * (at / n); if (d !== undefined) r.end = s.start + d * ((at + text.length) / n) } at += text.length; return r })
}
/** 時刻のない発言に、話す速さ（1秒に約6字）から順番どおりの目安を付ける。duration があれば全体をその長さに収める */
export function timeline(said: Said[], duration?: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = []; let t = 0
  const rough = said.reduce((n, s) => n + Math.max(1, s.text.length / 6), 0), k = duration && !said.some((s) => s.start !== undefined) ? duration / rough : 1
  for (const [i, s] of said.entries()) { const start = Math.max(s.start ?? t, out[i - 1]?.start ?? 0), next = said.slice(i + 1).find((x) => x.start !== undefined)?.start, len = Math.max(1, s.text.length / 6) * k, end = s.end ?? Math.max(start + 0.5, next !== undefined ? Math.min(next, start + len * 1.5) : start + len); out.push({ start, end }); t = end }
  return out
}
