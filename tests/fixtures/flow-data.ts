/** 議論の変遷と文献レビューの見本。発言も論文もすべて架空 */
import { db, type Recording, type Utterance } from '../../src/db/schema'
import { addPage, emptyRef, newRecording } from '../../src/db/ops'
import { putBin } from '../../src/db/bin'
import { PAGE } from '../../src/lib/files'
export const TALK: [string, string, [string, string][]][] = [
  ['第1回 ナッジの問題意識', '2026-12-01T10:00:00+09:00', [
    ['田中', '今日の論点は、ナッジの仕組みを本人に説明すると効果が下がるかどうかという問題です。'], ['佐藤', '説明されると反発が起きるので、効果は下がるはずだと思います。'], ['鈴木', 'でも、反発が起きるとは限らないですよね。'],
    ['田中', 'ナッジは自己決定を損なうのか、という論点も残っています。'], ['鈴木', '選択の自由が残っているなら自己決定は守られていると考えています。'], ['佐藤', '来週までに説明の効果を調べた論文を探しておきます。']]],
  ['第2回 透明性の実証研究', '2026-12-08T10:00:00+09:00', [
    ['佐藤', '論文では、ナッジを事前に説明しても効果はほとんど下がらないという結果が報告されていました。'], ['佐藤', '前は説明すると効果が下がると思っていましたけど、考えが変わりました。'], ['田中', 'ナッジの仕組みを説明すると効果が下がるか、という論点はどう考えますか。'],
    ['鈴木', 'ただ、その実験は海外の患者が対象なので、日本でも同じかは分からないです。'], ['田中', '外的妥当性はどう確保するかという問題ですね。']]],
  ['第3回 調査の設計', '2026-12-15T10:00:00+09:00', [
    ['田中', '外的妥当性をどう確保するかという論点から始めます。'], ['鈴木', '日本の大学生を対象に、説明ありと説明なしの条件を比べる調査が必要だと思います。'], ['佐藤', '質問紙の分量は見直した方がいいですね。最初は20問で考えていたんですが、多すぎました。'],
    ['田中', 'では、説明ありと説明なしの二つの条件を比べることにしましょう。'], ['鈴木', '質問紙の案は来週までに作っておきます。']]],
]
export const PAPERS = [
  { id: 'pA', title: '説明つきナッジの効果に関する実験的検討', authors: ['架空, 一郎', '見本, 花子'], year: '2015', pages: ['説明つきナッジの効果に関する実験的検討\n要約\n本研究は、ナッジの仕組みを事前に説明したときに効果が変わるかを明らかにすることを目的とする。', '方法\n患者182名を無作為に3群に分け、事前指示書の初期設定を変えた実験を行った。', '結果\n事前に説明した群でも、初期設定の効果に有意な低下は見られなかった。\n\n考察\n本研究の限界として、対象が一つの病院の患者に限られる点が挙げられる。'] },
  { id: 'pB', title: '大学食堂における透明なナッジの検証', authors: ['見本, 花子'], year: '2019', pages: ['大学食堂における透明なナッジの検証\nナッジの透明性が利用者の選択と納得感に及ぼす影響を検討することを目的とした。', '大学生412名を対象に、掲示の有無を変えた調査を実施した。', '透明性を高めた条件では、効果がわずかに弱まることが示された。今後の課題として、長期の効果の検証が残る。', '引用文献\n架空一郎・見本花子（2015）「説明つきナッジの効果に関する実験的検討」『架空心理学研究』'] },
  { id: 'pC', title: 'ナッジと自己決定をめぐる倫理的考察', authors: ['仮名, 次郎'], year: '2021', pages: [], abstract: '' },
]
export async function seedFlow() {
  const page = await addPage(null, 'ナッジの透明性'); await db.pages.update(page, { body: 'ナッジの仕組みを説明すると、効果と納得感はどう変わるか。' })
  const child = await addPage(page, '調査の設計'), recs: Recording[] = []
  for (const [i, [title, at, talk]] of TALK.entries()) {
    const names = [...new Set(talk.map((t) => t[0]))], r = newRecording({ id: `f${i + 1}`, title, pageId: i === 2 ? child : page, duration: talk.length * 10, createdAt: Date.parse(at), asr: 'done', speakers: names.map((name, k) => ({ id: `S${k + 1}`, name, color: k, seconds: 20 })) })
    await db.recordings.add(r); recs.push(r)
    await db.utterances.bulkAdd(talk.map(([who, text], k): Utterance => ({ id: `${r.id}u${k}`, recordingId: r.id, start: k * 10, end: k * 10 + 9, spk: `S${names.indexOf(who) + 1}`, text, raw: text, low: [] })))
  }
  await db.marks.add({ id: 'fm', recordingId: 'f2', t: 14, kind: 'bookmark', label: '考えが変わった', text: '', createdAt: 1 })
  for (const p of PAPERS) {
    const file = p.pages.length ? `${p.id}-f` : ''
    if (file) { await db.files.add({ id: file, name: `${p.title}.pdf`, mime: 'application/pdf', size: 3, text: p.pages.join(PAGE), createdAt: 1 }); await putBin(file, new Blob(['pdf'])) }
    await db.refs.add(emptyRef({ id: p.id, title: p.title, authors: p.authors, year: p.year, pageIds: [page], fileIds: file ? [file] : [] }))
  }
  return { page, child, recs }
}
