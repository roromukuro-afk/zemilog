/**
 * 同期のための変更の控え。
 * 対象の表に書き込むと、同じ処理（トランザクション）の中で「どの行が変わったか」を outbox に残す。
 * 書き込みと控えは必ず一緒に成功するので、途中でアプリが落ちても送り忘れない。
 */
import Dexie, { type DBCore, type DBCoreTable } from 'dexie'

/** 端末のあいだで同じ内容に保つ表。segments（文字起こしの途中経過）などは端末ごと */
export const SYNCED = ['pages', 'recordings', 'parts', 'utterances', 'marks', 'refs', 'files', 'nodes', 'concepts', 'edges', 'mentions', 'rules', 'terms', 'members', 'docs', 'highlights', 'evolutions', 'reviews', 'trash', 'cloud', 'common'] as const
const WATCH = new Set<string>(SYNCED)
export interface Out { key: string; at: number; /** 送信中に同じ行がまた変わったことを見分ける印 */ n: number }
/** 同期で受け取った内容を書くあいだは控えない */
export type SyncTx = { still?: boolean }

export function installOutbox(db: Dexie) {
  db.use({
    stack: 'dbcore', name: 'outbox', level: 3,
    create: (core: DBCore): DBCore => ({
      ...core,
      transaction: (stores, mode, o) => core.transaction(mode === 'readwrite' && stores.some((s) => WATCH.has(s)) && !stores.includes('outbox') ? [...stores, 'outbox'] : stores, mode, o),
      table: (name): DBCoreTable => {
        const t = core.table(name)
        if (!WATCH.has(name)) return t
        return {
          ...t,
          mutate: async (req) => {
            if ((Dexie.currentTransaction as SyncTx | null)?.still) return t.mutate(req)
            const own = (v: unknown) => t.schema.primaryKey.extractKey!(v) as string
            const keys = req.type === 'delete' ? req.keys : req.type === 'deleteRange' ? (await t.query({ trans: req.trans, values: false, limit: Infinity, query: { index: t.schema.primaryKey, range: req.range } })).result : req.values.map((v, i) => req.keys?.[i] ?? own(v))
            const r = await t.mutate(req)
            if (keys.length) await core.table('outbox').mutate({ type: 'put', trans: req.trans, values: keys.map((k) => ({ key: `${name}:${String(k)}`, at: Date.now(), n: Math.random() }) satisfies Out) })
            return r
          },
        }
      },
    }),
  })
}
