import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Copy, KeyRound, RefreshCw, Smartphone } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { db, ZemiDB } from '../db/schema'
import { dbName, listSpaces, spaceId, type Space } from '../db/spaces'
import { createSpace, editSpace, within } from '../db/workspace'
import { isDesk } from '../lib/device'
import { fmtSize } from '../lib/text'
import { accept, configOf, enable, invite, join, missing, receiveAll, setSync, stateOf, stop, syncOnce, type Invite } from '../sync/engine'
import { readCode } from '../sync/crypt'
import { busySync, tick } from '../sync/run'
import { Busy, chooseDlg, Field, Sheet, Switch, toast, useTask } from './kit'
import { Avatar, switchSpace, useSpaces } from './Spaces'

const Row = ({ label, sub, children }: { label: string; sub?: string; children: React.ReactNode }) => <div className="row" style={{ minHeight: 52, padding: '6px 0' }}><span className="grow">{label}{sub && <><br /><span className="tiny">{sub}</span></>}</span>{children}</div>
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? 'たった今' : m < 60 ? `${m}分前` : m < 1440 ? `${Math.round(m / 60)}時間前` : `${Math.round(m / 1440)}日前` }
const useBusy = () => useSyncExternalStore(busySync.subscribe, busySync.get)

/** 開いていないワークスペースも、画面を出しているあいだだけ開いて読む */
function useDb(id: string) {
  const [d, set] = useState<ZemiDB | null>(id === spaceId ? db : null)
  useEffect(() => { if (id === spaceId) return; const x = new ZemiDB(dbName(id)); set(x); return () => x.close() }, [id])
  return d
}
/** 今のワークスペースの同期の様子を短い言葉で */
export function useSyncLabel(): string {
  const busy = useBusy(), s = useLiveQuery(async () => ({ c: await configOf(db), st: await stateOf(db), n: await db.outbox.count() }))
  return !s?.c ? '' : busy ? '同期しています' : s.st.error ? '同期できていません' : s.n ? '未送信の変更があります' : s.st.at ? '同期済み' : '同期の準備中'
}
export function SyncView() {
  const spaces = useSpaces(), [code, setCode] = useState(false)
  return <div className="app"><header className="top"><a className="ib" href="#/settings" aria-label="戻る"><ChevronLeft size={24} /></a><h1 className="t">同期</h1></header>
    <main className="pad col" style={{ gap: 22 }}>
      <p className="sub">スマホとパソコンなど、複数の端末で同じ中身を使えます。ワークスペースごとに、同期するかどうかと、音声を預けるかどうかを選べます。鍵もワークスペースごとに別です。</p>
      <div>{spaces.map((s) => <Card key={s.id} s={s} spaces={spaces} />)}</div>
      <section className="note col"><b>別の端末のワークスペースを、この端末で使う</b><span className="sub">先に使っている端末で「別の端末をつなぐ」を押し、出てきたコードを入れます。</span><button className="btn" onClick={() => setCode(true)}><KeyRound size={18} />コードを入れる</button></section>
      <details><summary className="sub" style={{ minHeight: 40 }}>保存先と安全について</summary><ul className="sub" style={{ lineHeight: 1.8, paddingLeft: '1.3em' }}><li>端末の中で暗号化してから、Neon（シンガポール）に預けます。保存先からは中身を読めません。</li><li>鍵は、つないだ端末の中にだけあります。すべての端末をなくすと取り出せないので、バックアップも続けてください。</li><li>片方で消したものは、もう片方からも消えます。30日間は、どちらのごみ箱からでも戻せます。</li><li>AIのキーと、「文字起こしの方法」などの設定は送りません。端末ごとに選べます。</li></ul></details>
    </main>{code && <Join onClose={() => setCode(false)} />}</div>
}
function Card({ s, spaces }: { s: Space; spaces: Space[] }) {
  const d = useDb(s.id), t = useTask(), busy = useBusy(), here = s.id === spaceId, [ask, setAsk] = useState(false), [give, setGive] = useState(false), [, tickNow] = useState(0)
  const v = useLiveQuery(async () => { if (!d) return null; const c = await configOf(d); return { c, st: await stateOf(d), n: await d.outbox.count(), devs: (await d.common.where('id').startsWith('dev:').toArray()).sort((a, b) => (a.at ?? 0) - (b.at ?? 0)), miss: c ? await missing(d) : [] } }, [d])
  useEffect(() => { const h = setInterval(() => tickNow((x) => x + 1), 30_000); return () => clearInterval(h) }, [])
  if (!d || !v) return <div style={{ minHeight: 76 }} />
  const { c, st } = v, work = !!t.busy || (here && busy)
  const run = () => (here ? tick() : t.run('同期しています', () => syncOnce(d)))
  const off = async () => {
    const pick = await chooseDlg(`「${s.name}」の同期をやめますか？`, '', [{ id: 'here', label: 'この端末だけやめる', sub: 'この端末の中身は残り、ほかの端末では同期が続きます' }, { id: 'all', label: '保存先のデータも消す', sub: 'すべての端末で同期が止まります。中身は、それぞれの端末に残ります' }])
    if (pick) await t.run('同期を終えています', async (signal, say) => { await receiveAll(d, (a, n) => say(`先に、まだ受け取っていない音声を受け取っています（${a + 1}/${n}）`), signal); await stop(d, pick === 'all'); toast('同期をやめました') })
  }
  return <section aria-label={`${s.name}の同期`} style={{ borderBottom: '1px solid var(--line)', padding: '10px 0' }}>
    <div className="row" style={{ minHeight: 56 }}><Avatar s={s} size={38} /><span className="grow"><b>{s.name}</b>{here && <span className="tiny">　開いています</span>}<br /><span className="tiny num" role="status">{t.busy || (!c ? (st.gone ? '別の端末で保存先のデータが消されたため、同期を終えました。中身はこの端末に残っています' : 'この端末だけに保存') : work ? '同期しています…' : st.error ? `同期できていません。${st.error}` : `${st.at ? `同期済み　${ago(st.at)}` : 'まだ同期していません'}${v.n ? '　未送信あり' : ''}`)}</span></span><Switch label={`${s.name}を同期する`} on={!!c} set={(x) => { if (t.busy) return; if (x) setAsk(true); else void off() }} /></div>
    {c && <div style={{ paddingLeft: 50 }}>
      <Row label="この端末の音声も預ける" sub="オフでも、文字起こし・メモ・文献・写真は同期します"><Switch label={`${s.name}の音声も預ける`} on={c.audio} set={(x) => { void setSync(d, { audio: x }).then(() => { if (x) void run() }) }} /></Row>
      <Row label="音声とファイルを先に受け取る" sub={v.miss.length ? `まだ受け取っていないもの ${v.miss.length}件（${fmtSize(v.miss.reduce((n, m) => n + m.size, 0))}）。オフなら、再生するときに受け取ります` : 'オフなら、再生するときに受け取ります'}><Switch label={`${s.name}の音声とファイルを先に受け取る`} on={c.ahead} set={(x) => { void setSync(d, { ahead: x }).then(() => { if (x) void (here ? tick() : t.run('受け取っています', (signal, say) => receiveAll(d, (a, n) => say(`受け取っています（${a + 1}/${n}）`), signal))) }) }} /></Row>
      <p className="tiny" style={{ margin: '6px 0 10px' }}>つながっている端末：{v.devs.map((x) => x.name).join('、') || '確認中'}</p>
      <div className="row wrap"><button className="btn sm pri" disabled={!st.at} onClick={() => setGive(true)}><Smartphone size={16} />別の端末をつなぐ</button><button className="btn sm" disabled={work} onClick={() => { void run() }}><RefreshCw size={16} />今すぐ同期</button></div>
    </div>}
    {ask && <Start s={s} d={d} onClose={() => setAsk(false)} />}{give && <Give s={s} d={d} spaces={spaces} onClose={() => setGive(false)} />}
  </section>
}
function Start({ s, d, onClose }: { s: Space; d: ZemiDB; onClose: () => void }) {
  const t = useTask(), [audio, setAudio] = useState(true), size = useLiveQuery(async () => { let n = 0; await d.parts.each((p) => { n += p.size }); return n }, [d]), here = s.id === spaceId
  const go = () => t.run('保存先を用意しています', async () => { await enable(d, { audio, ahead: isDesk, name: s.name, color: s.color }); onClose(); toast('同期を始めました。続けて「別の端末をつなぐ」を押してください', undefined, 6000); if (here) void tick(); else void within(s.id, (x) => syncOnce(x)).catch(() => {}) })
  return <Sheet title={`「${s.name}」を同期する`} onClose={() => { if (!t.busy) onClose() }}><Busy t={t} /><p className="sub">文字起こし、メモ、論点、文献、写真、PDFを、この端末で暗号化してからネット上の保存先に預けます。ほかのワークスペースは送りません。</p>
    <Row label="音声も預ける" sub={size ? `今ある音声は${fmtSize(size)}です。あとから変えられます` : 'あとから変えられます'}><Switch label="音声も預ける" on={audio} set={setAudio} /></Row>
    <button className="btn pri" disabled={!!t.busy} onClick={go}>同期を始める</button></Sheet>
}
/** 別の端末に入れてもらうコード */
function Give({ s, d, spaces, onClose }: { s: Space; d: ZemiDB; spaces: Space[]; onClose: () => void }) {
  const devs = useLiveQuery(() => d.common.where('id').startsWith('dev:').toArray(), [d]), first = useRef<Set<string> | null>(null)
  // 相手がつながるのを待つあいだは、こまめに確かめる
  useEffect(() => { const h = setInterval(() => { void (s.id === spaceId ? tick() : syncOnce(d).catch(() => {})) }, 4000); return () => clearInterval(h) }, [s.id, d])
  useEffect(() => { if (!devs) return; if (!first.current) { first.current = new Set(devs.map((x) => x.id)); return } const x = devs.find((v) => !first.current!.has(v.id)); if (x) { onClose(); toast(`${x.name} がつながりました`, undefined, 6000) } }, [devs, onClose])
  const t = useTask(), [code, setCode] = useState(''), [all, setAll] = useState(false), [others, setOthers] = useState<Space[]>([])
  useEffect(() => { void (async () => { const r: Space[] = []; for (const x of spaces) if (x.id !== s.id && (await within(x.id, configOf))) r.push(x); setOthers(r) })() }, [spaces, s.id])
  useEffect(() => {
    let on = true; setCode('')
    void t.run('コードを作っています', async () => { const list = [s, ...(all ? others : [])], open = list.map((x) => ({ d: x.id === spaceId ? db : new ZemiDB(dbName(x.id)), name: x.name, color: x.color })); try { const c = await invite(open); if (on) setCode(c) } finally { for (const o of open) if (o.d !== db) o.d.close() } })
    return () => { on = false }
  }, [all])
  return <Sheet title="別の端末をつなぐ" onClose={onClose}><Busy t={t} />
    <ol className="steps" style={{ lineHeight: 1.8 }}><li>もう1台で、ゼミログ（{location.host}）を開く</li><li>設定 &gt; 同期 &gt;「コードを入れる」を押す</li><li>このコードを入れる</li></ol>
    <p className="code num" aria-label="つなぐコード">{code || '・・・・'}</p>
    {code && <button className="btn" onClick={() => { void navigator.clipboard.writeText(code).then(() => toast('コピーしました')) }}><Copy size={18} />コピー</button>}
    {!!others.length && <Row label="ほかの同期中のワークスペースも一緒につなぐ" sub={others.map((x) => x.name).join('、')}><Switch label="ほかの同期中のワークスペースも一緒につなぐ" on={all} set={setAll} /></Row>}
    <p className="tiny">10分間、一度だけ使えます。入れた端末では、このワークスペースのすべてを見て直せるようになります。自分の端末でだけ使ってください。</p></Sheet>
}
const empty = async (d: ZemiDB) => !(await configOf(d)) && !(await d.pages.count()) && !(await d.recordings.count()) && !(await d.refs.count()) && !(await d.docs.count())
export function Join({ onClose }: { onClose: () => void }) {
  const t = useTask(), spaces = useSpaces(), [v, setV] = useState('')
  const go = () => t.run('コードを確かめています', async (_s, say) => {
    const list = await accept(v), known = new Map<string, Space>(); for (const s of spaces) { const c = await within(s.id, configOf); if (c) known.set(c.key, s) }
    const fresh = list.filter((x) => !known.has(x.key)); if (!fresh.length) { onClose(); toast(`「${list[0].name}」は、もうこの端末につながっています`); return }
    const here = spaces.find((s) => s.id === spaceId)!, into = async (x: Invite, first: boolean): Promise<string> => {
      if (first && (await empty(db))) { await editSpace(spaceId, { name: x.name, color: x.color }); return spaceId }
      if (first && fresh.length === 1 && !(await configOf(db))) { const pick = await chooseDlg('どこに加えますか？', `「${x.name}」を受け取ります。今は「${here.name}」を開いています。`, [{ id: 'new', label: '別のワークスペースとして加える', sub: '中身は混ざりません' }, { id: 'here', label: `今の「${here.name}」と1つにまとめる`, sub: '両方の中身が合わさり、どの端末でも同じになります' }]); if (!pick) throw new Error('取りやめました。もう一度つなぐときは、新しいコードを出してください'); if (pick === 'here') return spaceId }
      // 同じ名前が並ばないよう、この端末だけで使っているほうに印を付ける
      for (const s of await listSpaces()) if (s.name === x.name && !(await within(s.id, configOf))) await editSpace(s.id, { name: `${s.name}（この端末）` })
      return (await createSpace({ name: x.name, color: x.color })).id
    }
    let open = spaceId
    for (const [i, x] of fresh.entries()) { const id = await into(x, i === 0); if (!i) open = id; say(`「${x.name}」を受け取っています`); await within(id, async (d) => { await join(d, x, isDesk); await syncOnce(d) }) }
    onClose(); toast(`「${fresh.map((x) => x.name).join('」「')}」をつなぎました`, undefined, 5000)
    if (open !== spaceId) await switchSpace(open); else { location.hash = '#/'; void tick() }
  })
  return <Sheet title="コードを入れる" onClose={() => { if (!t.busy) onClose() }}><Busy t={t} /><form className="col" onSubmit={(e) => { e.preventDefault(); void go() }}><Field label="先に使っている端末に出ているコード（12文字）"><input className="in code" autoFocus autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX" value={v} onChange={(e) => setV(e.target.value)} /></Field><button className="btn pri" disabled={!readCode(v) || !!t.busy}>つなぐ</button></form></Sheet>
}
