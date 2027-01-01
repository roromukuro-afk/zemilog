/** 議論の変遷: 問いが回をまたいでどう進み、考えがいつ・なぜ変わったかをまとめる */
import { db, uid, type DNode, type Evolution, type Id, type Recording, type Ref, type Shift, type Step, type StepKind, type Thread, type Utterance } from '../db/schema'
import { ancestors, speakerName, subtree } from '../db/ops'
import { getSettings } from '../db/settings'
import { shortCite } from '../lib/bib'
import { fmtDate, fmtTime } from '../lib/text'
import { DATA_NOTE, NODE_TYPES, noNums, structure } from './analyze'
import { arr, askJson, inParallel, int, lanes, llmReady, obj, oneOf, str } from './llm'
import { candidates, extractTerms } from './terms'

export const STEPS: Record<StepKind, string> = { raise: '提起', deepen: '深まり', counter: '反論', revise: '修正', shift: '転換', settle: '決着', hold: '保留' }
export const STATES: Record<Thread['status'], string> = { open: '議論中', settled: '決着', dropped: '話題に出なくなった' }
export const CHANGED = '考えが変わった'

/** テーマと子ページの録音を、古い順に */
export async function sessions(pageId: Id): Promise<Recording[]> {
  const ids = subtree(await db.pages.toArray(), pageId)
  return (await db.recordings.where('pageId').anyOf(ids).toArray()).filter((r) => r.status === 'saved').sort((a, b) => a.createdAt - b.createdAt)
}

// ---------- AIなしの下書き ----------
const grams = (s: string) => { const t = s.replace(/[\s、。？！「」（）]/g, ''); return new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2))) }
/** 議論の進め方を言う語。内容の手がかりにならない */
const TALKY = new Set(['論点', '議論', '課題', '話題', '発表', '意見'])
/** 話し言葉の前置きと結びを落として、問いとして読める形にする */
export const asTitle = (s: string) => { const t = s.replace(/^(?:では|それでは|じゃあ|次は|まず)、?/, '').replace(/^(?:今日の|今回の|次の|一つ目の)?(?:論点|問題|課題)(?:は|として|ですが)、?/, '').replace(/(?:という|といった)(?:論点|問題|課題|点|こと)(?:です|だと思います|も残っています|はどう考えますか|から始めます|があります)?(?:ね|よね|よ)?。?$/, '').replace(/[、。]$/, ''); return t.length >= 6 ? t : s }
/** 同じ論点を指しているか。共通の用語と、文字の並びの近さで見る。dull はどの論点にも出てくる語で、手がかりにしない */
export function alike(a: string, b: string, dull = new Set<string>()): number {
  const A = grams(a), B = grams(b), both = [...A].filter((x) => B.has(x)).length, dice = (2 * both) / Math.max(1, A.size + B.size)
  const ta = new Set(candidates(a)), tb = new Set(candidates(b)), common = [...ta].filter((x) => tb.has(x) && !dull.has(x) && !TALKY.has(x))
  return Math.max(dice, common.some((x) => x.length >= 4) || common.length >= 2 ? .3 + (.5 * common.length) / Math.max(1, Math.min(ta.size, tb.size)) : 0)
}
const TURN = /前回(?:は|、)?[^。]{0,40}(?:言った|言って(?:い)?(?:た|まし))[^。]{0,8}(?:けど|けれど|が、)|前回(?:と|とは)(?:逆|違)|考え(?:方)?(?:が|は)変わ|考えを(?:改め|変え)|(?:思い|考え)直|見直(?:す|し|そ)|撤回|訂正(?:し|さ)|(?:前|最初|はじめ|以前)(?:は|に|まで|回は)[^。]{2,40}(?:思って|考えて|つもり)[^。]{0,6}(?:た|まし)|思い込(?:み|んで)|言われてみ(?:れば|ると)|(?:やはり|やっぱり)[^。]{2,40}(?:方がいい|ほうがいい|べき|違)/
export const isTurn = (s: string) => TURN.test(s)
const KIND: Partial<Record<DNode['type'], StepKind>> = { counter: 'counter', decision: 'settle', open: 'hold', claim: 'deepen', evidence: 'deepen', answer: 'deepen', question: 'deepen' }
export function draftThreads(recs: Recording[], nodes: DNode[]): Thread[] {
  const out: (Thread & { seed: string[] })[] = [], heads = nodes.filter((n) => !n.parentId).map((n) => new Set(candidates(n.text))), dull = new Set(heads.length < 4 ? [] : [...new Set(heads.flatMap((h) => [...h]))].filter((w) => heads.filter((h) => h.has(w)).length > heads.length * .5))
  for (const r of recs) {
    const mine = nodes.filter((n) => n.recordingId === r.id), ids = new Set(mine.map((n) => n.id)), step = (n: DNode, kind: StepKind): Step => ({ recordingId: r.id, kind, text: n.text, uttIds: n.uttIds, spk: n.spk })
    for (const root of mine.filter((n) => (!n.parentId || !ids.has(n.parentId)) && ['issue', 'question', 'decision', 'open'].includes(n.type) && n.text !== '冒頭の議論').sort((a, b) => a.order - b.order)) {
      const near = out.map((t) => ({ t, v: Math.max(...t.seed.map((s) => alike(s, root.text, dull))) })).sort((a, b) => b.v - a.v)[0], hit = near && near.v >= (near.t.steps.at(-1)!.recordingId === r.id ? .7 : .42) ? near.t : null // 同じ回で別々に立てた論点は、よほど近くなければ分けておく
      if (!hit && root.type === 'decision') continue // つながる論点のない決定は、歩みにしない
      const t = hit ?? { id: uid(), title: asTitle(root.text), status: 'open' as const, steps: [], seed: [], by: 'cue' as const }
      if (!hit) out.push(t)
      t.seed.push(root.text); t.steps.push(step(root, hit ? KIND[root.type] ?? 'deepen' : 'raise'))
      const kids = (id: Id): DNode[] => mine.filter((n) => n.parentId === id).flatMap((n) => [n, ...kids(n.id)])
      for (const k of kids(root.id)) { const kind = KIND[k.type]; if (kind && kind !== 'deepen') t.steps.push(step(k, kind)) }
    }
  }
  const last = recs.at(-1)?.id
  return out.map(({ seed: _, ...t }) => ({ ...t, status: t.steps.at(-1)!.kind === 'settle' ? 'settled' as const : recs.length > 2 && t.steps.at(-1)!.recordingId !== last && t.steps.at(-1)!.recordingId !== recs.at(-2)!.id ? 'dropped' as const : 'open' as const }))
    .sort((a, b) => new Set(b.steps.map((s) => s.recordingId)).size - new Set(a.steps.map((s) => s.recordingId)).size)
}
export const cueShifts = (utts: Utterance[]): Shift[] => utts.flatMap((u) => u.text.split(/(?<=[。？！?!])/).filter(isTurn).slice(0, 1).map((s) => ({ id: uid(), recordingId: u.recordingId, from: '', to: s.trim(), why: '', spk: u.spk, uttIds: [u.id], by: 'cue' as const })))

// ---------- AI ----------
interface Made { overview: string; threads: { title: string; status: Thread['status']; steps: { nodes: number[]; kind: StepKind; text: string }[] }[]; shifts: { before: number[]; after: number[]; from: string; to: string; why: string }[] }
/** AI の答えを、番号で指された元の項目に結び付ける。根拠となる項目を指していないものは捨てる */
export function ground(m: Made, flat: DNode[], recs: Recording[]): Pick<Evolution, 'threads' | 'shifts' | 'overview'> {
  const order = new Map(recs.map((r, i) => [r.id, i])), pick = (ids: number[]) => ids.map((i) => flat[i - 1]).filter((n) => !!n)
  const bind = (ns: DNode[]) => { const r = ns[0].recordingId; return { recordingId: r, uttIds: [...new Set(ns.filter((n) => n.recordingId === r).flatMap((n) => n.uttIds))], spk: ns.find((n) => n.recordingId === r && n.spk)?.spk } }
  return {
    overview: noNums(m.overview),
    threads: m.threads.flatMap((t): Thread[] => {
      const steps = t.steps.flatMap((s): Step[] => { const ns = pick(s.nodes); return ns.length && s.text.trim() ? [{ ...bind(ns), kind: s.kind, text: noNums(s.text) }] : [] }).sort((a, b) => order.get(a.recordingId)! - order.get(b.recordingId)!)
      return steps.length ? [{ id: uid(), title: noNums(t.title), status: t.status, steps, by: 'ai' }] : []
    }),
    shifts: m.shifts.flatMap((s): Shift[] => { const a = pick(s.after), b = pick(s.before); return a.length && s.to.trim() ? [{ id: uid(), ...bind(a), from: noNums(s.from), to: noNums(s.to), why: noNums(s.why), ...(b.length ? { prev: { recordingId: bind(b).recordingId, uttIds: bind(b).uttIds } } : {}), by: 'ai' }] : [] }).sort((a, b) => order.get(a.recordingId)! - order.get(b.recordingId)!),
  }
}
export async function evolve(pageId: Id, o: { signal?: AbortSignal; say?: (s: string) => void } = {}): Promise<Evolution> {
  const all = await sessions(pageId), has = new Set((await db.utterances.where('recordingId').anyOf(all.map((r) => r.id)).toArray()).map((u) => u.recordingId)), recs = all.filter((r) => has.has(r.id)), ids = recs.map((r) => r.id)
  if (!recs.length) throw new Error('文字起こしの済んだ録音がまだありません')
  const count = async () => new Set((await db.nodes.where('recordingId').anyOf(ids).toArray()).map((n) => n.recordingId)), done = await count(), todo = recs.filter((r) => !done.has(r.id))
  let n = 0
  await inParallel(todo, await lanes(), async (r) => { o.signal?.throwIfAborted(); o.say?.(todo.length > 1 ? `各回を論点に整理しています（${n}/${todo.length}回 済み）` : `「${r.title}」を論点に整理しています`); await structure(r, { signal: o.signal }); n++; o.say?.(`各回を論点に整理しています（${n}/${todo.length}回 済み）`) })
  o.say?.('回をまたいで、問いの歩みと考えの変化をたどっています')
  const [nodes, marks, refs, pages, old, fresh] = await Promise.all([db.nodes.where('recordingId').anyOf(ids).toArray(), db.marks.where('recordingId').anyOf(ids).sortBy('t'), db.refs.toArray(), db.pages.toArray(), db.evolutions.get(pageId), db.recordings.bulkGet(ids)])
  const ai = llmReady(await getSettings()), keep = { threads: old?.threads.filter((t) => t.by === 'me') ?? [], shifts: old?.shifts.filter((s) => s.by === 'me') ?? [] }
  let made: Pick<Evolution, 'threads' | 'shifts' | 'overview'>
  if (ai) {
    const flat: DNode[] = [], path = ancestors(pages, pageId), about = path.map((p) => p.body).filter(Boolean).join('\n').slice(0, 3000)
    const tree = (rec: Recording, parent: Id | null, depth: number): string => { const mine = nodes.filter((n) => n.recordingId === rec.id), known = new Set(mine.map((n) => n.id)); return mine.filter((n) => (depth ? n.parentId === parent : !n.parentId || !known.has(n.parentId))).sort((a, b) => a.order - b.order).map((n) => { flat.push(n); return `${'  '.repeat(depth)}[${flat.length}] ${NODE_TYPES[n.type]}: ${n.text}${n.spk ? `（${speakerName(rec, n.spk)}）` : ''}\n${tree(rec, n.id, depth + 1)}` }).join('') }
    const seen = (r: Recording) => { const ms = marks.filter((m) => m.recordingId === r.id), memo = ms.filter((m) => m.kind !== 'ref' && (m.text || m.label)).map((m) => `- ${fmtTime(m.t)} ${m.label} ${m.text}`), ref = [...new Set(ms.map((m) => m.refId))].map((id) => refs.find((x) => x.id === id)).filter((x): x is Ref => !!x).map((x) => `- ${x.title}（${shortCite(x)}）`); return `${memo.length ? `参加者のメモ:\n${memo.join('\n')}\n` : ''}${ref.length ? `見ていた文献:\n${ref.join('\n')}\n` : ''}` }
    // 論点の整理からこぼれやすい「考えが変わった」という発言も、番号を付けて根拠に使えるようにする
    const said = await db.utterances.where('recordingId').anyOf(ids).sortBy('start')
    const turns = (r: Recording) => {
      const mine = said.filter((u) => u.recordingId === r.id), at = new Set(marks.filter((m) => m.recordingId === r.id && m.label === CHANGED).map((m) => mine.findLast((u) => u.start <= m.t)?.id))
      const l = mine.filter((u) => at.has(u.id) || isTurn(u.text)).slice(0, 15).map((u) => { flat.push({ id: u.id, recordingId: r.id, pageId: null, parentId: null, type: 'claim', text: u.text, spk: u.spk, uttIds: [u.id], order: 0, origin: 'auto' }); return `[${flat.length}] 発言: ${u.text}（${speakerName(r, u.spk)}）` })
      return l.length ? `考えの変化を示していそうな発言:\n${l.join('\n')}\n` : ''
    }
    const body = recs.map((r, i) => `<session no="${i + 1}" date="${fmtDate(r.createdAt)}" title="${r.title}">\n${fresh[i]?.summary ? `要旨: ${fresh[i]!.summary}\n` : ''}${tree(r, null, 0)}${turns(r)}${seen(r)}</session>`).join('\n\n')
    const m = await askJson<Made>({
      about: '議論の変遷をまとめる', signal: o.signal, effort: 'high',
      system: `あなたは研究会の歩みを記録する書記です。複数回の議論の整理結果を時系列に読み、(1) 同じ問いが回をまたいでどう進んだか、(2) 参加者の考えがいつ何をきっかけに変わったか、をたどります。
- threads は回ごとの羅列にせず、同じ問いを1本にまとめます。言い回しが違っても問うている中身が同じなら同じ問いです。別の問いを無理にまとめません。重要なものから最大8本。
- steps は、その問いに実際に進展があった場面だけを、起きた順に書きます。text は「何がどう進んだか」を、その場にいなかった人にも分かる一文で書きます。最初の step は、その問いが出た場面（raise）にします。
- kind: raise=問いが出た, deepen=根拠や観点が加わった, counter=反論が出た, revise=主張や計画の一部を直した, shift=問いの立て方や立場が変わった, settle=結論や決定に至った, hold=保留になった
- status: open=まだ議論が続いている, settled=問いそのものに答えが出た（調べ方を決めただけなら open）, dropped=結論のないまま話題に出なくなった
- shifts は、前と後で考えが実際に変わったと読み取れるものだけを挙げます。新しい意見が出ただけ、別の人が反対しただけでは変化ではありません。from は前の考え、to は後の考え、why はきっかけ（誰の指摘、どの文献、どの結果）です。きっかけが読み取れなければ why は空にします。なければ shifts は空にします。
- nodes, before, after には、根拠とした項目の番号（[ ] の数字）を必ず入れます。番号のない推測は書きません。番号はこの3つにだけ入れ、文章の中には書きません。${DATA_NOTE}`,
      prompt: `研究テーマ: ${path.map((p) => p.title).join(' > ')}\n${about ? `テーマの説明:\n${about}\n` : ''}${keep.threads.length ? `次の問いは記録済みなので、threads に含めないでください: ${keep.threads.map((t) => t.title).join('、')}\n` : ''}
${body}

overview には、最初の問いから今の到達点までの流れを200〜400字で書いてください。${recs.length === 1 ? '1回分だけなので、その回の中での進み方をたどってください。' : ''}`,
      schema: obj({
        overview: str(), threads: arr(obj({ title: str('問いの形で、40字以内'), status: oneOf('open', 'settled', 'dropped'), steps: arr(obj({ nodes: arr(int()), kind: oneOf(...Object.keys(STEPS)), text: str() })) })),
        shifts: arr(obj({ before: arr(int()), after: arr(int()), from: str(), to: str(), why: str() })),
      }),
    })
    made = ground(m, flat, recs)
  } else {
    const utts = await db.utterances.where('recordingId').anyOf(ids).toArray(), at = new Map(recs.map((r, i) => [r.id, i]))
    const flagged = marks.filter((m) => m.label === CHANGED).map((m) => { const u = utts.filter((x) => x.recordingId === m.recordingId && x.start <= m.t).sort((a, b) => b.start - a.start)[0]; return { id: uid(), recordingId: m.recordingId, from: '', to: m.text || u?.text || CHANGED, why: '', spk: u?.spk, uttIds: u ? [u.id] : [], by: 'cue' as const } })
    const cue = cueShifts(utts.sort((a, b) => at.get(a.recordingId)! - at.get(b.recordingId)! || a.start - b.start)).filter((s) => !flagged.some((f) => f.uttIds[0] === s.uttIds[0]))
    made = { overview: '', threads: draftThreads(recs, nodes), shifts: [...flagged, ...cue].sort((a, b) => at.get(a.recordingId)! - at.get(b.recordingId)!) }
  }
  o.signal?.throwIfAborted()
  const e: Evolution = { id: pageId, updatedAt: Date.now(), ai, recIds: ids, overview: made.overview, threads: [...keep.threads, ...made.threads], shifts: [...keep.shifts, ...made.shifts] }
  await db.evolutions.put(e)
  return e
}

// ---------- 用語の移り変わり ----------
export interface Trend { term: string; counts: number[]; tag: '続いている' | '新しく出た' | '途中から' | '最近出ていない' | 'ときどき' }
export function trends(texts: string[][], known: { label: string; aliases: string[] }[], limit = 14): Trend[] {
  const joined = texts.map((t) => t.join('\n')), n = texts.length, hits = (names: string[]) => joined.map((t) => names.reduce((s, x) => s + t.split(x).length - 1, 0))
  const rows = new Map<string, number[]>()
  for (const c of known) { const h = hits([c.label, ...c.aliases].filter((x) => x.length >= 2)); if (h.some(Boolean)) rows.set(c.label, h) }
  for (const t of extractTerms(texts.flat(), 60)) if (!TALKY.has(t.term) && ![...rows.keys()].some((k) => k === t.term || k.includes(t.term))) rows.set(t.term, hits([t.term]))
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
  return [...rows].filter(([, c]) => sum(c) >= 2).sort((a, b) => sum(b[1]) - sum(a[1])).slice(0, limit).map(([term, counts]) => {
    const on = counts.map((c, i) => (c ? i : -1)).filter((i) => i >= 0), first = on[0], last = on.at(-1)!
    return { term, counts, first, tag: (on.length === n ? '続いている' : first === n - 1 ? '新しく出た' : last < n - 1 && (n < 4 || last < n - 2) ? '最近出ていない' : first > 0 && on.length === n - first ? '途中から' : 'ときどき') as Trend['tag'] }
  }).sort((a, b) => a.first - b.first || sum(b.counts) - sum(a.counts)).map(({ first: _, ...t }) => t)
}

// ---------- 資料 ----------
export function flowMarkdown(e: Evolution, recs: Recording[]): string {
  const rec = (id: Id) => recs.find((r) => r.id === id), day = (id: Id) => { const r = rec(id); return r ? `${fmtDate(r.createdAt)} ${r.title}` : '' }, who = (id: Id, spk?: string) => { const r = rec(id); return r && r.speakers.find((s) => s.id === spk)?.name ? `（${speakerName(r, spk)}）` : '' }
  const shifts = e.shifts.filter((s) => rec(s.recordingId)).map((s) => (s.from ? `### ${day(s.recordingId)}${who(s.recordingId, s.spk)}\n\n- 前の考え: ${s.from}\n- 後の考え: ${s.to}${s.why ? `\n- きっかけ: ${s.why}` : ''}` : `- 「${s.to}」${who(s.recordingId, s.spk)} ${day(s.recordingId)}`)).join('\n\n')
  const threads = e.threads.map((t) => `### ${t.title}（${STATES[t.status]}）\n\n${t.steps.filter((s) => rec(s.recordingId)).map((s) => `- ${fmtDate(rec(s.recordingId)!.createdAt)} 【${STEPS[s.kind]}】${s.text}${who(s.recordingId, s.spk)}`).join('\n')}`).join('\n\n')
  return [e.overview && `## 流れ\n\n${e.overview}`, shifts && `## 考えの変化\n\n${shifts}`, threads && `## 問いの歩み\n\n${threads}`].filter(Boolean).join('\n\n')
}
