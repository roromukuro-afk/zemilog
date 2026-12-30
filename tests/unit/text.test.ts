import { describe, expect, it } from 'vitest'
import { applyRules, findSuspects, learnable, replacements, stripFillers, tidy } from '../../src/lib/text'

describe('tidy: 実際の認識結果に出た句読点のずれを直す', () => {
  it.each([
    ['そこが今日の論点で、すねナッジの透明性をどう確保する？かという問題だと思います。', 'そこが今日の論点ですね、ナッジの透明性をどう確保するかという問題だと思います。'],
    ['ありがとうござ。います、サンプルサイズをどうするかは、', 'ありがとうございます。サンプルサイズをどうするかは、'],
    ['守られて いると考えて、います、いつでも設定を変更できる からです。', '守られていると考えています、いつでも設定を変更できるからです。'],
    ['可能性があるということで、すね。', '可能性があるということですね。'],
    ['そうで、すねでは。今日はここまでにします。', 'そうですね。では、今日はここまでにします。'],
    ['学生で、すぐに始めた。それで、したがって、', '学生で、すぐに始めた。それで、したがって、'],
    ['deep learning の話です', 'deep learning の話です'],
  ])('%s', (a, b) => expect(tidy(a)).toBe(b))
})
describe('修正の学習', () => {
  it('複合語まで広げて、短すぎる規則を作らない', () => {
    expect(replacements('確かに外敵妥当性の問題があります', '確かに外的妥当性の問題があります')[0]).toMatchObject({ wrong: '外敵妥当性', right: '外的妥当性' })
    expect(replacements('第三回の自主済みを始めます', '第三回の自主ゼミを始めます')[0]).toMatchObject({ wrong: '自主済み', right: '自主ゼミ' })
    expect(replacements('今日はナッチと自己決定', '今日はナッジと自己決定')[0]).toMatchObject({ wrong: 'ナッチ', right: 'ナッジ' })
  })
  it('複数箇所を別々に取り出す', () => {
    const r = replacements('週末期医療の先考研究を読む', '終末期医療の先行研究を読む')
    expect(r.map((x) => [x.wrong, x.right])).toEqual([['週末期医療', '終末期医療'], ['先考研究', '先行研究']])
  })
  it('助詞や句読点だけの修正は学習対象にしない', () => {
    for (const r of replacements('これが問題です', 'これは問題です')) expect(learnable(r)).toBe(false)
    for (const r of replacements('そうです、はい', 'そうです。はい')) expect(learnable(r)).toBe(false)
  })
  it('規則の適用は二重置換せず、低信頼の位置もずらす', () => {
    const r = applyRules('ナッチの先考研究と敵の話', [[0, 3], [9, 10]], [{ wrong: 'ナッチ', right: 'ナッジ理論' }, { wrong: '先考研究', right: '先行研究' }])
    expect(r.text).toBe('ナッジ理論の先行研究と敵の話')
    expect(r.low).toEqual([[11, 12]])
    expect(r.used).toHaveLength(2)
    expect(applyRules('ナッジ理論です', [], [{ wrong: 'ナッジ', right: 'ナッジ理論' }]).text).toBe('ナッジ理論です')
  })
})
describe('不自然な箇所の検出', () => {
  it('用語集とわずかに違う語を指摘する', () => {
    const s = findSuspects('確かに外敵妥当性の問題と、ロイベンスタインの研究があります。', [], ['外的妥当性', 'ロエベンスタイン', 'ナッジ'])
    expect(s.map((x) => [x.right, x.kind])).toEqual([['外的妥当性', 'term'], ['ロエベンスタイン', 'term']])
  })
  it('正しい用語は指摘しない', () => {
    expect(findSuspects('外的妥当性とナッジの透明性', [], ['外的妥当性', 'ナッジ'])).toEqual([])
  })
  it('低信頼の1文字は語のまとまりへ広げる', () => {
    const t = '日本で追出する必要'
    const s = findSuspects(t, [[4, 5]], [])
    expect(t.slice(s[0].start, s[0].end)).toBe('追出')
  })
  it('繰り返しを見つける', () => {
    expect(findSuspects('それはそれはそれは大事です', [], [])[0]).toMatchObject({ kind: 'repeat', right: 'それは' })
  })
})
it('フィラー除去', () => expect(stripFillers('えーと、ナッジはあのー、大事です')).toBe('ナッジは大事です'))
