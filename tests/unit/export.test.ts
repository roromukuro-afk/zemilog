import { strFromU8, unzipSync } from 'fflate'
import { expect, it } from 'vitest'
import { toDocx, toSlides } from '../../src/lib/export'
const md = 'リード文\n\n## 宿題\n\n- [ ] 質問紙を**作る**\n- [x] 完了\n\n## 議論\n\n### 論点A\n\n- 主張\n  - 根拠\n'
it('スライド: 見出しごとに分け、小見出しの下を一段下げる', () => {
  const { lead, slides } = toSlides(md)
  expect(lead).toBe('リード文'); expect(slides.map((s) => s.title)).toEqual(['宿題', '議論'])
  expect(slides[0].items.map((i) => i.text)).toEqual(['☐ 質問紙を作る', '☑ 完了']); expect(slides[1].items).toEqual([{ text: '論点A', level: 0 }, { text: '主張', level: 1 }, { text: '根拠', level: 2 }])
  expect(toSlides('## 長い\n\n' + Array.from({ length: 24 }, (_, i) => `- 項目${i}`).join('\n')).slides.length).toBeGreaterThan(2)
})
it('Word: チェックの印が二重にならない', async () => {
  const x = strFromU8(unzipSync(new Uint8Array(await (await toDocx('題', md)).arrayBuffer()))['word/document.xml'])
  expect(x).toContain('☐'); expect(x).not.toContain('[ ]'); expect(x).toContain('論点A')
})
