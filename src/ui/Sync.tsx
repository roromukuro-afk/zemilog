import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Copy, KeyRound, RefreshCw, Smartphone } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { db, ZemiDB } from '../db/schema'
import { dbName, firstSpace, getSpace, listSpaces, shared, spaceId, type Space } from '../db/spaces'
import { within } from '../db/workspace'
import { deviceName, isDesk, isIOS, isStandalone } from '../lib/device'
import { fmtSize } from '../lib/text'
import { active, connect, devices, elsewhere, index, leave, link, offer, optIn, optOut, optOutAll, reconcile, renameSpace, start, takeIn } from '../sync/account'
import { readCode } from '../sync/crypt'
import { configOf, missing, receiveAll, setSync, stateOf, syncOnce } from '../sync/engine'
import { busySync, tick } from '../sync/run'
import { Busy, chooseDlg, confirmDlg, Field, Sheet, Switch, toast, useTask } from './kit'
import { Avatar, switchSpace, useSpaces } from './Spaces'

const Row = ({ label, sub, children }: { label: string; sub?: string; children: React.ReactNode }) => <div className="row" style={{ minHeight: 52, padding: '6px 0' }}><span className="grow">{label}{sub && <><br /><span className="tiny">{sub}</span></>}</span>{children}</div>
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? 'たった今' : m < 60 ? `${m}分前` : m < 1440 ? `${Math.round(m / 60)}時間前` : `${Math.round(m / 1440)}日前` }
const useBusy = () => useSyncExternalStore(busySync.subscribe, busySync.get)
const LATER = 'zemi-sync-later'

/** 開いていないワークスペースも、画面を出しているあいだだけ開いて読む */
function useDb(id: string) {
  const [d, set] = useState<ZemiDB | null>(id === spaceId ? db : null)
  useEffect(() => { if (id === spaceId) return; const x = new ZemiDB(dbName(id)); set(x); return () => x.close() }, [id])
  return d
}
/** 同期しているか。まだ分からないあいだは undefined */
export const useActive = () => useLiveQuery(active)
/** 今のワークスペースの同期の様子を短い言葉で */
export function useSyncLabel(): string {
  const busy = useBusy(), on = useActive(), s = useLiveQuery(async () => ({ c: await configOf(db), st: await stateOf(db), n: await db.outbox.count() }))
  return !s || !on ? '' : !s.c ? (busy ? '同期しています' : 'この端末だけ') : busy ? '同期しています' : s.st.error ? '同期できていません' : s.n ? '未送信の変更があります' : s.st.at ? '同期済み' : '同期の準備中'
}
export function SyncView() {
  const spaces = useSpaces(), on = useActive(), devs = useLiveQuery(devices, [], []), other = useLiveQuery(elsewhere, [], []), t = useTask(), busy = useBusy(), [give, setGive] = useState(false)
  const quit = async () => { if (await confirmDlg('この端末の同期をやめますか？', '中身はこの端末に残り、ほかの端末では同期が続きます。また使うときは、コードを入れてつなぎます。', 'やめる')) await t.run('同期を終えています', async (signal, say) => { await pullAll(say, signal); await leave(); toast('この端末の同期をやめました') }) }
  if (on === undefined) return <div className="app" />
  return <div className="app"><header className="top"><a className="ib" href="#/settings" aria-label="戻る"><ChevronLeft size={24} /></a><h1 className="t">同期</h1></header>
    <main className="pad col" style={{ gap: 22 }}><Busy t={t} />
      {!on ? <Begin /> : <>
        <section className="col"><p className="sub" aria-label="つながっている端末">つながっている端末：{devs.map((x) => x.name).join('、')}</p><div className="row wrap"><button className="btn pri" onClick={() => setGive(true)}><Smartphone size={18} />別の端末をつなぐ</button><button className="btn" disabled={busy || !!t.busy} onClick={() => { void tick({ all: true }) }}><RefreshCw size={17} />今すぐ同期</button></div></section>
        <section><h2>ワークスペース</h2><p className="sub">新しく作ったものも含めて、自動で同期します。同期したくないものだけ、オフにしてください。</p>{spaces.map((s) => <Card key={s.id} s={s} />)}
          {other.map((r) => <div className="row" key={r.id} style={{ minHeight: 64 }}><Avatar s={{ name: r.name, color: r.color ?? 0 }} size={38} /><span className="grow"><b>{r.name}</b><br /><span className="tiny">ほかの端末にあります</span></span><button className="btn sm" disabled={!!t.busy} onClick={() => t.run(`「${r.name}」を受け取っています`, async () => { await takeIn(r.id.slice(3)); void tick({ all: true }) })}>この端末でも使う</button></div>)}</section>
      </>}
      <details><summary className="sub" style={{ minHeight: 40 }}>保存先と安全について</summary><ul className="sub" style={{ lineHeight: 1.8, paddingLeft: '1.3em' }}><li>端末の中で暗号化してから、Neon（シンガポール）に預けます。保存先からは中身を読めません。</li><li>鍵はワークスペースごとに別で、つないだ端末の中にだけあります。すべての端末をなくすと取り出せないので、2台以上つなぐか、バックアップも残してください。</li><li>片方で消したものは、もう片方からも消えます。30日間は、どちらからでも戻せます。</li><li>AIのキーと、「文字起こしの方法」などの設定は送りません。端末ごとに選べます。</li></ul></details>
      {on && <button className="btn sm dan" style={{ justifySelf: 'start' }} disabled={!!t.busy} onClick={() => { void quit() }}>この端末の同期をやめる</button>}
    </main>{give && <Give onClose={() => setGive(false)} />}</div>
}
/** 同期をやめる前に、まだ手元にない音声を受け取る */
async function pullAll(say: (s: string) => void, signal: AbortSignal) { for (const s of await listSpaces()) await within(s.id, async (d) => { if (await configOf(d)) await receiveAll(d, (a, n) => say(`「${s.name}」の、まだ受け取っていない音声を受け取っています（${a + 1}/${n}）`), signal) }) }

/** ホームに同期の案内を出しているか（このワークスペースを外しているときは、代わりにバックアップを促す） */
export function useSyncPrompt(): boolean {
  const v = useLiveQuery(async () => ({ on: await active(), devs: (await devices()).length, off: !!(await getSpace(spaceId))?.off }))
  let later = false; try { later = !!localStorage.getItem(LATER) } catch { /* 案内を出す */ }
  return !v || (v.on ? !v.off && v.devs < 2 : !later)
}
// ───── 始める
/** ホームに出す案内。始めるか、先に使っている端末につなぐか */
export function SyncCard() {
  const on = useActive(), devs = useLiveQuery(devices, [], null), [hide, setHide] = useState(() => { try { return !!localStorage.getItem(LATER) } catch { return false } }), [join, setJoin] = useState(false), [give, setGive] = useState(false), recs = useLiveQuery(() => db.recordings.count())
  const later = () => { setHide(true); try { localStorage.setItem(LATER, '1') } catch { /* 次に開いたときにまた出す */ } }
  if (on === undefined || recs === undefined || devs === null) return null
  if (on) return devs.length > 1 && !give ? null : <section className="note col" aria-label="別の端末をつなぐ案内"><b>もう1台をつなぎましょう</b><span className="sub">同期の鍵は、まだこの端末にしかありません。{isDesk ? 'スマホ' : 'パソコン'}もつなぐと、同じ中身を使えて、片方が壊れても残ります。</span><button className="btn pri" style={{ justifySelf: 'start' }} onClick={() => setGive(true)}><Smartphone size={18} />別の端末をつなぐ</button>{give && <Give onClose={() => setGive(false)} />}</section>
  if (hide) return null
  return <section className="note col" aria-label="同期の案内"><b>同期を始めましょう</b><span className="sub">スマホとパソコンで、録音も文字起こしも文献も同じ中身になります。暗号化してから預けるので、保存先からは読めません。</span>
    {isIOS && !isStandalone && <span className="tiny">iPhoneでは、先にホーム画面へ追加し、そのアプリの中で始めてください。</span>}
    {isDesk && !recs ? <><div className="row wrap"><button className="btn pri" onClick={() => setJoin(true)}><KeyRound size={18} />コードを入れる</button><a className="btn" style={{ textDecoration: 'none', color: 'var(--ink)' }} href="#/settings/sync">この端末で始める</a></div><span className="tiny">スマホで先に始めて、設定 &gt; 同期 の「別の端末をつなぐ」で出るコードを、ここに入れます。</span></>
      : <><div className="row wrap"><a className="btn pri" style={{ textDecoration: 'none' }} href="#/settings/sync">この端末で始める</a><button className="btn" onClick={() => setJoin(true)}><KeyRound size={18} />コードを入れる</button></div><span className="tiny">先に別の端末で始めているときは、その端末に出るコードを入れます。</span></>}
    <button className="btn sm" style={{ justifySelf: 'start' }} onClick={later}>この端末だけで使う</button>{join && <Join onClose={() => setJoin(false)} />}</section>
}
function Begin() {
  const t = useTask(), spaces = useSpaces(), [off, setOff] = useState<string[]>([]), [audio, setAudio] = useState(true), [join, setJoin] = useState(false)
  const size = useLiveQuery(async () => { let n = 0; for (const s of await listSpaces()) n += await within(s.id, async (d) => { let m = 0; await d.parts.each((p) => { m += p.size }); return m }); return n }, [])
  const go = () => t.run('保存先を用意しています', async (_s, say) => {
    await start(audio)
    for (const s of spaces) await shared.spaces.put({ ...(await getSpace(s.id))!, off: off.includes(s.id) })
    await reconcile(say); toast('同期を始めました'); void tick({ all: true })
  })
  return <><p className="sub">スマホとパソコンなど、つないだ端末がいつも同じ中身になります。一度始めると、新しく作ったワークスペースも自動で同期します。</p>
    <section className="col"><h2>この端末から始める</h2><Busy t={t} /><div>{spaces.map((s) => <Row key={s.id} label={s.name}><Switch label={`${s.name}を同期する`} on={!off.includes(s.id)} set={(x) => setOff(x ? off.filter((y) => y !== s.id) : [...off, s.id])} /></Row>)}
      <Row label="音声も預ける" sub={size ? `今ある音声は${fmtSize(size)}です。オフでも、文字起こし・メモ・文献・写真は同期します` : 'オフでも、文字起こし・メモ・文献・写真は同期します'}><Switch label="音声も預ける" on={audio} set={setAudio} /></Row></div>
      <button className="btn pri" disabled={!!t.busy} onClick={go}>同期を始める</button></section>
    <section className="note col"><b>先に別の端末で始めているとき</b><span className="sub">その端末の 設定 &gt; 同期 で「別の端末をつなぐ」を押し、出てきたコードを入れます。</span><button className="btn" onClick={() => setJoin(true)}><KeyRound size={18} />コードを入れる</button></section>{join && <Join onClose={() => setJoin(false)} />}</>
}
function Card({ s }: { s: Space }) {
  const d = useDb(s.id), t = useTask(), busy = useBusy(), here = s.id === spaceId, [, again] = useState(0)
  const v = useLiveQuery(async () => { if (!d) return null; const c = await configOf(d); return { c, st: await stateOf(d), n: await d.outbox.count(), miss: c ? await missing(d) : [] } }, [d])
  useEffect(() => { const h = setInterval(() => again((x) => x + 1), 30_000); return () => clearInterval(h) }, [])
  if (!d || !v) return <div style={{ minHeight: 76 }} />
  const { c, st } = v, why = busySync.why(), run = () => (here ? tick() : t.run('同期しています', () => syncOnce(d)))
  const off = async () => {
    const pick = await chooseDlg(`「${s.name}」の同期をやめますか？`, '', [{ id: 'here', label: 'この端末では同期しない', sub: 'この端末の中身は残り、ほかの端末では同期が続きます' }, { id: 'all', label: 'どの端末でも同期せず、保存先からも消す', sub: '中身は、それぞれの端末に残ります。受け取っていない音声は、録音した端末にだけ残ります' }])
    if (pick) await t.run('同期を終えています', async (signal, say) => { await receiveAll(d, (a, n) => say(`先に、まだ受け取っていない音声を受け取っています（${a + 1}/${n}）`), signal); await (pick === 'all' ? optOutAll : optOut)(s.id); toast(`「${s.name}」の同期をやめました`) })
  }
  return <section aria-label={`${s.name}の同期`} style={{ borderBottom: '1px solid var(--line)', padding: '10px 0' }}>
    <div className="row" style={{ minHeight: 56 }}><Avatar s={s} size={38} /><span className="grow"><b>{s.name}</b>{here && <span className="tiny">　開いています</span>}<br /><span className="tiny num" role="status">{t.busy || (!c ? (s.off ? 'この端末だけに保存' : busy ? '同期に加えています…' : why ? `まだ同期に加えられていません。${why}` : 'まもなく同期に加わります') : here && busy ? '同期しています…' : st.error ? `同期できていません。${st.error}` : `${st.at ? `同期済み　${ago(st.at)}` : 'まもなく同期します'}${v.n ? '　未送信あり' : ''}`)}</span></span><Switch label={`${s.name}を同期する`} on={!s.off} set={(x) => { if (t.busy) return; if (x) void t.run('同期に加えています', async () => { await optIn(s.id); void tick({ all: true }) }); else void off() }} /></div>
    {c && <details style={{ paddingLeft: 50 }}><summary className="tiny" style={{ minHeight: 34 }}>音声の設定{v.miss.length ? `（受け取っていないもの ${v.miss.length}件）` : ''}</summary>
      <Row label="この端末の音声も預ける" sub="オフでも、文字起こし・メモ・文献・写真は同期します"><Switch label={`${s.name}の音声も預ける`} on={c.audio} set={(x) => { void setSync(d, { audio: x }).then(() => { if (x) void run() }) }} /></Row>
      <Row label="音声とファイルを先に受け取る" sub={v.miss.length ? `まだ受け取っていないもの ${v.miss.length}件（${fmtSize(v.miss.reduce((n, m) => n + m.size, 0))}）。オフなら、再生するときに受け取ります` : 'オフなら、再生するときに受け取ります'}><Switch label={`${s.name}の音声とファイルを先に受け取る`} on={c.ahead} set={(x) => { void setSync(d, { ahead: x }).then(() => { if (x) void (here ? tick() : t.run('受け取っています', (signal, say) => receiveAll(d, (a, n) => say(`受け取っています（${a + 1}/${n}）`), signal))) }) }} /></Row></details>}
  </section>
}
/** 別の端末に入れてもらうコード */
function Give({ onClose }: { onClose: () => void }) {
  const t = useTask(), [code, setCode] = useState(''), devs = useLiveQuery(devices), first = useRef<Set<string> | null>(null)
  // 相手がつながるのを待つあいだは、こまめに確かめる
  useEffect(() => { const h = setInterval(() => { void syncOnce(index).catch(() => {}) }, 4000); return () => clearInterval(h) }, [])
  useEffect(() => { if (!devs) return; if (!first.current) { first.current = new Set(devs.map((x) => x.id)); return } const x = devs.find((v) => !first.current!.has(v.id)); if (x) { onClose(); toast(`${x.name} がつながりました`, undefined, 6000) } }, [devs, onClose])
  useEffect(() => { void t.run('コードを作っています', async () => setCode(await offer())) }, [])
  return <Sheet title="別の端末をつなぐ" onClose={onClose}><Busy t={t} />
    <ol className="steps" style={{ lineHeight: 1.8 }}><li>もう1台で、ゼミログ（{location.host}）を開く</li><li>最初の画面の「コードを入れる」を押す</li><li>このコードを入れる</li></ol>
    <p className="code num" aria-label="つなぐコード">{code || '・・・・'}</p>
    {code && <button className="btn" onClick={() => { void navigator.clipboard.writeText(code).then(() => toast('コピーしました')) }}><Copy size={18} />コピー</button>}
    <p className="tiny">10分間、一度だけ使えます。入れた端末では、同期しているすべてのワークスペースを見て直せるようになります。自分の端末でだけ使ってください。</p></Sheet>
}
const empty = async (d: ZemiDB) => !(await configOf(d)) && !(await d.pages.count()) && !(await d.recordings.count()) && !(await d.refs.count()) && !(await d.docs.count())
export function Join({ onClose }: { onClose: () => void }) {
  const t = useTask(), [v, setV] = useState('')
  const go = () => t.run('コードを確かめています', async (_s, say) => {
    const r = await connect(v), here = (await getSpace(spaceId))!
    await shared.spaces.put(here)
    // まだ何も入れていなければ、今のワークスペースがそのまま相手のものになる
    if (r && (await empty(db))) { say(`「${r.name}」を受け取っています`); await link(spaceId, r); await shared.spaces.update(spaceId, { name: r.name, color: r.color ?? 0 }) }
    else if (r && !(await configOf(db))) {
      const pick = await chooseDlg('今ある中身をどうしますか？', `「${r.name}」を受け取ります。この端末の「${here.name}」にも中身があります。`, [{ id: 'new', label: '別々のワークスペースのままにする', sub: 'どちらも、すべての端末で使えるようになります' }, { id: 'here', label: `「${r.name}」と1つにまとめる`, sub: '両方の中身が合わさります' }])
      if (pick === 'here') { await link(spaceId, r); await shared.spaces.update(spaceId, { name: r.name, color: r.color ?? 0 }) }
      else if (here.name === firstSpace().name || here.name === r.name) await renameSpace(spaceId, { name: `${here.name}（${deviceName().split('（')[0]}）`, color: here.color })
    }
    await reconcile(say); onClose(); toast('つなぎました。受け取ったものから順に表示します', undefined, 5000); location.hash = '#/'; void tick({ all: true })
    const to = r && (await listSpaces()).find((s) => s.cloud === r.id.slice(3)); if (to && to.id !== spaceId) await switchSpace(to.id)
  })
  return <Sheet title="コードを入れる" onClose={() => { if (!t.busy) onClose() }}><Busy t={t} /><form className="col" onSubmit={(e) => { e.preventDefault(); void go() }}><Field label="先に使っている端末に出ているコード（12文字）"><input className="in code" autoFocus autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX" value={v} onChange={(e) => setV(e.target.value)} /></Field><button className="btn pri" disabled={!readCode(v) || !!t.busy}>つなぐ</button></form></Sheet>
}
