import fs from 'node:fs'
import { expect, it } from 'vitest'
import { toPdf } from '../../src/lib/pdf'
const font = fs.readFileSync(new URL('../../public/fonts/BIZUDPGothic-Regular.ttf', import.meta.url))
it('PDF: 使った字の字形がすべて埋め込まれ、長い文書は改ページする', async () => {
  const fontkit = await import('fontkit'), { PDFDocument, PDFRawStream, decodePDFRawStream, PDFName } = await import('pdf-lib')
  const text = '議事録の決定事項と宿題、外的妥当性。'
  const pdf = await PDFDocument.load(new Uint8Array(await (await toPdf('題', `## 見出し\n\n${text}\n\n${'本文の段落です。\n\n'.repeat(80)}`, font)).arrayBuffer()))
  expect(pdf.getPageCount()).toBeGreaterThan(1)
  const file = pdf.context.enumerateIndirectObjects().map(([, o]) => o).find((o) => o instanceof PDFRawStream && o.dict.has(PDFName.of('Length1')) || o instanceof PDFRawStream && o.contents.length > 5000)
  const f = fontkit.create(Buffer.from(decodePDFRawStream(file as InstanceType<typeof PDFRawStream>).decode())) as unknown as { numGlyphs: number; getGlyph(i: number): { path: { commands: unknown[] } } }
  let empty = 0
  for (let i = 1; i < f.numGlyphs; i++) if (!f.getGlyph(i).path.commands.length) empty++
  expect(f.numGlyphs).toBeGreaterThan(20); expect(empty).toBeLessThanOrEqual(1) // 空白だけは字形がない
}, 20000)
