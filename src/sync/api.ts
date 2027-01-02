import type { Keys } from './crypt'

export class SyncError extends Error { constructor(readonly status: number, text: string) { super(text); this.name = 'SyncError' } }
const SAY: Record<number, string> = { 0: '保存先につながりません。通信を確かめてください', 401: '保存先のデータが見つかりません', 403: 'この保存先は、別の端末で使い始めています。その端末でコードを出して、こちらに入れてください', 404: '見つかりません', 413: '大きすぎて送れません', 507: '保存先がいっぱいです' }
async function call(url: string, o: RequestInit & { ms?: number } = {}) {
  let r: Response
  try { r = await fetch(url, { ...o, cache: 'no-store', signal: AbortSignal.timeout(o.ms ?? 30_000) }) } catch { throw new SyncError(0, SAY[0]) }
  if (!r.ok) throw new SyncError(r.status, SAY[r.status] ?? `保存先が応答しませんでした（${r.status}）`)
  return r
}
export function api(base: string, k: Keys) {
  const at = `${base.replace(/\/$/, '')}/s/${k.space}`, headers = { authorization: `Bearer ${k.token}` }, json = async <T>(p: Promise<Response>) => (await (await p).json()) as T
  return {
    create: (owner: string) => json<{ v: string }>(call(at, { method: 'POST', headers: { ...headers, 'x-owner': owner } })),
    head: () => json<{ v: string }>(call(`${at}/head`, { headers })),
    pull: (after: number) => json<{ rev: number; upto: number; items: [string, string][] }>(call(`${at}/pull?after=${after}`, { headers, ms: 90_000 })),
    push: (after: number, items: { id: string; data: string }[]) => json<{ rev: number; v: string }>(call(`${at}/push`, { method: 'POST', headers, body: JSON.stringify({ after, items }), ms: 90_000 })),
    put: (id: string, seq: number, b: Uint8Array<ArrayBuffer>) => call(`${at}/blob/${id}/${seq}`, { method: 'PUT', headers, body: b, ms: 180_000 }),
    get: async (id: string, seq: number) => new Uint8Array(await (await call(`${at}/blob/${id}/${seq}`, { headers, ms: 180_000 })).arrayBuffer()),
    drop: (id: string) => call(`${at}/blob/${id}`, { method: 'DELETE', headers }),
    erase: () => call(at, { method: 'DELETE', headers, ms: 180_000 }),
    offer: (id: string, data: string) => call(`${at}/pair`, { method: 'POST', headers, body: JSON.stringify({ id, data }) }),
  }
}
export type Api = ReturnType<typeof api>
export const claim = async (base: string, id: string) => ((await (await call(`${base.replace(/\/$/, '')}/pair/${id}`)).json()) as { data: string }).data
