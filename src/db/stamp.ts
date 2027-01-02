/**
 * 複数の端末で直した内容を重ね合わせるための印。
 * 書き換えた行には時刻（mt）を付け、発言・論点などの細かい行は消したことも覚えておく。
 * 読み込むときは行ごとに新しいほうを残すので、どちらの端末で直した内容も消えない。
 */
import type { Dexie, Transaction } from 'dexie'

export const STAMPED = ['pages', 'recordings', 'parts', 'files', 'mentions', 'common', 'utterances', 'marks', 'refs', 'nodes', 'concepts', 'edges', 'rules', 'terms', 'members', 'docs', 'highlights', 'evolutions', 'reviews'] as const
/** 消したことを伝える表。録音やテーマなど大きなものは含めず、古いバックアップから取り戻せるようにしておく */
export const TOMBED = new Set<string>(['utterances', 'marks', 'nodes', 'concepts', 'edges', 'highlights'])
export interface Tomb { id: string; at: number }
export const KEEP_TOMB = 180 * 86400_000
export const mtOf = (r: object) => Math.max((r as { mt?: number }).mt ?? 0, (r as { updatedAt?: number }).updatedAt ?? 0)

let hush = 0
const mute = (tx: unknown) => hush > 0 || !!(tx as { still?: boolean }).still
/** 印を付けずに書く（読み込みと、録音ごとごみ箱へ移す・戻すとき） */
export async function quietly<T>(f: () => Promise<T>): Promise<T> { hush++; try { return await f() } finally { hush-- } }

export function installStamps(db: Dexie) {
  const wait = new WeakMap<Transaction, { dead: Tomb[]; back: string[] }>()
  const later = (tx: Transaction) => {
    let w = wait.get(tx)
    if (!w) { const x = (w = { dead: [] as Tomb[], back: [] as string[] }); wait.set(tx, w); tx.on('complete', () => { void (async () => { const t = db.table('tombs'); if (x.back.length) await t.bulkDelete(x.back); const gone = x.dead.filter((d) => !x.back.includes(d.id)); if (gone.length) await t.bulkPut(gone) })().catch((e) => console.warn(e)) }) }
    return w
  }
  for (const name of STAMPED) {
    const t = db.table(name)
    t.hook('creating', function (_k, o, tx) { if (mute(tx)) return; (o as { mt?: number }).mt = Date.now(); if (TOMBED.has(name)) later(tx).back.push(`${name}:${(o as { id: string }).id}`) })
    t.hook('updating', (m, _k, _o, tx) => (mute(tx) || !Object.keys(m).some((k) => k !== 'mt') ? undefined : { mt: Date.now() }))
    if (TOMBED.has(name)) t.hook('deleting', function (k, o, tx) { if (!mute(tx) && (o as { origin?: string } | undefined)?.origin !== 'auto') later(tx).dead.push({ id: `${name}:${k as string}`, at: Date.now() }) })
  }
}
