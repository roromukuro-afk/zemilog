import { expect, it } from 'vitest'
import { boxes, crop, decode, layout, parseDict, type Box, type Line } from '../../src/engine/ocr'
const box = (x: number, y: number, w: number, h: number): Box => ({ p: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], w, h })
const line = (text: string, b: Box): Line => ({ text, score: 1, box: b })
it('傾いた帯を、傾いたまま一つの枠として見つける', () => {
  const W = 200, H = 120, m = new Float32Array(W * H), t = .15
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const u = (x - 100) * Math.cos(t) + (y - 60) * Math.sin(t), v = -(x - 100) * Math.sin(t) + (y - 60) * Math.cos(t); if (Math.abs(u) < 70 && Math.abs(v) < 6) m[y * W + x] = .9 }
  const b = boxes(m, W, H); expect(b).toHaveLength(1); expect(Math.atan2(b[0].p[1][1] - b[0].p[0][1], b[0].p[1][0] - b[0].p[0][0])).toBeCloseTo(t, 1); expect(b[0].w).toBeGreaterThan(140); expect(b[0].h).toBeLessThan(34) // 太さ約14に、外側へ広げる分（約8×2）を足した大きさ
  m.fill(.4, 0, 400); expect(boxes(m, W, H)).toHaveLength(1) // 自信の低い所は拾わない
})
it('縦に長い枠は、左に倒して横長で切り出す', () => {
  const im = { w: 20, h: 100, data: new Uint8ClampedArray(20 * 100 * 4) }; for (let y = 0; y < 50; y++) for (let x = 0; x < 20; x++) im.data[(y * 20 + x) * 4] = 255
  const c = crop(im, box(0, 0, 20, 100)); expect([c.w, c.h]).toEqual([100, 20]); expect(c.data[(10 * 100 + 10) * 4]).toBe(255); expect(c.data[(10 * 100 + 90) * 4]).toBe(0) // 上が左に来る
})
it('同じ高さは1行につなぎ、縦書きは右から読む', () => {
  expect(layout([line('右', box(200, 12, 80, 20)), line('下', box(0, 60, 80, 20)), line('左', box(0, 10, 80, 20))])).toBe('左　右\n下')
  expect(layout([line('二行目', box(0, 0, 20, 100)), line('一行目', box(50, 0, 20, 100))])).toBe('一行目\n二行目')
})
it('文字の一覧を読み、重なりと空きを除いて文字列にする', () => {
  const d = parseDict("PostProcess:\n  character_dict:\n  - あ\n  - ''''\n  - \"\\\"\"\n  - '1'\n"); expect(d).toEqual(['', 'あ', "'", '"', '1', ' '])
  const f = (ids: number[]) => Float32Array.from(ids.flatMap((i) => Array.from({ length: 6 }, (_, k) => (k === i ? .9 : .02)))); expect(decode(f([1, 1, 0, 1, 4, 4]), 6, 6, d).text).toBe('ああ1')
})
