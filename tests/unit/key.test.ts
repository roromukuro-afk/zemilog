import { expect, it } from 'vitest'
import { pickModel, readKey } from '../../src/ai/key'
it('コピーした文字から、どちらのキーかを見分ける', () => {
  const g = 'AIza' + 'a1_-Z'.repeat(7), c = 'sk-ant-api03-' + 'x'.repeat(40)
  expect(readKey(` ${g}\n`)).toEqual({ kind: 'gemini', key: g }); expect(readKey(`APIキー: ${g} です`)).toEqual({ kind: 'gemini', key: g }); expect(readKey(c)).toEqual({ kind: 'claude', key: c })
  expect(readKey('AQ.' + 'Ab8_x'.repeat(9))?.kind).toBe('gemini')
  for (const x of ['', '明日の会議は午後3時からです。資料をコピーして、受付に置いてください。', 'https://aistudio.google.com/apikey', 'sk-' + 'a'.repeat(48)]) expect(readKey(x)).toBeNull()
})
it('既定のモデルが使えないキーでは、使える新しいものを選ぶ', () => {
  expect(pickModel('gemini-flash-latest', ['gemini-flash-latest', 'x'])).toBe('gemini-flash-latest'); expect(pickModel('gone', ['gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-image'])).toBe('gemini-3.5-flash'); expect(pickModel('a', [])).toBe('a')
})
