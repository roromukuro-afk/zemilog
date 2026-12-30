/** AIなしで動く用語抽出・共起・論点の推定 */
import type { NodeType, Utterance } from '../db/schema'
import { script } from '../lib/text'

const STOP = new Set(('今日 今回 前回 次回 今度 最初 最後 自分 私 僕 俺 皆 皆さん 私たち 僕たち 話 感じ 部分 意味 問題 場合 必要 可能 可能性 結果 以上 以下 一つ 二つ 三つ 本当 全部 全体 普通 結構 多分 絶対 一番 時間 時点 大丈夫 質問 回答 意見 議論 内容 方法 研究 論文 資料 先生 賛成 反対 確認 準備 予定 来週 今週 先週 来月 今月 先月 午前 午後 明日 昨日 一方 他 例 他方 点 方 人 事 物 時 所 為 中 上 下 前 後 間 際 的 性 化 者 本 二人 三人 一人 理由 関係 状態 状況 対象 部分的 個人 個人的 基本 基本的 具体 具体的 話者 ここ そこ どこ これ それ あれ ちょっと かなり とりあえず ページ スライド ポイント イメージ パターン ケース タイプ レベル データ テーマ 自主 ゼミ 自主ゼミ 十本 お話 感想 出席 皆様 早め 報告 説明 比較 考慮 検討 使用 利用 実施 作成 影響 変化 存在 注目 理解 参加 本人 同様 十分 有名 重要 大切 簡単 複雑 特徴 目的 視点 観点 立場 役割').split(' '))
const RUN = /[\u3400-\u9fff々〆]+(?:的(?=[\u3400-\u9fff]))?[\u3400-\u9fff々〆]*|[\u30a1-\u30ffー]{2,}(?:[・＝][\u30a1-\u30ffー]{2,})*|[A-Za-z][A-Za-z0-9\-]{1,}(?: [A-Z][A-Za-z0-9\-]+)*/g
const MIXED = /(?:[\u3400-\u9fff々]+|[\u30a1-\u30ffー]{2,}|[A-Za-z][A-Za-z0-9\-]+){2,}/g

export function candidates(text: string): string[] {
  const out: string[] = []
  const push = (s: string) => {
    s = s.replace(/^(?:本|各|当|約|第|前|次|今|同|諸|全|毎|又|或|其)(?=[\u3400-\u9fff]{3,})/, '').replace(/(?:以外|以上|以下|自体|同士|全般|側|等|時|後|前|中|上|下|内|間|用|別|毎|達|的)$/, (m) => (s.length - m.length >= 2 ? '' : m))
    if (s.length < 2 || s.length > 20 || STOP.has(s) || /^[〇一二三四五六七八九十百千万第回目番本個件年月日時分秒人\d]+$/.test(s) || /^[a-z]{1,3}$/.test(s)) return
    out.push(s)
  }
  const span: [number, number][] = []
  for (const m of text.matchAll(MIXED)) {
    // 字種が混ざった複合語（例: デフォルト設定）だけをここで拾う
    if (new Set([...m[0]].map(script)).size < 2) continue
    span.push([m.index!, m.index! + m[0].length]); push(m[0])
  }
  for (const m of text.matchAll(RUN)) {
    if (span.some(([x, y]) => m.index! >= x && m.index! < y)) continue
    let w = m[0]
    // 「読んだ」「面白い」のような活用語の語幹を名詞と取り違えない
    if (script(w.at(-1)!) === 'kanji' && /^[んいうえきくけこっみめむりるれろわまばべぶげつ]/.test(text.slice(m.index! + w.length))) w = w.slice(0, -1)
    push(w)
  }
  return out
}
export interface TermStat { term: string; count: number; score: number; utt: number[] }
/** 出現回数・長さ・含まれる複合語から重要度を出す（C-value の考え方） */
export function extractTerms(texts: string[], limit = 40, boost: string[] = []): TermStat[] {
  const at = new Map<string, number[]>()
  texts.forEach((t, i) => { for (const c of candidates(t)) at.set(c, [...(at.get(c) ?? []), i]) })
  for (const b of boost) if (b.length >= 2) {
    const hits = texts.flatMap((t, i) => Array(t.split(b).length - 1).fill(i) as number[])
    if (hits.length) at.set(b, hits)
  }
  const all = [...at.keys()]
  const stats = all.map((term) => {
    const utt = at.get(term)!
    const longer = all.filter((o) => o !== term && o.includes(term))
    const nested = longer.reduce((s, o) => s + at.get(o)!.length, 0)
    const len = /[\u30a0-\u30ffA-Za-z]/.test(term) ? 1 + Math.log2(1 + term.length / 2.2) : Math.log2(1 + term.length)
    const count = utt.length
    const base = longer.length ? Math.max(0, count - nested / longer.length / 2) : count
    return { term, count, utt: [...new Set(utt)], score: len * base * (boost.includes(term) ? 3 : 1) }
  })
  return stats.filter((s) => s.count >= 2 || s.term.length >= 4 || boost.includes(s.term)).sort((a, b) => b.score - a.score).slice(0, limit)
}
/** 近い発言に一緒に現れる語どうしを結ぶ（NPMI） */
export function cooccur(terms: TermStat[], n: number, window = 1, limit = 60) {
  const near = (t: TermStat) => { const s = new Set<number>(); t.utt.forEach((u) => { for (let d = 0; d <= window; d++) if (u + d < n) s.add(u + d) }); return s }
  const sets = terms.map(near)
  const N = Math.max(2, n)
  const out: { a: string; b: string; w: number }[] = []
  for (let i = 0; i < terms.length; i++) for (let j = i + 1; j < terms.length; j++) {
    if (terms[i].term.includes(terms[j].term) || terms[j].term.includes(terms[i].term)) continue
    let c = 0
    sets[i].forEach((u) => { if (sets[j].has(u)) c++ })
    if (!c) continue
    const p = c / N, pa = sets[i].size / N, pb = sets[j].size / N
    const w = p >= 1 ? 1 : Math.log(p / (pa * pb)) / -Math.log(p)
    if (w > 0.12) out.push({ a: terms[i].term, b: terms[j].term, w: w * (1 + Math.log2(c)) })
  }
  return out.sort((x, y) => y.w - x.w).slice(0, limit)
}

const CUES: [NodeType, RegExp][] = [
  ['todo', /(来週|次回|今度|後で|あとで|まで)[^。]*(おき|作|調べ|まとめ|準備|提出|送|読ん|集め|書)|宿題|(作|調べ|まとめ|準備し|送っ|読んで|書いて)(て)?おき(ます|ましょう)|(私|僕|自分)が(やり|担当)/],
  ['decision', /(ことに(し|決め|なり)(ま|よ|た)|に決まり|決定(です|しま)|で(いき|進め)ましょう|合意)/],
  ['issue', /(論点|争点|問題は|課題は|どう(すべき|考え|確保|扱|定義|評価)[^。]*(か|問題))/],
  ['question', /(でしょうか|ですか|ますか|んですか|かな|のか|[？?])[。？?]?$|(どの|なぜ|どうして|何が)[^。]*(か)[。？?]?$/],
  ['counter', /^(でも|ただ|しかし|とはいえ|いや|逆に|一方で)|(とは限ら|言えない|疑問|反対|違うと思)/],
  ['evidence', /(報告|実証|実験|データ|調査|結果|統計|先行研究|論文では|によると|によれば)[^。]*(です|ます|ました|ある|た|いう)/],
  ['open', /(分から(ない|なかった)|わから(ない|なかった)|未解決|保留|検討が必要|必要があり)/],
  ['claim', /(と思い|と考え|べき|はず|だと言え|つまり|ということ|重要)/],
]
export function classify(sentence: string): NodeType | null {
  const s = sentence.trim()
  if (s.replace(/[、。？！\s]/g, '').length < 8) return null
  for (const [t, re] of CUES) if (re.test(s)) return t
  return null
}
export interface Draft { type: NodeType; text: string; utts: number[]; children: Draft[] }
/** 手がかり語から論点の木の下書きを作る。問いかけと論点を親に、続く発言をぶら下げる */
export function draftStructure(utts: Pick<Utterance, 'text'>[]): Draft[] {
  const roots: Draft[] = []
  const todo: Draft[] = [], decided: Draft[] = []
  let cur: Draft | null = null
  utts.forEach((u, i) => {
    for (const s of u.text.split(/(?<=[。？！?!])/)) {
      const type = classify(s)
      if (!type) continue
      const d: Draft = { type, text: s.trim().replace(/。$/, ''), utts: [i], children: [] }
      if (type === 'todo') { todo.push(d); continue }
      if (type === 'decision') { decided.push(d); cur = null; continue }
      if (type === 'issue' || (type === 'question' && (!cur || cur.children.length >= 6))) { roots.push(d); cur = d; continue }
      if (cur) cur.children.push(d)
      else { cur = { type: 'issue', text: '冒頭の議論', utts: [i], children: [d] }; roots.push(cur) }
    }
  })
  return [...roots, ...decided, ...todo]
}
