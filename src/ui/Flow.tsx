import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowDown, FileText, Play, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { evolve, flowMarkdown, sessions, STATES, STEPS, trends } from '../ai/evolve'
import { llmReady } from '../ai/llm'
import { speakerName } from '../db/ops'
import { db, uid, type Evolution, type Recording, type Shift, type Step, type StepKind, type Thread } from '../db/schema'
import { useSettings } from '../db/settings'
import { fmtDate } from '../lib/text'
import { player } from '../rec/player'
import { Busy, Field, go, Sheet, toast, useTask } from './kit'

const TONE: Partial<Record<StepKind, string>> = { counter: 'var(--m1)', revise: 'var(--m4)', shift: 'var(--m3)', settle: 'var(--m2)' }
type View = 'shifts' | 'threads' | 'terms'
type Open = { t: 'step'; thread: string; i: number } | { t: 'thread'; id: string } | { t: 'shift'; id: string | null } | null
/** 強さを4段階の濃さで示す。数字も併記するので、色だけに頼らない */
export function Heat({ head, rows, onPick, corner }: { corner: string; head: { key: string; top: string; sub?: string }[]; rows: { name: string; note?: string; counts: number[] }[]; onPick?: (row: number, col: number) => void }) {
  const max = Math.max(1, ...rows.flatMap((r) => r.counts)), lv = (n: number) => (n ? Math.min(4, Math.ceil((n / max) ** .6 * 4)) : 0)
  return <div className="wide"><table className="heat"><thead><tr><th scope="col">{corner}</th>{head.map((h) => <th scope="col" key={h.key}>{h.top}{h.sub && <small>{h.sub}</small>}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={r.name}><th scope="row">{r.name}{r.note && <small>{r.note}</small>}</th>{r.counts.map((n, j) => <td key={head[j].key}>{n && onPick ? <button className={`h${lv(n)}`} aria-label={`${r.name}、${head[j].top}、${n}回`} onClick={() => onPick(i, j)}>{n}</button> : <span className={`h${lv(n)}`}>{n || ''}</span>}</td>)}</tr>)}</tbody></table></div>
}

export function Flow({ pageId, title }: { pageId: string; title: string }) {
  const st = useSettings(), ai = llmReady(st), t = useTask(), [view, setView] = useState<View>('shifts'), [open, setOpen] = useState<Open>(null)
  const d = useLiveQuery(async () => { const recs = await sessions(pageId); return { recs, utts: await db.utterances.where('recordingId').anyOf(recs.map((r) => r.id)).sortBy('start'), e: (await db.evolutions.get(pageId)) ?? null, concepts: await db.concepts.toArray() } }, [pageId])
  const heard = useMemo(() => d?.recs.filter((r) => d.utts.some((u) => u.recordingId === r.id)) ?? [], [d])
  const grid = useMemo(() => (d && view === 'terms' && heard.length > 1 ? trends(heard.map((r) => d.utts.filter((u) => u.recordingId === r.id).map((u) => u.text)), d.concepts) : []), [d, view, heard])
  if (!d) return null
  if (!heard.length) return <p className="empty">録音を文字起こしすると、問いがどう進み、考えがいつ変わったかを、回をまたいでたどれます。</p>
  const { e, recs } = d, at = new Map(d.utts.map((u) => [u.id, u])), fresh = heard.filter((r) => !e?.recIds.includes(r.id)), rec = (id: string) => recs.find((r) => r.id === id), no = (id: string) => heard.findIndex((r) => r.id === id) + 1
  const run = () => t.run('準備しています', async (signal, say) => { const r = await evolve(pageId, { signal, say }); toast(r.ai ? `問い${r.threads.length}本、考えの変化${r.shifts.length}件をまとめました` : '手がかり語から下書きを作りました') })
  const mod = (f: (e: Evolution) => void) => db.transaction('rw', db.evolutions, async () => { const x = (await db.evolutions.get(pageId)) ?? { id: pageId, updatedAt: 0, ai: false, recIds: [], overview: '', threads: [], shifts: [] }; f(x); x.updatedAt = Date.now(); await db.evolutions.put(x) })
  const drop = (f: (e: Evolution) => void) => { const old = e!; setOpen(null); void mod(f).then(() => toast('消しました', { label: '元に戻す', run: () => { void db.evolutions.put(old) } }, 9000)) }
  // iPhone は押した瞬間にしか再生を始められないため、時刻はあらかじめ手元に持っておく
  const hear = (rid: string, ids: string[]) => { const u = ids.map((i) => at.get(i)).filter((x) => !!x).sort((a, b) => a.start - b.start)[0]; setOpen(null); if (u) player.start(rid, u.start); go(u ? `r/${rid}?u=${u.id}` : `r/${rid}`) }
  const when = (id: string) => { const r = rec(id); return r ? `${no(id) ? `第${no(id)}回　` : ''}${fmtDate(r.createdAt)}` : '' }, who = (id: string, spk?: string) => { const r = rec(id); return r && spk ? speakerName(r, spk) : '' }
  const doc = async () => { const now = Date.now(), x = { id: uid(), pageId, recordingId: null, template: 'flow', title: `議論の変遷: ${title}`, body: flowMarkdown(e!, recs), createdAt: now, updatedAt: now }; await db.docs.add(x); go(`d/${x.id}`) }
  const shifts = e?.shifts.filter((s) => rec(s.recordingId)) ?? [], threads = e?.threads.map((x) => ({ ...x, live: x.steps.map((s, i) => ({ s, i })).filter(({ s }) => rec(s.recordingId)) })).filter((x) => x.live.length || x.by === 'me') ?? []
  const chip = (v: View, l: string, n?: number) => <button className="chip" aria-pressed={view === v} onClick={() => setView(v)}>{l}{!!n && <small className="num">{n}</small>}</button>
  return <div className="col" style={{ gap: 18 }}>
    <Busy t={t} />
    {!t.busy && (!e?.recIds.length || !!fresh.length) && <div className="note col">{e?.recIds.length ? <span>前回まとめたあとに、新しい回が{fresh.length}件あります。</span> : <span>{heard.length}回分の議論を時系列に読み、同じ問いがどう進んだか、考えがいつ何をきっかけに変わったかをまとめます。{!ai && 'AIのキーが未登録なので、手がかり語による下書きになります。'}</span>}<button className="btn pri" onClick={run}>{ai ? <Sparkles size={17} /> : <RefreshCw size={17} />}{e?.recIds.length ? '新しい回を含めてまとめ直す' : '変遷をまとめる'}</button></div>}
    {e?.overview && <p style={{ lineHeight: 1.85 }}>{e.overview}</p>}
    <div className="chips">{chip('shifts', '考えの変化', shifts.length)}{chip('threads', '問いの歩み', threads.length)}{chip('terms', '用語の推移')}</div>
    {view === 'shifts' && <div className="col" style={{ gap: 12 }}>
      {shifts.map((s) => <button className="shift" key={s.id} onClick={() => setOpen({ t: 'shift', id: s.id })}><span className="tiny">{when(s.recordingId)}{who(s.recordingId, s.spk) && `　${who(s.recordingId, s.spk)}`}{s.by === 'cue' && '　変化の手がかり'}</span>{s.from && <><span className="sub">{s.from}</span><ArrowDown size={17} color="var(--m3)" aria-label="から" /></>}<b>{s.by === 'cue' ? `「${s.to}」` : s.to}</b>{s.why && <span className="sub">きっかけ: {s.why}</span>}</button>)}
      {!shifts.length && <p className="sub">{e?.recIds.length ? 'はっきりした考えの変化は見つかりませんでした。' : 'まだまとめていません。'}録音中に「考えが変わった」のしおりを付けておくと、ここに反映されます。</p>}
      <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen({ t: 'shift', id: null })}><Plus size={16} />考えの変化を書き足す</button></div>}
    {view === 'threads' && <div className="col" style={{ gap: 28 }}>{threads.map((x) => <section key={x.id}><button className="row" style={{ width: '100%', textAlign: 'left', alignItems: 'flex-start' }} onClick={() => setOpen({ t: 'thread', id: x.id })}><h3 className="grow" style={{ overflowWrap: 'anywhere' }}>{x.title}</h3><span className={`tag ${x.status}`}>{STATES[x.status]}</span></button>
      <ol className="flow">{x.live.map(({ s, i }, k) => <li key={i} style={{ '--c': TONE[s.kind] ?? 'var(--sub)' } as React.CSSProperties}>{x.live[k - 1]?.s.recordingId !== s.recordingId && <span className="tiny num">{when(s.recordingId)}</span>}<button onClick={() => setOpen({ t: 'step', thread: x.id, i })}><b className="k">{STEPS[s.kind]}</b> {s.text}{who(s.recordingId, s.spk) && <span className="tiny">　{who(s.recordingId, s.spk)}</span>}</button></li>)}</ol></section>)}
      {!threads.length && <p className="sub">{e?.recIds.length ? '回をまたぐ問いは見つかりませんでした。' : 'まだまとめていません。'}</p>}</div>}
    {view === 'terms' && (heard.length < 2 ? <p className="sub">2回分以上の文字起こしがたまると、どの用語がいつ現れ、いつ話題に出なくなったかを見られます。</p> : grid.length ? <><Heat corner="用語" head={heard.map((r, i) => ({ key: r.id, top: `第${i + 1}回`, sub: new Date(r.createdAt).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' }) }))} rows={grid.map((g) => ({ name: g.term, note: g.tag, counts: g.counts }))} onPick={(i, j) => { const r = heard[j], u = d.utts.find((x) => x.recordingId === r.id && x.text.includes(grid[i].term)); hear(r.id, u ? [u.id] : []) }} /><p className="tiny">数字は発言に出てきた回数です。押すと、その回で最初に出てきた場面から再生します。</p></> : <p className="sub">くり返し出てくる用語がまだありません。</p>)}
    {!!e?.recIds.length && !t.busy && <div className="row wrap"><button className="btn sm" onClick={doc}><FileText size={16} />資料にする</button>{!fresh.length && <button className="btn sm" onClick={run}><RefreshCw size={16} />まとめ直す</button>}</div>}
    {open?.t === 'step' && (() => { const x = e?.threads.find((k) => k.id === open.thread), s = x?.steps[open.i]; return s ? <StepSheet key={open.thread + open.i} s={s} when={when(s.recordingId)} canHear={s.uttIds.some((i) => at.has(i))} hear={() => hear(s.recordingId, s.uttIds)} save={(p) => { void mod((v) => { const k = v.threads.find((z) => z.id === open.thread)!; Object.assign(k.steps[open.i], p); k.by = 'me' }) }} drop={() => drop((v) => { const k = v.threads.find((z) => z.id === open.thread)!; k.steps.splice(open.i, 1); k.by = 'me' })} onClose={() => setOpen(null)} /> : null })()}
    {open?.t === 'thread' && (() => { const x = e?.threads.find((k) => k.id === open.id); return x ? <ThreadSheet key={x.id} x={x} save={(p) => { void mod((v) => { Object.assign(v.threads.find((z) => z.id === x.id)!, p, { by: 'me' }) }) }} drop={() => drop((v) => { v.threads = v.threads.filter((z) => z.id !== x.id) })} onClose={() => setOpen(null)} /> : null })()}
    {open?.t === 'shift' && <ShiftSheet key={open.id ?? 'new'} s={shifts.find((k) => k.id === open.id) ?? null} recs={heard} label={(r) => `${when(r.id)} ${r.title}`} hear={hear} has={(ids) => ids.some((i) => at.has(i))} save={(s) => { void mod((v) => { const i = v.shifts.findIndex((z) => z.id === s.id), order = (z: Shift) => recs.findIndex((r) => r.id === z.recordingId); if (i < 0) v.shifts.push(s); else v.shifts[i] = s; v.shifts.sort((a, b) => order(a) - order(b)) }) }} drop={(id) => drop((v) => { v.shifts = v.shifts.filter((z) => z.id !== id) })} onClose={() => setOpen(null)} />}
  </div>
}
function StepSheet({ s, when, canHear, hear, save, drop, onClose }: { s: Step; when: string; canHear: boolean; hear: () => void; save: (p: Partial<Step>) => void; drop: () => void; onClose: () => void }) {
  const [text, setText] = useState(s.text), done = () => { if (text.trim() && text.trim() !== s.text) save({ text: text.trim() }); onClose() }
  return <Sheet title={when} onClose={done}><div className="chips">{(Object.keys(STEPS) as StepKind[]).map((k) => <button key={k} className="chip" aria-pressed={s.kind === k} onClick={() => save({ kind: k })}>{STEPS[k]}</button>)}</div><textarea className="in" rows={4} aria-label="内容" value={text} onChange={(e) => setText(e.target.value)} />
    <div className="row wrap">{canHear && <button className="btn sm" onClick={hear}><Play size={16} />元の発言を聞く</button>}<button className="btn sm dan" onClick={drop}><Trash2 size={16} />消す</button></div></Sheet>
}
function ThreadSheet({ x, save, drop, onClose }: { x: Thread; save: (p: Partial<Thread>) => void; drop: () => void; onClose: () => void }) {
  const [title, setTitle] = useState(x.title), done = () => { if (title.trim() && title.trim() !== x.title) save({ title: title.trim() }); onClose() }
  return <Sheet title="問い" onClose={done}><textarea className="in" rows={3} aria-label="問いの内容" value={title} onChange={(e) => setTitle(e.target.value)} /><div className="chips">{(Object.keys(STATES) as Thread['status'][]).map((k) => <button key={k} className="chip" aria-pressed={x.status === k} onClick={() => save({ status: k })}>{STATES[k]}</button>)}</div><p className="tiny">手で直した問いは、まとめ直しても残ります。</p><button className="btn sm dan" style={{ alignSelf: 'flex-start' }} onClick={drop}><Trash2 size={16} />この問いを消す</button></Sheet>
}
function ShiftSheet({ s, recs, label, hear, has, save, drop, onClose }: { s: Shift | null; recs: Recording[]; label: (r: Recording) => string; hear: (rid: string, ids: string[]) => void; has: (ids: string[]) => boolean; save: (s: Shift) => void; drop: (id: string) => void; onClose: () => void }) {
  const [v, set] = useState({ from: s?.from ?? '', to: s?.to ?? '', why: s?.why ?? '', recordingId: s?.recordingId ?? recs.at(-1)!.id }), changed = v.to.trim() && (!s || (['from', 'to', 'why', 'recordingId'] as const).some((k) => v[k].trim() !== s[k]))
  const keep = () => { if (changed) save({ id: s?.id ?? uid(), uttIds: [], ...s, ...(s && s.recordingId !== v.recordingId ? { uttIds: [], spk: undefined } : {}), from: v.from.trim(), to: v.to.trim(), why: v.why.trim(), recordingId: v.recordingId, by: 'me' }); onClose() }
  const area = (k: 'from' | 'to' | 'why', l: string, ph: string) => <Field label={l}><textarea className="in" rows={2} placeholder={ph} value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })} /></Field>
  return <Sheet title={s ? '考えの変化' : '考えの変化を書き足す'} onClose={s ? keep : onClose}>{area('from', '前の考え', '透明性を高めると効果は下がるはず')}{area('to', '後の考え', '事前に説明しても効果はほとんど変わらない')}{area('why', 'きっかけ', '読んだ論文、誰かの指摘、調査の結果など')}
    <Field label="いつ"><select className="in" value={v.recordingId} onChange={(e) => set({ ...v, recordingId: e.target.value })}>{recs.map((r) => <option key={r.id} value={r.id}>{label(r)}</option>)}</select></Field>
    {s ? <div className="row wrap">{s.prev && has(s.prev.uttIds) && <button className="btn sm" onClick={() => hear(s.prev!.recordingId, s.prev!.uttIds)}><Play size={16} />前の発言</button>}{has(s.uttIds) && <button className="btn sm" onClick={() => hear(s.recordingId, s.uttIds)}><Play size={16} />{s.prev ? '後の発言' : '元の発言を聞く'}</button>}<button className="btn sm dan" onClick={() => drop(s.id)}><Trash2 size={16} />消す</button></div> : <button className="btn pri" disabled={!changed} onClick={keep}>加える</button>}</Sheet>
}
