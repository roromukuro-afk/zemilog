/**
 * 文字起こしから先へ広げる。
 * 前の回・手元の文献とのつながり、調べるとよいこと、次回へ残ったことは、端末の中だけで探す（AIなしで動く）。
 * 別の見方・隠れた前提・次の問いは、AIに考えてもらう。
 */
import { db, uid, type DNode, type Grow, type Id, type Recording, type Ref, type Utterance } from '../db/schema'
import { emptyRef } from '../db/ops'
import { citeKey, sameTitle, type Meta } from '../lib/bib'
import { PAGE } from '../lib/files'
import { context, DATA_NOTE, linkRef, noNums } from './analyze'
import { arr, askJson, int, obj, oneOf, str } from './llm'
import { speakerName } from '../db/ops'
import { candidates, extractTerms } from './terms'
import { glossary } from './transcribe'

export interface Past { rec: Recording; utt: Utterance; shared: string[]; score: number }
export interface Passage { ref: Ref; fileId?: Id; page?: number; text: string; shared: string[]; score: number }
export interface AskItem { id: string; text: string; why: string; q: string; uttId?: Id }
export interface Reach { terms: string[]; past: Past[]; papers: Passage[]; asks: AskItem[]; open: DNode[] }

const DULL = /^(?:今日|今回|前回|次回|自分|相手|一つ|二つ|最初|最後|全体|部分|場合|意味|内容|問題|必要|可能|関係|話|人|方|何|私|例|形|上|下|中|前|後|時間|感じ|気|質問|意見|発言|議論|参加者|皆さん|お願い|論点|話題|テーマ|資料|論文|文献|まとめ)$/
/** それだけでは話題を表さない語。ほかの語と一緒のときだけ手がかりにする */
const WEAK = /^(?:効果|結果|影響|研究|条件|実験|調査|方法|分析|対象|説明|仮説|理論|データ|変化|関係性|先行研究|検討|報告|違い|割合|目的|課題|視点|立場)$/
/** 発言の中の語のうち、話題を表すもの。よく知られた語（用語集・つながりの語）を優先する */
function topics(texts: string[], known: string[]): string[] {
  const t = extractTerms(texts, 40, known).map((x) => x.term).filter((x) => x.length >= 2 && !DULL.test(x))
  // 「ナッジ」と「ナッジの話」のように含み合うものは、短いほうにまとめる
  return t.filter((x) => !t.some((y) => y !== x && x.includes(y) && /の|な|と/.test(x))).slice(0, 24)
}
const has = (text: string, terms: string[]) => { const hit = terms.filter((t) => text.includes(t)); return hit.filter((t) => !hit.some((o) => o !== t && o.includes(t))) }

export async function reach(rec: Recording): Promise<Reach> {
  const [utts, known, recs, nodes, refs] = await Promise.all([db.utterances.where('recordingId').equals(rec.id).sortBy('start'), glossary(rec.pageId), db.recordings.toArray(), db.nodes.where('recordingId').equals(rec.id).sortBy('order'), db.refs.toArray()])
  const terms = topics(utts.map((u) => u.text), known), others = new Map(recs.filter((r) => r.id !== rec.id && r.status === 'saved').map((r) => [r.id, r]))
  // ほかの回の発言。どの回にも出る語より、少ない回にしか出ない語の一致を重くみる
  const df = new Map<string, Set<Id>>(), hits: { u: Utterance; shared: string[] }[] = []
  if (terms.length) await db.utterances.each((u) => { if (!others.has(u.recordingId)) return; const s = has(u.text, terms); for (const t of s) (df.get(t) ?? df.set(t, new Set()).get(t)!).add(u.recordingId); if (s.length && u.text.length >= 12) hits.push({ u, shared: s }) })
  const weight = (t: string) => (WEAK.test(t) ? .3 : 1) * (Math.log((others.size + 1.5) / ((df.get(t)?.size ?? 0) + .5)) + Math.min(1.5, t.length / 4)), sum = (s: string[]) => s.reduce((n, t) => n + weight(t), 0)
  const past: Past[] = [], per = new Map<Id, number>()
  for (const h of hits.filter((h) => h.shared.some((t) => !WEAK.test(t)) && (h.shared.length > 1 || h.shared[0].length >= 4)).map((h) => ({ ...h, score: sum(h.shared) + (/(?:です|ます|思|べき|ない|ある)/.test(h.u.text) ? .2 : 0) })).sort((a, b) => b.score - a.score)) { const n = per.get(h.u.recordingId) ?? 0; if (n >= 2 || past.length >= 6) continue; per.set(h.u.recordingId, n + 1); past.push({ rec: others.get(h.u.recordingId)!, utt: h.u, shared: h.shared, score: h.score }) }
  // 手元の文献の本文・要旨・メモ
  const found: Passage[] = []
  for (const ref of refs) {
    const look = (text: string, fileId?: Id, page?: number) => { for (const s of text.split(/(?<=[。．！？])|(?<=[.!?])\s+/)) { const x = s.replace(/\s+/g, ' ').trim(); if (x.length < 12 || /^(?:引用|参考)文献|^References/i.test(x) || /『.+』|\bdoi\b|,\s*pp?\.\s*\d/i.test(x)) continue; const h = has(x, terms); if (h.some((t) => !WEAK.test(t)) && (h.length > 1 || h[0].length >= 5)) found.push({ ref, fileId, page, text: x.slice(0, 180), shared: h, score: h.reduce((n, t) => n + (WEAK.test(t) ? .3 : 1) * (1 + Math.min(1.5, t.length / 4)), 0) }) } }
    look(`${ref.abstract}\n${ref.note}`)
    for (const f of await db.files.bulkGet(ref.fileIds)) if (f?.text) f.text.split(PAGE).forEach((p, i, all) => look(p, f.id, all.length > 1 ? i + 1 : undefined))
  }
  const papers: Passage[] = [], each = new Map<Id, number>(); for (const p of found.sort((a, b) => b.score - a.score)) { const n = each.get(p.ref.id) ?? 0; if (n >= 2 || papers.length >= 6) continue; each.set(p.ref.id, n + 1); papers.push(p) }
  return { terms, past, papers, asks: asksOf(utts, nodes, terms, (await db.pages.get(rec.pageId ?? ''))?.title), open: openOf(nodes) }
}
const CUE = /調べ(?:て|る|た|ない)|確かめ|確認し(?:て|たい|ない)|本当に|本当か|根拠(?:は|が|って)|データ(?:は|って|が(?:ない|ある))|エビデンス|出典|先行研究|(?:わから|分から)(?:ない|なく|ん)|どうなん(?:だろ|でしょ|です)|気になり?ま?す|かどうか(?:は|が|を)?|何でしょう|なぜ/
/** 調べるとよいこと: 答えの出ていない問い・根拠のない主張・「調べないと」などの発言から作る */
export function asksOf(utts: Utterance[], nodes: DNode[], terms: string[], theme = ''): AskItem[] {
  // 検索語には、この回の中心の話題を必ず1つ入れる（「効果」「海外 患者」だけでは探せない）
  const firm = terms.filter((t) => !WEAK.test(t)), main = firm.find((t) => theme.includes(t)) ?? firm[0]
  const out: AskItem[] = [], kids = (id: Id) => nodes.filter((n) => n.parentId === id), query = (text: string) => { const h = has(text, terms), c = candidates(text).filter((x) => x.length >= 2 && !DULL.test(x)); const all = [...new Set([...h, ...c])].filter((x, i, a) => !a.some((y, j) => j !== i && y.includes(x))).sort((a, b) => Number(WEAK.test(a)) - Number(WEAK.test(b))), top = all.some((x) => firm.includes(x)) || !main ? all : [main, ...all]; return top.length > 1 || !main || top[0] === main ? top.slice(0, 3).join(' ') : [main, ...top].slice(0, 3).join(' ') }
  const add = (a: Omit<AskItem, 'id' | 'q'>) => { const q = query(a.text); if (q && !out.some((o) => o.q === q || o.text === a.text)) out.push({ id: `${out.length}`, q, ...a }) }
  for (const n of nodes) { if ((n.type === 'question' || n.type === 'open') && !kids(n.id).some((k) => k.type === 'answer' || k.type === 'decision')) add({ text: n.text, why: n.type === 'open' ? '未解決のまま残っています' : '答えがまだ出ていません', uttId: n.uttIds[0] }); if (n.type === 'claim' && !kids(n.id).some((k) => k.type === 'evidence')) add({ text: n.text, why: '根拠がまだ挙がっていません', uttId: n.uttIds[0] }) }
  for (const u of utts) if (out.length < 8 && CUE.test(u.text) && u.text.length >= 10) { const s = u.text.split(/(?<=[。？！?!])/).find((x) => CUE.test(x)) ?? u.text; if (s.length >= 8) add({ text: s.trim(), why: '会話の中で、確かめたいと話していました', uttId: u.id }) }
  if (!out.length && terms.length > 1) out.push({ id: 't', q: [...firm, ...terms.filter((t) => WEAK.test(t))].slice(0, 2).join(' '), text: [...firm, ...terms.filter((t) => WEAK.test(t))].slice(0, 2).join('と'), why: 'この回で多く話されていました' })
  return out.slice(0, 6)
}
const openOf = (nodes: DNode[]) => nodes.filter((n) => !n.done && (n.type === 'todo' || n.type === 'open' || (n.type === 'question' && !nodes.some((k) => k.parentId === n.id && (k.type === 'answer' || k.type === 'decision')))))

export const VIEWS = { counter: '別の見方', premise: '隠れた前提', gap: '抜けている点', example: '具体例', question: '次の問い' } as const
export type ViewKind = keyof typeof VIEWS
/** AIに、要点と、その場では出なかった見方を考えてもらう。話した内容と、AIの提案は分けて残す */
export async function deepen(rec: Recording, o: { signal?: AbortSignal } = {}): Promise<Grow> {
  const { utts, theme, about } = await context(rec)
  if (!utts.length) throw new Error('先に文字起こしを行ってください')
  const r = await reach(rec)
  const a = await askJson<{ points: { text: string; lines: number[] }[]; views: { kind: ViewKind; text: string; why: string; lines: number[] }[]; searches: { q: string; why: string }[] }>({
    about: `「${rec.title}」から広げる`, signal: o.signal, effort: 'high',
    system: `あなたは自主ゼミに参加する、視野の広い研究仲間です。議論の要点をまとめたうえで、その場では出なかった見方を示して考えを広げます。points は話された内容だけから書きます。views はあなたの提案で、議論のどの発言に対するものかを必ず結び付け、ありきたりな一般論を避け、次のゼミで実際に話し合える具体的な内容にします。searches は論文データベース（CiNii・Crossref）でそのまま使える検索語で、実在を確かめていない論文名や著者名は書きません。${DATA_NOTE}`,
    prompt: `研究テーマ: ${theme}\n${about ? `テーマの説明:\n${about}\n` : ''}${r.past.length ? `前の回の関連する発言:\n${r.past.slice(0, 4).map((p) => `- ${p.rec.title}: ${p.utt.text}`).join('\n')}\n` : ''}${r.papers.length ? `手元の文献の関連する箇所:\n${r.papers.slice(0, 4).map((p) => `- ${p.ref.title}: ${p.text}`).join('\n')}\n` : ''}
points は3〜5個、views は kind を散らして5〜8個、searches は3〜5個です。views の text は1〜2文、why はなぜそれが大事かを1文で書いてください。行の番号は lines にだけ入れ、文中には書かないでください。

<transcript>
${utts.map((u, i) => `[${i}] ${speakerName(rec, u.spk)}: ${u.text}`).join('\n')}
</transcript>`,
    schema: obj({ points: arr(obj({ text: str(), lines: arr(int()) })), views: arr(obj({ kind: oneOf(...Object.keys(VIEWS)), text: str(), why: str(), lines: arr(int()) })), searches: arr(obj({ q: str(), why: str() })) }),
  })
  const ids = (l: number[]) => l.filter((i) => utts[i]).map((i) => utts[i].id)
  const g: Grow = { at: Date.now(), points: a.points.map((p) => ({ text: noNums(p.text), uttIds: ids(p.lines) })), views: a.views.filter((v) => v.kind in VIEWS).map((v) => ({ id: uid(), kind: v.kind, text: noNums(v.text), why: noNums(v.why), uttIds: ids(v.lines) })), searches: a.searches.filter((s) => s.q.trim()).map((s) => ({ q: s.q.trim(), why: s.why })) }
  await db.recordings.update(rec.id, { grow: g })
  return g
}
/** 見つけた論文を文献に加える。すでにあれば、このテーマにもつなぐだけにする */
export async function keepPaper(m: Meta, pageId: Id | null): Promise<{ id: Id; had: boolean }> {
  const all = await db.refs.toArray(), old = all.find((r) => (!!m.doi && r.doi.toLowerCase() === m.doi.toLowerCase()) || (!!m.title && sameTitle(r.title, m.title) && (!m.year || !r.year || r.year === m.year)))
  if (old) { if (pageId && !old.pageIds.includes(pageId)) await db.refs.update(old.id, { pageIds: [...old.pageIds, pageId], updatedAt: Date.now() }); return { id: old.id, had: true } }
  const r = emptyRef({ ...m, pageIds: pageId ? [pageId] : [] }); r.citeKey = citeKey(r, all.map((x) => x.citeKey)); await db.refs.add(r); await linkRef(r.id)
  return { id: r.id, had: false }
}
