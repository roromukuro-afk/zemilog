import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Copy, FileText, Pencil, Presentation, Printer, Share2, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { db } from '../db/schema'
import { trashDoc } from '../db/trash'
import { useSettings } from '../db/settings'
import { createDoc, TEMPLATES, type TemplateId } from '../ai/docs'
import { llmReady } from '../ai/llm'
import { toDocx, toPptx } from '../lib/export'
import { toPdf } from '../lib/pdf'
import { shareOrSave } from '../lib/files'
import { fmtDate } from '../lib/text'
import { Act, Busy, go, Sheet, toast, undoToast, useDraft, useTask } from './kit'
import { TWO } from '../lib/device'
import { useWide } from './wide'
import { Md, mdHtml } from './Md'

export function MakeDoc({ scope, onClose }: { scope: { recordingId?: string; pageId?: string | null }; onClose: () => void }) {
  const st = useSettings(), t = useTask(), ai = llmReady(st)
  const nodes = useLiveQuery(async () => (scope.recordingId ? db.nodes.where('recordingId').equals(scope.recordingId).count() : 1), [], 1)
  return <Sheet title="資料を作る" onClose={onClose}><Busy t={t} />
    <div>{(Object.keys(TEMPLATES) as TemplateId[]).filter((k) => k !== 'note' || !scope.recordingId).map((k) => <Act key={k} icon={k === 'slides' ? <Presentation size={21} /> : <FileText size={21} />} disabled={!!t.busy} onClick={() => t.run(`${TEMPLATES[k].name}を作っています`, async (signal) => { const id = await createDoc(k, scope, { signal }); onClose(); go(`d/${id}`) })}><b>{TEMPLATES[k].name}</b><br /><span className="tiny">{TEMPLATES[k].desc}</span></Act>)}</div>
    {!ai && <p className="tiny">AIが未設定のため、整理済みの論点・メモ・文献を体裁に沿って並べます。{!nodes && '先に「論点に整理」を行うと内容が充実します。'}</p>}
  </Sheet>
}
export function DocView({ id }: { id: string }) {
  const d = useLiveQuery(async () => (await db.docs.get(id)) ?? null, [id])
  const [edit, setEdit] = useState(false), two = useWide(TWO), [out, setOut] = useState(false), t = useTask()
  const body = useDraft(d?.body ?? '', (body) => db.docs.update(id, { body, updatedAt: Date.now() })), title = useDraft(d?.title ?? '', (title) => db.docs.update(id, { title, updatedAt: Date.now() }))
  useEffect(() => { document.title = d?.title ? `${d.title} - ゼミログ` : 'ゼミログ'; return () => { document.title = 'ゼミログ' } }, [d?.title])
  if (d === undefined) return <div className="app" />
  if (!d) return <div className="app"><p className="empty">この資料は削除されています。</p></div>
  const up = d.recordingId ? `r/${d.recordingId}?tab=docs` : d.pageId ? `p/${d.pageId}?tab=docs` : ''
  const exp = (label: string, ext: string, f: () => Promise<Blob>) => { setOut(false); void t.run(`${label}を作っています`, async () => shareOrSave(await f(), `${d.title}.${ext}`)) }
  return (
    <div className={`app${edit && two ? ' full' : ''}`}>
      <header className="top"><a className="ib" href={`#/${up}`} aria-label="戻る"><ChevronLeft size={24} /></a><span className="t" /><button className="ib" aria-label={edit ? '編集を終える' : '編集'} aria-pressed={edit} onClick={async () => { await Promise.all([body.flush(), title.flush()]); setEdit(!edit) }}><Pencil size={20} /></button><button className="ib" aria-label="書き出す" onClick={() => { body.flush(); setOut(true) }}><Share2 size={20} /></button><button className="ib" aria-label="削除" onClick={async () => { undoToast('資料', await trashDoc(id)); go(up, true) }}><Trash2 size={20} /></button></header>
      <main className="pad"><Busy t={t} />{edit ? <div className={two ? 'two docs2' : ''}><div className="col"><input className="in" aria-label="題" value={title.v} onChange={(e) => title.set(e.target.value)} /><textarea className="in" aria-label="本文（Markdown）" style={{ minHeight: '62dvh' }} value={body.v} onChange={(e) => body.set(e.target.value)} /><button className="btn pri" onClick={async () => { await Promise.all([body.flush(), title.flush()]); setEdit(false) }}>編集を終える</button></div>{two && <aside aria-label="仕上がり"><div className="pad"><h1 style={{ marginBottom: 12 }}>{title.v}</h1><Md text={body.v} /></div></aside>}</div> : <><h1 style={{ marginBottom: 4 }}>{d.title}</h1><p className="tiny num" style={{ marginBottom: 16 }}>{TEMPLATES[d.template as TemplateId]?.name}　{fmtDate(d.updatedAt, true)}</p><Md text={d.body} /></>}</main>
      {out && <Sheet title="書き出す" onClose={() => setOut(false)}><div>
        <Act icon={<FileText size={21} />} onClick={() => exp('PDF', 'pdf', () => toPdf(d.title, d.body))}>PDF（.pdf）</Act><Act icon={<FileText size={21} />} onClick={() => exp('Word', 'docx', () => toDocx(d.title, d.body))}>Word（.docx）</Act><Act icon={<Presentation size={21} />} onClick={() => exp('PowerPoint', 'pptx', () => toPptx(d.title, d.body))}>PowerPoint（.pptx）<br /><span className="tiny">見出しごとに1枚のスライドになります</span></Act>
        <Act icon={<Printer size={21} />} onClick={() => { setOut(false); setTimeout(() => print(), 250) }}>印刷</Act><Act icon={<FileText size={21} />} onClick={() => exp('Markdown', 'md', async () => new Blob([`# ${d.title}\n\n${d.body}\n`], { type: 'text/markdown' }))}>Markdown（.md）</Act><Act icon={<Copy size={21} />} onClick={() => { setOut(false); void navigator.clipboard.writeText(`# ${d.title}\n\n${d.body}`).then(() => toast('コピーしました')) }}>本文をコピー</Act>
      </div></Sheet>}
      {createPortal(<div className="print md"><h1>{d.title}</h1><div dangerouslySetInnerHTML={{ __html: mdHtml(d.body) }} /></div>, document.body)}
    </div>
  )
}
