import { useLiveQuery } from 'dexie-react-hooks'
import { BookOpen, ChevronLeft, Copy, ExternalLink, File as FileI, FileText, Globe, Image as ImageI, Link2, MoreHorizontal, Pencil, Plus, Share2, Trash2, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { fileBlob } from '../db/bin'
import { db, type FileRec, type Ref } from '../db/schema'
import { ancestors, emptyRef } from '../db/ops'
import { trashRef } from '../db/trash'
import { linkRef } from '../ai/analyze'
import { cite, citeKey, findArxiv, findDoi, lookup, parseBibtex, shortCite, toBibtex } from '../lib/bib'
import { docxHtml, isDocx, isImage, isPdf, openPdf, shareOrSave, storeFile } from '../lib/files'
import { fmtDate, fmtSize, fmtTime } from '../lib/text'
import { Act, back, confirmDlg, errText, Field, go, Sheet, toast, undoToast, useBlobUrl, useDraft } from './kit'
import { PagePicker } from './PageView'

const STATUS = { unread: '未読', reading: '読書中', read: '読了' } as const
const TYPES = { article: '論文', book: '書籍', web: 'Web', file: '資料' } as const
const TypeIcon = ({ t }: { t: Ref['type'] }) => t === 'web' ? <Globe size={20} color="var(--sub)" /> : t === 'book' ? <BookOpen size={20} color="var(--sub)" /> : t === 'file' ? <FileI size={20} color="var(--sub)" /> : <FileText size={20} color="var(--sub)" />
export const RefItem = ({ r }: { r: Ref }) => <a className="item" href={`#/ref/${r.id}`}><TypeIcon t={r.type} /><span className="grow"><span className="n">{r.title || '（題名なし）'}</span><br /><span className="tiny">{[shortCite(r), r.container].filter(Boolean).join('　')}</span></span><span className="tiny">{STATUS[r.status]}</span></a>

export function Library() {
  const refs = useLiveQuery(() => db.refs.orderBy('updatedAt').reverse().toArray())
  const [q, setQ] = useState(''), [type, setType] = useState<Ref['type'] | ''>(''), [status, setStatus] = useState<Ref['status'] | ''>(''), [tag, setTag] = useState(''), [adding, setAdding] = useState(false), [menu, setMenu] = useState(false)
  const tags = useMemo(() => [...new Set((refs ?? []).flatMap((r) => r.tags))].sort(), [refs])
  if (!refs) return <div className="app" />
  const k = q.toLowerCase()
  const list = refs.filter((r) => (!type || r.type === type) && (!status || r.status === status) && (!tag || r.tags.includes(tag)) && (!k || [r.title, r.authors.join(' '), r.container, r.year, r.note, r.abstract, r.tags.join(' ')].join(' ').toLowerCase().includes(k)))
  const bib = () => shareOrSave(new Blob([toBibtex(list)], { type: 'text/plain' }), 'zemilog.bib')
  return (
    <div className="app">
      <header className="top"><h1 className="t" style={{ fontSize: 22 }}>文献・資料</h1><button className="ib" aria-label="書き出しなど" onClick={() => setMenu(true)}><MoreHorizontal size={22} /></button><button className="ib" aria-label="文献・資料を追加" onClick={() => setAdding(true)}><Plus size={24} /></button></header>
      <main className="pad">
        {refs.length ? <><input className="in" type="search" aria-label="文献を絞り込む" placeholder="題名・著者・メモで絞り込む" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="hs" style={{ marginTop: 10, marginBottom: 6 }}>{(Object.keys(TYPES) as Ref['type'][]).map((t) => <button key={t} className="chip" aria-pressed={type === t} onClick={() => setType(type === t ? '' : t)}>{TYPES[t]}</button>)}{(Object.keys(STATUS) as Ref['status'][]).map((s) => <button key={s} className="chip" aria-pressed={status === s} onClick={() => setStatus(status === s ? '' : s)}>{STATUS[s]}</button>)}{tags.map((t) => <button key={t} className="chip" aria-pressed={tag === t} onClick={() => setTag(tag === t ? '' : t)}>#{t}</button>)}</div>
          {list.map((r) => <RefItem key={r.id} r={r} />)}{!list.length && <p className="empty">条件に合う文献がありません。</p>}</>
          : <div className="empty"><p>論文はDOIを貼るだけで書誌情報が入ります。PDF・Word・画像を入れると本文も検索でき、録音の用語と結びつきます。</p><button className="btn pri" onClick={() => setAdding(true)}><Plus size={18} />文献・資料を追加</button></div>}
      </main>
      {adding && <AddRef onClose={() => setAdding(false)} />}
      {menu && <Sheet title="文献の書き出し" onClose={() => setMenu(false)}><div><Act icon={<Share2 size={20} />} disabled={!list.length} onClick={() => { setMenu(false); void bib() }}>BibTeX で書き出す（{list.length}件）</Act><Act icon={<Copy size={20} />} disabled={!list.length} onClick={() => { setMenu(false); void navigator.clipboard.writeText(list.map(cite).join('\n')).then(() => toast('参考文献一覧をコピーしました')) }}>参考文献一覧をコピー</Act></div></Sheet>}
    </div>
  )
}

/** 書誌情報を補いながら登録する。同じ DOI があれば、そこへ追加する */
async function saveRef(p: Partial<Ref>, pageId?: string): Promise<{ id: string; merged: boolean }> {
  const old = p.doi ? await db.refs.where('doi').equals(p.doi).first() : undefined
  if (old) { await db.refs.update(old.id, { pageIds: [...new Set([...old.pageIds, ...(pageId ? [pageId] : [])])], fileIds: [...old.fileIds, ...(p.fileIds ?? [])], updatedAt: Date.now() }); void linkRef(old.id); return { id: old.id, merged: true } }
  const r = emptyRef({ ...p, pageIds: pageId ? [pageId] : [] })
  r.citeKey ||= citeKey(r, (await db.refs.toArray()).map((x) => x.citeKey))
  await db.refs.add(r); void linkRef(r.id)
  return { id: r.id, merged: false }
}
export function AddRef({ pageId, onClose }: { pageId?: string; onClose: () => void }) {
  const [text, setText] = useState(''), [busy, setBusy] = useState(''), file = useRef<HTMLInputElement>(null)
  const act = async (label: string, f: () => Promise<string | null>) => { setBusy(label); try { const id = await f(); if (id) go(`ref/${id}`); onClose() } catch (e) { toast(errText(e), undefined, 6000) } finally { setBusy('') } }
  const fromText = () => act('書誌情報を調べています', async () => {
    const s = text.trim()
    if (/@\w+\s*\{/.test(s)) { const ms = parseBibtex(s); if (!ms.length) throw new Error('BibTeX を読み取れませんでした'); let id = ''; for (const m of ms) id = (await saveRef(m, pageId)).id; toast(`${ms.length}件を登録しました`); return ms.length === 1 ? id : null }
    const m = await lookup(s)
    if (m && !m.title) toast('書誌情報を取得できなかったため、DOIだけ登録しました')
    const r = await saveRef(m ?? { title: s, type: 'article' }, pageId)
    if (r.merged) toast('登録済みの文献です')
    return r.id
  })
  const fromFiles = (fs: File[]) => fs.length && act('ファイルを読み込んでいます', async () => {
    let id = ''
    for (const f of fs) {
      if (/\.bib$/i.test(f.name)) { for (const m of parseBibtex(await f.text())) id = (await saveRef(m, pageId)).id; continue }
      const x = await storeFile(f)
      if (x.warning) toast(x.warning, undefined, 6000)
      const doi = isPdf(f.type, f.name) ? findDoi(x.first) || (findArxiv(x.first) ? `arXiv:${findArxiv(x.first)}` : '') : ''
      const m = doi ? await lookup(doi).catch(() => null) : null
      id = (await saveRef({ type: isPdf(f.type, f.name) && (m?.title || x.author) ? 'article' : 'file', title: x.title || f.name.replace(/\.[^.]+$/, ''), authors: x.author ? [x.author] : [], ...Object.fromEntries(Object.entries(m ?? {}).filter(([, v]) => v && (!Array.isArray(v) || v.length))), fileIds: [x.id] }, pageId)).id
    }
    return fs.length === 1 ? id : null
  })
  return <Sheet title="文献・資料を追加" onClose={onClose}>
    <button className="btn full" disabled={!!busy} onClick={() => file.current?.click()}><Upload size={19} />PDF・Word・画像を選ぶ</button>
    <input ref={file} type="file" multiple hidden accept=".pdf,.docx,.doc,.txt,.md,.bib,image/*,application/pdf" onChange={(e) => { void fromFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
    <form className="col" onSubmit={(e) => { e.preventDefault(); void fromText() }}><Field label="DOI・arXiv・ISBN・リンク・BibTeX・題名"><textarea className="in" rows={3} placeholder="10.1038/nature14539 や https://… を貼り付け" value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <button className="btn pri" disabled={!!busy || !text.trim()}><Link2 size={18} />{busy || '登録する'}</button></form>
  </Sheet>
}

export function RefView({ id }: { id: string }) {
  const r = useLiveQuery(async () => (await db.refs.get(id)) ?? null, [id])
  const pages = useLiveQuery(() => db.pages.toArray(), [], [])
  const files = useLiveQuery(async () => (await db.files.bulkGet(r?.fileIds ?? [])).filter((f) => !!f), [r?.fileIds.join()], [])
  const uses = useLiveQuery(async () => { const ms = await db.marks.where('refId').equals(id).toArray(); const recs = await db.recordings.bulkGet([...new Set(ms.map((m) => m.recordingId))]); return ms.map((m) => ({ m, rec: recs.find((x) => x?.id === m.recordingId) })).filter((x) => x.rec) }, [id], [])
  const terms = useLiveQuery(async () => { const ms = await db.mentions.where('targetId').equals(id).toArray(); return (await db.concepts.bulkGet(ms.map((m) => m.conceptId))).filter((c) => !!c) }, [id], [])
  const [edit, setEdit] = useState(false), [pick, setPick] = useState(false), add = useRef<HTMLInputElement>(null)
  const note = useDraft(r?.note ?? '', (note) => { void db.refs.update(id, { note, updatedAt: Date.now() }).then(() => linkRef(id)) })
  if (r === undefined) return <div className="app" />
  if (!r) return <div className="app"><p className="empty">この文献は削除されています。<a className="btn" href="#/refs">文献一覧へ</a></p></div>
  const remove = async () => { if (await confirmDlg(`「${r.title}」を削除しますか？`, '添付ファイルとメモも一緒にごみ箱へ移します。30日間は元に戻せます。', '削除')) { undoToast('文献', await trashRef(id)); go('refs', true) } }
  return (
    <div className="app">
      <header className="top"><button className="ib" aria-label="戻る" onClick={() => back('refs')}><ChevronLeft size={24} /></button><span className="t" /><button className="ib" aria-label="書誌情報を編集" onClick={() => setEdit(true)}><Pencil size={20} /></button><button className="ib" aria-label="削除" onClick={remove}><Trash2 size={20} /></button></header>
      <main className="pad col" style={{ gap: 24 }}>
        <div className="col" style={{ gap: 6 }}><h1 style={{ fontSize: 22, overflowWrap: 'anywhere' }}>{r.title || '（題名なし）'}</h1><p>{r.authors.join('、')}</p><p className="sub">{[r.container, r.volume && `${r.volume}${r.issue ? `(${r.issue})` : ''}`, r.pages, r.publisher, r.year].filter(Boolean).join('　')}</p>
          <div className="chips" style={{ marginTop: 6 }}>{(Object.keys(STATUS) as Ref['status'][]).map((s) => <button key={s} className="chip" aria-pressed={r.status === s} onClick={() => db.refs.update(id, { status: s, updatedAt: Date.now() })}>{STATUS[s]}</button>)}</div></div>
        <div className="row wrap">{/^https?:/.test(r.url) && <a className="btn sm" href={r.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />リンクを開く</a>}<button className="btn sm" onClick={() => navigator.clipboard.writeText(cite(r)).then(() => toast('引用表記をコピーしました'))}><Copy size={16} />引用をコピー</button></div>
        <section><div className="row"><h2 className="grow">ファイル</h2><button className="btn sm" onClick={() => add.current?.click()}><Plus size={16} />添付</button></div><input ref={add} type="file" hidden accept=".pdf,.docx,.doc,.txt,.md,image/*" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const x = await storeFile(f); if (x.warning) toast(x.warning); await db.refs.update(id, { fileIds: [...r.fileIds, x.id], updatedAt: Date.now() }); void linkRef(id) }} />
          {files.map((f) => <a className="item" key={f.id} href={`#/file/${f.id}`}>{isImage(f.mime) ? <ImageI size={20} color="var(--sub)" /> : <FileText size={20} color="var(--sub)" />}<span className="grow n">{f.name}</span><span className="tiny num">{fmtSize(f.size)}</span></a>)}{!files.length && <p className="sub">まだファイルがありません。</p>}</section>
        <section><h2 style={{ marginBottom: 8 }}>読書メモ</h2><textarea className="in" rows={6} aria-label="読書メモ" placeholder="要点、疑問、ゼミで話したいこと" value={note.v} onChange={(e) => note.set(e.target.value)} onBlur={note.flush} /></section>
        {r.abstract && <section><h2>要旨</h2><p style={{ lineHeight: 1.8 }}>{r.abstract}</p></section>}
        <section><div className="row"><h2 className="grow">テーマ</h2><button className="btn sm" onClick={() => setPick(true)}><Plus size={16} />追加</button></div><div className="chips" style={{ marginTop: 8 }}>{r.pageIds.map((p) => { const path = ancestors(pages, p); return path.length ? <span className="chip" key={p}><a style={{ color: 'inherit', overflow: 'hidden', textOverflow: 'ellipsis' }} href={`#/p/${p}?tab=refs`}>{path.map((x) => x.title).join(' / ')}</a><button aria-label="このテーマから外す" onClick={() => db.refs.update(id, { pageIds: r.pageIds.filter((x) => x !== p) })}>×</button></span> : null })}</div></section>
        {!!uses.length && <section><h2>この文献を見ていた場面</h2>{uses.map(({ m, rec }) => <a className="item" key={m.id} href={`#/r/${rec!.id}?tab=marks`}><span className="num sub">{fmtTime(m.t)}</span><span className="grow n">{rec!.title}</span><span className="tiny num">{fmtDate(rec!.createdAt)}</span></a>)}</section>}
        {!!terms.length && <section><h2 style={{ marginBottom: 8 }}>関わる用語</h2><div className="chips">{terms.map((c) => <a className="chip" style={{ textDecoration: 'none', color: 'inherit' }} key={c.id} href={`#/graph?c=${c.id}`}>{c.label}</a>)}</div></section>}
      </main>
      {edit && <EditRef r={r} onClose={() => setEdit(false)} />}
      {pick && <PagePicker title="テーマに加える" pages={pages} onClose={() => setPick(false)} onPick={async (p) => { if (p) await db.refs.update(id, { pageIds: [...new Set([...r.pageIds, p])] }); setPick(false) }} />}
    </div>
  )
}
function EditRef({ r, onClose }: { r: Ref; onClose: () => void }) {
  const [v, setV] = useState({ ...r, authors: r.authors.join('\n'), tags: r.tags.join(', ') }), [busy, setBusy] = useState(false)
  const inp = (k: 'title' | 'year' | 'container' | 'volume' | 'issue' | 'pages' | 'publisher' | 'doi' | 'url' | 'tags' | 'citeKey', label: string) => <Field label={label}><input className="in" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>
  const fetchMeta = async () => { setBusy(true); try { const m = await lookup(v.doi || v.url); if (m?.title) { const f = Object.fromEntries(Object.entries(m).filter(([, x]) => x && (!Array.isArray(x) || x.length))); setV((o) => ({ ...o, ...f, authors: m.authors?.join('\n') || o.authors, tags: o.tags }) as typeof v) } else toast('書誌情報が見つかりませんでした') } finally { setBusy(false) } }
  const save = async () => { const list = (s: string) => s.split(/[\n]/).map((x) => x.trim()).filter(Boolean); const { fileIds: _f, pageIds: _p, note: _n, ...rest } = v; await db.refs.update(r.id, { ...rest, authors: list(v.authors), tags: v.tags.split(/[,、]/).map((x) => x.trim()).filter(Boolean), updatedAt: Date.now() }); void linkRef(r.id); onClose() }
  return <Sheet title="書誌情報" onClose={onClose}>
    <div className="chips">{(Object.keys(TYPES) as Ref['type'][]).map((t) => <button key={t} className="chip" aria-pressed={v.type === t} onClick={() => setV({ ...v, type: t })}>{TYPES[t]}</button>)}</div>
    {inp('title', '題名')}<Field label="著者（1行に1人。欧文は「姓, 名」）"><textarea className="in" rows={3} value={v.authors} onChange={(e) => setV({ ...v, authors: e.target.value })} /></Field>
    <div className="row"><div className="grow">{inp('year', '年')}</div><div className="grow">{inp('volume', '巻')}</div><div className="grow">{inp('issue', '号')}</div></div>{inp('container', '掲載誌・サイト名')}<div className="row"><div className="grow">{inp('pages', 'ページ')}</div><div className="grow">{inp('publisher', '出版社')}</div></div>
    {inp('doi', 'DOI')}{inp('url', 'リンク')}<button className="btn sm" disabled={busy || !(v.doi || v.url)} onClick={fetchMeta}>{busy ? '調べています' : 'DOIから書誌情報を取り直す'}</button>{inp('tags', 'タグ（カンマ区切り）')}{inp('citeKey', '引用キー（BibTeX）')}
    <Field label="要旨"><textarea className="in" rows={4} value={v.abstract} onChange={(e) => setV({ ...v, abstract: e.target.value })} /></Field><button className="btn pri" onClick={save}>保存</button>
  </Sheet>
}

export function FileView({ id }: { id: string }) {
  const f = useLiveQuery(async () => (await db.files.get(id)) ?? null, [id])
  if (f === undefined) return <div className="app" />
  if (!f) return <div className="app"><p className="empty">ファイルが見つかりません。</p></div>
  return <div className="app"><header className="top"><button className="ib" aria-label="戻る" onClick={() => back('refs')}><ChevronLeft size={24} /></button><h1 className="t" style={{ fontSize: 16 }}>{f.name}</h1><button className="ib" aria-label="共有・保存" onClick={() => fileBlob(f).then((b) => shareOrSave(b, f.name))}><Share2 size={20} /></button></header>
    <main className="pad">{isPdf(f.mime, f.name) ? <PdfView f={f} /> : isImage(f.mime) ? <Img f={f} /> : isDocx(f.mime, f.name) ? <DocxView f={f} /> : f.text ? <pre style={{ whiteSpace: 'pre-wrap', font: 'inherit' }}>{f.text}</pre> : <p className="empty">この形式は表示できません。右上のボタンから別のアプリで開けます。</p>}</main></div>
}
const Img = ({ f }: { f: FileRec }) => { const u = useBlobUrl(useLiveQuery(() => fileBlob(f), [f.id])); return u ? <img className="photo" src={u} alt={f.name} /> : null }
function DocxView({ f }: { f: FileRec }) { const [h, setH] = useState<string | null>(null); useEffect(() => { fileBlob(f).then(docxHtml).then(setH, () => setH('<p>このファイルは表示できませんでした。</p>')) }, [f.id]); return h === null ? <p className="empty">読み込んでいます</p> : <div className="md" dangerouslySetInnerHTML={{ __html: h }} /> }
function PdfView({ f }: { f: FileRec }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null), [err, setErr] = useState('')
  useEffect(() => { let d: PDFDocumentProxy | null = null, gone = false; fileBlob(f).then(openPdf).then((x) => { d = x; if (gone) void x.loadingTask.destroy(); else setDoc(x) }, (e) => setErr((e as Error).name === 'PasswordException' ? 'パスワード付きのPDFは表示できません。' : 'このPDFを開けませんでした。')); return () => { gone = true; void d?.loadingTask.destroy() } }, [f.id])
  if (err) return <p className="empty">{err}</p>
  return doc ? <>{Array.from({ length: doc.numPages }, (_, i) => <PdfPage key={i} doc={doc} n={i + 1} />)}</> : <p className="empty">読み込んでいます</p>
}
/** 見えているページだけを描き、離れたら解放する */
function PdfPage({ doc, n }: { doc: PDFDocumentProxy; n: number }) {
  const ref = useRef<HTMLCanvasElement>(null), [ratio, setRatio] = useState(1.414)
  useEffect(() => {
    const c = ref.current!
    let task: { cancel(): void } | null = null
    const io = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting) { task?.cancel(); task = null; c.width = c.height = 0; return }
      const page = await doc.getPage(n), v1 = page.getViewport({ scale: 1 })
      setRatio(v1.height / v1.width)
      const scale = Math.min(3, (c.clientWidth / v1.width) * Math.max(2, devicePixelRatio || 1)), v = page.getViewport({ scale })
      c.width = v.width; c.height = v.height
      const t = page.render({ canvas: c, viewport: v }); task = t
      t.promise.catch(() => {})
    }, { rootMargin: '600px' })
    io.observe(c)
    return () => { io.disconnect(); task?.cancel() }
  }, [doc, n])
  return <canvas ref={ref} className="pdfp" style={{ aspectRatio: `1 / ${ratio}` }} aria-label={`${n}ページ`} />
}
