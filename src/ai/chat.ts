/**
 * キーを使わず、利用者の Claude アプリに手渡しで頼む。
 * 依頼文を渡し、返ってきた文章から答えを読み取って、ほかのAIと同じ形にして返す。
 * アプリを切り替える間に画面が読み直されても続けられるよう、依頼と返事は端末に残す。
 */
import { db } from '../db/schema'
import type { Ask } from './llm'

type Schema = { type?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: string[]; description?: string }
export interface Handoff { id: string; title: string; text: string; images: File[]; schema: Schema; done: (reply: string) => unknown; cancel: () => void }

/** 本文だけを書いてもらう依頼は、JSON ではなく文章のまま受け取る */
const isProse = (s: Schema) => { const k = Object.keys(s.properties ?? {}); return k.includes('body') && k.every((x) => x === 'body' || x === 'title') }
export function requestText(q: Pick<Ask, 'system' | 'prompt' | 'schema' | 'images'>): string {
  const s = q.schema as Schema, prose = isProse(s), titled = !!s.properties?.title
  return `自主ゼミの記録アプリ「ゼミログ」からの依頼です。下の「決まり」と「依頼」に従って答えてください。${prose ? `答えはアプリが読み取ります。${titled ? '1行目に「# 」に続けて内容に合う題名を、2行目から本文を書いた' : '本文だけを書いた'}Markdownを、1つのコードブロックに入れて返してください。` : '答えはアプリが読み取ります。いちばん下の「答えの形」に合うJSONだけを、1つのコードブロックに入れて返してください。'}前置きや説明はいりません。

# 決まり
${q.system}

# 依頼
${q.images?.length ? '一緒に渡した画像について、次の依頼に答えてください。\n' : ''}${q.prompt}
${prose ? '' : `\n# 答えの形（JSON Schema）\n${JSON.stringify(s)}\n`}`
}

const blocks = (t: string) => [...t.matchAll(/```[^\n`]*\n([\s\S]*?)\n?```/g)].map((m) => m[1])
/** 文字列の中に改行がそのまま入っている、末尾に余分なカンマがある、といった軽い崩れを直す */
function mend(s: string): string {
  let out = '', inside = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inside && c === '\\') { out += c + (s[++i] ?? ''); continue }
    if (c === '"') inside = !inside
    out += inside && c === '\n' ? '\\n' : inside && c === '\t' ? '\\t' : inside && c === '\r' ? '' : c
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}
/** 形が合っているかを確かめ、読み替えられるものは読み替える。合わなければ理由を投げる */
function fit(v: unknown, s: Schema, at = '答え'): unknown {
  if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${at}の形が違います`)
    return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, x]) => { const y = (v as Record<string, unknown>)[k]; if (y === undefined || y === null) { if (x.type === 'array') return [k, []]; if (x.type === 'string' && !x.enum) return [k, '']; throw new Error(`${at}に「${k}」がありません`) } return [k, fit(y, x, k)] }))
  }
  if (s.type === 'array') { if (!Array.isArray(v)) throw new Error(`「${at}」が一覧になっていません`); return v.map((x) => fit(x, s.items ?? {}, at)) }
  if (s.type === 'integer') { const n = typeof v === 'string' ? Number(v.replace(/[^\d-]/g, '')) : Number(v); if (!Number.isInteger(n)) throw new Error(`「${at}」が数字ではありません`); return n }
  if (s.type === 'string') { const t = typeof v === 'string' ? v : String(v); if (s.enum && !s.enum.includes(t)) throw new Error(`「${at}」の「${t.slice(0, 20)}」は決められた語ではありません`); return t }
  return v
}
export function parseReply<T>(reply: string, schema: Schema): T {
  const t = reply.trim()
  if (!t) throw new Error('コピーした内容が空です。Claudeの返事をコピーしてから、もう一度押してください。')
  if (t.startsWith('自主ゼミの記録アプリ「ゼミログ」からの')) throw new Error('コピーされているのは依頼文のほうです。Claudeの返事をコピーしてから、もう一度押してください。')
  if (isProse(schema) && !/^\s*(```\w*\s*)?\{\s*"(title|body)"/.test(t)) {
    const a = t.indexOf('```'), b = t.lastIndexOf('```'), inner = (!t.startsWith('#') && a >= 0 && b > a ? t.slice(t.indexOf('\n', a) + 1, b) : t).trim(), m = /^#\s+(.+)\n/.exec(inner)
    if (inner.length < 20) throw new Error('本文を読み取れませんでした。Claudeの返事をコピーしてから、もう一度押してください。')
    return (schema.properties?.title ? { title: m?.[1].trim() ?? '資料', body: (m ? inner.slice(m[0].length) : inner).trim() } : { body: inner }) as T
  }
  const i = t.indexOf('{'), j = t.lastIndexOf('}'), tries = [...blocks(t).reverse(), ...(i >= 0 && j > i ? [t.slice(i, j + 1)] : [])]
  let why: Error | null = null
  for (const x of tries) for (const y of [x, mend(x), mend(x.replace(/[“”]/g, '"'))]) { let v: unknown; try { v = JSON.parse(y) } catch { continue } try { return fit(v, schema) as T } catch (e) { why = e as Error } }
  if (why) throw new Error(`返事の形が合いませんでした（${why.message}）。Claudeに「答えの形のとおりに直して」と頼み、返事をコピーし直してください。`)
  if (i >= 0) throw new Error('返事が途中で切れているようです。Claudeに「最初から全部を1つのコードブロックで返して」と頼み、返事をコピーし直してください。')
  throw new Error('Claudeの返事が見つかりませんでした。返事をコピーしてから、もう一度押してください。')
}

let cur: Handoff | null = null, tail: Promise<unknown> = Promise.resolve()
const ls = new Set<() => void>(), set = (h: Handoff | null) => { cur = h; ls.forEach((f) => f()) }
export const handoff = { subscribe: (f: () => void) => { ls.add(f); return () => { ls.delete(f) } }, get: () => cur }
async function digest(s: string) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].slice(0, 16).map((x) => x.toString(16).padStart(2, '0')).join('') }

export function askByHand<T>(q: Ask): Promise<T> {
  const run = async () => {
    q.signal?.throwIfAborted()
    const text = requestText(q), id = await digest(text + (q.images ?? []).map((i) => i.data.length).join()), schema = q.schema as Schema, had = await db.chats.get(id)
    // 画面が読み直される前に頼んだ分の返事が届いていれば、それを使う
    if (had?.reply) { await db.chats.delete(id); try { return parseReply<T>(had.reply, schema) } catch { /* もう一度頼む */ } }
    await db.chats.put({ id, title: q.about ?? 'AIへの依頼', text, schema, route: location.hash, at: Date.now() })
    return new Promise<T>((ok, ng) => {
      const end = (f: () => void) => { q.signal?.removeEventListener('abort', stop); set(null); void db.chats.delete(id); f() }
      const stop = () => end(() => ng(new DOMException('中止しました', 'AbortError')))
      q.signal?.addEventListener('abort', stop, { once: true })
      set({ id, title: q.about ?? 'AIへの依頼', text, schema, images: (q.images ?? []).map((i, n) => new File([Uint8Array.from(atob(i.data), (c) => c.charCodeAt(0))], `画像${n + 1}.jpg`, { type: i.mime })), done: (reply) => { const v = parseReply<T>(reply, schema); end(() => ok(v)) }, cancel: () => end(() => ng(new Error('Claudeへの依頼を取りやめました'))) })
    })
  }
  const p = tail.then(run, run); tail = p.catch(() => {})
  return p
}
/** 読み直しで途切れた依頼。返事を預かっておき、元の画面でもう一度押すと使われる */
export async function resumeHandoff(): Promise<void> {
  await db.chats.where('at').below(Date.now() - 3 * 86400_000).delete()
  const c = (await db.chats.orderBy('at').reverse().toArray()).find((x) => !x.reply)
  if (!c || cur) return
  set({ id: c.id, title: c.title, text: c.text, schema: c.schema as Schema, images: [], cancel: () => { set(null); void db.chats.delete(c.id) }, done: async (reply) => { parseReply(reply, c.schema as Schema); await db.chats.update(c.id, { reply }); set(null); const { go, toast } = await import('../ui/kit'); go(c.route.replace(/^#\/?/, '')); toast('返事を預かりました。先ほどのボタンをもう一度押すと反映されます', undefined, 9000) } })
}
