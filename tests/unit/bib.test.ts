import { expect, it, vi } from 'vitest'
import { cite, findArxiv, findDoi, lookup, parseBibtex, shortCite, toBibtex } from '../../src/lib/bib'
import { emptyRef } from '../../src/db/ops'
import 'fake-indexeddb/auto'
const src = `@article{loewenstein2015, title={Warning: You are about to be {N}udged}, author={Loewenstein, George and Bryce, Cindy and Hagmann, David}, journal={Behavioral Science \\& Policy}, year=2015, volume={1}, number={1}, pages={35--42}, doi={10.1353/bsp.2015.0000}}
@book{ohtake, title = "行動経済学の使い方", author = {大竹 文雄}, publisher={岩波書店}, year={2019}}`
it('BibTeX を往復できる', () => {
  const m = parseBibtex(src)
  expect(m).toHaveLength(2)
  expect(m[0]).toMatchObject({ title: 'Warning: You are about to be Nudged', container: 'Behavioral Science & Policy', year: '2015', pages: '35-42', type: 'article' })
  expect(m[0].authors).toHaveLength(3)
  const again = parseBibtex(toBibtex(m.map((x) => emptyRef(x))))
  expect(again[0]).toMatchObject({ title: m[0].title, doi: m[0].doi, pages: '35-42', citeKey: 'loewenstein2015' })
})
it('引用表記', () => {
  const [a, b] = parseBibtex(src).map((x) => emptyRef(x))
  expect(cite(a)).toBe('Loewenstein, G., Bryce, C., & Hagmann, D. (2015). Warning: You are about to be Nudged. Behavioral Science & Policy, 1(1), 35-42. https://doi.org/10.1353/bsp.2015.0000')
  expect(cite(b)).toBe('大竹 文雄（2019）『行動経済学の使い方』、岩波書店。')
  expect(shortCite(a)).toBe('Loewenstein et al. 2015')
})
it('識別子を見つける', () => {
  expect(findDoi('see https://doi.org/10.1038/nature14539.')).toBe('10.1038/nature14539')
  expect(findArxiv('https://arxiv.org/pdf/1706.03762v7')).toBe('1706.03762')
})
it('Crossref の応答を読み、失敗時は次の提供元へ回す', async () => {
  vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    if (String(u).includes('crossref')) return new Response(JSON.stringify({ message: { type: 'journal-article', title: ['Deep learning'], author: [{ family: 'LeCun', given: 'Yann' }], issued: { 'date-parts': [[2015, 5]] }, 'container-title': ['Nature'], volume: '521', page: '436-444', DOI: '10.1038/nature14539' } }))
    return new Response('', { status: 404 })
  }))
  expect(await lookup('10.1038/nature14539')).toMatchObject({ title: 'Deep learning', authors: ['LeCun, Yann'], year: '2015', container: 'Nature' })
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
  expect(await lookup('10.1038/nature14539')).toMatchObject({ doi: '10.1038/nature14539' })
  expect(await lookup('https://example.com/a/some-article.html')).toMatchObject({ type: 'web', title: 'some article' })
  vi.unstubAllGlobals()
})

it('CiNii の書誌情報を読む（和名の誌名・カンマ入りの和名・号だけの雑誌）', async () => {
  const { fromCinii } = await import('../../src/lib/bib')
  const m = fromCinii({ title: '「権利の本性」からナッジへ', 'dc:creator': '大屋, 雄裕', 'dc:type': 'Article', 'prism:publicationName': 'NBL', 'prism:number': '1100', 'prism:startingPage': '12', 'prism:endingPage': '15', 'prism:publicationDate': '2017-06-15', 'dc:identifier': [{ '@type': 'cir:DOI', '@value': '10.1/x' }] })
  expect(cite(emptyRef(m))).toBe('大屋 雄裕（2017）「「権利の本性」からナッジへ」『NBL』1100号、pp. 12-15、https://doi.org/10.1/x。')
})
it('日本の学会誌は、CiNii の日本語の著者名を優先し、だめなら Crossref の原題を使う', async () => {
  const cr = { message: { title: ['Mental sweating'], 'original-title': ['把握動作直前の精神性発汗'], author: [{ family: 'Yamamoto', given: 'Naohiro' }], abstract: 'abs', DOI: '10.4992/a.1' } }
  const on = (cinii: boolean) => vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).includes('crossref') ? new Response(JSON.stringify(cr)) : cinii && String(u).includes('nii') ? new Response(JSON.stringify({ items: [{ title: '把握動作直前の精神性発汗', 'dc:creator': ['山本 直宏'], 'prism:publicationName': '心理学研究' }] })) : new Response('', { status: 500 }))))
  on(true); expect(await lookup('10.4992/a.1')).toMatchObject({ title: '把握動作直前の精神性発汗', authors: ['山本 直宏'], container: '心理学研究', abstract: 'abs' })
  on(false); expect(await lookup('10.4992/a.1')).toMatchObject({ title: '把握動作直前の精神性発汗', authors: ['Yamamoto, Naohiro'] }); vi.unstubAllGlobals()
})
it('DOIのないPDF: 題名が同じ文献だけを採り、似ているだけの別の論文は採らない', async () => {
  const { sameTitle, findByTitle } = await import('../../src/lib/bib'), t = 'Trace-based Just-in-Time Type Specialization for Dynamic Languages'
  for (const [a, b] of [[t, 'Trace-based just-in-time type specialization for dynamic languages'], ['ナッジと自己決定援助', 'ナッジと自己決定援助 '], ['Overview of the Technology Acceptance Model', 'Overview of the Technology Acceptance Model: Origins, Developments and Future Directions'], ['Warning : You are about to be nudged', 'Warning: You Are About to Be Nudged']]) expect(sameTitle(a, b), a).toBe(true)
  for (const [a, b] of [['技術受容モデルの拡張に関する研究', '技術受容モデルの検証に関する研究'], [t, 'Type Specialization for Dynamic Languages'], ['ナッジ', 'ナッジと自己決定'], ['Introduction', 'Introduction to Statistical Learning'], ['A survey of trust in automation I', 'A survey of trust in aviation I']]) expect(sameTitle(a, b), `${a} / ${b}`).toBe(false)
  vi.stubGlobal('fetch', vi.fn(async (u: string) => new Response(JSON.stringify(u.includes('crossref') ? { message: { items: [{ title: ['Type systems for dynamic languages'], DOI: '10.1/no' }, { title: [t], DOI: '10.1145/1542476.1542528', author: [{ family: 'Gal', given: 'Andreas' }], issued: { 'date-parts': [[2009]] } }] } } : { items: [] }))))
  expect(await findByTitle(t)).toMatchObject({ doi: '10.1145/1542476.1542528', year: '2009' }); expect(await findByTitle('まったく別の題名の論文について')).toBeNull(); vi.unstubAllGlobals()
})
it('PDFの作成者欄の、人名ではない値を使わない', async () => {
  const { goodAuthor, goodTitle, headline } = await import('../../src/lib/files'); for (const a of ['ARRAY(0x2c7cf020)', 'user', 'Administrator', 'DESKTOP\\taro', 'a@b.jp', 'Microsoft Office User', 'pc12345', '']) expect(goodAuthor(a), a).toBe(''); for (const a of ['Mohammad Chuttur', '山田 太郎', '架空一郎、見本花子']) expect(goodAuthor(a)).toBe(a)
  expect(goodTitle('tracemonkey.pdf')).toBe(false); const it = (str: string, height: number, hasEOL = false) => ({ str, height, hasEOL })
  expect(headline([it('SIGPLAN Notices', 9, true), it('Trace-based Just-in-Time', 18, true), it('Languages', 18, true), it('Andreas Gal', 11, true), it('12', 30, true)])).toBe('Trace-based Just-in-Time Languages'); expect(headline([it('説明つきナッジの', 18, true), it('効果の検討', 18, true), it('本文です。', 10)])).toBe('説明つきナッジの効果の検討'); expect(headline([])).toBe('')
})
it('著者の分からない文献は、題名を語の切れ目で縮めて呼ぶ', async () => {
  const { shortCite } = await import('../../src/lib/bib'); expect(shortCite(emptyRef({ title: 'Overview of the Technology Acceptance Model: Origins' }))).toBe('Overview of the Technology…'); expect(shortCite(emptyRef({ title: '大学生の生成AI利用に関する実態調査報告書', year: '2024' }))).toBe('大学生の生成AI利用に関する実態… 2024'); expect(shortCite(emptyRef({ title: '短い題名' }))).toBe('短い題名')
})
