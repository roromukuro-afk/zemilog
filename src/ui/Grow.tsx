import { useLiveQuery } from 'dexie-react-hooks'
import { BookOpen, Check, FileText, History, Lightbulb, MessageCircle, Plus, Search as SearchI, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { createDoc } from '../ai/docs'
import { deepen, keepPaper, reach, VIEWS, type Reach } from '../ai/expand'
import { llmReady } from '../ai/llm'
import { NODE_TYPES } from '../ai/analyze'
import { db, type NodeType, type Recording, type Utterance } from '../db/schema'
import { useSettings } from '../db/settings'
import { searchPapers, shortCite, type Meta } from '../lib/bib'
import { fmtDate, fmtTime } from '../lib/text'
import { emptyRef } from '../db/ops'
import { Busy, errText, go, toast, useTask } from './kit'
import { addNode } from './Nodes'

const Lit = ({ text, words }: { text: string; words: string[] }) => { const w = words.filter(Boolean); if (!w.length) return <>{text}</>; const re = new RegExp(`(${w.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|')})`); return <>{text.split(re).map((x, i) => (w.includes(x) ? <b key={i}>{x}</b> : x))}</> }
const KIND: Record<keyof typeof VIEWS, NodeType> = { counter: 'counter', premise: 'open', gap: 'open', example: 'evidence', question: 'question' }

/** 検索語を1つ受け取り、その場で論文を探して文献に加える */
function Papers({ q, pageId }: { q: string; pageId: string | null }) {
  const [v, setV] = useState(q), t = useTask(), [got, setGot] = useState<Meta[] | null>(null), [kept, setKept] = useState<Record<number, string>>({})
  const find = (x: string) => t.run('論文を探しています', async () => { setKept({}); setGot((await searchPapers(x)).slice(0, 6)) })
  useEffect(() => { void find(q) }, [])
  return <div className="col" style={{ paddingTop: 8 }}><form className="row" onSubmit={(e) => { e.preventDefault(); void find(v) }}><input className="in grow" aria-label="検索語" value={v} onChange={(e) => setV(e.target.value)} /><button className="btn sm" disabled={!v.trim() || !!t.busy}>探す</button></form><Busy t={t} />
    {got?.map((m, i) => <div className="row" key={i} style={{ alignItems: 'flex-start', borderBottom: '1px solid var(--line)', padding: '9px 0' }}><span className="grow"><span className="n">{m.title}</span><br /><span className="tiny">{shortCite(emptyRef(m))}{m.container ? `　${m.container}` : ''}</span></span>{kept[i] ? <a className="btn sm" style={{ textDecoration: 'none', color: 'var(--ink)' }} href={`#/ref/${kept[i]}`}><Check size={15} />追加済み</a> : <button className="btn sm" aria-label={`${m.title}を文献に加える`} onClick={() => { void keepPaper(m, pageId).then((r) => { setKept((k) => ({ ...k, [i]: r.id })); toast(r.had ? 'すでに文献にあります。このテーマにつなぎました' : '文献に加えました') }, (e) => toast(errText(e))) }}><Plus size={15} />加える</button>}</div>)}
    {got && !got.length && <p className="sub">見つかりませんでした。検索語を短くするか、英語でも試してください。</p>}</div>
}
export function GrowTab({ rec, utts, onTalk }: { rec: Recording; utts: Utterance[]; onTalk: () => void }) {
  const st = useSettings(), t = useTask(), [r, setR] = useState<Reach | null>(null), [open, setOpen] = useState<string | null>(null), g = rec.grow
  // 中身が変わったときだけ探し直す
  const stamp = useLiveQuery(async () => `${await db.recordings.count()}/${await db.refs.count()}/${(await db.nodes.where('recordingId').equals(rec.id).toArray()).map((n) => `${n.type}${n.done ? 1 : 0}`).join('')}`, [rec.id]), size = useMemo(() => utts.reduce((n, u) => n + u.text.length, 0), [utts])
  useEffect(() => { if (stamp === undefined || !size) return; let on = true; const h = setTimeout(() => { void reach(rec).then((x) => { if (on) setR(x) }, (e) => toast(errText(e))) }, 150); return () => { on = false; clearTimeout(h) } }, [stamp, size, rec.id])
  const at = (id?: string) => utts.find((u) => u.id === id), jump = (id?: string) => { const u = at(id); return u ? <a className="tiny num" href={`#/r/${rec.id}?u=${u.id}`}>{fmtTime(u.start)} の発言</a> : null }
  const think = () => t.run('要点と、別の見方を考えています', async (signal) => { await deepen(rec, { signal }); toast('広げました') })
  const keep = async (v: NonNullable<typeof g>['views'][number]) => { await addNode(rec, { type: KIND[v.kind], text: v.text, uttIds: v.uttIds, origin: 'ai' }); await db.recordings.where('id').equals(rec.id).modify((x) => { for (const y of x.grow?.views ?? []) if (y.id === v.id) y.kept = true }); toast('論点に加えました') }
  const agenda = () => t.run('次回の進行案を作っています', async (signal) => { go(`d/${await createDoc('agenda', { recordingId: rec.id }, { signal })}`) })
  if (!utts.length) return <p className="empty">文字起こしが終わると、前の回や文献とのつながり、調べるとよいこと、別の見方がここに出ます。</p>
  return <div className="col grow-tab" style={{ gap: 26 }}><Busy t={t} />
    <section><h2><Lightbulb size={19} />考えを広げる</h2>
      {g && <><ol className="steps" style={{ lineHeight: 1.75 }}>{g.points.map((p, i) => <li key={i}>{p.text}　{jump(p.uttIds[0])}</li>)}</ol><p className="tiny" style={{ margin: '14px 0 2px' }}>ここから下は、会話には出ていないAIの提案です。</p>{g.views.map((v) => <div className="row" key={v.id} style={{ alignItems: 'flex-start', borderBottom: '1px solid var(--line)', padding: '11px 0' }}><span className="grow"><span className="tag">{VIEWS[v.kind]}</span><br />{v.text}<br /><span className="tiny">{v.why}　{jump(v.uttIds[0])}</span></span>{v.kept ? <span className="tiny row" style={{ gap: 4 }}><Check size={15} />追加済み</span> : <button className="btn sm" onClick={() => { void keep(v) }}><Plus size={15} />論点へ</button>}</div>)}</>}
      {llmReady(st) ? <button className={`btn${g ? ' sm' : ' pri'}`} style={{ marginTop: 10 }} disabled={!!t.busy} onClick={think}><Sparkles size={17} />{g ? '考え直す' : '要点と別の見方を出す'}</button>
        : <div className="col"><p className="sub">要点、隠れた前提、反論、次の問いを、AIと一緒に考えられます。キーなしで、お使いのClaudeアプリに渡せます。</p><div className="row wrap"><button className="btn pri" onClick={onTalk}><MessageCircle size={17} />Claudeに渡して広げる</button><a className="btn" style={{ color: 'var(--ink)', textDecoration: 'none' }} href="#/settings">AIを選ぶ</a></div></div>}</section>
    {!r ? <p className="sub">つながりを探しています…</p> : <>
      <section><h2><History size={19} />前の回とのつながり</h2>{r.past.map((p) => <a className="item" key={p.utt.id} href={`#/r/${p.rec.id}?u=${p.utt.id}`}><span className="grow"><span style={{ lineHeight: 1.65 }}><Lit text={p.utt.text} words={p.shared} /></span><br /><span className="tiny num">{p.rec.title}　{fmtDate(p.rec.createdAt)}　{fmtTime(p.utt.start)}</span></span></a>)}{!r.past.length && <p className="sub">関連する発言は、まだ見つかりません。回を重ねるとつながりが出てきます。</p>}</section>
      <section><h2><BookOpen size={19} />手元の文献から</h2>{r.papers.map((p, i) => <a className="item" key={i} href={p.fileId ? `#/file/${p.fileId}${p.page ? `?p=${p.page}` : ''}` : `#/ref/${p.ref.id}`}><span className="grow"><span style={{ lineHeight: 1.65 }}><Lit text={p.text} words={p.shared} /></span><br /><span className="tiny">{shortCite(p.ref)}　{p.ref.title}{p.page ? `　p.${p.page}` : ''}</span></span></a>)}{!r.papers.length && <p className="sub">関連する箇所は見つかりません。PDFを入れておくと、本文まで探します。</p>}</section>
      <section><h2><SearchI size={19} />調べてみる</h2>{[...r.asks, ...(g?.searches ?? []).map((s, i) => ({ id: `g${i}`, text: s.q, why: s.why, q: s.q, uttId: undefined as string | undefined }))].map((a) => <div key={a.id} style={{ borderBottom: '1px solid var(--line)', padding: '11px 0' }}><div className="row" style={{ alignItems: 'flex-start' }}><span className="grow">{a.text}<br /><span className="tiny">{a.why}　{jump(a.uttId)}</span></span><button className="btn sm" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? '閉じる' : '論文を探す'}</button></div>{open === a.id && <Papers q={a.q} pageId={rec.pageId} />}</div>)}{!r.asks.length && !g?.searches.length && <p className="sub">調べることは見つかりませんでした。</p>}</section>
      <section><h2><FileText size={19} />次の回へ</h2>{r.open.map((n) => <div className="row" key={n.id} style={{ minHeight: 46, borderBottom: '1px solid var(--line)' }}><span className="tag">{NODE_TYPES[n.type]}</span><span className="grow">{n.text}</span></div>)}{!r.open.length && <p className="sub">「論点」に整理すると、宿題・未解決の点・答えの出ていない問いがここに並びます。</p>}<button className="btn" style={{ marginTop: 12 }} disabled={!!t.busy} onClick={agenda}><FileText size={17} />次回の進行案を作る</button></section>
    </>}
  </div>
}
