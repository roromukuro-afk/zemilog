/** Markdown の資料を、日本語フォントを埋め込んだ PDF にする（印刷画面を使わない） */
import { marked, type Token, type Tokens } from 'marked'
import type { PDFFont, PDFPage } from 'pdf-lib'
import { runs } from './export'

const W = 595.28, H = 841.89, MX = 56, TOP = 58, BOTTOM = 60
/** 行の先頭に置かない文字・行の末尾に置かない文字 */
const NO_HEAD = '、。，．,.・：；:;？！?!）」』】〕》〉］｝)]}ーぁぃぅぇぉっゃゅょァィゥェォッャュョ々…‥”’', NO_TAIL = '（「『【〔《〈［｛([{“‘'
interface Unit { s: string; w: number; bold: boolean; link?: string }

let fontData: Promise<ArrayBuffer> | null = null
const loadFont = () => (fontData ??= fetch(new URL('fonts/BIZUDPGothic-Regular.ttf', document.baseURI)).then((r) => { if (!r.ok) throw new Error('PDF用の文字データを取得できませんでした'); return r.arrayBuffer() }).catch((e) => { fontData = null; throw e }))

export async function toPdf(title: string, body: string, fontBytes?: ArrayBuffer | Uint8Array): Promise<Blob> {
  const [lib, fontkit, data] = await Promise.all([import('pdf-lib'), import('fontkit'), fontBytes ?? loadFont()])
  const { PDFDocument, rgb, PDFString, pushGraphicsState, popGraphicsState, setTextRenderingMode, TextRenderingMode, setLineWidth, setStrokingColor } = lib
  const doc = await PDFDocument.create()
  // pdf-lib 付属の fontkit は、使う字だけに絞るときに字形を落とすため、新しい版をつなぐ
  doc.registerFontkit({ create: (b: Uint8Array) => {
    const f = fontkit.create(b as unknown as Buffer) as unknown as { createSubset(): { encode(): Uint8Array } }
    const make = f.createSubset.bind(f)
    f.createSubset = () => { const s = make(); return Object.assign(s, { encodeStream: () => { const o = { on(ev: string, cb: (x?: Uint8Array) => void) { if (ev === 'data') cb(s.encode()); else if (ev === 'end') cb(); return o } }; return o } }) }
    return f
  } } as unknown as Parameters<typeof doc.registerFontkit>[0])
  const font: PDFFont = await doc.embedFont(data, { subset: true })
  const known = new Set(font.getCharacterSet())
  doc.setTitle(title); doc.setCreator('ゼミログ'); doc.setLanguage('ja')
  const ink = rgb(.082, .094, .11), sub = rgb(.36, .38, .4), blue = rgb(.12, .37, .75), rule = rgb(.82, .84, .83)
  let page: PDFPage = doc.addPage([W, H]), y = H - TOP
  const cache = new Map<string, number>()
  const width = (s: string, size: number) => { let n = 0; for (const c of s) { let w = cache.get(c); if (w === undefined) { w = font.widthOfTextAtSize(c, 1000) / 1000; cache.set(c, w) } n += w * size } return n }
  const clean = (s: string) => [...s.normalize('NFC').replace(/\t/g, '  ')].map((c) => (c === '\n' || known.has(c.codePointAt(0)!) ? c : c === '—' || c === '–' ? '-' : /\p{M}|\u200d|\ufe0f/u.test(c) ? '' : '□')).join('')
  const next = () => { page = doc.addPage([W, H]); y = H - TOP }
  const room = (h: number) => { if (y - h < BOTTOM) next() }

  /** 和文は1字ずつ、欧文は語ごとに折り返せる単位へ分ける */
  const units = (rs: ReturnType<typeof runs>, size: number, bold = false): (Unit | '\n')[] =>
    rs.flatMap((r) => (clean(r.text).match(/\n|[ \u3000]|[A-Za-z0-9\u00c0-\u024f'’\-_/@#%&+=~]+|[^]/gu) ?? []).map((s) => (s === '\n' ? '\n' : { s, w: width(s, size), bold: bold || !!r.bold, link: r.link })))
  const layout = (us: (Unit | '\n')[], max: number, size: number): Unit[][] => {
    const lines: Unit[][] = [[]]
    let w = 0
    const br = () => { lines.push([]); w = 0 }
    for (let u of us) {
      if (u === '\n') { br(); continue }
      if (u.w > max) { // 長い URL などは文字単位で割る
        for (const c of u.s) { const cw = width(c, size); if (w + cw > max) br(); lines[lines.length - 1].push({ ...u, s: c, w: cw }); w += cw }
        continue
      }
      const cur = lines[lines.length - 1]
      if (w + u.w > max && cur.length) {
        if (NO_HEAD.includes(u.s)) {
          // 句読点が行頭に来るときは、直前の1単位ごと次の行へ送る
          const carry: Unit[] = []
          while (cur.length > 1 && (carry.length === 0 || NO_HEAD.includes(carry[0].s) || NO_TAIL.includes(cur[cur.length - 1].s))) carry.unshift(cur.pop()!)
          br(); for (const c of carry) { lines[lines.length - 1].push(c); w += c.w }
        } else {
          const carry: Unit[] = []
          while (cur.length > 1 && NO_TAIL.includes(cur[cur.length - 1].s)) carry.unshift(cur.pop()!)
          br(); for (const c of carry) { lines[lines.length - 1].push(c); w += c.w }
          if (u.s === ' ') continue
        }
      }
      if (u.s === ' ' && !lines[lines.length - 1].length) continue
      lines[lines.length - 1].push(u); w += u.w
    }
    return lines.filter((l, i) => l.length || i < lines.length - 1)
  }
  const drawLine = (line: Unit[], x: number, base: number, size: number, color = ink) => {
    for (let i = 0; i < line.length;) {
      let j = i, s = '', w = 0
      while (j < line.length && line[j].bold === line[i].bold && line[j].link === line[i].link) { s += line[j].s; w += line[j].w; j++ }
      const c = line[i].link ? blue : color
      // 太字は同じ字形の縁取りで表す（フォントを2つ読み込まずに済む）
      if (line[i].bold) page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.FillAndOutline), setLineWidth(size * .032), setStrokingColor(c))
      page.drawText(s, { x, y: base, size, font, color: c })
      if (line[i].bold) page.pushOperators(popGraphicsState())
      const href = line[i].link
      if (href && /^https?:/.test(href)) {
        const a = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [x, base - 2, x + w, base + size], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(encodeURI(decodeURI(href))) } }))
        page.node.addAnnot(a)
      }
      x += w; i = j
    }
  }
  const text = (rs: ReturnType<typeof runs>, o: { size?: number; x?: number; lead?: number; after?: number; bold?: boolean; color?: typeof ink; first?: (base: number) => void }) => {
    const size = o.size ?? 10.5, x = o.x ?? MX, lead = size * (o.lead ?? 1.75)
    layout(units(rs, size, o.bold), W - MX - x, size).forEach((l, i) => { room(lead); y -= lead; const base = y + lead * .28; if (!i) o.first?.(base); drawLine(l, x, base, size, o.color) })
    y -= o.after ?? 0
  }
  const list = (l: Tokens.List, depth: number) => l.items.forEach((it, i) => {
    const x = MX + 16 + depth * 16, heads = it.tokens.filter((t) => t.type !== 'list')
    const mark = (base: number) => {
      if (it.task) {
        page.drawRectangle({ x: x - 14, y: base - 1, width: 8.5, height: 8.5, borderColor: ink, borderWidth: .8 })
        if (it.checked) { page.drawLine({ start: { x: x - 12.4, y: base + 3 }, end: { x: x - 10.4, y: base + 1 }, thickness: 1.1, color: ink }); page.drawLine({ start: { x: x - 10.4, y: base + 1 }, end: { x: x - 6.8, y: base + 6 }, thickness: 1.1, color: ink }) }
      } else if (l.ordered) { const s = `${Number(l.start || 1) + i}.`; page.drawText(s, { x: x - 5 - width(s, 10.5), y: base, size: 10.5, font, color: ink }) }
      else if (depth % 2) page.drawCircle({ x: x - 8, y: base + 3.8, size: 1.5, borderColor: ink, borderWidth: .7 })
      else page.drawCircle({ x: x - 8, y: base + 3.8, size: 1.6, color: ink })
    }
    text(heads.flatMap((t) => runs('tokens' in t ? t.tokens : [t])), { x, after: 2, lead: 1.65, first: mark })
    it.tokens.forEach((t) => { if (t.type === 'list') list(t as Tokens.List, depth + 1) })
  })
  const table = (t: Tokens.Table) => {
    const n = t.header.length, cw = (W - MX * 2) / n, size = 9
    for (const [k, r] of [t.header, ...t.rows].entries()) {
      const cells = r.map((c) => layout(units(runs(c.tokens), size, !k), cw - 12, size)), h = Math.max(1, ...cells.map((c) => c.length)) * size * 1.6 + 9
      room(h)
      if (!k) page.drawRectangle({ x: MX, y: y - h, width: cw * n, height: h, color: rgb(.953, .957, .949) })
      cells.forEach((c, i) => { page.drawRectangle({ x: MX + i * cw, y: y - h, width: cw, height: h, borderColor: rule, borderWidth: .7 }); c.forEach((l, j) => drawLine(l, MX + i * cw + 6, y - 5 - size * 1.6 * (j + 1) + size * .45, size)) })
      y -= h
    }
    y -= 10
  }
  const block = (ts: Token[], quote = 0) => {
    for (const t of ts) {
      if (t.type === 'heading') {
        const d = Math.max(2, (t as Tokens.Heading).depth), size = d === 2 ? 14 : d === 3 ? 11.8 : 10.8
        // 見出しだけがページの最後に残らないよう、続く2行ぶんの場所も確かめる
        y -= d === 2 ? 14 : 8; if (y - size * 1.6 - 40 < BOTTOM) next()
        text(runs((t as Tokens.Heading).tokens), { size, bold: true, lead: 1.55, after: d === 2 ? 5 : 3 })
      } else if (t.type === 'paragraph') {
        const from = y, pg = page
        text(runs((t as Tokens.Paragraph).tokens), { x: MX + quote * 12, after: 6, color: quote ? sub : ink })
        if (quote && pg === page) page.drawLine({ start: { x: MX + 3, y: from }, end: { x: MX + 3, y: y + 6 }, thickness: 1.6, color: rule })
      } else if (t.type === 'list') { list(t as Tokens.List, 0); y -= 5 }
      else if (t.type === 'blockquote') block((t as Tokens.Blockquote).tokens, quote + 1)
      else if (t.type === 'table') table(t as Tokens.Table)
      else if (t.type === 'code') text([{ text: (t as Tokens.Code).text }], { size: 9, x: MX + 8, after: 8, lead: 1.5 })
      else if (t.type === 'hr') { room(16); y -= 8; page.drawLine({ start: { x: MX, y }, end: { x: W - MX, y }, thickness: .7, color: rule }); y -= 8 }
    }
  }
  text([{ text: title }], { size: 18, bold: true, lead: 1.45, after: 12 })
  block(marked.lexer(body))
  const all = doc.getPages()
  all.forEach((p, i) => { const s = `${i + 1} / ${all.length}`; p.drawText(s, { x: (W - width(s, 8.5)) / 2, y: 30, size: 8.5, font, color: sub }) })
  return new Blob([(await doc.save()) as Uint8Array<ArrayBuffer>], { type: 'application/pdf' })
}
