/**
 * ワークスペース。1つずつ別のデータベースに分けるので、検索・用語・学習した修正・参加者も混ざらない。
 * どれを開いているかはタブごとに覚え、新しく開いたときは最後に使ったものから始める。
 */
import Dexie, { type EntityTable } from 'dexie'

export interface Space { id: string; name: string; color: number; createdAt: number; /** ごみ箱に入れた時刻。30日後に消す */ deletedAt?: number; /** 中身まで消した（最初の1つだけが持つ） */ erased?: boolean
  /** 同期: 保存先での名前 / この端末では同期しない / この端末からだけ外した */ cloud?: string; off?: boolean; only?: boolean }
/** ワークスペースの一覧と、全体で共通の設定 */
class Shared extends Dexie {
  spaces!: EntityTable<Space, 'id'>
  settings!: EntityTable<{ key: string; value: unknown }, 'key'>
  constructor() { super('zemi-shared'); this.version(1).stores({ spaces: 'id', settings: 'key' }) }
}
export const shared = new Shared()
export const MAIN = 'main', SPACE_DAYS = 30, INFO = 'spaceInfo'
const KEY = 'zemi-space'
export const dbName = (id: string) => (id === MAIN ? 'zemilog' : `zemilog-${id}`)
export const firstSpace = (): Space => ({ id: MAIN, name: 'マイワークスペース', color: 0, createdAt: 0 })
export const spaceId: string = (() => { try { return sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? MAIN } catch { return MAIN } })()
export function remember(id: string) { try { sessionStorage.setItem(KEY, id); localStorage.setItem(KEY, id) } catch { /* 覚えられない環境では、最初のワークスペースを使う */ } }

export async function listSpaces(): Promise<Space[]> {
  const all = await shared.spaces.toArray()
  if (!all.some((s) => s.id === MAIN)) all.push(firstSpace())
  return all.filter((s) => !s.deletedAt).sort((a, b) => a.createdAt - b.createdAt)
}
export const getSpace = async (id: string) => (await shared.spaces.get(id)) ?? (id === MAIN ? firstSpace() : undefined)

/** 一覧が失われていても、データが残っているワークスペースは拾い直す */
export async function recoverSpaces(nameOf: (id: string) => Promise<{ name?: string; color?: number } | undefined>) {
  const names = await Dexie.getDatabaseNames().catch(() => [] as string[]), known = new Set((await shared.spaces.toCollection().primaryKeys()) as string[])
  for (const n of names) { const id = n.startsWith('zemilog-') ? n.slice(8) : ''; if (!id || known.has(id)) continue; const i = await nameOf(id).catch(() => undefined); await shared.spaces.put({ id, name: i?.name ?? '復元したワークスペース', color: i?.color ?? 3, createdAt: Date.now() }) }
}
