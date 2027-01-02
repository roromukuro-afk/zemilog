import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowDown, ArrowUp, ChevronLeft, FileText, FolderInput, Layers, MessageCircle, MoreHorizontal, Pencil, Plus, Table2, Trash2, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { db, type Page } from '../db/schema'
import { ancestors, childrenOf, movePage, reorderPage, subtree, touchPage } from '../db/ops'
import { trashPage } from '../db/trash'
import { fmtDate } from '../lib/text'
import { ClaudeSheet } from './Claude'
import { Flow } from './Flow'
import { createPage, RecItem, Tree } from './Home'
import { Act, confirmDlg, errText, go, mc, promptDlg, Sheet, Tabs, toast, undoToast, useDraft } from './kit'
import { AddRef, RefItem } from './Library'
import { MarksList } from './Marks'
import { Md } from './Md'
import { MakeDoc } from './DocView'
import { NodeTree } from './Nodes'
import { openBring } from './Bring'
import { NewReview, ReviewItem } from './Review'
import { MoveTheme } from './Spaces'

type Tab = 'top' | 'recs' | 'marks' | 'refs' | 'nodes' | 'flow' | 'docs'
export function PageView({ id, query }: { id: string; query: URLSearchParams }) {
  const [tab, setTab] = useState<Tab>((query.get('tab') as Tab) || 'top')
  const [deep, setDeep] = useState(true)
  const [menu, setMenu] = useState(false), [move, setMove] = useState(false), [adding, setAdding] = useState(false), [making, setMaking] = useState(false), [cmp, setCmp] = useState(false), [talk, setTalk] = useState(false), [away, setAway] = useState(false)
  useEffect(() => { setTab((query.get('tab') as Tab) || 'top') }, [id])
  const d = useLiveQuery(async () => {
    const pages = await db.pages.toArray()
    const page = pages.find((p) => p.id === id)
    if (!page) return null
    const ids = deep ? subtree(pages, id) : [id]
    const [recs, refs, docs] = await Promise.all([db.recordings.where('pageId').anyOf(ids).toArray(), db.refs.where('pageIds').anyOf(ids).distinct().toArray(), db.docs.where('pageId').anyOf(ids).toArray()])
    const marks = await db.marks.where('recordingId').anyOf(recs.map((r) => r.id)).count()
    const nodes = await db.nodes.where('recordingId').anyOf(recs.map((r) => r.id)).toArray()
    const reviews = (await db.reviews.where('pageId').anyOf(ids).toArray()).sort((a, b) => b.updatedAt - a.updatedAt)
    return { pages, page, reviews, recs: recs.sort((a, b) => b.createdAt - a.createdAt), refs: refs.sort((a, b) => b.updatedAt - a.updatedAt), docs: docs.sort((a, b) => b.updatedAt - a.updatedAt), nodes, marks, allRecs: await db.recordings.toArray() }
  }, [id, deep])
  if (d === undefined) return <div className="app" />
  if (!d) return <div className="app"><p className="empty">このページは削除されています。<a className="btn" href="#/">テーマ一覧へ</a></p></div>
  const { page, pages } = d
  const path = ancestors(pages, page.parentId), hasKids = pages.some((p) => p.parentId === id)
  const where = (pid: string | null) => (pid !== id ? pages.find((p) => p.id === pid)?.title : undefined)
  const rename = async () => { setMenu(false); const t = await promptDlg('名前を変える', '題名', page.title); if (t) await touchPage(id, { title: t }) }
  const remove = async () => {
    setMenu(false)
    const n = subtree(pages, id).length - 1
    if (await confirmDlg(`「${page.title}」を削除しますか？`, `${n ? `子ページ${n}件も削除されます。` : ''}録音・文献・資料は消えず、「未分類」に残ります。ページは30日間、元に戻せます。`, '削除')) { undoToast('ページ', await trashPage(id)); go(page.parentId ? `p/${page.parentId}` : '', true) }
  }
  return (
    <div className="app">
      <header className="top"><a className="ib" href={page.parentId ? `#/p/${page.parentId}` : '#/'} aria-label="上の階層へ"><ChevronLeft size={24} /></a><span className="t" /><button className="ib" onClick={() => setMenu(true)} aria-label="ページの操作"><MoreHorizontal size={22} /></button></header>
      <div className="pad" style={{ paddingBottom: 12 }}>
        {!!path.length && <nav className="crumb" aria-label="階層">{path.map((p) => <span key={p.id}><a href={`#/p/${p.id}`}>{p.title}</a> /</span>)}</nav>}
        <h1 style={{ borderLeft: `6px solid ${mc(page.color)}`, paddingLeft: 12, overflowWrap: 'anywhere' }}>{page.title}</h1>
      </div>
      <Tabs cur={tab} set={(t) => { setTab(t); go(`p/${id}?tab=${t}`, true) }} tabs={[{ id: 'top', label: '概要' }, { id: 'recs', label: '録音', n: d.recs.length }, { id: 'marks', label: 'メモ', n: d.marks }, { id: 'refs', label: '文献', n: d.refs.length }, { id: 'nodes', label: '論点', n: d.nodes.filter((n) => n.type === 'issue').length }, { id: 'flow', label: '変遷' }, { id: 'docs', label: '資料', n: d.docs.length }]} />
      <main className="pad" style={{ paddingTop: 16 }}>
        {tab !== 'top' && tab !== 'flow' && hasKids && <label className="row sub" style={{ minHeight: 40 }}><input type="checkbox" checked={deep} onChange={(e) => setDeep(e.target.checked)} style={{ width: 20, height: 20 }} />子ページの分も表示</label>}
        {tab === 'top' && <Overview page={page} pages={pages} recs={d.allRecs} />}
        {tab === 'recs' && <>
          <div className="row wrap" style={{ paddingBottom: 6 }}><a className="btn red" href={`#/rec?page=${id}`}>このテーマで録音</a><button className="btn" onClick={() => openBring(id)}><Upload size={17} />取り込む</button></div>
          {d.recs.map((r) => <RecItem key={r.id} r={r} sub={where(r.pageId)} />)}{!d.recs.length && <p className="empty">まだ録音がありません。</p>}
        </>}
        {tab === 'marks' && <MarksList recs={d.recs} />}
        {tab === 'refs' && <><button className="btn" onClick={() => setAdding(true)}><Plus size={17} />文献・資料を追加</button>{d.refs.length > 1 && <button className="btn" style={{ marginLeft: 8 }} onClick={() => setCmp(true)}><Table2 size={17} />文献を比べる</button>}{d.reviews.map((r) => <ReviewItem key={r.id} r={r} />)}{d.refs.map((r) => <RefItem key={r.id} r={r} />)}{!d.refs.length && <p className="empty">論文のDOI、PDF・Word・画像、Webページのリンクをこのテーマに登録できます。</p>}</>}
        {tab === 'nodes' && <div className="col" style={{ gap: 26 }}>{d.recs.filter((r) => d.nodes.some((n) => n.recordingId === r.id)).map((r) => <section key={r.id}><a className="row" style={{ color: 'inherit', textDecoration: 'none' }} href={`#/r/${r.id}?tab=nodes`}><h3 className="grow">{r.title}</h3><span className="tiny num">{fmtDate(r.createdAt)}</span></a><NodeTree rec={r} nodes={d.nodes.filter((n) => n.recordingId === r.id)} /></section>)}{!d.nodes.length && <p className="empty">録音を文字起こしして「論点に整理」すると、ここに議論の流れがたまります。</p>}</div>}
        {tab === 'flow' && <Flow pageId={id} title={page.title} />}
        {tab === 'docs' && <><button className="btn" onClick={() => setMaking(true)} disabled={!d.recs.length}><Plus size={17} />資料を作る</button>{d.docs.map((x) => <a className="item" key={x.id} href={`#/d/${x.id}`}><FileText size={20} color="var(--sub)" /><span className="grow"><span className="n">{x.title}</span><br /><span className="tiny num">{fmtDate(x.updatedAt)}</span></span></a>)}{!d.docs.length && <p className="empty">{d.recs.length ? '議事録、レジュメ、研究ノート、スライドを作れます。' : '録音を追加すると、議事録やレジュメを作れます。'}</p>}</>}
      </main>
      {menu && <Sheet title={page.title} onClose={() => setMenu(false)}><div>
        <Act icon={<Pencil size={20} />} onClick={rename}>名前を変える</Act>
        <Act icon={<Plus size={20} />} onClick={() => { setMenu(false); void createPage(id) }}>子ページを作る</Act>
        <Act icon={<MessageCircle size={20} />} onClick={() => { setMenu(false); setTalk(true) }}>Claudeに渡して相談する</Act>
        <Act icon={<FolderInput size={20} />} onClick={() => { setMenu(false); setMove(true) }}>別のテーマの下へ移す</Act>
        <Act icon={<Layers size={20} />} onClick={() => { setMenu(false); setAway(true) }}>別のワークスペースへ移す</Act>
        <Act icon={<ArrowUp size={20} />} onClick={() => reorderPage(id, -1)}>並び順を上へ</Act><Act icon={<ArrowDown size={20} />} onClick={() => reorderPage(id, 1)}>並び順を下へ</Act>
        <Act icon={<Trash2 size={20} />} danger onClick={remove}>削除</Act>
      </div><div className="f"><span>状態</span><div className="chips">{([['active', '進行中'], ['paused', '休止'], ['done', '完了']] as const).map(([k, l]) => <button key={k} className="chip" aria-pressed={page.status === k} onClick={() => touchPage(id, { status: k })}>{l}</button>)}</div></div>
        <div className="f"><span>色</span><div className="chips">{Array.from({ length: 8 }, (_, i) => <button key={i} aria-label={`色${i + 1}`} aria-pressed={page.color === i} onClick={() => touchPage(id, { color: i })} style={{ width: 40, height: 40, borderRadius: 20, background: mc(i), outline: page.color === i ? '3px solid var(--ink)' : 'none', outlineOffset: 2 }} />)}</div></div></Sheet>}
      {move && <PagePicker title="移動先を選ぶ" pages={pages.filter((p) => !subtree(pages, id).includes(p.id))} none="いちばん上の階層" onClose={() => setMove(false)} onPick={async (p) => { try { await movePage(id, p); setMove(false); toast('移動しました') } catch (e) { toast(errText(e)) } }} />}
      {away && <MoveTheme pageId={id} title={page.title} onClose={() => setAway(false)} />}
      {talk && <ClaudeSheet scope={{ pageId: id }} name={page.title} onClose={() => setTalk(false)} />}
      {cmp && <NewReview pageId={id} refs={d.refs} name={page.title} onClose={() => setCmp(false)} />}
      {adding && <AddRef pageId={id} onClose={() => setAdding(false)} />}
      {making && <MakeDoc scope={{ pageId: id }} onClose={() => setMaking(false)} />}
    </div>
  )
}
function Overview({ page, pages, recs }: { page: Page; pages: Page[]; recs: Parameters<typeof Tree>[0]['recs'] }) {
  const [edit, setEdit] = useState(false)
  const d = useDraft(page.body, (body) => touchPage(page.id, { body }))
  const kids = childrenOf(pages, page.id)
  return (
    <div className="col" style={{ gap: 28 }}>
      <section>{edit || !page.body && !d.v ? <><textarea className="in" rows={edit ? 12 : 4} aria-label="テーマの説明" placeholder="問い、背景、これまでに分かったことなど（Markdownで書けます）" value={d.v} onFocus={() => setEdit(true)} onChange={(e) => d.set(e.target.value)} />{edit && <button className="btn sm" style={{ marginTop: 8 }} onClick={async () => { await d.flush(); setEdit(false) }}>書き終える</button>}</> : <><Md text={d.v} /><button className="btn sm" style={{ marginTop: 12 }} onClick={() => setEdit(true)}><Pencil size={15} />編集</button></>}</section>
      <section><div className="row" style={{ minHeight: 46 }}><h2 className="grow">子ページ</h2><button className="btn sm" onClick={() => createPage(page.id)}><Plus size={17} />子ページ</button></div>{kids.length ? <Tree pages={pages} recs={recs} parent={page.id} /> : <p className="sub">先行研究、調査計画、発表準備などに分けて整理できます。</p>}</section>
    </div>
  )
}
export function PagePicker({ title, pages, none, onPick, onClose }: { title: string; pages: Page[]; none?: string; onPick: (id: string | null) => void; onClose: () => void }) {
  const row = (parent: string | null, depth: number): React.ReactNode => childrenOf(pages, parent).map((p) => <div key={p.id}><button className="act" style={{ paddingLeft: depth * 18 }} onClick={() => onPick(p.id)}><i style={{ width: 5, height: 20, background: mc(p.color), borderRadius: 2 }} />{p.title}</button>{row(p.id, depth + 1)}</div>)
  return <Sheet title={title} onClose={onClose}><div>{none && <button className="act" onClick={() => onPick(null)}>{none}</button>}{row(null, 0)}</div></Sheet>
}
