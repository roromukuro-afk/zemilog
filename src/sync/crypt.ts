/**
 * 同期の鍵と暗号。
 * 鍵はワークスペースごとに別に作り、端末の中だけに置く。保存先へ送るのは、そこから作った名前と合言葉、暗号化した中身だけ。
 */
import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate'

const S = () => crypto.subtle, utf = (s: string) => strToU8(s) as Uint8Array<ArrayBuffer>
export const toB64 = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s) }
export const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
export const newKey = () => toB64(crypto.getRandomValues(new Uint8Array(32)))

export interface Keys { space: string; token: string; enc: CryptoKey; mac: CryptoKey }
export async function derive(key: string): Promise<Keys> {
  const k = await S().importKey('raw', fromB64(key), 'HKDF', false, ['deriveBits']), bits = (info: string, n = 256) => S().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: utf('zemilog-sync-1'), info: utf(info) }, k, n)
  return { space: hex(await bits('space', 128)), token: hex(await bits('token')), enc: await S().importKey('raw', await bits('enc'), 'AES-GCM', false, ['encrypt', 'decrypt']), mac: await S().importKey('raw', await bits('name'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) }
}
/** 保存先での名前。元の id や表の名前は分からない */
export const nameOf = async (k: Keys, s: string) => hex(await S().sign('HMAC', k.mac, utf(s))).slice(0, 32)
/** 名前と組にして暗号化するので、保存先で中身を入れ替えられても気づける */
export async function seal(key: CryptoKey, data: Uint8Array<ArrayBuffer>, name: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await S().encrypt({ name: 'AES-GCM', iv, additionalData: utf(name) }, key, data)), out = new Uint8Array(12 + c.length)
  out.set(iv); out.set(c, 12); return out
}
export const unseal = async (key: CryptoKey, b: Uint8Array<ArrayBuffer>, name: string) => new Uint8Array(await S().decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: utf(name) }, key, b.subarray(12)))
/** 先頭の1文字は、縮めたかどうか */
export async function sealJson(key: CryptoKey, v: unknown, name: string) { const raw = utf(JSON.stringify(v)), small = raw.length > 400; return (small ? 'z' : 'r') + toB64(await seal(key, small ? (deflateSync(raw) as Uint8Array<ArrayBuffer>) : raw, name)) }
export async function unsealJson<T>(key: CryptoKey, s: string, name: string): Promise<T> { const b = await unseal(key, fromB64(s.slice(1)), name); return JSON.parse(strFromU8(s[0] === 'z' ? inflateSync(b) : b)) as T }

/** つなぐコード。読み間違えやすい文字（I L O U）は使わない。60ビットあり、総当たりでは当てられない */
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const newCode = () => [...crypto.getRandomValues(new Uint8Array(12))].map((x) => ABC[x & 31]).join('').replace(/(.{4})(?=.)/g, '$1-')
export function readCode(s: string): string | null { const c = s.normalize('NFKC').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, ''); return c.length === 12 && [...c].every((x) => ABC.includes(x)) ? c : null }
export async function codeKeys(code: string): Promise<{ id: string; enc: CryptoKey }> {
  const k = await S().importKey('raw', utf(readCode(code)!), 'PBKDF2', false, ['deriveBits']), b = await S().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: utf('zemilog-pair-1'), iterations: 310_000 }, k, 384)
  return { id: hex(b.slice(0, 16)), enc: await S().importKey('raw', b.slice(16), 'AES-GCM', false, ['encrypt', 'decrypt']) }
}
