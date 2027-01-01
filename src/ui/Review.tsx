import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Columns3, FileText, ListChecks, MoreHorizontal, Pencil, Plus, Quote, Share2, Sparkles, Table2, TextSearch, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { llmReady } from '../ai/llm'
import { cellKey, citations, compare, fillCells, FINDINGS, newReview, setCell, sourceOf, termTable, toCsv, writeReview } from '../ai/review'
import { db, uid, type Cell, type Col, type Finding, type FindingKind, type Ref, type Review } from '../db/schema'
import { useSettings } from '../db/settings'
import { trashReview } from '../db/trash'
import { shortCite } from '../lib/bib'
import { shareOrSave } from '../lib/files'
import { fmtDate } from '../lib/text'
import { WIDE } from '../lib/device'
import { Heat } from './Flow'
import { useWide } from './Side'
import { Act, back, Busy, errText, Field, go, promptDlg, Sheet, Switch, toast, undoToast, useTask } from './kit'

export const ReviewItem = ({ r }: { r: Review }) => { const n = Object.keys(r.cells).filter((k) => r.refIds.some((i) => k.startsWith(i + ':'))).length, all = r.refIds.length * r.cols.length; return <a className="item" href={`#/review/${r.id}`}><Table2 size={20} color="var(--sub)" /><span className="grow"><span className="n">{r.title}</span><br /><span className="tiny num">文献{r.refIds.length}件　{n}/{all}欄　{fmtDate(r.updatedAt)}</span></span></a> }
/** 比べる文献を選ぶ */
function PickRefs({ refs, now, title, action, onPick, onClose }: { refs: Ref[]; now: string[]; title: string; action: string; onPick: (ids: string[]) => void; onClose: () => void }) {
  const [on, set] = useState(now), [q, setQ] = useState(''), k = q.toLowerCase(), list = refs.filter((r) => !k || [r.title, r.authors.join(' '), r.year, r.tags.join(' ')].join(' ').toLowerCase().includes(k))
  return <Sheet title={title} onClose={onClose}>{refs.length > 8 && <input className="in" type="search" aria-label="文献を絞り込む" placeholder="題名・著者・タグ" value={q} onChange={(e) => setQ(e.target.value)} />}
    <div>{list.map((r) => <label className="act" key={r.id}><input type="checkbox" checked={on.includes(r.id)} onChange={(e) => set(e.target.checked ? [...on, r.id] : on.filter((x) => x !== r.id))} style={{ width: 22, height: 22, flex: 'none' }} /><span className="grow"><span className="n">{r.title || '（題名なし）'}</span><br /><span className="tiny">{shortCite(r)}</span></span></label>)}{!refs.length && <p className="sub">先に文献を登録してください。</p>}</div>
    <button className="btn pri" disabled={on.length < 2} onClick={() => onPick(on)}>{on.length < 2 ? '2件以上選んでください' : `${on.length}件で${action}`}</button></Sheet>
}
export function NewReview({ pageId, refs, name, onClose }: { pageId: string | null; refs: Ref[]; name: string; onClose: () => void }) {
  return <PickRefs title="比べる文献を選ぶ" action="比較表を作る" refs={refs} now={pageId && refs.length <= 12 ? refs.filter((r) => r.type !== 'file').map((r) => r.id) : []} onClose={onClose} onPick={(refIds) => { const r = newReview({ pageId, title: `${name}の文献比較`, refIds }); void db.reviews.add(r).then(() => { onClose(); go(`review/${r.id}`) }) }} />
}

type View = 'col' | 'ref' | 'table' | 'find'
export function ReviewView({ id }: { id: string }) {
  const st = useSettings(), ai = llmReady(st), t = useTask(), wide = useWide(WIDE), [picked, setView] = useState<View | null>(null), view = picked ?? (wide ? 'table' : 'col'), [col, setCol] = useState<string | null>(null), [rid, setRid] = useState<string | null>(null), [cell, setCellAt] = useState<{ ref: string; col: string } | null>(null), [menu, setMenu] = useState(false), [pick, setPick] = useState(false), [cols, setCols] = useState(false)
  const d = useLiveQuery(async () => { const rv = await db.reviews.get(id); if (!rv) return null; const refs = (await db.refs.bulkGet(rv.refIds)).filter((r): r is Ref => !!r), bare = new Set<string>(); for (const r of refs) if (!r.abstract && !(await db.files.bulkGet(r.fileIds)).some((f) => f && f.text.trim().length > 40)) bare.add(r.id); return { rv, refs, bare } }, [id]), all = useLiveQuery(() => db.refs.orderBy('updatedAt').reverse().toArray(), [], [] as Ref[])
  if (d === undefined) return <div className="app" />
  if (!d) return <div className="app"><p className="empty">この比較表は削除されています。<a className="btn" href="#/refs">文献一覧へ</a></p></div>
  const { rv, refs, bare } = d, get = (r: string, c: string): Cell | undefined => rv.cells[cellKey(r, c)], cells = refs.flatMap((r) => rv.cols.map((c) => get(r.id, c.id))), blank = refs.filter((r) => !bare.has(r.id)).reduce((n, r) => n + rv.cols.filter((c) => !get(r.id, c.id)).length, 0), check = cells.filter((c) => c && c.by !== 'me' && !c.ok).length, usable = ai ? blank : refs.filter((r) => !bare.has(r.id)).reduce((n, r) => n + rv.cols.filter((c) => c.id !== 'use' && !get(r.id, c.id)).length, 0)
  const curCol = rv.cols.find((c) => c.id === col) ?? rv.cols[0], curRef = refs.find((r) => r.id === rid) ?? refs[0], up = (p: Partial<Review>) => db.reviews.update(id, { ...p, updatedAt: Date.now() })
  const fill = () => t.run('文献を読んでいます', async (signal, say) => { const r = await fillCells(id, { signal, say }); toast([r.filled ? `${r.filled}か所を埋めました` : '新しく埋められる欄はありませんでした', r.lost ? `引用を確かめられない欄が${r.lost}か所あります` : ''].filter(Boolean).join('。'), undefined, 6000) })
  const write = () => t.run('レビューの文章を書いています', async (signal) => { go(`d/${await writeReview(id, { signal })}`) })
  const box = (r: Ref, c: Col, head: string, sub?: string) => { const x = get(r.id, c.id); return <button className="cell" key={r.id + c.id} onClick={() => setCellAt({ ref: r.id, col: c.id })}><span className="tiny"><b>{head}</b>{sub && `　${sub}`}</span>{x?.text ? <span>{x.text}</span> : x?.none ? <span className="sub">本文に記載が見当たりません</span> : <span className="sub">{bare.has(r.id) ? '本文がありません' : '（空欄）'}</span>}{x && <Mark c={x} />}</button> }
  return <div className={`app${view === 'table' ? ' full' : ''}`}><header className="top"><button className="ib" aria-label="戻る" onClick={() => back(rv.pageId ? `p/${rv.pageId}?tab=refs` : 'refs')}><ChevronLeft size={24} /></button><h1 className="t" style={{ fontSize: 17 }}>{rv.title}</h1><button className="ib" aria-label="比較表の操作" onClick={() => setMenu(true)}><MoreHorizontal size={22} /></button></header>
    <main className="pad col" style={{ gap: 14 }}>
      <div className="chips">{([['col', '観点ごと'], ['ref', '文献ごと'], ['table', '表'], ['find', '分析']] as const).map(([k, l]) => <button key={k} className="chip" aria-pressed={view === k} onClick={() => setView(k)}>{l}{k === 'find' && !!rv.findings.length && <small className="num">{rv.findings.length}</small>}</button>)}</div>
      <Busy t={t} />
      {!t.busy && view !== 'find' && !!usable && <button className="btn pri" onClick={fill}>{ai ? <Sparkles size={17} /> : <TextSearch size={17} />}{ai ? `空欄をAIで埋める（${blank}）` : '手がかり語で本文から抜き出す'}</button>}
      {view !== 'find' && (!!check || !!bare.size || !ai) && <p className="tiny">{!!check && `まだ確かめていない欄が${check}か所あります。欄を押すと、もとの文と照らせます。`}{!!bare.size && `${refs.filter((r) => bare.has(r.id)).map(shortCite).join('、')}は本文がないため、PDFを添付するか手で書いてください。`}{!ai && 'AIのキーを登録すると、要約と「自分たちとの関わり」も自動で書けます。'}</p>}
      {view === 'col' && <><div className="hs">{rv.cols.map((c) => <button key={c.id} className="chip" aria-pressed={curCol?.id === c.id} onClick={() => setCol(c.id)}>{c.name}</button>)}</div>{curCol && [...refs].sort((a, b) => a.year.localeCompare(b.year)).map((r) => box(r, curCol, shortCite(r), r.title))}</>}
      {view === 'ref' && <><div className="hs">{refs.map((r) => <button key={r.id} className="chip" aria-pressed={curRef?.id === r.id} onClick={() => setRid(r.id)}>{shortCite(r)}</button>)}</div>{curRef && <><a className="n" href={`#/ref/${curRef.id}`}>{curRef.title}</a>{rv.cols.map((c) => box(curRef, c, c.name))}</>}</>}
      {view === 'table' && <div className="wide"><table className="cmp"><thead><tr><th scope="col">文献</th>{rv.cols.map((c) => <th scope="col" key={c.id}>{c.name}</th>)}</tr></thead><tbody>{[...refs].sort((a, b) => a.year.localeCompare(b.year)).map((r) => <tr key={r.id}><th scope="row"><a href={`#/ref/${r.id}`}>{shortCite(r)}</a></th>{rv.cols.map((c) => <td key={c.id}><button aria-label={`${shortCite(r)}、${c.name}`} onClick={() => setCellAt({ ref: r.id, col: c.id })}><span>{get(r.id, c.id)?.text || '—'}</span>{wide && get(r.id, c.id) && <Mark c={get(r.id, c.id)!} />}</button></td>)}</tr>)}</tbody></table></div>}
      {view === 'find' && <Findings rv={rv} refs={refs} ai={ai} t={t} />}
      {!t.busy && cells.some(Boolean) && <button className="btn" onClick={write}><FileText size={17} />{ai ? 'レビューの文章を書く' : '比較を資料にまとめる'}</button>}
    </main>
    {cell && (() => { const r = refs.find((x) => x.id === cell.ref), c = rv.cols.find((x) => x.id === cell.col); return r && c ? <CellSheet key={cell.ref + cell.col} r={r} c={c} x={get(r.id, c.id)} save={(x) => { void setCell(id, cellKey(r.id, c.id), x) }} onClose={() => setCellAt(null)} /> : null })()}
    {menu && <Sheet title={rv.title} onClose={() => setMenu(false)}><div>
      <Act icon={<Pencil size={20} />} onClick={async () => { setMenu(false); const x = await promptDlg('題名を変える', '題名', rv.title); if (x) await up({ title: x }) }}>題名を変える</Act>
      <Act icon={<ListChecks size={20} />} onClick={() => { setMenu(false); setPick(true) }}>文献を足す・外す</Act>
      <Act icon={<Columns3 size={20} />} onClick={() => { setMenu(false); setCols(true) }}>観点を変える</Act>
      <Act icon={<Share2 size={20} />} disabled={!cells.some(Boolean)} onClick={() => { setMenu(false); void shareOrSave(new Blob([toCsv(rv, refs)], { type: 'text/csv' }), `${rv.title}.csv`).catch((e) => toast(errText(e))) }}>表計算ソフト用に書き出す（CSV）</Act>
      <Act icon={<Trash2 size={20} />} danger onClick={async () => { undoToast('比較表', await trashReview(id)); go(rv.pageId ? `p/${rv.pageId}?tab=refs` : 'refs', true) }}>削除</Act></div></Sheet>}
    {pick && <PickRefs title="比べる文献" action="比べる" refs={all} now={refs.map((r) => r.id)} onClose={() => setPick(false)} onPick={(refIds) => { void up({ refIds }); setPick(false) }} />}
    {cols && <ColsSheet cols={rv.cols} save={(c) => { void up({ cols: c }) }} onClose={() => setCols(false)} />}
  </div>
}
const Mark = ({ c }: { c: Cell }) => <span className="tiny">{c.none ? 'AI・未確認' : c.by === 'me' ? '自分で記入' : c.ok ? '確認済み' : c.lost ? <span style={{ color: 'var(--warn)' }}>AI・もとの文を確かめられません</span> : c.by === 'ai' ? 'AI・未確認' : '本文から抜き出し・未確認'}{c.page ? `　p.${c.page}` : ''}</span>
function CellSheet({ r, c, x, save, onClose }: { r: Ref; c: Col; x?: Cell; save: (x: Cell | null) => void; onClose: () => void }) {
  const [text, setText] = useState(x?.text ?? ''), [ok, setOk] = useState(!!x?.ok), done = () => { const v = text.trim(); if (v !== (x?.text ?? '')) save(v ? { ...x, text: v, by: 'me', ok: true, lost: undefined, none: undefined } : null); else if (x && ok !== !!x.ok) save({ ...x, ok }); onClose() }
  return <Sheet title={c.name} onClose={done}><p className="sub">{shortCite(r)}　{r.title}</p><textarea className="in" rows={5} aria-label={c.name} placeholder={c.hint} value={text} onChange={(e) => setText(e.target.value)} />
    {x?.quote && <div className="note col"><span className="tiny row" style={{ gap: 5 }}><Quote size={13} />もとの文{x.page ? `（p.${x.page}）` : x.fileId ? '' : '（要旨）'}</span><span style={{ lineHeight: 1.75, overflowWrap: 'anywhere' }}>{x.quote}</span>{x.fileId && <a href={`#/file/${x.fileId}${x.page ? `?p=${x.page}` : ''}`}>{x.page ? `${x.page}ページを開く` : '本文を開く'}</a>}</div>}
    {x?.lost && <p className="note warn">AIが根拠に挙げた文が、本文の中に見つかりませんでした。内容が正しいか、原文で確かめてください。</p>}
    {x && x.by !== 'me' && <div className="row"><span className="grow">もとの文と照らして確かめた</span><Switch label="もとの文と照らして確かめた" on={ok} set={setOk} /></div>}
    <button className="btn pri" onClick={done}>閉じる</button></Sheet>
}
function ColsSheet({ cols, save, onClose }: { cols: Col[]; save: (c: Col[]) => void; onClose: () => void }) {
  const [v, set] = useState(cols), at = (i: number, p: Partial<Col>) => set(v.map((c, k) => (k === i ? { ...c, ...p } : c)))
  return <Sheet title="比べる観点" onClose={() => { const ok = v.filter((c) => c.name.trim()); if (ok.length) save(ok.map((c) => ({ ...c, name: c.name.trim(), hint: c.hint.trim() }))); onClose() }}>{v.map((c, i) => <div className="row" key={c.id} style={{ alignItems: 'flex-start' }}><div className="grow col" style={{ gap: 6 }}><input className="in" aria-label={`観点${i + 1}`} placeholder="観点の名前" value={c.name} onChange={(e) => at(i, { name: e.target.value })} /><input className="in" style={{ fontSize: 14 }} aria-label={`観点${i + 1}の説明`} placeholder="何を書き出すか（AIへの説明にもなります）" value={c.hint} onChange={(e) => at(i, { hint: e.target.value })} /></div><button className="ib" aria-label={`${c.name || '観点'}を外す`} disabled={v.length < 2} onClick={() => set(v.filter((_, k) => k !== i))}><Trash2 size={18} /></button></div>)}<button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => set([...v, { id: uid(), name: '', hint: '' }])}><Plus size={16} />観点を足す</button></Sheet>
}

function Findings({ rv, refs, ai, t }: { rv: Review; refs: Ref[]; ai: boolean; t: ReturnType<typeof useTask> }) {
  const [edit, setEdit] = useState<Finding | 'new' | null>(null), [own, setOwn] = useState<{ cites: { from: string; to: string }[]; terms: { term: string; counts: number[] }[] } | null>(null), by = [...refs].sort((a, b) => a.year.localeCompare(b.year)), name = (i: string) => { const r = refs.find((x) => x.id === i); return r ? shortCite(r) : '' }, key = by.map((r) => r.id + r.updatedAt).join()
  useEffect(() => { let on = true; void (async () => { const src = []; for (const r of by) src.push(await sourceOf(r)); const known = await db.concepts.toArray(); if (on) setOwn({ cites: citations(src), terms: termTable(src, known) }) })(); return () => { on = false } }, [key])
  const mod = (f: (x: Finding[]) => Finding[]) => db.reviews.where('id').equals(rv.id).modify((r) => { r.findings = f(r.findings); r.updatedAt = Date.now() })
  const run = () => t.run('文献どうしを比べています', async (signal) => { const n = await compare(rv.id, { signal }); toast(`${n}項目を書き出しました`) })
  return <div className="col" style={{ gap: 22 }}>
    {ai ? !t.busy && <button className="btn pri" onClick={run}><Sparkles size={17} />{rv.findings.some((f) => f.by === 'ai') ? 'AIで比べ直す' : 'AIで共通点・食い違い・空白を探す'}</button> : <p className="note">AIのキーを登録すると、共通点・食い違い・まだ調べられていないことを自動で書き出せます。下の「用語」と「引用関係」はキーなしで使えます。</p>}
    {(Object.keys(FINDINGS) as FindingKind[]).map((k) => { const l = rv.findings.filter((f) => f.kind === k); return l.length ? <section key={k}><h2>{FINDINGS[k].name}</h2>{l.map((f) => <button className="cell" key={f.id} onClick={() => setEdit(f)}><span>{f.text}</span><span className="tiny">{f.refIds.map(name).filter(Boolean).join('、')}</span></button>)}</section> : null })}
    <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setEdit('new')}><Plus size={16} />気づいたことを書き足す</button>
    {!!own?.terms.length && <section><h2>どの文献にどの用語が出てくるか</h2><Heat corner="用語" head={by.map((r) => ({ key: r.id, top: shortCite(r) }))} rows={own.terms.map((x) => ({ name: x.term, counts: x.counts }))} /></section>}
    <section><h2>この中での引用関係</h2>{!own ? <p className="sub">調べています</p> : own.cites.length ? own.cites.map((c) => <p key={c.from + c.to} style={{ margin: '6px 0' }}><b>{name(c.from)}</b> が <b>{name(c.to)}</b> を引用</p>) : <p className="sub">互いに引用している文献は見つかりませんでした（本文のあるものだけを調べています）。</p>}</section>
    {edit && <FindingSheet f={edit === 'new' ? null : edit} refs={by} save={(f) => { void mod((x) => (x.some((y) => y.id === f.id) ? x.map((y) => (y.id === f.id ? f : y)) : [...x, f])) }} drop={(f) => { const old = rv.findings; setEdit(null); void mod((x) => x.filter((y) => y.id !== f.id)).then(() => toast('消しました', { label: '元に戻す', run: () => { void mod(() => old) } }, 9000)) }} onClose={() => setEdit(null)} />}
  </div>
}
function FindingSheet({ f, refs, save, drop, onClose }: { f: Finding | null; refs: Ref[]; save: (f: Finding) => void; drop: (f: Finding) => void; onClose: () => void }) {
  const [v, set] = useState<Finding>(f ?? { id: uid(), kind: 'gap', text: '', refIds: [], by: 'me' }), done = () => { if (v.text.trim() && (!f || v.text.trim() !== f.text || v.kind !== f.kind || v.refIds.join() !== f.refIds.join())) save({ ...v, text: v.text.trim(), by: 'me' }); onClose() }
  return <Sheet title={f ? '比べて分かったこと' : '気づいたことを書き足す'} onClose={f ? done : onClose}><div className="chips">{(Object.keys(FINDINGS) as FindingKind[]).map((k) => <button key={k} className="chip" aria-pressed={v.kind === k} onClick={() => set({ ...v, kind: k })}>{FINDINGS[k].name}</button>)}</div><p className="tiny">{FINDINGS[v.kind].desc}</p><Field label="内容"><textarea className="in" rows={4} value={v.text} onChange={(e) => set({ ...v, text: e.target.value })} /></Field>
    <div className="f"><span>もとになる文献</span><div className="chips">{refs.map((r) => <button key={r.id} className="chip" aria-pressed={v.refIds.includes(r.id)} onClick={() => set({ ...v, refIds: v.refIds.includes(r.id) ? v.refIds.filter((x) => x !== r.id) : [...v.refIds, r.id] })}>{shortCite(r)}</button>)}</div></div>
    {f ? <button className="btn sm dan" style={{ alignSelf: 'flex-start' }} onClick={() => drop(f)}><Trash2 size={16} />消す</button> : <button className="btn pri" disabled={!v.text.trim()} onClick={done}>加える</button>}</Sheet>
}
