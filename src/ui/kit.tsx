import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

// ---------- 画面遷移 ----------
const sub = (f: () => void) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }
export const useRoute = () => {
  const h = useSyncExternalStore(sub, () => location.hash)
  const [path, q] = h.replace(/^#\/?/, '').split('?')
  return { parts: path.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q ?? '') }
}
export const go = (p: string, replace = false) => { if (replace) location.replace(`#/${p}`); else location.hash = `/${p}` }
export const back = (fallback = '') => { if (history.length > 1) history.back(); else go(fallback) }

// ---------- 通知 ----------
interface T { id: number; text: string; action?: { label: string; run: () => void } }
let toasts: T[] = []
const tl = new Set<() => void>()
const emit = () => tl.forEach((f) => f())
export function toast(text: string, action?: T['action'], ms = action ? 8000 : 3500) {
  const t = { id: Date.now() + Math.random(), text, action }
  toasts = [...toasts.slice(-1), t]; emit()
  setTimeout(() => { toasts = toasts.filter((x) => x !== t); emit() }, ms)
}
/** 消した直後に、その場で取り消せるようにする */
export const undoToast = (what: string, id: string) => toast(`${what}を消しました`, { label: '元に戻す', run: () => { void import('../db/trash').then((t) => t.restore(id)).then(() => toast('元に戻しました'), (e) => toast(errText(e))) } }, 9000)
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export function Toasts() {
  const list = useSyncExternalStore((f) => { tl.add(f); return () => { tl.delete(f) } }, () => toasts)
  return <div className="toasts" role="status" aria-live="polite">{list.map((t) => (
    <div className="toast" key={t.id}><span className="grow">{t.text}</span>{t.action && <button onClick={() => { t.action!.run(); toasts = toasts.filter((x) => x !== t); emit() }}>{t.action.label}</button>}</div>
  ))}</div>
}

// ---------- シート ----------
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current() } }
    const el = ref.current
    el?.addEventListener('keydown', key)
    if (!el?.contains(document.activeElement)) el?.focus()
    const y = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { el?.removeEventListener('keydown', key); document.body.style.overflow = y; prev?.focus?.() }
  }, [])
  return (
    <div className="ov" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
        <header><h2>{title}</h2><button className="ib" onClick={onClose} aria-label="閉じる"><X size={22} /></button></header>
        <div>{children}</div>
      </div>
    </div>
  )
}
type Ask = { title: string; body?: string; ok: string; danger?: boolean; options?: { id: string; label: string; sub?: string }[]; input?: { value: string; label: string; multiline?: boolean }; done: (v: string | null) => void }
let ask: Ask | null = null
const al = new Set<() => void>()
const setAsk = (a: Ask | null) => { ask = a; al.forEach((f) => f()) }
export const confirmDlg = (title: string, body: string, ok: string, danger = true) => new Promise<boolean>((r) => setAsk({ title, body, ok, danger, done: (v) => r(v !== null) }))
/** いくつかの行き先から選んでもらう。やめたときは null */
export const chooseDlg = (title: string, body: string, options: { id: string; label: string; sub?: string }[]) => new Promise<string | null>((r) => setAsk({ title, body, ok: '', options, done: r }))
export const promptDlg = (title: string, label: string, value = '', ok = '保存', multiline = false) => new Promise<string | null>((r) => setAsk({ title, ok, input: { value, label, multiline }, done: r }))
export function AskHost() {
  const a = useSyncExternalStore((f) => { al.add(f); return () => { al.delete(f) } }, () => ask)
  // あとから開いたものほど手前に出るよう、そのつど画面の最後に置く
  return a ? createPortal(<AskView key={a.title + a.input?.value} a={a} />, document.body) : null
}
function AskView({ a }: { a: Ask }) {
  const [v, set] = useState(a.input?.value ?? '')
  const end = (x: string | null) => { setAsk(null); a.done(x) }
  return (
    <Sheet title={a.title} onClose={() => end(null)}>
      {a.body && <p>{a.body}</p>}
      {a.options ? <><div>{a.options.map((o) => <button key={o.id} className="act" onClick={() => end(o.id)}><span className="grow"><b>{o.label}</b>{o.sub && <><br /><span className="tiny">{o.sub}</span></>}</span></button>)}</div><button className="btn" onClick={() => end(null)}>やめる</button></> : <form className="col" onSubmit={(e) => { e.preventDefault(); if (!a.input || v.trim()) end(a.input ? v.trim() : '') }}>
        {a.input && <label className="f"><span>{a.input.label}</span>{a.input.multiline ? <textarea className="in" autoFocus rows={5} value={v} onChange={(e) => set(e.target.value)} /> : <input className="in" autoFocus value={v} onChange={(e) => set(e.target.value)} />}</label>}
        <div className="row"><button type="button" className="btn grow" onClick={() => end(null)}>やめる</button><button className={`btn grow ${a.danger ? 'red' : 'pri'}`} disabled={!!a.input && !v.trim()}>{a.ok}</button></div>
      </form>}
    </Sheet>
  )
}

// ---------- 部品 ----------
export const Switch = ({ on, set, label }: { on: boolean; set: (v: boolean) => void; label: string }) => <button type="button" role="switch" aria-checked={on} aria-label={label} className="sw" onClick={() => set(!on)} />
export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="f"><span>{label}</span>{children}</label>
export function Tabs<T extends string>({ tabs, cur, set }: { tabs: { id: T; label: string; n?: number }[]; cur: T; set: (t: T) => void }) {
  return <div className="seg" role="tablist">{tabs.map((t) => <button key={t.id} role="tab" aria-selected={t.id === cur} onClick={() => set(t.id)}>{t.label}{!!t.n && <small className="num">{t.n}</small>}</button>)}</div>
}
export const Act = ({ icon, children, onClick, danger, disabled }: { icon: ReactNode; children: ReactNode; onClick: () => void; danger?: boolean; disabled?: boolean }) => <button className={`act${danger ? ' dan' : ''}`} onClick={onClick} disabled={disabled}>{icon}<span className="grow">{children}</span></button>

const drafts = new Set<() => Promise<unknown>>(), saving = new Set<Promise<unknown>>()
/** 書きかけをすべて保存し、書き込みが終わるまで待つ。画面を開き直す前に呼ぶ */
export async function settle() { await Promise.allSettled([...drafts].map((f) => f())); await Promise.allSettled([...saving]) }
/** 入力のたびではなく、手が止まったときと離れるときに保存する。flush は保存が終わると解決する */
export function useDraft(value: string, save: (v: string) => PromiseLike<unknown>, ms = 700) {
  const [v, set] = useState(value)
  const st = useRef({ v: value, saved: value, save, timer: 0 as unknown as ReturnType<typeof setTimeout> })
  st.current.save = save
  const flush = useCallback(async () => { const s = st.current; clearTimeout(s.timer); if (s.v === s.saved) return; s.saved = s.v; const p = Promise.resolve(s.save(s.v)); saving.add(p); try { await p } finally { saving.delete(p) } }, [])
  useEffect(() => { drafts.add(flush); return () => { drafts.delete(flush) } }, [flush])
  useEffect(() => { const s = st.current; if (s.v === s.saved && value !== s.v) { s.v = s.saved = value; set(value) } }, [value])
  useEffect(() => { const h = () => { if (document.visibilityState === 'hidden') flush() }; document.addEventListener('visibilitychange', h); return () => { document.removeEventListener('visibilitychange', h); flush() } }, [flush])
  return { v, set: (x: string) => { const s = st.current; s.v = x; set(x); clearTimeout(s.timer); s.timer = setTimeout(flush, ms) }, flush }
}
export function useBlobUrl(b: Blob | undefined) {
  const [u, set] = useState('')
  useEffect(() => { if (!b) return; const x = URL.createObjectURL(b); set(x); return () => URL.revokeObjectURL(x) }, [b])
  return u
}
/** 時間のかかる処理。画面を離れたら中止する */
export function useTask() {
  const [busy, set] = useState<string | null>(null)
  const ac = useRef<AbortController | null>(null)
  useEffect(() => () => ac.current?.abort(), [])
  const run = async (label: string, f: (signal: AbortSignal, say: (s: string) => void) => Promise<unknown>) => {
    if (ac.current) return
    const a = (ac.current = new AbortController())
    set(label)
    try { await f(a.signal, set) } catch (e) { if (!a.signal.aborted) { console.error(e); toast(errText(e), undefined, 7000) } } finally { ac.current = null; set(null) }
  }
  return { busy, run, stop: () => ac.current?.abort() }
}
export const Busy = ({ t }: { t: { busy: string | null; stop: () => void } }) => t.busy ? <div className="note row"><span className="grow">{t.busy}</span><button className="btn sm" onClick={t.stop}>中止</button></div> : null
export const mc = (n: number) => `var(--m${((n % 8) + 8) % 8})`
