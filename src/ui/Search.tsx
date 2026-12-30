import { useLiveQuery } from 'dexie-react-hooks'
import { useDeferredValue, useState } from 'react'
import { db } from '../db/schema'
import { ancestors, speakerName } from '../db/ops'
import { fmtTime } from '../lib/text'
import { HighlightText } from './Files'

const cut = (s: string, q: string) => { const i = s.toLowerCase().indexOf(q); const a = Math.max(0, i - 24); return { pre: (a ? '…' : '') + s.slice(a, i), hit: s.slice(i, i + q.length), post: s.slice(i + q.length, i + q.length + 60) } }
const Hit = ({ s, q }: { s: string; q: string }) => { const c = cut(s, q); return <span style={{ overflowWrap: 'anywhere' }}>{c.pre}<b style={{ background: 'var(--mark)' }}>{c.hit}</b>{c.post}</span> }
let last = ''
export function Search() {
  const [q, setQ] = useState(last), k = useDeferredValue(q.trim().toLowerCase())
  last = q
  const r = useLiveQuery(async () => {
    if (k.length < 1) return null
    const has = (s?: string) => !!s && s.toLowerCase().includes(k)
    const [pages, recs] = await Promise.all([db.pages.toArray(), db.recordings.toArray()])
    const [utts, marks, refs, files, docs, nodes] = await Promise.all([db.utterances.filter((u) => has(u.text)).limit(300).toArray(), db.marks.filter((m) => has(m.text)).toArray(), db.refs.filter((x) => has([x.title, x.authors.join(' '), x.note, x.abstract, x.container, x.tags.join(' ')].join('\n'))).toArray(), db.files.filter((f) => has(f.text)).toArray(), db.docs.filter((d) => has(d.title + '\n' + d.body)).toArray(), db.nodes.filter((n) => has(n.text)).toArray()])
    const reviews = await db.reviews.filter((x) => has([x.title, ...Object.values(x.cells).map((c) => c.text), ...x.findings.map((f) => f.text)].join('\n'))).toArray(), flows = await db.evolutions.filter((x) => has([x.overview, ...x.threads.flatMap((t) => [t.title, ...t.steps.map((s) => s.text)]), ...x.shifts.flatMap((s) => [s.from, s.to, s.why])].join('\n'))).toArray(), flowPages = (await db.pages.bulkGet(flows.map((x) => x.id))).filter((p) => !!p)
    const lines = await db.highlights.filter((h) => has(h.text + '\n' + h.note)).toArray()
    const owner = await db.refs.filter((x) => x.fileIds.some((f) => files.some((y) => y.id === f))).toArray()
    return { pages: pages.filter((p) => has(p.title + '\n' + p.body)), allPages: pages, recs, titled: recs.filter((x) => has(x.title)), utts, marks, refs, files: files.map((f) => ({ f, ref: owner.find((x) => x.fileIds.includes(f.id)) })), docs, nodes, lines, reviews, flowPages }
  }, [k])
  const n = r ? r.pages.length + r.titled.length + r.utts.length + r.marks.length + r.refs.length + r.files.length + r.docs.length + r.nodes.length + r.lines.length + r.reviews.length + r.flowPages.length : 0
  const rec = (id: string) => r!.recs.find((x) => x.id === id)
  return <div className="app"><header className="top"><h1 className="t" style={{ fontSize: 22 }}>検索</h1></header><main className="pad col" style={{ gap: 24 }}>
    <input className="in" type="search" aria-label="検索語" placeholder="発言・メモ・文献・PDFの本文から探す" autoFocus={!last} value={q} onChange={(e) => setQ(e.target.value)} />
    {!k && <p className="sub">すべてのテーマの発言、メモ、論点、文献、添付ファイルの本文、資料をまとめて探します。</p>}
    {r && !n && <p className="empty">「{q}」は見つかりませんでした。</p>}
    {!!r?.pages.length && <section><h2>テーマ</h2>{r.pages.map((p) => <a className="item" key={p.id} href={`#/p/${p.id}`}><span className="grow"><span className="n">{p.title}</span><br /><span className="tiny">{ancestors(r.allPages, p.parentId).map((x) => x.title).join(' / ')}</span></span></a>)}</section>}
    {!!(r?.utts.length || r?.titled.length) && <section><h2>録音 <span className="tiny num">{r!.utts.length}発言</span></h2>{r!.titled.map((x) => <a className="item n" key={x.id} href={`#/r/${x.id}`}>{x.title}</a>)}{r!.utts.map((u) => { const x = rec(u.recordingId); return x && <a className="item" key={u.id} href={`#/r/${x.id}?u=${u.id}&q=${encodeURIComponent(q.trim())}`}><span className="grow"><Hit s={u.text} q={k} /><br /><span className="tiny num">{x.title}　{fmtTime(u.start)}　{speakerName(x, u.spk)}</span></span></a> })}</section>}
    {!!(r?.marks.length || r?.nodes.length) && <section><h2>メモ・論点</h2>{r!.marks.map((m) => <a className="item" key={m.id} href={`#/r/${m.recordingId}?tab=marks`}><span className="grow"><Hit s={m.text} q={k} /><br /><span className="tiny num">{rec(m.recordingId)?.title}　{fmtTime(m.t)}</span></span></a>)}{r!.nodes.map((m) => <a className="item" key={m.id} href={`#/r/${m.recordingId}?tab=nodes`}><span className="grow"><Hit s={m.text} q={k} /><br /><span className="tiny">{rec(m.recordingId)?.title}</span></span></a>)}</section>}
    {!!(r?.refs.length || r?.files.length) && <section><h2>文献・資料ファイル</h2>{r!.refs.map((x) => <a className="item" key={x.id} href={`#/ref/${x.id}`}><span className="n">{x.title}</span></a>)}{r!.files.map(({ f, ref }) => <a className="item" key={f.id} href={`#/file/${f.id}`}><span className="grow"><Hit s={f.text.replace(/\s+/g, ' ')} q={k} /><br /><span className="tiny">{ref?.title ?? f.name}</span></span></a>)}</section>}
    {!!(r?.reviews.length || r?.flowPages.length) && <section><h2>文献の比較・議論の変遷</h2>{r!.reviews.map((x) => <a className="item n" key={x.id} href={`#/review/${x.id}`}>{x.title}</a>)}{r!.flowPages.map((p) => <a className="item n" key={p.id} href={`#/p/${p.id}?tab=flow`}>{p.title}の変遷</a>)}</section>}
    {!!r?.lines.length && <section><h2>PDFに引いた線</h2>{r.lines.map((h) => <a className="item" key={h.id} href={`#/file/${h.fileId}?p=${h.page}&h=${h.id}`}><HighlightText h={h} /></a>)}</section>}
    {!!r?.docs.length && <section><h2>作った資料</h2>{r.docs.map((x) => <a className="item n" key={x.id} href={`#/d/${x.id}`}>{x.title}</a>)}</section>}
  </main></div>
}
