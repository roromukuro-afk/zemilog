/** Markdown の資料を Word / PowerPoint へ書き出す */
import { marked, type Token, type Tokens } from 'marked'
import type * as Docx from 'docx'

const FONT = 'Yu Gothic'
interface Run { text: string; bold?: boolean; italics?: boolean; code?: boolean; link?: string }
export function runs(tokens: Token[] | undefined, st: Omit<Run, 'text'> = {}): Run[] {
  return (tokens ?? []).flatMap((t): Run[] => {
    if (t.type === 'strong') return runs((t as Tokens.Strong).tokens, { ...st, bold: true })
    if (t.type === 'em') return runs((t as Tokens.Em).tokens, { ...st, italics: true })
    if (t.type === 'link') return runs((t as Tokens.Link).tokens, { ...st, link: (t as Tokens.Link).href })
    if (t.type === 'codespan') return [{ ...st, code: true, text: decode((t as Tokens.Codespan).text) }]
    if (t.type === 'checkbox') return [] // 印は書き出し側で付ける
    if (t.type === 'br') return [{ ...st, text: '\n' }]
    const sub = (t as Tokens.Text).tokens
    return sub ? runs(sub, st) : [{ ...st, text: decode((t as Tokens.Text).text ?? t.raw) }]
  })
}
const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
export const plain = (t: Token[] | undefined) => runs(t).map((r) => r.text).join('')

export async function toDocx(title: string, body: string): Promise<Blob> {
  const d = await import('docx')
  const { Paragraph, TextRun, ExternalHyperlink, HeadingLevel, Table, TableRow, TableCell, WidthType, LevelFormat, AlignmentType } = d
  const kids = (rs: Run[]) => rs.map((r) => {
    const run = new TextRun({ text: r.text, bold: r.bold, italics: r.italics, ...(r.code ? { font: 'Consolas' } : {}), ...(r.link ? { style: 'Hyperlink' } : {}) })
    return r.link && /^https?:/.test(r.link) ? new ExternalHyperlink({ link: r.link, children: [run] }) : run
  })
  const out: (Docx.Paragraph | Docx.Table)[] = [new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(title)] })]
  let ol = 0
  const list = (l: Tokens.List, level: number, inst: number) => {
    for (const it of l.items) {
      const head = it.tokens.filter((t) => t.type !== 'list')
      const box = it.task ? [new TextRun(it.checked ? '☑ ' : '☐ ')] : []
      out.push(new Paragraph({
        spacing: { after: 60 }, children: [...box, ...head.flatMap((t) => kids(runs('tokens' in t ? t.tokens : [t])))],
        ...(it.task ? { indent: { left: 420 * (level + 1) - 420 } } : l.ordered ? { numbering: { reference: 'ol', level, instance: inst } } : { bullet: { level } }),
      }))
      for (const s of it.tokens) if (s.type === 'list') list(s as Tokens.List, Math.min(8, level + 1), inst)
    }
  }
  const block = (ts: Token[], quote = false) => {
    for (const t of ts) {
      if (t.type === 'heading') { const h = t as Tokens.Heading; out.push(new Paragraph({ heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][Math.min(3, h.depth - 1)], children: kids(runs(h.tokens)) })) }
      else if (t.type === 'paragraph') out.push(new Paragraph({ spacing: { after: 140, line: 320 }, ...(quote ? { indent: { left: 420 }, border: { left: { style: 'single', size: 12, color: 'AAAAAA', space: 8 } } } : {}), children: kids(runs((t as Tokens.Paragraph).tokens)) }))
      else if (t.type === 'list') list(t as Tokens.List, 0, ++ol)
      else if (t.type === 'blockquote') block((t as Tokens.Blockquote).tokens, true)
      else if (t.type === 'code') out.push(...(t as Tokens.Code).text.split('\n').map((x) => new Paragraph({ children: [new TextRun({ text: x, font: 'Consolas', size: 18 })] })))
      else if (t.type === 'table') {
        const b = t as Tokens.Table
        out.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [b.header, ...b.rows].map((r, i) => new TableRow({ tableHeader: !i, children: r.map((c) => new TableCell({ margins: { top: 60, bottom: 60, left: 100, right: 100 }, children: [new Paragraph({ children: kids(runs(c.tokens).map((x) => ({ ...x, bold: !i || x.bold }))) })] })) })) }))
        out.push(new Paragraph(''))
      }
    }
  }
  block(marked.lexer(body))
  const doc = new d.Document({
    creator: 'ゼミログ', title,
    styles: {
      default: {
        document: { run: { font: { ascii: 'Calibri', eastAsia: FONT, hAnsi: 'Calibri' }, size: 21 } },
        title: { run: { size: 34, bold: true }, paragraph: { spacing: { after: 240 } } },
        heading1: { run: { size: 27, bold: true }, paragraph: { spacing: { before: 320, after: 120 } } },
        heading2: { run: { size: 23, bold: true }, paragraph: { spacing: { before: 220, after: 100 } } },
        heading3: { run: { size: 21, bold: true }, paragraph: { spacing: { before: 160, after: 80 } } },
      },
    },
    numbering: { config: [{ reference: 'ol', levels: Array.from({ length: 9 }, (_, level) => ({ level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START, style: { paragraph: { indent: { left: 420 * (level + 1), hanging: 420 } } } })) }] },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1300, bottom: 1300, left: 1300, right: 1300 } } }, children: out }],
  })
  return d.Packer.toBlob(doc)
}

export interface Slide { title: string; items: { text: string; level: number }[] }
/** 「## 」ごとに1枚。入りきらない箇条書きは続きのスライドへ送る */
export function toSlides(body: string): { lead: string; slides: Slide[] } {
  const slides: Slide[] = []
  let lead = '', cur: Slide | null = null, sub = 0
  const add = (text: string, level: number) => { if (cur) cur.items.push({ text, level }); else lead += (lead ? '\n' : '') + text }
  const list = (l: Tokens.List, level: number) => l.items.forEach((it) => {
    add((it.task ? (it.checked ? '☑ ' : '☐ ') : '') + it.tokens.filter((t) => t.type !== 'list').map((t) => plain('tokens' in t ? t.tokens : [t])).filter(Boolean).join(' '), level)
    it.tokens.forEach((t) => { if (t.type === 'list') list(t as Tokens.List, level + 1) })
  })
  for (const t of marked.lexer(body)) {
    if (t.type === 'heading' && (t as Tokens.Heading).depth <= 2) { cur = { title: plain((t as Tokens.Heading).tokens), items: [] }; slides.push(cur); sub = 0 }
    // 小見出しの下の箇条書きは一段下げて、まとまりが分かるようにする
    else if (t.type === 'heading') { add(plain((t as Tokens.Heading).tokens), 0); sub = 1 }
    else if (t.type === 'paragraph') add(plain((t as Tokens.Paragraph).tokens), sub)
    else if (t.type === 'list') list(t as Tokens.List, sub)
    else if (t.type === 'blockquote') add(plain((t as Tokens.Blockquote).tokens), 0)
  }
  const lines = (s: string, lv: number) => Math.ceil(([...s].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0)) / (76 - lv * 6))
  const out: Slide[] = []
  for (const s of slides) {
    let page: Slide = { title: s.title, items: [] }, n = 0
    out.push(page)
    for (const it of s.items) {
      const k = lines(it.text, it.level)
      if (n + k > 9 && page.items.length) { page = { title: `${s.title}（続き）`, items: [] }; out.push(page); n = 0 }
      page.items.push(it); n += k
    }
  }
  return { lead, slides: out }
}
export async function toPptx(title: string, body: string): Promise<Blob> {
  const { default: Pptx } = await import('pptxgenjs')
  const p = new Pptx()
  p.layout = 'LAYOUT_WIDE'; p.title = title
  const INK = '15181C', BLUE = '1F5FBF'
  const { lead, slides } = toSlides(body)
  const c = p.addSlide()
  c.addText(title, { x: 0.8, y: 2.2, w: 11.7, h: 1.7, fontFace: FONT, fontSize: 36, bold: true, color: INK, valign: 'bottom', fit: 'shrink' })
  c.addText(lead, { x: 0.8, y: 4.1, w: 11.7, h: 1.6, fontFace: FONT, fontSize: 16, color: '555B63', valign: 'top' })
  slides.forEach((s, i) => {
    const q = p.addSlide()
    q.addText(s.title, { x: 0.8, y: 0.5, w: 11.7, h: 1.1, fontFace: FONT, fontSize: s.title.length > 34 ? 22 : 27, bold: true, color: INK, valign: 'middle' })
    if (s.items.length) q.addText(s.items.map((it) => ({ text: it.text, options: { bullet: { indent: 18 }, indentLevel: Math.min(3, it.level), breakLine: true, paraSpaceAfter: 9, fontSize: it.level ? 16 : 19 } })), { x: 0.8, y: 1.8, w: 11.7, h: 5, fontFace: FONT, color: INK, valign: 'top' })
    q.addText(String(i + 2), { x: 12, y: 6.95, w: 0.8, h: 0.35, fontFace: FONT, fontSize: 11, color: BLUE, align: 'right' })
  })
  return (await p.write({ outputType: 'blob' })) as Blob
}
