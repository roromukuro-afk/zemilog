import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Copy, Highlighter, ScanText, Share2, Sparkles, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { fileBlob } from '../db/bin'
import { db, uid, type FileRec, type Highlight, type Ref } from '../db/schema'
import { useSettings } from '../db/settings'
import { trashHighlight } from '../db/trash'
import { llmReady } from '../ai/llm'
import { clean, readFile, type Engine } from '../ai/ocr'
import { shortCite } from '../lib/bib'
import { docxHtml, isDocx, isImage, isPdf, openPdf, shareOrSave } from '../lib/files'
import { isDesk, TWO } from '../lib/device'
import { useWide } from './Side'
import { back, Busy, Sheet, toast, undoToast, useBlobUrl, useDraft, useTask } from './kit'

export const INK = ['黄', '桃', '青', '緑']
export function FileView({ id, query }: { id: string; query: URLSearchParams }) {
  const two = useWide(TWO)
  const f = useLiveQuery(async () => (await db.files.get(id)) ?? null, [id]), ref = useLiveQuery(() => db.refs.filter((r) => r.fileIds.includes(id)).first(), [id])
  if (f === undefined) return <div className="app" />
  if (!f) return <div className="app"><p className="empty">ファイルが見つかりません。</p></div>
  return <div className={`app${two && isPdf(f.mime, f.name) ? ' full' : ''}`}><header className="top"><button className="ib" aria-label="戻る" onClick={() => back(ref ? `ref/${ref.id}` : 'refs')}><ChevronLeft size={24} /></button><h1 className="t" style={{ fontSize: 16 }}>{f.name}</h1><button className="ib" aria-label="共有・保存" onClick={() => fileBlob(f).then((b) => shareOrSave(b, f.name))}><Share2 size={20} /></button></header>
    <main className="pad">{isPdf(f.mime, f.name) ? <PdfView f={f} source={ref} page={Number(query.get('p')) || 0} open={query.get('h')} /> : isImage(f.mime) ? <><Img f={f} /><ReadText f={f} /></> : isDocx(f.mime, f.name) ? <DocxView f={f} /> : f.text ? <pre style={{ whiteSpace: 'pre-wrap', font: 'inherit' }}>{f.text}</pre> : <p className="empty">この形式は表示できません。右上のボタンから別のアプリで開けます。</p>}</main></div>
}
const Img = ({ f }: { f: FileRec }) => { const u = useBlobUrl(useLiveQuery(() => fileBlob(f), [f.id])); return u ? <img className="photo" src={u} alt={f.name} /> : null }
function DocxView({ f }: { f: FileRec }) { const [h, setH] = useState<string | null>(null); useEffect(() => { fileBlob(f).then(docxHtml).then(setH, () => setH('<p>このファイルは表示できませんでした。</p>')) }, [f.id]); return h === null ? <p className="empty">読み込んでいます</p> : <div className="md" dangerouslySetInnerHTML={{ __html: h }} /> }

/** 画像やスキャンPDFの文字を読み取り、検索と用語のつながりに使えるようにする */
function ReadText({ f }: { f: FileRec }) {
  const st = useSettings(), t = useTask(), ai = llmReady(st), d = useDraft(f.text, (text) => { void db.files.update(f.id, { text }) }), pdf = isPdf(f.mime, f.name)
  const run = (e: Engine) => t.run('読み取りを始めています', async (signal, say) => { const n = await readFile(f, e, say, signal); toast(n ? `${n}字を読み取りました。検索でも見つかります` : '文字は見つかりませんでした') })
  return <section className="col" style={{ margin: '18px 0' }}><h2>{pdf ? 'PDFの文字' : '画像の文字'}</h2><Busy t={t} />
    {!t.busy && <div className="row wrap"><button className="btn sm" onClick={() => run('local')}><ScanText size={17} />{f.text ? '読み取り直す' : '文字を読み取る'}</button>{ai && !(st.llm === 'chat' && pdf) && <button className="btn sm" onClick={() => run('ai')}><Sparkles size={16} />AIで読み取る</button>}</div>}
    <p className="tiny">端末の中だけで読み取り、手書きにも対応しています。崩した字は間違えることがあるので、必要なら直してください。{ai && 'AIを使うと、画像が外部に送信されます。'}</p>
    {(f.text || d.v) && !pdf && <textarea className="in" rows={8} aria-label="読み取った文字" value={d.v} onChange={(e) => d.set(e.target.value)} onBlur={d.flush} />}
  </section>
}

type Rect = Highlight['rects'][number]
/** 選択範囲の細切れの四角を、行ごとの帯にまとめる */
export function bands(rs: Rect[]): Rect[] {
  const out: Rect[] = []
  for (const r of [...rs].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const l = out.find((o) => { const top = Math.max(o[1], r[1]), bot = Math.min(o[1] + o[3], r[1] + r[3]); return bot - top > Math.min(o[3], r[3]) * .55 && r[0] < o[0] + o[2] + .03 && r[0] + r[2] > o[0] - .03 })
    if (l) { const x0 = Math.min(l[0], r[0]), y0 = Math.min(l[1], r[1]), x1 = Math.max(l[0] + l[2], r[0] + r[2]), y1 = Math.max(l[1] + l[3], r[1] + r[3]); l[0] = x0; l[1] = y0; l[2] = x1 - x0; l[3] = y1 - y0 } else out.push([...r])
  }
  return out
}
interface Picked { text: string; pages: { page: number; rects: Rect[]; text: string }[] }
function PdfView({ f, source, page, open }: { f: FileRec; source?: Ref; page: number; open: string | null }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null), [err, setErr] = useState(''), [ratio, setRatio] = useState(1.414), [sel, setSel] = useState<Picked | null>(null), [cur, setCur] = useState<string | null>(open), [list, setList] = useState(false), root = useRef<HTMLDivElement>(null), two = useWide(TWO)
  const hs = useLiveQuery(() => db.highlights.where('fileId').equals(f.id).toArray(), [f.id], [] as Highlight[])
  const by = useMemo(() => { const m = new Map<number, Highlight[]>(); hs.forEach((h) => m.set(h.page, [...(m.get(h.page) ?? []), h])); return m }, [hs])
  useEffect(() => { let d: PDFDocumentProxy | null = null, gone = false; fileBlob(f).then(openPdf).then(async (x) => { d = x; if (gone) return void x.loadingTask.destroy(); const v = (await x.getPage(1)).getViewport({ scale: 1 }); setRatio(v.height / v.width); setDoc(x) }).catch((e) => setErr((e as Error).name === 'PasswordException' ? 'パスワード付きのPDFは表示できません。' : 'このPDFを開けませんでした。')); return () => { gone = true; void d?.loadingTask.destroy() } }, [f.id])
  useEffect(() => { if (doc && page) document.getElementById(`pg-${page}`)?.scrollIntoView({ block: 'start' }) }, [doc, page])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const read = () => {
      const s = getSelection(), r = s && s.rangeCount && !s.isCollapsed ? s.getRangeAt(0) : null
      if (!r || !root.current?.contains(r.commonAncestorContainer)) return setSel(null)
      const rects = [...r.getClientRects()].filter((c) => c.width > 1 && c.height > 3), pages: Picked['pages'] = []
      for (const el of root.current.querySelectorAll<HTMLElement>('.pdfp')) {
        if (!r.intersectsNode(el)) continue
        const b = el.getBoundingClientRect(), own = rects.filter((c) => { const y = c.top + c.height / 2, x = c.left + c.width / 2; return y > b.top && y < b.bottom && x > b.left && x < b.right && c.height < b.height * .2 })
        if (own.length) { const k = r.cloneRange(), tl = el.querySelector('.textLayer')!; if (!tl.contains(k.startContainer)) k.setStart(tl, 0); if (!tl.contains(k.endContainer)) k.setEnd(tl, tl.childNodes.length); pages.push({ page: Number(el.dataset.page), rects: bands(own.map((c) => [(c.left - b.left) / b.width, (c.top - b.top) / b.height, c.width / b.width, c.height / b.height])), text: clean(k.toString().replace(/\n/g, ' ')) }) }
      }
      setSel(pages.length ? { text: pages.map((p) => p.text).join(' '), pages } : null)
    }
    const on = () => { clearTimeout(t); t = setTimeout(read, 220) }
    document.addEventListener('selectionchange', on)
    return () => { clearTimeout(t); document.removeEventListener('selectionchange', on) }
  }, [doc])
  const draw = async (color: number) => { if (!sel) return; const rows = sel.pages.map((p) => ({ id: uid(), fileId: f.id, page: p.page, rects: p.rects, text: p.text, color, note: '', createdAt: Date.now() })); await db.highlights.bulkAdd(rows); getSelection()?.removeAllRanges(); setSel(null); toast('線を引きました', { label: 'メモを書く', run: () => setCur(rows[0].id) }) }
  const tap = useCallback((p: number, x: number, y: number) => { const h = by.get(p)?.find((h) => h.rects.some((r) => x >= r[0] - .005 && x <= r[0] + r[2] + .005 && y >= r[1] - .004 && y <= r[1] + r[3] + .004)); if (h) setCur(h.id) }, [by])
  if (err) return <p className="empty">{err}</p>
  if (!doc) return <p className="empty">読み込んでいます</p>
  const now = hs.find((h) => h.id === cur), quote = (h: { text: string; page: number }) => `「${h.text}」（${source ? `${shortCite(source)}, ` : ''}p. ${h.page}）`
  const lines = <div>{[...hs].sort((a, b) => a.page - b.page || a.rects[0][1] - b.rects[0][1]).map((h) => <button className="act" key={h.id} onClick={() => { setList(false); document.getElementById(`pg-${h.page}`)?.scrollIntoView({ block: 'start' }); setCur(h.id) }}><HighlightText h={h} /></button>)}</div>
  return <div className={two ? 'two pdf2' : ''}><div>
    {f.text.trim().length < 20 * Math.min(3, doc.numPages) ? <><p className="note">このPDFには文字の情報がない（スキャン画像の）ため、線引きはできません。文字を読み取ると、検索できるようになります。</p><ReadText f={f} /></> : <div className="row" style={{ marginBottom: 10, minHeight: 42 }}><span className="tiny grow">{isDesk ? '文字をなぞって選ぶと、線を引けます' : '文字を長押しで選ぶと、線を引けます'}</span>{!!hs.length && !two && <button className="btn sm" onClick={() => setList(true)}><Highlighter size={16} />線の一覧 {hs.length}</button>}</div>}
    <div ref={root}>{Array.from({ length: doc.numPages }, (_, i) => <PdfPage key={i} doc={doc} n={i + 1} ratio={ratio} hs={by.get(i + 1)} cur={cur} tap={tap} />)}</div>
    </div>{two && <aside><div className="pad"><h2>引いた線{!!hs.length && <small className="tiny num">　{hs.length}</small>}</h2>{hs.length ? lines : <p className="sub">線を引くと、ここに並びます。押すとその場所へ移り、メモを書けます。</p>}</div></aside>}
    {sel && <div className="inkbar" role="toolbar" aria-label="選んだ文字の操作">{INK.map((l, i) => <button key={l} className={`ink i${i}`} aria-label={`${l}の線を引く`} onPointerDown={(e) => e.preventDefault()} onClick={() => draw(i)} />)}<button className="btn sm" onPointerDown={(e) => e.preventDefault()} onClick={() => navigator.clipboard.writeText(quote({ text: sel.text, page: sel.pages[0].page })).then(() => toast('出典つきでコピーしました'))}><Copy size={16} />引用</button></div>}
    {list && <Sheet title="引いた線" onClose={() => setList(false)}>{lines}</Sheet>}
    {now && <HighlightSheet key={now.id} h={now} quote={quote(now)} onClose={() => setCur(null)} />}
  </div>
}
export const HighlightText = ({ h }: { h: Highlight }) => <span className="grow" style={{ overflowWrap: 'anywhere' }}><mark className={`hl i${h.color}`}>{h.text.length > 120 ? h.text.slice(0, 120) + '…' : h.text}</mark> <span className="tiny num">p.{h.page}</span>{h.note && <><br /><span className="sub">{h.note}</span></>}</span>
function HighlightSheet({ h, quote, onClose }: { h: Highlight; quote: string; onClose: () => void }) {
  const d = useDraft(h.note, (note) => { void db.highlights.update(h.id, { note }) })
  return <Sheet title={`${h.page}ページの線`} onClose={() => { d.flush(); onClose() }}><p style={{ lineHeight: 1.8 }}><mark className={`hl i${h.color}`}>{h.text}</mark></p>
    <textarea className="in" rows={4} aria-label="この箇所のメモ" placeholder="この箇所のメモ" value={d.v} onChange={(e) => d.set(e.target.value)} />
    <div className="row">{INK.map((l, i) => <button key={l} className={`ink i${i}`} aria-label={`${l}にする`} aria-pressed={h.color === i} onClick={() => db.highlights.update(h.id, { color: i })} />)}</div>
    <div className="row wrap"><button className="btn sm" onClick={() => navigator.clipboard.writeText(quote).then(() => toast('出典つきでコピーしました'))}><Copy size={16} />出典つきでコピー</button><button className="btn sm dan" onClick={async () => { d.flush(); onClose(); undoToast('線', await trashHighlight(h.id)) }}><Trash2 size={16} />線を消す</button></div>
  </Sheet>
}
/** 見えているページだけを描き、離れたら解放する。透明な文字の層を重ねて、選択できるようにする */
function PdfPage({ doc, n, ratio: r0, hs, cur, tap }: { doc: PDFDocumentProxy; n: number; ratio: number; hs?: Highlight[]; cur: string | null; tap: (page: number, x: number, y: number) => void }) {
  const box = useRef<HTMLDivElement>(null), ref = useRef<HTMLCanvasElement>(null), tl = useRef<HTMLDivElement>(null), [ratio, setRatio] = useState(r0)
  useEffect(() => {
    const c = ref.current!, layer = tl.current!, el = box.current!
    let task: { cancel(): void } | null = null, text: { cancel(): void } | null = null, on = false
    const stop = () => { on = false; task?.cancel(); text?.cancel(); task = text = null; c.width = c.height = 0; layer.replaceChildren() }
    const io = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting) { if (!layer.contains(getSelection()?.anchorNode ?? null)) stop(); return }
      if (on) return
      on = true
      const page = await doc.getPage(n), v1 = page.getViewport({ scale: 1 })
      if (!on) return
      setRatio(v1.height / v1.width)
      const css = el.clientWidth / v1.width, scale = Math.min(3.2, css * Math.max(2, devicePixelRatio || 1)), v = page.getViewport({ scale })
      c.width = v.width; c.height = v.height
      const t = page.render({ canvas: c, viewport: v }); task = t; t.promise.catch(() => {})
      const { TextLayer } = await import('pdfjs-dist')
      if (!on) return
      el.style.setProperty('--total-scale-factor', String(css)); layer.replaceChildren()
      const x = new TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport: page.getViewport({ scale: css }) } as ConstructorParameters<typeof TextLayer>[0]); text = x; x.render().catch(() => {})
    }, { rootMargin: '600px' })
    io.observe(el)
    return () => { io.disconnect(); stop() }
  }, [doc, n])
  return <div className="pdfp" id={`pg-${n}`} data-page={n} ref={box} style={{ aspectRatio: `1 / ${ratio}` }} onClick={(e) => { if (getSelection()?.toString()) return; const b = box.current!.getBoundingClientRect(); tap(n, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height) }}>
    <canvas ref={ref} aria-label={`${n}ページ`} /><div className="hls" aria-hidden>{hs?.flatMap((h) => h.rects.map((r, i) => <i key={h.id + i} className={`i${h.color}${h.id === cur ? ' cur' : ''}${h.note && !i ? ' memo' : ''}`} style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${r[2] * 100}%`, height: `${r[3] * 100}%` }} />))}</div><div className="textLayer" ref={tl} /></div>
}
