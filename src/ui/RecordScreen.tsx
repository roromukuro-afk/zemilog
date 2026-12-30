import { useLiveQuery } from 'dexie-react-hooks'
import { BookOpen, Bookmark, Camera, ChevronDown, Moon, Pause, Play, Plus, Send, Square, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { db, uid, type Mark } from '../db/schema'
import { ancestors } from '../db/ops'
import { setSetting, useSettings } from '../db/settings'
import { kick } from '../ai/transcribe'
import { shortCite } from '../lib/bib'
import { fmtSize, fmtTime } from '../lib/text'
import { storeFile } from '../lib/files'
import { importAudio, recorder } from '../rec/recorder'
import { confirmDlg, errText, Field, go, mc, promptDlg, Sheet, toast, useBlobUrl } from './kit'
import { PagePicker } from './PageView'
import { player } from '../rec/player'

export const useRec = () => useSyncExternalStore(recorder.subscribe, recorder.getSnapshot)
export const LABELS = ['重要', '疑問', '決定', '宿題', 'あとで調べる']

export function RecordScreen({ query }: { query: URLSearchParams }) {
  const s = useRec()
  return s.state === 'idle' || (s.state === 'starting' && !s.id) ? <Setup query={query} /> : <Live />
}

function Setup({ query }: { query: URLSearchParams }) {
  const st = useSettings(), snap = useRec()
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
        <Field label="研究テーマ"><button type="button" className="in row" onClick={() => setPick(true)}>{page && <i style={{ width: 5, height: 20, background: mc(page.color), borderRadius: 2 }} />}<span className="grow" style={{ textAlign: 'left' }}>{page ? [...ancestors(pages, page.id)].map((p) => p.title).join(' / ') : '未分類'}</span><ChevronDown size={18} /></button></Field>
        <Field label="題名"><input className="in" value={title} placeholder={auto} onChange={(e) => setTitle(e.target.value)} /></Field>
        <div className="f"><span>参加者（選ぶと話者分離の精度が上がり、声を覚えた人には名前が付きます）</span><div className="chips">{members.map((m) => <button key={m.id} className="chip" aria-pressed={who.includes(m.id)} onClick={() => setWho((w) => (w.includes(m.id) ? w.filter((x) => x !== m.id) : [...w, m.id]))}>{m.name}</button>)}<button className="chip" onClick={addMember}><Plus size={16} />追加</button></div></div>
        {who.length < 2 && <Field label="話す人数"><select className="in" value={count} onChange={(e) => setCount(Number(e.target.value))}><option value={0}>自動で判定</option>{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}人</option>)}</select></Field>}
        {st.consentNote && !importing && <p className="note row"><span className="grow">録音することを参加者全員に伝え、了承を得てから始めてください。</span><button className="ib" aria-label="この案内を今後表示しない" onClick={() => setSetting('consentNote', false)}><X size={18} /></button></p>}
        <input ref={file} type="file" hidden multiple accept="audio/*,video/mp4,video/webm,.m4a,.mp3,.wav,.ogg,.webm,.aac,.flac" onChange={(e) => { void load([...(e.target.files ?? [])]); e.target.value = '' }} />
        {importing ? <button className="btn pri full" disabled={!!busy} onClick={() => file.current?.click()}><Upload size={19} />{busy || '音声ファイルを選ぶ'}</button> : <>
          <button className="btn red full" style={{ minHeight: 58, fontSize: 18 }} disabled={!!busy} onClick={start}>{busy || '録音を始める'}</button>
          <button className="btn full" disabled={!!busy} onClick={() => file.current?.click()}><Upload size={18} />録音済みの音声を取り込む</button>
        </>}
        <p className="tiny">{hours !== null && hours < 5 && <b className="err">空き容量が少なく、録音できるのは約{Math.max(0, hours).toFixed(1)}時間です。<br /></b>}{isIOS ? 'iPhone・iPadでは、画面を消したり別のアプリに切り替えたりするとマイクが止まります。録音中は「ポケットモード」を使ってください（画面を点けたまま真っ黒にして電池を節約します）。画面を消して録りたいときは「ボイスメモ」で録音し、あとから取り込めます。' : '録音は数秒ごとに端末へ保存されます。途中でブラウザーが落ちても、直前までの音声が残ります。'}</p>
      </main>
      {pick && <PagePicker title="テーマを選ぶ" pages={pages} none="未分類" onClose={() => setPick(false)} onPick={(p) => { setPage(p); setPick(false) }} />}
    </div>
  )
}
export const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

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
  const [pocket, setPocket] = useState(false), [refs, setRefs] = useState(false), cam = useRef<HTMLInputElement>(null)
  const add = async (m: Partial<Mark>) => { const id = uid(); await db.marks.add({ id, recordingId: s.id!, t: recorder.elapsed(), kind: 'bookmark', label: '', text: '', createdAt: Date.now(), ...m }); navigator.vibrate?.(12); return id }
  const send = async () => { if (!memo.trim()) return; const t = at.current ?? recorder.elapsed(); setMemo(''); at.current = null; await add({ kind: 'memo', text: memo.trim(), t }) }
  const photo = async (f?: File) => { if (!f) return; const t = recorder.elapsed(); try { const x = await storeFile(f, `板書_${Date.now()}.jpg`); await add({ kind: 'photo', fileId: x.id, label: '写真', t }) } catch (e) { toast(errText(e)) } }
  const stop = async () => { if (!(await confirmDlg('録音を終わりますか？', `${fmtTime(recorder.elapsed())} 録音しました。`, '終わる', false))) return; if (memo.trim()) await send(); const id = await recorder.stop(); void kick(); if (id) go(`r/${id}`, true) }
  const paused = s.state === 'paused'
  return (
    <div className="recscr">
      <div className="row"><span className={`live${paused ? ' pau' : ' on'}`}>{s.state === 'stopping' ? '保存しています' : paused ? '一時停止中' : '録音中'}</span><span className="grow" /><button className="btn sm" onClick={() => setPocket(true)}><Moon size={16} />ポケットモード</button><button className="ib" aria-label="録音を続けたまま他の画面へ" onClick={() => go(rec?.pageId ? `p/${rec.pageId}` : '')}><ChevronDown size={24} /></button></div>
      <p className="sub" style={{ overflowWrap: 'anywhere' }}>{rec?.title}</p>
      <div className="clock"><Clock /></div>
      <Wave />
      {s.interrupted && <p className="note warn" role="alert">マイクが止まっています（{s.interrupted}）。この画面を開いたままにすると自動で再開します。</p>}
      {!s.interrupted && s.silent && <p className="note warn" role="alert">音が入っていません。マイクがふさがれていないか確認してください。</p>}
      {s.lastGap && !s.interrupted && <p className="note warn row"><span className="grow">{fmtTime(s.lastGap.start)}〜{fmtTime(s.lastGap.end)} は録音できていません（{s.lastGap.reason}）。</span><button className="ib" aria-label="閉じる" onClick={() => recorder.dismissGap()}><X size={18} /></button></p>}
      <div className="hs" style={{ margin: '10px -16px' }}>{LABELS.map((l) => <button key={l} className="chip" onClick={() => add({ label: l }).then(() => toast(`「${l}」のしおりを付けました`))}><Bookmark size={15} />{l}</button>)}</div>
      <ul className="marks">{marks.map((m) => <MarkRow key={m.id} m={m} />)}{!marks.length && <li className="sub">しおり・メモ・写真は、押した時刻といっしょに残ります。</li>}</ul>
      <form className="row" style={{ padding: '10px 0' }} onSubmit={(e) => { e.preventDefault(); void send() }}>
        <button type="button" className="ib" aria-label="板書や資料を撮る" onClick={() => cam.current?.click()}><Camera size={23} /></button><button type="button" className="ib" aria-label="今見ている文献を記録" onClick={() => setRefs(true)}><BookOpen size={22} /></button>
        <input className="in grow" aria-label="メモ" placeholder="メモを書く" enterKeyHint="send" value={memo} onChange={(e) => { if (!memo) at.current = recorder.elapsed(); setMemo(e.target.value) }} />
        <button className="ib" aria-label="メモを残す" disabled={!memo.trim()}><Send size={21} /></button>
        <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void photo(e.target.files?.[0]); e.target.value = '' }} />
      </form>
      <div className="ctl"><button className="btn" disabled={s.state === 'stopping'} style={{ minHeight: 56 }} onClick={() => (paused ? recorder.resume().catch((e) => toast(errText(e))) : recorder.pause())}>{paused ? <><Play size={19} />再開</> : <><Pause size={19} />一時停止</>}</button><button className="btn red" style={{ minHeight: 56 }} disabled={s.state === 'stopping'} onClick={stop}><Square size={17} fill="currentColor" />終わる</button></div>
      <p className="tiny num" style={{ textAlign: 'center', paddingTop: 8 }}>保存済み {fmtSize(s.bytes)}{s.wake ? '　画面は自動で消えません' : ''}</p>
      {pocket && <Pocket onClose={() => setPocket(false)} mark={() => add({ label: '重要' })} />}
      {refs && <PickRef onClose={() => setRefs(false)} pick={async (id, label) => { await add({ kind: 'ref', refId: id, label: '文献', text: label }); setRefs(false) }} />}
    </div>
  )
}
export function MarkRow({ m, onClick }: { m: Mark; onClick?: () => void }) {
  const f = useLiveQuery(() => (m.fileId ? db.files.get(m.fileId) : undefined), [m.fileId])
  const url = useBlobUrl(f?.blob)
  return <li className="mr" onClick={onClick}><span className="num sub" style={{ minWidth: 48 }}>{fmtTime(m.t)}</span>{m.kind === 'bookmark' && <Bookmark size={17} fill="currentColor" style={{ marginTop: 5, color: 'var(--m4)' }} />}<span className="grow" style={{ overflowWrap: 'anywhere' }}>{m.kind === 'memo' ? '' : <b>{m.label} </b>}{m.text}{url && <img className="photo" style={{ maxHeight: 130, display: 'block', marginTop: 4 }} src={url} alt="録音中に撮った写真" />}</span></li>
}
function PickRef({ onClose, pick }: { onClose: () => void; pick: (id: string, label: string) => void }) {
  const refs = useLiveQuery(() => db.refs.orderBy('updatedAt').reverse().toArray(), [], [])
  return <Sheet title="今見ている文献" onClose={onClose}><div>{refs.map((r) => <button className="act" key={r.id} onClick={() => pick(r.id, r.title)}><BookOpen size={19} /><span className="grow">{r.title}<br /><span className="tiny">{shortCite(r)}</span></span></button>)}{!refs.length && <p className="empty">文献がまだ登録されていません。</p>}</div></Sheet>
}
/** 画面を点けたまま真っ黒にして、誤操作と電池の消費を防ぐ。長押しで戻る */
function Pocket({ onClose, mark }: { onClose: () => void; mark: () => void }) {
  const [p, setP] = useState(0), t = useRef<ReturnType<typeof setInterval>>(undefined), taps = useRef<number[]>([])
  const s = useRec()
  useEffect(() => { void document.documentElement.requestFullscreen?.().catch(() => {}); return () => { clearInterval(t.current); if (document.fullscreenElement) void document.exitFullscreen().catch(() => {}) } }, [])
  const down = () => { let n = 0; clearInterval(t.current); t.current = setInterval(() => { n += 5; setP(n); if (n >= 100) { clearInterval(t.current); onClose() } }, 50) }
  const up = () => { clearInterval(t.current); setP(0) }
  const tap = () => { const now = Date.now(); taps.current = [...taps.current.filter((x) => now - x < 500), now]; if (taps.current.length >= 2) { taps.current = []; mark() } }
  return <div className="pocket" onPointerDown={tap} onContextMenu={(e) => e.preventDefault()}><Clock /><span>{s.interrupted ? 'マイクが止まっています' : s.state === 'paused' ? '一時停止中' : '録音中'}</span><button style={{ '--p': p } as React.CSSProperties} onPointerDown={(e) => { e.stopPropagation(); down() }} onPointerUp={up} onPointerLeave={up} onKeyDown={(e) => { if (e.key === 'Enter') onClose() }}>長押しで<br />戻る</button><span style={{ fontSize: 13 }}>黒い部分を2回たたくと「重要」のしおりが付きます</span></div>
}
