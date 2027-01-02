/** 資料ファイルの取り込み。PDF と Word は本文を抜き出して検索と知識のつながりに使う */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { putBin } from '../db/bin'
import { db, uid, type Id } from '../db/schema'

export const isPdf = (m: string, n = '') => m === 'application/pdf' || /\.pdf$/i.test(n)
export const isDocx = (m: string, n = '') => m.includes('wordprocessingml') || /\.docx$/i.test(n)
export const isImage = (m: string) => m.startsWith('image/')

let pdfjs: Promise<typeof import('pdfjs-dist')> | null = null
export async function openPdf(blob: Blob): Promise<PDFDocumentProxy> {
  pdfjs ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(([lib, w]) => { lib.GlobalWorkerOptions.workerSrc = w.default; return lib })
  const base = new URL('pdfjs/', document.baseURI).href
  return (await pdfjs).getDocument({
    data: new Uint8Array(await blob.arrayBuffer()), cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`,
    // 資料に埋め込まれたスクリプトは実行しない
    isEvalSupported: false,
  } as Parameters<(typeof import('pdfjs-dist'))['getDocument']>[0]).promise
}
/** 本文の中のページの区切り。引用がどのページにあるかを調べるのに使う */
export const PAGE = '\n\f\n'
export async function pdfText(blob: Blob, maxPages = 400): Promise<{ text: string; first: string; title: string; author: string; pages: number }> {
  const doc = await openPdf(blob)
  try {
    const out: string[] = []
    let big = ''
    for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
      const page = await doc.getPage(i)
      const c = await page.getTextContent()
      let s = ''
      for (const it of c.items) if ('str' in it) s += it.str + (it.hasEOL ? '\n' : '')
      if (i === 1) big = headline(c.items as { str?: string; height?: number; hasEOL?: boolean }[])
      out.push(s.replace(/([\u3040-\u9fff])\n(?=[\u3040-\u9fff])/g, '$1').replace(/-\n(?=[a-z])/g, ''))
      page.cleanup()
    }
    const info = (await doc.getMetadata().catch(() => null))?.info as { Title?: string; Author?: string } | undefined
    return { text: out.join(PAGE), first: out.slice(0, 2).join('\n'), title: goodTitle(info?.Title ?? '') ? info!.Title!.replace(/\s+/g, ' ').trim() : big, author: goodAuthor(info?.Author ?? ''), pages: doc.numPages }
  } finally { void doc.loadingTask.destroy() }
}
/** 1ページ目でいちばん大きな文字の並びを題名とみなす */
export function headline(items: { str?: string; height?: number; hasEOL?: boolean }[]): string {
  const by = new Map<number, string>()
  for (const it of items) if (it.str !== undefined) { const h = Math.round((it.height ?? 0) * 2) / 2, last = [...by.keys()].at(-1); if (it.str.trim() && h) by.set(h, (by.get(h) ?? '') + it.str + (it.hasEOL ? ' ' : '')); else if (last !== undefined) by.set(last, by.get(last)! + (it.str || (it.hasEOL ? ' ' : ''))) }
  const t = [...by].sort((a, b) => b[0] - a[0]).map(([, s]) => s.replace(/\s+/g, ' ').replace(/([\u3040-\u9fff]) (?=[\u3040-\u9fff])/g, '$1').trim()).find((s) => s.length >= 8 && /\p{L}{3}/u.test(s)) ?? ''
  return t.length <= 250 ? t : ''
}
/** PDFの作成者欄には、利用者名やソフトの内部の値が入っていることがある */
export const goodAuthor = (a: string) => { const t = a.replace(/\s+/g, ' ').trim(); return t.length < 2 || t.length > 300 || /0x[0-9a-f]{4}|^(?:array|hash|object|null|undefined|unknown|anonymous|user|owner|admin(?:istrator)?|root|author|microsoft.*|adobe.*|.*(?:\\|@).*|[\w.-]*\d{3,}[\w.-]*)$/i.test(t) ? '' : t }
/** Word の本文を、段落ごとに1行で取り出す */
export async function docxText(blob: Blob): Promise<string> { const d = new DOMParser().parseFromString(await docxHtml(blob), 'text/html'); return [...d.querySelectorAll('p, h1, h2, h3, h4, li, td')].map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n') }
export async function docxHtml(blob: Blob): Promise<string> {
  const [{ default: mammoth }, { default: DOMPurify }] = await Promise.all([import('mammoth'), import('dompurify')])
  return DOMPurify.sanitize((await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() })).value)
}
/** スマホで撮った大きな写真は、板書が読める大きさまで縮めて容量を抑える */
export async function shrinkImage(blob: Blob, max = 2400): Promise<Blob> {
  if (blob.size < 900_000 && /jpeg|png|webp/.test(blob.type)) return blob
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }).catch(() => null)
  if (!bmp) return blob
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height))
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k)
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
  bmp.close()
  return new Promise((r) => c.toBlob((b) => r(b && b.size < blob.size ? b : blob), 'image/jpeg', 0.85))
}
export interface Stored { id: Id; title: string; author: string; first: string; warning?: string }
export async function storeFile(f: File | Blob, name = (f as File).name || 'ファイル'): Promise<Stored> {
  let blob: Blob = f, text = '', first = '', title = '', author = '', warning: string | undefined
  try {
    if (isPdf(f.type, name)) { const r = await pdfText(f); text = r.text; first = r.first; title = r.title; author = r.author; if (r.text.trim().length < 20) warning = 'このPDFには文字情報がないため、本文検索はできません' }
    else if (isDocx(f.type, name)) {
      const { default: mammoth } = await import('mammoth')
      text = (await mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() })).value; first = text.slice(0, 3000)
    } else if (isImage(f.type)) blob = await shrinkImage(f)
    else if (/^text\//.test(f.type) || /\.(md|txt|csv|tex|bib)$/i.test(name)) { text = await f.text(); first = text.slice(0, 3000) }
    else if (/\.doc$/i.test(name)) warning = '旧形式の Word（.doc）は保存のみ対応です。本文検索と表示には .docx で保存し直してください'
  } catch (e) { console.warn(e); warning = 'ファイルは保存しましたが、本文を読み取れませんでした' }
  const id = uid()
  await putBin(id, blob)
  await db.files.add({ id, name, mime: blob.type || (isPdf('', name) ? 'application/pdf' : f.type), size: blob.size, text: text.slice(0, 1_500_000), createdAt: Date.now() })
  return { id, title: goodTitle(title) ? title : '', author, first, warning }
}
export const goodTitle = (t: string) => t.trim().length > 5 && !/^(untitled|microsoft word|.*\.(docx?|pdf|tex|dvi|indd))/i.test(t.trim())

export function saveAs(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = safe(name)
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}
const safe = (n: string) => n.replace(/[\\/:*?"<>|\n]/g, '_')
/**
 * ファイルを渡す。スマホでは共有画面、それ以外は保存。
 * iPhone は「ボタンを押した直後」でないと共有画面を開けないため、作るのに時間がかかったときは、もう一度押してもらう。
 * 利用者がやめたときは false を返す。
 */
export async function deliver(files: File[], title = 'ファイルができました', body = '保存先や共有先を選んでください。'): Promise<boolean> {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files })) {
    const share = async () => { try { await navigator.share({ files }); return 'ok' } catch (e) { const n = (e as DOMException).name; return n === 'AbortError' ? 'cancel' : n === 'NotAllowedError' ? 'tap' : 'fail' } }
    let r = navigator.userActivation?.isActive === false ? 'tap' : await share()
    if (r === 'tap') { const { confirmDlg } = await import('../ui/kit'); if (!(await confirmDlg(title, body, '保存・共有する', false))) return false; r = await share() }
    if (r === 'ok') return true
    if (r === 'cancel') return false
  }
  files.forEach((f) => saveAs(f, f.name))
  return true
}
export const shareOrSave = (blob: Blob, name: string) => deliver([new File([blob], safe(name), { type: blob.type })])
