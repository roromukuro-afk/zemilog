import { useLiveQuery } from 'dexie-react-hooks'
import { BatteryLow, BookOpen, Bookmark, Camera, Check, ChevronDown, Moon, Pause, Play, Plus, Send, Smartphone, Square, Sun, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { fileBlob } from '../db/bin'
import { db, uid, type Mark } from '../db/schema'
import { ancestors } from '../db/ops'
import { setSetting, useSettings, type Settings } from '../db/settings'
import { kick } from '../ai/transcribe'
import { shortCite } from '../lib/bib'
import { fmtSize, fmtTime } from '../lib/text'
import { storeFile } from '../lib/files'
import { BgTest, type Verdict } from '../rec/bgtest'
import { isDesk, isIOS, isStandalone } from '../lib/device'
import { SpaceButton, useSpaces } from './Spaces'
import { importAudio, recorder } from '../rec/recorder'
import { confirmDlg, errText, Field, go, mc, promptDlg, Sheet, Switch, toast, useBlobUrl } from './kit'
import { PagePicker } from './PageView'
import { player } from '../rec/player'

export const useRec = () => useSyncExternalStore(recorder.subscribe, recorder.getSnapshot)
export const LABELS = ['重要', '疑問', '考えが変わった', '決定', '宿題', 'あとで調べる']

export function RecordScreen({ query }: { query: URLSearchParams }) {
  const s = useRec()
  return s.state === 'idle' || (s.state === 'starting' && !s.id) ? <Setup query={query} /> : <Live />
}

function Setup({ query }: { query: URLSearchParams }) {
  const st = useSettings(), snap = useRec(), spaces = useSpaces()
  const pages = useLiveQuery(() => db.pages.toArray(), [], []), members = useLiveQuery(() => db.members.orderBy('name').toArray(), [], [])
  const [pageId, setPage] = useState<string | null>(query.get('page')), [title, setTitle] = useState(''), [who, setWho] = useState<string[]>([]), [count, setCount] = useState(0)
  const [pick, setPick] = useState(false), [busy, setBusy] = useState(''), [free, setFree] = useState<number | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const importing = query.get('import') === '1'
  useEffect(() => { void navigator.storage?.estimate?.().then((e) => setFree((e.quota ?? 0) - (e.usage ?? 0))).catch(() => {}) }, [])
  const page = pages.find((p) => p.id === pageId)
  const auto = `${new Date().toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' })}の${page ? page.title : '自主ゼミ'}`
  const hours = free === null ? null : free / ((st.bitrate / 8) * 3600)
  const o = { pageId: page ? pageId : null, title: title.trim() || auto, participants: who, speakerCount: count || undefined }
  const start = async () => {
    player.pause(); setBusy('マイクを準備しています')
    try { await recorder.start(o) } catch (e) { toast(errText(e), undefined, 9000) } finally { setBusy('') }
  }
  const load = async (fs: File[]) => {
    if (!fs.length) return
    setBusy('音声を読み込んでいます')
    try {
      let last = ''
      for (const f of fs) last = await importAudio(f, { ...o, title: fs.length === 1 ? title.trim() : '' })
      void kick(); go(`r/${last}`, true)
    } catch (e) { toast(errText(e), undefined, 7000) } finally { setBusy('') }
  }
  const addMember = async () => { const n = await promptDlg('参加者を追加', '名前', '', '追加'); if (!n) return; const id = uid(); await db.members.add({ id, name: n, color: members.length % 8, voiceSec: 0, createdAt: Date.now() }); setWho((w) => [...w, id]) }
  return (
    <div className="app">
      <header className="top"><button className="ib" onClick={() => (page ? go(`p/${page.id}`, true) : go('', true))} aria-label="閉じる"><X size={23} /></button><h1 className="t">{importing ? '音声を取り込む' : '録音の準備'}</h1></header>
      <main className="pad col" style={{ gap: 20 }}>
        {snap.error && <p className="note warn">{snap.error}</p>}
        {spaces.length > 1 && <div className="row"><span className="sub">保存先</span><SpaceButton compact /></div>}
        <Field label="研究テーマ"><button type="button" className="in row" onClick={() => setPick(true)}>{page && <i style={{ width: 5, height: 20, background: mc(page.color), borderRadius: 2 }} />}<span className="grow" style={{ textAlign: 'left' }}>{page ? [...ancestors(pages, page.id)].map((p) => p.title).join(' / ') : '未分類'}</span><ChevronDown size={18} /></button></Field>
        <Field label="題名"><input className="in" value={title} placeholder={auto} onChange={(e) => setTitle(e.target.value)} /></Field>
        <div className="f"><span>参加者（選ぶと話者分離の精度が上がり、声を覚えた人には名前が付きます）</span><div className="chips">{members.map((m) => <button key={m.id} className="chip" aria-pressed={who.includes(m.id)} onClick={() => setWho((w) => (w.includes(m.id) ? w.filter((x) => x !== m.id) : [...w, m.id]))}>{m.name}</button>)}<button className="chip" onClick={addMember}><Plus size={16} />追加</button></div></div>
        {who.length < 2 && <Field label="話す人数"><select className="in" value={count} onChange={(e) => setCount(Number(e.target.value))}><option value={0}>自動で判定</option>{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}人</option>)}</select></Field>}
        {!importing && <ModePick st={st} />}
        {st.consentNote && !importing && <p className="note row"><span className="grow">録音することを参加者全員に伝え、了承を得てから始めてください。</span><button className="ib" aria-label="この案内を今後表示しない" onClick={() => setSetting('consentNote', false)}><X size={18} /></button></p>}
        <input ref={file} type="file" hidden multiple accept="audio/*,video/mp4,video/webm,.m4a,.mp3,.wav,.ogg,.webm,.aac,.flac" onChange={(e) => { void load([...(e.target.files ?? [])]); e.target.value = '' }} />
        {importing ? <button className="btn pri full" disabled={!!busy} onClick={() => file.current?.click()}><Upload size={19} />{busy || '音声ファイルを選ぶ'}</button> : <button className="btn full" disabled={!!busy} onClick={() => file.current?.click()}><Upload size={18} />録音済みの音声を取り込む</button>}
        {isIOS && importing && <div className="note"><b>ボイスメモから取り込むには</b><ol className="steps"><li>ボイスメモで録音を選び、「…」を押す</li><li>「“ファイル”に保存」を選ぶ</li><li>ここに戻って「音声ファイルを選ぶ」から選ぶ</li></ol><span className="sub">ボイスメモは画面を消しても録音が続くので、長時間の録音にはこの方法が確実です。</span></div>}
        <p className="tiny">{hours !== null && hours < 5 && <b className="err">空き容量が少なく、録音できるのは約{Math.max(0, hours).toFixed(1)}時間です。<br /></b>}録音は数秒ごとに端末へ保存されます。途中でブラウザーが落ちても、直前までの音声が残ります。</p>
      </main>
      {!importing && <div className="startbar"><button className="btn red full" disabled={!!busy} onClick={start}>{busy || '録音を始める'}</button></div>}
      {pick && <PagePicker title="テーマを選ぶ" pages={pages} none="未分類" onClose={() => setPick(false)} onPick={(p) => { setPage(p); setPick(false) }} />}
    </div>
  )
}

function useClock(ms = 250) { const [, set] = useState(0); useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t) }, [ms]); return recorder.elapsed() }
export const Clock = () => <span className="num">{fmtTime(useClock())}</span>

function Wave() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!, g = c.getContext('2d')!
    const hist: number[] = []
    let raf = 0, last = 0
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw)
      if (now - last < 60) return
      last = now
      const st = recorder.getSnapshot()
      const w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
      const n = Math.floor(w / 5)
      if (st.state === 'recording') hist.push(st.interrupted ? 0 : Math.min(1, Math.sqrt(recorder.level()) * 2.1))
      while (hist.length > n) hist.shift()
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h)
      g.strokeStyle = getComputedStyle(c).color; g.lineWidth = 3; g.lineCap = 'round'; g.beginPath()
      hist.forEach((v, i) => { const x = w - (hist.length - i) * 5 + 2, a = Math.max(1, v * h * .46); g.moveTo(x - a * .06, h / 2 + a); g.lineTo(x + a * .06, h / 2 - a) })
      g.stroke()
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])
  return <canvas ref={ref} className="wave" aria-hidden />
}

function Live() {
  const s = useRec()
  const rec = useLiveQuery(() => (s.id ? db.recordings.get(s.id) : undefined), [s.id])
  const marks = useLiveQuery(() => db.marks.where('recordingId').equals(s.id ?? '').reverse().sortBy('t'), [s.id], []) as Mark[]
  const [memo, setMemo] = useState(''), at = useRef<number | null>(null)
  const [dark, setDark] = useState<'' | 'auto' | 'lock'>(''), st = useSettings(), [refs, setRefs] = useState(false), cam = useRef<HTMLInputElement>(null)
  const add = async (m: Partial<Mark>) => { const id = uid(); await db.marks.add({ id, recordingId: s.id!, t: recorder.elapsed(), kind: 'bookmark', label: '', text: '', createdAt: Date.now(), ...m }); navigator.vibrate?.(12); return id }
  const send = async () => { if (!memo.trim()) return; const t = at.current ?? recorder.elapsed(); setMemo(''); at.current = null; await add({ kind: 'memo', text: memo.trim(), t }) }
  const photo = async (f?: File) => { if (!f) return; const t = recorder.elapsed(); try { const x = await storeFile(f, `板書_${Date.now()}.jpg`); await add({ kind: 'photo', fileId: x.id, label: '写真', t }) } catch (e) { toast(errText(e)) } }
  const stop = async () => { if (!(await confirmDlg('録音を終わりますか？', `${fmtTime(recorder.elapsed())} 録音しました。`, '終わる', false))) return; if (memo.trim()) await send(); const id = await recorder.stop(); void kick(); if (id) go(`r/${id}`, true) }
  const paused = s.state === 'paused', memoBox = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.repeat || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || document.querySelector('.ov,.pocket')) return
      const k = e.key.toLowerCase()
      if (k === 'b') void add({ label: '重要' }).then(() => toast('「重要」のしおりを付けました'))
      else if (k === 'm') { e.preventDefault(); memoBox.current?.focus() } else if (k === 'p') { if (recorder.getSnapshot().state === 'paused') void recorder.resume().catch((x) => toast(errText(x))); else recorder.pause() }
    }
    addEventListener('keydown', key); return () => removeEventListener('keydown', key)
  }, [s.id])
  const calm = s.state === 'recording' && s.keepOpen && st.autoDim && !isDesk && !dark && !refs && !memo && !s.interrupted && !s.silent
  // しばらく触っていなければ自動で暗くする。入力中や警告が出ているときは暗くしない
  useEffect(() => {
    if (!calm) return
    let t = setTimeout(() => setDark('auto'), DIM_MS)
    const poke = () => { clearTimeout(t); t = setTimeout(() => { if (!document.querySelector('.ov')) setDark('auto'); else poke() }, DIM_MS) }
    for (const e of ['pointerdown', 'keydown', 'scroll']) addEventListener(e, poke, { capture: true, passive: true })
    return () => { clearTimeout(t); for (const e of ['pointerdown', 'keydown', 'scroll']) removeEventListener(e, poke, { capture: true }) }
  }, [calm])
  // 録音が止まったら、暗いままにせず知らせる
  useEffect(() => { if (s.interrupted || s.silent) { setDark((d) => (d === 'auto' ? '' : d)); navigator.vibrate?.([200, 100, 200]) } }, [s.interrupted, s.silent])
  const low = s.battery && !s.battery.charging && s.battery.level <= .2
  return (
    <div className="recscr">
      <div className="row"><span className={`live${paused ? ' pau' : ' on'}`}>{s.state === 'stopping' ? '保存しています' : paused ? '一時停止中' : '録音中'}</span><span className="grow" />{!isDesk && <button className="btn sm" onClick={() => setDark('lock')}><Moon size={16} />暗くする</button>}<button className="ib" aria-label="録音を続けたまま他の画面へ" onClick={() => go(rec?.pageId ? `p/${rec.pageId}` : '')}><ChevronDown size={24} /></button></div>
      <p className="sub" style={{ overflowWrap: 'anywhere' }}>{rec?.title}</p>
      <div className="clock"><Clock /></div>
      {dark ? <div className="wave" /> : <Wave />}
      {s.interrupted && <p className="note warn" role="alert">マイクが止まっています（{s.interrupted}）。この画面を開いたままにすると自動で再開します。{isIOS && '再開しないときは、いったん終わってアプリを開き直してください。それでも録れなければ、iPhoneを再起動すると直ることがあります。'}</p>}
      {s.keepOpen && !s.wake && s.state === 'recording' && <p className="note warn">{isDesk ? '自動でスリープするのを止められませんでした。' : 'この端末では、画面が自動で消えるのを止められませんでした。'}{isDesk ? 'パソコンの設定でスリープしないように' : isIOS ? '「設定」>「画面表示と明るさ」>「自動ロック」を「なし」' : '端末の設定で「画面の自動消灯」を最長'}にしてから録音してください。</p>}
      {low && <p className="note warn row"><BatteryLow size={20} /><span className="grow">電池が残り{Math.round(s.battery!.level * 100)}%です。充電しながら録音してください。</span></p>}
      {!s.interrupted && s.silent && <p className="note warn" role="alert">音が入っていません。マイクがふさがれていないか確認してください。</p>}
      {s.lastGap && !s.interrupted && <p className="note warn row"><span className="grow">{fmtTime(s.lastGap.start)}〜{fmtTime(s.lastGap.end)} は録音できていません（{s.lastGap.reason}）。</span><button className="ib" aria-label="閉じる" onClick={() => recorder.dismissGap()}><X size={18} /></button></p>}
      <div className="hs" style={{ margin: '10px -16px' }}>{LABELS.map((l) => <button key={l} className="chip" onClick={() => add({ label: l }).then(() => toast(`「${l}」のしおりを付けました`))}><Bookmark size={15} />{l}</button>)}</div>
      <ul className="marks">{marks.map((m) => <MarkRow key={m.id} m={m} />)}{!marks.length && <li className="sub">しおり・メモ・写真は、押した時刻といっしょに残ります。</li>}</ul>
      <form className="row" style={{ padding: '10px 0' }} onSubmit={(e) => { e.preventDefault(); void send() }}>
        <button type="button" className="ib" aria-label="板書や資料を撮る" onClick={() => cam.current?.click()}><Camera size={23} /></button><button type="button" className="ib" aria-label="今見ている文献を記録" onClick={() => setRefs(true)}><BookOpen size={22} /></button>
        <input ref={memoBox} className="in grow" aria-label="メモ" placeholder="メモを書く" enterKeyHint="send" value={memo} onChange={(e) => { if (!memo) at.current = recorder.elapsed(); setMemo(e.target.value) }} />
        <button className="ib" aria-label="メモを残す" disabled={!memo.trim()}><Send size={21} /></button>
        <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void photo(e.target.files?.[0]); e.target.value = '' }} />
      </form>
      <div className="ctl"><button className="btn" disabled={s.state === 'stopping'} style={{ minHeight: 56 }} onClick={() => (paused ? recorder.resume().catch((e) => toast(errText(e))) : recorder.pause())}>{paused ? <><Play size={19} />再開</> : <><Pause size={19} />一時停止</>}</button><button className="btn red" style={{ minHeight: 56 }} disabled={s.state === 'stopping'} onClick={stop}><Square size={17} fill="currentColor" />終わる</button></div>
      <p className="tiny num" style={{ textAlign: 'center', paddingTop: 8 }}>保存済み {fmtSize(s.bytes)}{isDesk ? '　ほかのタブやアプリに切り替えても続きます' : !s.keepOpen ? '　画面を消しても録音します' : s.wake ? '　画面はついたままになります' : ''}</p>
      {dark && <Dim lock={dark === 'lock'} onClose={() => setDark('')} mark={() => add({ label: '重要' })} />}
      {refs && <PickRef onClose={() => setRefs(false)} pick={async (id, label) => { await add({ kind: 'ref', refId: id, label: '文献', text: label }); setRefs(false) }} />}
    </div>
  )
}
export function MarkRow({ m, onClick }: { m: Mark; onClick?: () => void }) {
  const f = useLiveQuery(() => (m.fileId ? db.files.get(m.fileId) : undefined), [m.fileId])
  const url = useBlobUrl(useLiveQuery(() => (f ? fileBlob(f) : undefined), [f?.id]))
  return <li className="mr" onClick={onClick}><span className="num sub" style={{ minWidth: 48 }}>{fmtTime(m.t)}</span>{m.kind === 'bookmark' && <Bookmark size={17} fill="currentColor" style={{ marginTop: 5, color: 'var(--m4)' }} />}<span className="grow" style={{ overflowWrap: 'anywhere' }}>{m.kind === 'memo' ? '' : <b>{m.label} </b>}{m.text}{url && <img className="photo" style={{ maxHeight: 130, display: 'block', marginTop: 4 }} src={url} alt="録音中に撮った写真" />}</span></li>
}
function PickRef({ onClose, pick }: { onClose: () => void; pick: (id: string, label: string) => void }) {
  const refs = useLiveQuery(() => db.refs.orderBy('updatedAt').reverse().toArray(), [], [])
  return <Sheet title="今見ている文献" onClose={onClose}><div>{refs.map((r) => <button className="act" key={r.id} onClick={() => pick(r.id, r.title)}><BookOpen size={19} /><span className="grow">{r.title}<br /><span className="tiny">{shortCite(r)}</span></span></button>)}{!refs.length && <p className="empty">文献がまだ登録されていません。</p>}</div></Sheet>
}
export const DIM_MS = Number(import.meta.env.VITE_DIM_MS ?? 20000)
/**
 * 画面をつけたまま暗くして、電池の消費と画面の焼き付きを抑える。
 * 自動で暗くなったときは1回さわれば戻る。手で暗くしたときは、ポケットの中での誤操作を防ぐため長押しで戻る。
 */
function Dim({ lock, onClose, mark }: { lock: boolean; onClose: () => void; mark: () => void }) {
  const [p, setP] = useState(0), t = useRef<ReturnType<typeof setInterval>>(undefined), taps = useRef<number[]>([]), [pos, setPos] = useState({ x: 0, y: 0 }), [lv, setLv] = useState(0)
  const s = useRec()
  useEffect(() => {
    void document.documentElement.requestFullscreen?.().catch(() => {})
    const move = setInterval(() => setPos({ x: Math.random() * 80 - 40, y: Math.random() * 160 - 80 }), 45000), meter = setInterval(() => setLv(Math.min(5, Math.round(Math.sqrt(recorder.level()) * 11))), 400)
    return () => { clearInterval(move); clearInterval(meter); clearInterval(t.current); if (document.fullscreenElement) void document.exitFullscreen().catch(() => {}) }
  }, [])
  const down = () => { let n = 0; clearInterval(t.current); t.current = setInterval(() => { n += 5; setP(n); if (n >= 100) { clearInterval(t.current); onClose() } }, 50) }
  const up = () => { clearInterval(t.current); setP(0) }
  const tap = () => { if (!lock) return; const now = Date.now(); taps.current = [...taps.current.filter((x) => now - x < 500), now]; if (taps.current.length >= 2) { taps.current = []; mark() } }
  const bad = s.interrupted ? 'マイクが止まっています' : s.silent ? '音が入っていません' : ''
  return <div className="pocket" role="dialog" aria-label="暗い録音画面" onPointerDown={tap} onClick={lock ? undefined : onClose} onContextMenu={(e) => e.preventDefault()}>
    <div className="drift" style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}>
      <Clock /><span style={bad ? { color: '#ff5d66' } : undefined}>{bad || (s.state === 'paused' ? '一時停止中' : '録音中')}</span>
      <span className="meter" aria-hidden>{[1, 2, 3, 4, 5].map((n) => <i key={n} style={{ opacity: n <= lv ? 1 : .22 }} />)}</span>
      {s.battery && !s.battery.charging && s.battery.level <= .2 && <span style={{ color: '#ffc27a' }}>電池 残り{Math.round(s.battery.level * 100)}%</span>}
      {lock ? <><button style={{ '--p': p } as React.CSSProperties} onPointerDown={(e) => { e.stopPropagation(); down() }} onPointerUp={up} onPointerLeave={up} onKeyDown={(e) => { if (e.key === 'Enter') onClose() }}>長押しで<br />戻る</button><span className="hint">黒い部分を2回たたくと「重要」のしおりが付きます</span></> : <span className="hint">さわると元の画面に戻ります</span>}
    </div>
  </div>
}

/** 録音のしかたを選ぶ。画面を消す方法は、この端末で録れると確かめてからだけ選べる */
function ModePick({ st }: { st: Settings }) {
  const [test, setTest] = useState(false), off = !isIOS && st.recMode === 'off', ok = st.bgTest?.ok
  const note = 'Notification' in window && 'serviceWorker' in navigator
  const ask = async (on: boolean) => { if (on && (await Notification.requestPermission()) !== 'granted') { toast('通知が許可されていません。ブラウザーの設定で許可してください', undefined, 6000); return } await setSetting('notifyStop', on) }
  const tell = note && <label className="row" style={{ minHeight: 44 }}><span className="grow">録音が止まったら通知で知らせる</span><Switch label="録音が止まったら通知で知らせる" on={st.notifyStop} set={(v) => { void ask(v) }} /></label>
  if (isDesk) return <div className="note col" style={{ gap: 4 }}><span>ほかのタブやアプリに切り替えても、録音は続きます。</span><span className="sub">ふたを閉じる、スリープする、このタブを閉じると止まります。長く録るときは電源につないでください。</span>{tell}</div>
  return <div className="f"><span>録音のしかた</span>
    <div className="modes" role="radiogroup" aria-label="録音のしかた">
      <button role="radio" aria-checked={!off} onClick={() => setSetting('recMode', 'open')}><Sun size={22} /><span className="grow"><b>開きっぱなしで録る</b><br /><span className="tiny">画面はつけたまま。さわらないと自動で暗くなり、電池を節約します</span></span>{!off && <Check size={20} />}</button>
      {!isIOS && <button role="radio" aria-checked={off} onClick={() => (ok ? setSetting('recMode', 'off') : setTest(true))}><Smartphone size={22} /><span className="grow"><b>画面を消して録る</b><br /><span className="tiny">{ok ? `この端末で${Math.round(st.bgTest!.sec)}秒間録れることを確認済み` : st.bgTest ? 'この端末では録音が止まりました。もう一度テストできます' : '先に、この端末で録れるかをテストします（約30秒）'}</span></span>{off && <Check size={20} />}</button>}
    </div>
    {isIOS && <p className="tiny">{!isStandalone && <b>ホーム画面に追加してから使うと、録音データが消えにくくなります。<br /></b>}iPhone・iPadは、画面を消したり別のアプリに切り替えたりするとマイクが止まる仕組みです。録音中はこの画面を開いたままにしてください。充電しながら「おやすみモード」にしておくと、着信や通知で途切れにくくなります。</p>}
    {!off && <label className="row" style={{ minHeight: 44 }}><span className="grow">さわらないときは自動で暗くする</span><Switch label="さわらないときは自動で暗くする" on={st.autoDim} set={(v) => setSetting('autoDim', v)} /></label>}
    {tell}
    {ok && <button className="act" style={{ minHeight: 44 }} onClick={() => setTest(true)}>画面を消すテストをやり直す</button>}
    {test && <BgSheet onClose={() => setTest(false)} />}
  </div>
}
export function BgSheet({ onClose }: { onClose: () => void }) {
  const t = useRef<BgTest | null>(null), [step, setStep] = useState<'intro' | 'ready' | 'hidden' | 'check' | 'done'>('intro'), [v, setV] = useState<Verdict | null>(null), [err, setErr] = useState('')
  const url = useBlobUrl(step === 'done' ? t.current?.blob ?? undefined : undefined)
  useEffect(() => () => t.current?.dispose(), [])
  const start = async () => {
    setErr(''); setV(null)
    const x = (t.current = new BgTest())
    x.onState = (k) => { if (k !== 'back') return setStep(k); setStep('check'); void x.finish().then(async (r) => { setV(r); setStep('done'); if (r.why !== 'short') { await setSetting('bgTest', { ok: r.ok, sec: r.hidden, at: Date.now() }); await setSetting('recMode', r.ok ? 'off' : 'open') } }).catch((e) => { setErr(errText(e)); setStep('intro') }) }
    try { await x.start() } catch (e) { setErr(errText(e)) }
  }
  return <Sheet title="画面を消して録れるかのテスト" onClose={onClose}>
    {err && <p className="note warn">{err}</p>}
    {step === 'intro' && <><p>この端末で、画面を消している間も録音が続くかを実際に録って確かめます。</p><button className="btn pri" onClick={start}>テストを始める</button></>}
    {(step === 'ready' || step === 'hidden') && <div className="col"><p className="live on">テスト録音中</p><ol className="steps"><li>電源ボタンで<b>画面を消す</b></li><li>そのまま<b>30秒以上</b>待つ（ふつうに話していてください）</li><li>画面をつけて、このページに戻る</li></ol><p className="sub">長く待つほど確かな結果になります。省電力の設定で数分後に止まる機種もあるので、できれば5分ほど試してください。</p></div>}
    {step === 'check' && <p className="empty">録音を調べています</p>}
    {step === 'done' && v && <div className="col">
      <p className={`note${v.ok ? '' : ' warn'}`}>{v.ok ? <><b>この端末は、画面を消しても録音できます。</b><br />画面を消していた{Math.round(v.hidden)}秒間の音声が、すべて残っていました。</> : v.why === 'short' ? '画面を消していた時間が短すぎました。15秒以上消してから戻ってください。' : <><b>この端末では、画面を消すと録音が止まります。</b><br />{Math.round(v.hidden)}秒のうち、残っていたのは約{Math.round(v.coverage * 100)}%でした。「開きっぱなしで録る」に設定しました。</>}</p>
      {url && <audio controls src={url} style={{ width: '100%' }} />}
      <div className="row"><button className="btn grow" onClick={start}>もう一度</button><button className="btn pri grow" onClick={onClose}>閉じる</button></div></div>}
  </Sheet>
}
