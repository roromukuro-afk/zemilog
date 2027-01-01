/** 文献情報の取得（DOI / arXiv / ISBN / URL）・BibTeX 入出力・引用表記 */
import type { Ref, RefType } from '../db/schema'

export type Meta = Partial<Omit<Ref, 'id' | 'pageIds' | 'fileIds'>>
export const findDoi = (s: string) => /\b10\.\d{4,9}\/[^\s"'<>、。）)\]}]+/i.exec(s)?.[0].replace(/[.,;:]+$/, '') ?? ''
export const findArxiv = (s: string) => /arxiv(?:\.org)?[:./\s]*(?:abs|pdf|html)?[/:\s]*(\d{4}\.\d{4,5})/i.exec(s)?.[1] ?? ''
const isbn = (s: string) => { const m = /(?:97[89][-\s]?)?\d{1,5}[-\s]?\d+[-\s]?\d+[-\s]?[\dX]\b/i.exec(s)?.[0].replace(/[-\s]/g, ''); return m && (m.length === 13 || m.length === 10) ? m : '' }

const strip = (s = '') => s.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
const hasJa = (s: string) => /[\u3040-\u9fff]/.test(s)
export const personName = (family = '', given = '') => (hasJa(family + given) ? `${family} ${given}`.trim() : [family, given].filter(Boolean).join(', '))

interface Csl {
  type?: string; title?: string | string[]; 'original-title'?: string | string[]; author?: { family?: string; given?: string; name?: string; literal?: string }[]; editor?: Csl['author']
  issued?: { 'date-parts'?: (number | string)[][] }; published?: Csl['issued']; 'container-title'?: string | string[]
  volume?: string; issue?: string; page?: string; publisher?: string; DOI?: string; URL?: string; abstract?: string
}
const one = (v?: string | string[]) => strip(Array.isArray(v) ? v[0] : v)
export function fromCsl(m: Csl): Meta {
  const people = (m.author?.length ? m.author : m.editor) ?? []
  return {
    type: /book|monograph/.test(m.type ?? '') && !/chapter/.test(m.type ?? '') ? 'book' : 'article',
    // 日本の学会誌は、英語の題名と日本語の原題を別々に登録していることが多い
    title: hasJa(one(m['original-title'])) ? one(m['original-title']) : one(m.title), authors: people.map((a) => a.literal ?? a.name ?? personName(a.family, a.given)).filter(Boolean),
    year: String((m.issued ?? m.published)?.['date-parts']?.[0]?.[0] ?? ''), container: one(m['container-title']),
    volume: m.volume ?? '', issue: m.issue ?? '', pages: m.page ?? '', publisher: m.publisher ?? '',
    doi: m.DOI ?? '', url: m.DOI ? `https://doi.org/${m.DOI}` : m.URL ?? '', abstract: strip(m.abstract),
  }
}
async function getJson(url: string, headers?: HeadersInit) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
  if (!r.ok) throw new Error(String(r.status))
  return r.json()
}
// ---------- CiNii Research（国立情報学研究所） ----------
type OneOrMany<T> = T | T[] | undefined
interface CiniiItem {
  title?: string; link?: { '@id'?: string }; 'dc:creator'?: OneOrMany<string>; 'dc:publisher'?: OneOrMany<string>; 'dc:type'?: string
  'prism:publicationName'?: OneOrMany<string>; 'prism:volume'?: string; 'prism:number'?: string; 'prism:startingPage'?: string; 'prism:endingPage'?: string; 'prism:publicationDate'?: string
  'dc:identifier'?: OneOrMany<{ '@type'?: string; '@value'?: string }>; description?: string
}
const many = <T>(v: OneOrMany<T>): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v])
/** 「星槎道都大学研究紀要 = The bulletin of … / … 編」から和名だけを残す */
const journal = (s = '') => { const x = strip(s); return hasJa(x) ? x.split(/\s+[=/]\s+/)[0] : x }
export function fromCinii(x: CiniiItem): Meta {
  const doi = many(x['dc:identifier']).find((i) => /DOI/i.test(i['@type'] ?? ''))?.['@value'] ?? '', book = /book/i.test(x['dc:type'] ?? '')
  const a = x['prism:startingPage'] ?? '', b = x['prism:endingPage'] ?? ''
  return {
    type: book ? 'book' : 'article', title: strip(x.title), authors: many(x['dc:creator']).map((s) => (hasJa(s) ? strip(s).replace(/,\s*/, ' ') : strip(s))).filter(Boolean), year: /\d{4}/.exec(x['prism:publicationDate'] ?? '')?.[0] ?? '',
    container: journal(many(x['prism:publicationName'])[0]), volume: x['prism:volume'] ?? '', issue: x['prism:number'] ?? '', pages: a && b && a !== b ? `${a}-${b}` : a, publisher: strip(many(x['dc:publisher'])[0]).replace(/^[^:]{1,8}\s*:\s*/, ''),
    doi, url: doi ? `https://doi.org/${doi}` : x.link?.['@id'] ?? '', abstract: strip(x.description),
  }
}
const cinii = async (query: string) => (((await getJson(`https://cir.nii.ac.jp/opensearch/${query}&format=json`)).items ?? []) as CiniiItem[]).map(fromCinii).filter((m) => m.title)

/** 題名・著者名・キーワードで探す。和文は CiNii、欧文は Crossref を主に使い、同じ文献はまとめる */
export async function searchPapers(q: string): Promise<Meta[]> {
  const e = encodeURIComponent(q.trim()), ja = hasJa(q)
  const src = await Promise.allSettled([
    cinii(`articles?q=${e}&count=12`), ...(ja ? [cinii(`books?q=${e}&count=6`)] : []),
    getJson(`https://api.crossref.org/works?query.bibliographic=${e}&rows=${ja ? 4 : 12}`).then((r) => (r.message.items as Csl[]).map(fromCsl).filter((m) => m.title)),
  ])
  if (src.every((s) => s.status === 'rejected')) throw new Error('文献データベースに接続できませんでした。通信状況を確認してください。')
  const got = src.map((s) => (s.status === 'fulfilled' ? s.value : [])), order = ja ? got : [...got].reverse(), seen = new Set<string>(), key = (m: Meta) => (m.title ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 60)
  return order.flat().filter((m) => { const k = [m.doi?.toLowerCase(), key(m) + m.year].filter((x): x is string => !!x); if (k.some((x) => seen.has(x))) return false; k.forEach((x) => seen.add(x)); return true }).slice(0, 20)
}
const letters = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
/** 題名がほぼ一致するか。副題の有無の違いは許し、別の論文とは取り違えない */
export function sameTitle(a: string, b: string): boolean {
  const x = letters(a), y = letters(b)
  if (Math.min(x.length, y.length) < 10) return x === y && x.length > 3
  if (x === y) return true
  const [s, l] = x.length < y.length ? [x, y] : [y, x]
  if (l.startsWith(s) && s.length >= 20) return true
  const g = (t: string) => { const m = new Map<string, number>(); for (let i = 0; i < t.length - 1; i++) m.set(t.slice(i, i + 2), (m.get(t.slice(i, i + 2)) ?? 0) + 1); return m }, A = g(x), B = g(y); let both = 0
  A.forEach((n, k) => { both += Math.min(n, B.get(k) ?? 0) })
  return (2 * both) / (x.length + y.length - 2) >= .92
}
/** DOIのないPDFなどを、題名で論文データベースと照合する。ほぼ同じ題名のものだけを返す */
export async function findByTitle(title: string): Promise<Meta | null> {
  const hit = (await searchPapers(title)).filter((m) => sameTitle(m.title ?? '', title))
  const best = hit.sort((a, b) => Number(!!b.doi) - Number(!!a.doi) || (b.authors?.length ?? 0) - (a.authors?.length ?? 0))[0] ?? null
  // DOI が分かれば引き直し、和文の著者名や要旨を補う
  const full = best?.doi ? await lookup(best.doi).catch(() => null) : null
  return full?.title && sameTitle(full.title, title) ? full : best
}
/** 入力（DOI・arXiv・ISBN・URL）から書誌情報を探す。見つからなければ null */
export async function lookup(input: string): Promise<Meta | null> {
  const ax = findArxiv(input)
  const doi = findDoi(input) || (ax ? `10.48550/arXiv.${ax}` : '')
  if (doi) {
    const tries = [
      async () => fromCsl((await getJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)).message),
      async () => {
        const a = (await getJson(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`)).data.attributes
        return {
          type: 'article' as RefType, title: strip(a.titles?.[0]?.title), authors: (a.creators ?? []).map((c: { familyName?: string; givenName?: string; name: string }) => (c.familyName ? personName(c.familyName, c.givenName) : c.name)),
          year: String(a.publicationYear ?? ''), container: ax ? `arXiv:${ax}` : a.container?.title ?? '', publisher: a.publisher?.name ?? a.publisher ?? '', doi, url: ax ? `https://arxiv.org/abs/${ax}` : `https://doi.org/${doi}`, abstract: strip(a.descriptions?.[0]?.description),
        }
      },
      async () => fromCsl(await getJson(`https://doi.org/${doi}`, { accept: 'application/vnd.citationstyles.csl+json' })),
    ]
    if (ax) [tries[0], tries[1]] = [tries[1], tries[0]]
    // 日本の論文は、著者名と誌名が日本語で入っている CiNii を優先し、要旨などを他で補う
    const ja = ax ? null : cinii(`articles?doi=${encodeURIComponent(doi)}`).then((r) => r[0] ?? null).catch(() => null)
    for (const t of tries) { try { const m = await t(); if (m.title) { const c = await ja; return c && hasJa(c.title ?? '') ? { ...m, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v && (!Array.isArray(v) || v.length))), abstract: c.abstract || m.abstract } : m } } catch { /* 次の提供元へ */ } }
    const c = await ja
    if (c) return c
    return { doi, url: `https://doi.org/${doi}`, type: 'article' }
  }
  if (!/^https?:/.test(input)) {
    const n = isbn(input)
    if (n) {
      try {
        const b = (await getJson(`https://api.openbd.jp/v1/get?isbn=${n}`))?.[0]?.summary
        if (b?.title) return { type: 'book', title: b.title, authors: String(b.author ?? '').split(/[／/]/).map((s: string) => s.replace(/(著|編|訳|監修).*$/, '').trim()).filter(Boolean), year: String(b.pubdate ?? '').slice(0, 4), publisher: b.publisher ?? '' }
      } catch { /* 手入力へ */ }
    }
    return null
  }
  // 一般のページは CORS のため題名を取得できない。URL だけを確実に残す
  const u = new URL(input)
  return { type: 'web', url: input, title: decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '').replace(/[-_]/g, ' ').replace(/\.\w+$/, '') || u.hostname, container: u.hostname }
}

// ---------- BibTeX ----------
export function parseBibtex(src: string): Meta[] {
  const out: Meta[] = []
  const re = /@(\w+)\s*\{\s*([^,\s]+)\s*,/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (/^(comment|string|preamble)$/i.test(m[1])) continue
    let i = re.lastIndex, depth = 1
    const start = i
    for (; i < src.length && depth; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') depth-- }
    const body = src.slice(start, i - 1)
    re.lastIndex = i
    const f: Record<string, string> = {}
    for (let p = 0; p < body.length;) {
      const k = /^[\s,]*([\w-]+)\s*=\s*/.exec(body.slice(p))
      if (!k) break
      p += k[0].length
      let v = ''
      if (body[p] === '{' || body[p] === '"') {
        const q = body[p] === '"'
        let d = 0, e = p + 1
        for (; e < body.length; e++) { if (body[e] === '{') d++; else if (body[e] === '}') { if (!q && !d) break; d-- } else if (q && body[e] === '"' && !d) break }
        v = body.slice(p + 1, e); p = e + 1
      } else { v = /^[^,]*/.exec(body.slice(p))![0]; p += v.length }
      f[k[1].toLowerCase()] = v.replace(/[{}]/g, '').replace(/\\&/g, '&').replace(/\s+/g, ' ').trim()
    }
    out.push({
      type: /book|thesis/i.test(m[1]) && !/inbook|incollection/i.test(m[1]) ? 'book' : /online|misc/i.test(m[1]) && f.url && !f.doi ? 'web' : 'article',
      citeKey: m[2], title: f.title ?? '', authors: (f.author ?? f.editor ?? '').split(/\s+and\s+/).map((s) => s.trim()).filter(Boolean),
      year: (f.year ?? f.date ?? '').slice(0, 4), container: f.journal ?? f.journaltitle ?? f.booktitle ?? '', volume: f.volume ?? '', issue: f.number ?? f.issue ?? '',
      pages: (f.pages ?? '').replace('--', '-'), publisher: f.publisher ?? f.school ?? '', doi: findDoi(f.doi ?? ''), url: f.url ?? (f.doi ? `https://doi.org/${findDoi(f.doi)}` : ''),
      abstract: f.abstract ?? '', tags: (f.keywords ?? '').split(/[,;、]/).map((s) => s.trim()).filter(Boolean), note: f.note ?? '',
    })
  }
  return out
}
export function citeKey(r: Pick<Ref, 'authors' | 'year' | 'title'>, taken: string[] = []) {
  const fam = (r.authors[0] ?? r.title ?? 'ref').split(/[,\s]/)[0].replace(/[^\p{L}\p{N}]/gu, '') || 'ref'
  const base = `${fam}${r.year}`
  for (let i = 0; ; i++) { const k = base + (i ? String.fromCharCode(96 + i) : ''); if (!taken.includes(k)) return k }
}
export function toBibtex(refs: Ref[]) {
  const keys: string[] = []
  return refs.map((r) => {
    const key = r.citeKey && !keys.includes(r.citeKey) ? r.citeKey : citeKey(r, keys)
    keys.push(key)
    const f: [string, string][] = [['title', r.title], ['author', r.authors.join(' and ')], ['year', r.year], [r.type === 'article' ? 'journal' : 'howpublished', r.container], ['volume', r.volume], ['number', r.issue], ['pages', r.pages.replace(/^(\w+)[-–](\w+)$/, '$1--$2')], ['publisher', r.publisher], ['doi', r.doi], ['url', r.url], ['abstract', r.abstract], ['keywords', r.tags.join(', ')], ['note', r.note]]
    return `@${{ article: 'article', book: 'book', web: 'online', file: 'misc' }[r.type]}{${key},\n${f.filter(([, v]) => v).map(([k, v]) => `  ${k} = {${v.replace(/[{}]/g, '')}}`).join(',\n')}\n}`
  }).join('\n\n')
}
/** 参考文献の一覧に載せる表記（和文は「著者（年）「題」『誌』」、欧文は APA に準拠） */
export function cite(r: Ref): string {
  const ja = hasJa(r.title)
  const vol = r.volume ? `${r.volume}${r.issue ? `(${r.issue})` : ''}` : r.issue ? (ja ? `${r.issue}号` : `(${r.issue})`) : '', [p0, p1] = r.pages.split(/[-–]/), pages = p1 && p1 !== p0 ? r.pages : p0
  const link = r.doi ? `https://doi.org/${r.doi}` : r.url
  if (ja) {
    const t = r.type === 'book' ? `『${r.title}』` : `「${r.title}」`
    return [`${r.authors.join('・') || '著者不明'}（${r.year || 'n.d.'}）${t}${r.container ? `『${r.container}』` : ''}${vol}`, pages && `${pages.includes('-') || pages.includes('–') ? 'pp' : 'p'}. ${pages}`, r.publisher && r.type === 'book' && r.publisher, link].filter(Boolean).join('、') + '。'
  }
  const initials = (n: string) => { const [f, g] = n.split(/,\s*/); return g ? `${f}, ${g.split(/[\s.]+/).filter(Boolean).map((x) => x[0] + '.').join(' ')}` : n }
  const a = r.authors.map(initials)
  const who = a.length > 20 ? `${a.slice(0, 19).join(', ')}, … ${a.at(-1)}` : a.length > 1 ? `${a.slice(0, -1).join(', ')}, & ${a.at(-1)}` : a[0] ?? ''
  return [`${who}${who && !who.endsWith('.') ? '.' : ''} (${r.year || 'n.d.'}). ${r.title}.`.trim(), r.container && `${r.container}${vol ? `, ${vol}` : ''}${pages ? `, ${pages}` : ''}.`, r.type === 'book' && r.publisher && `${r.publisher}.`, link].filter(Boolean).join(' ')
}
/** 著者が分からない文献は、題名を語の切れ目で縮めて呼ぶ */
const shortTitle = (t: string) => { const s = t.trim(), n = hasJa(s) ? 16 : 30; if (s.length <= n) return s; const c = s.slice(0, n), i = hasJa(s) ? n : c.lastIndexOf(' '); return `${c.slice(0, i > 10 ? i : n).replace(/[\s:,、：]+$/, '')}…` }
export const shortCite = (r: Ref) => {
  const f = r.authors.map((a) => a.split(/[,\s]/)[0])
  const ja = hasJa(r.title)
  return `${f.length > 2 ? `${f[0]}${ja ? 'ほか' : ' et al.'}` : f.join(ja ? '・' : ' & ') || shortTitle(r.title)}${r.year ? ` ${r.year}` : ''}`
}
