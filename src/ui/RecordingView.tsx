import { useLiveQuery } from 'dexie-react-hooks'
import { Bookmark, Captions, Check, ChevronLeft, Download, FileText, FolderInput, GitBranch, Headphones, ListTree, Merge, MessageCircle, MoreHorizontal, NotebookPen, Pause, Pencil, Play, Plus, RotateCcw, RotateCw, Scissors, Share2, Sparkles, Trash2, Users } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { partBlob } from '../db/bin'
import { db, uid, type Mark, type Recording, type Speaker, type Utterance } from '../db/schema'
import { ancestors, moveRecording, speakerName } from '../db/ops'
import { useSettings } from '../db/settings'
import { trashMark, trashRecording } from '../db/trash'
import { applyToKnowledge, buildNetwork, proofread, structure } from '../ai/analyze'
import { transcriptMarkdown } from '../ai/docs'
import { llmReady } from '../ai/llm'
import { cancel, enqueue, glossary, learnVoice } from '../ai/transcribe'
import { shareOrSave } from '../lib/files'
import { extFor, joinParts } from '../lib/media'
import { differ, earOf, likely } from '../lib/ears'
import { applyRules, findSuspects, fmtDate, fmtDur, fmtSize, fmtTime, learnable, replacements, stripFillers, type Replacement, type Suspect } from '../lib/text'
import { player } from '../rec/player'
import { EarsSheet, useHearing } from './Bring'
import { GrowTab } from './Grow'
import { ClaudeSheet } from './Claude'
import { MakeDoc } from './DocView'
import { AddNodeSheet, addNode, NodeTree } from './Nodes'
import { PagePicker } from './PageView'
import { LABELS, MarkRow } from './RecordScreen'
import { SubtitleSheet } from './Subtitles'
import { useWide } from './wide'
import { TWO } from '../lib/device'
import { Act, Busy, confirmDlg, errText, Field, go, mc, promptDlg, Sheet, Tabs, toast, undoToast, useTask } from './kit'

const usePlayer = () => useSyncExternalStore(player.subscribe, player.getSnapshot)
type Tab = 'text' | 'grow' | 'marks' | 'nodes' | 'docs'

export function RecordingView({ id, query }: { id: string; query: URLSearchParams }) {
  const st = useSettings(), task = useTask()
  const [tab, setTab] = useState<Tab>((query.get('tab') as Tab) || 'text')
  const [menu, setMenu] = useState(false), [move, setMove] = useState(false), [people, setPeople] = useState(false), [making, setMaking] = useState(false), [adding, setAdding] = useState(false), [subs, setSubs] = useState(false), two = useWide(TWO), [talk, setTalk] = useState(false), [ears, setEars] = useState(false), now = useHearing()
  const rec = useLiveQuery(async () => (await db.recordings.get(id)) ?? null, [id])
  const utts = useLiveQuery(() => db.utterances.where('recordingId').equals(id).sortBy('start'), [id])
  const marks = useLiveQuery(() => db.marks.where('recordingId').equals(id).sortBy('t'), [id], [])
  const nodes = useLiveQuery(() => db.nodes.where('recordingId').equals(id).toArray(), [id], [])
  const docs = useLiveQuery(() => db.docs.where('recordingId').equals(id).toArray(), [id], [])
  const pages = useLiveQuery(() => db.pages.toArray(), [], [])
  useEffect(() => { if (rec?.status === 'saved') void player.load(id) }, [id, rec?.status, rec?.duration])
  useEffect(() => { const u = query.get('tab'); if (u) setTab(u as Tab); else if (query.get('u') || query.get('t')) setTab('text') }, [query.toString()])
  if (rec === undefined || !utts) return <div className="app" />
  if (!rec) return <div className="app"><p className="empty">この録音は削除されています。<a className="btn" href="#/">テーマ一覧へ</a></p></div>
  const path = ancestors(pages, rec.pageId), busy = rec.asr === 'queued' || rec.asr === 'running'
  const pickTab = (t: Tab) => { setTab(t); go(`r/${id}?tab=${t}`, true) }
  const ai = llmReady(st)
  const organize = () => task.run('論点に整理しています', async (signal) => { const r = await structure(rec, { signal }); toast(r.ai ? `論点を${r.count}項目に整理しました` : `手がかり語から${r.count}項目の下書きを作りました`) })
  const network = () => task.run('用語のつながりを作っています', async (signal) => { const r = await buildNetwork(rec, { signal }); toast(`${r.concepts}語を知識のつながりに加えました`, { label: '見る', run: () => go('graph') }) })
  const proof = () => task.run('不自然な箇所を探しています', async (signal, say) => { const n = await proofread(rec, { signal, onProgress: (p) => say(`不自然な箇所を探しています ${Math.round(p * 100)}%`) }); toast(n ? `${n}か所の修正案があります。色の付いた語をタップしてください` : '直すべき箇所は見つかりませんでした') })
  const again = async () => { setMenu(false); if (utts.some((u) => u.edited) && !(await confirmDlg('文字起こしをやり直しますか？', '手で直した内容は失われます。学習した修正は次の結果にも反映されます。', 'やり直す'))) return; await enqueue(id, true) }
  const exportAudio = () => { setMenu(false); void task.run('音声ファイルを作っています', async () => { const ps = await db.parts.where('recordingId').equals(id).sortBy('idx'); const src = (await Promise.all(ps.map(async (p) => ({ blob: await partBlob(p), offset: p.offset })))).filter((x): x is { blob: Blob; offset: number } => !!x.blob); const b = await joinParts(src); await shareOrSave(b, `${rec.title}.${extFor(b.type || ps[0].mime)}`) }) }
  const exportText = async () => { setMenu(false); await shareOrSave(new Blob([await transcriptMarkdown(rec, { fillers: st.hideFillers })], { type: 'text/plain' }), `${rec.title}.txt`) }
  const remove = async () => { setMenu(false); if (await confirmDlg(`「${rec.title}」を削除しますか？`, '音声、文字起こし、メモ、論点をごみ箱へ移します。30日間は元に戻せます。', '削除')) { player.stop(); if (busy) await cancel(id); undoToast('録音', await trashRecording(id)); go(rec.pageId ? `p/${rec.pageId}` : '', true) } }
  const TABS: { id: Tab; label: string; n?: number }[] = [{ id: 'text', label: '文字' }, { id: 'grow', label: '広げる' }, { id: 'nodes', label: '論点', n: nodes.length }, { id: 'marks', label: 'メモ', n: marks.length }, { id: 'docs', label: '資料', n: docs.length }]
  // 広い画面では文字起こしを出したまま、右にメモ・論点・資料を並べる
  const side: Tab = tab !== 'text' ? tab : 'grow'
  const main = <>
          {rec.status === 'recording' && <p className="empty">録音中です。終わると文字起こしが始まります。<a className="btn" href="#/rec">録音画面へ</a></p>}
          {busy && <div className="note col" style={{ marginBottom: 14 }}><div className="row"><span className="grow">{rec.asr === 'queued' ? '文字起こしの順番を待っています' : rec.asrStage || '文字起こし中'}</span><span className="num">{Math.round((rec.asrProgress ?? 0) * 100)}%</span></div><div className="bar"><i style={{ width: `${(rec.asrProgress ?? 0) * 100}%` }} /></div><div className="row"><span className="tiny grow">この画面を開いたままにしてください。閉じても、次に開いたとき続きから再開します。</span><button className="btn sm" onClick={() => cancel(id)}>中止</button></div></div>}
          {rec.asr === 'error' && <div className="note warn col" style={{ marginBottom: 14 }}><span>{rec.asrError}</span><div className="row"><button className="btn sm" onClick={() => enqueue(id)}>もう一度</button><a className="btn sm" href="#/settings">設定を開く</a></div></div>}
          {rec.status === 'saved' && rec.asr === 'none' && !utts.length && <div className="empty"><p>まだ文字起こししていません。</p><button className="btn pri" onClick={() => enqueue(id)}>文字起こしを始める</button></div>}
          {!!utts.length && <><div className="hs" style={{ marginBottom: 12 }}>
            <button className="chip" onClick={() => setPeople(true)}><Users size={16} />話者 {rec.speakers.length}人</button><button className="chip" onClick={() => setEars(true)}><Headphones size={16} />{now?.id === id ? `聞き直し中 ${Math.round(now.p * 100)}%` : '聞き比べる'}</button>
            {ai && <button className="chip" disabled={!!task.busy} onClick={proof}><Sparkles size={16} />不自然な箇所を直す</button>}
            <button className="chip" disabled={!!task.busy} onClick={() => { pickTab('nodes'); if (!nodes.length) void organize() }}><ListTree size={16} />論点に整理</button><button className="chip" disabled={!!task.busy} onClick={network}><GitBranch size={16} />用語のつながり</button><button className="chip" onClick={() => setMaking(true)}><FileText size={16} />資料を作る</button>
          </div><Transcript rec={rec} utts={utts} marks={marks} focus={query.get('u') ?? (query.get('t') ? utts.findLast((u) => u.start <= Number(query.get('t')) + .5)?.id ?? null : null)} find={query.get('q') ?? ''} hideFillers={st.hideFillers} /></>}
          {rec.asr === 'done' && !utts.length && <p className="empty">話し声が見つかりませんでした。</p>}
        </>
  const pane = (t: Tab) => <>
        {t === 'grow' && <GrowTab rec={rec} utts={utts} onTalk={() => setTalk(true)} />}
        {t === 'marks' && <MarksTab rec={rec} marks={marks} />}
        {t === 'nodes' && <>
          <div className="row wrap" style={{ marginBottom: 10 }}><button className="btn" disabled={!!task.busy || !utts.length} onClick={async () => { if (nodes.some((n) => n.origin !== 'manual') && !(await confirmDlg('整理し直しますか？', '自動で作った項目を作り直します。手で加えた項目と直した項目は残ります。', '整理し直す', false))) return; void organize() }}><ListTree size={18} />{nodes.length ? '整理し直す' : '論点に整理'}</button><button className="btn" onClick={() => setAdding(true)}><Plus size={18} />項目を足す</button></div>
          {!ai && !!utts.length && <p className="tiny" style={{ marginBottom: 8 }}>AIが未設定のため、「〜でしょうか」「〜にしましょう」などの手がかり語から下書きを作ります。</p>}
          {rec.summary && <div className="note" style={{ marginBottom: 12 }}>{rec.summary}</div>}
          <NodeTree rec={rec} nodes={nodes} />{!nodes.length && <p className="empty">論点・主張・根拠・反論・決定・宿題の木に整理します。</p>}
        </>}
        {t === 'docs' && <><button className="btn" disabled={!utts.length && !marks.length} onClick={() => setMaking(true)}><Plus size={18} />資料を作る</button>{docs.map((d) => <a className="item" key={d.id} href={`#/d/${d.id}`}><FileText size={20} color="var(--sub)" /><span className="grow n">{d.title}</span></a>)}{!docs.length && <p className="empty">この回の議事録、レジュメ、スライドなどを作れます。</p>}</>}
  </>
  return (
    <div className={`app withbar${two ? ' full' : ''}`}>
      <header className="top"><a className="ib" href={rec.pageId ? `#/p/${rec.pageId}?tab=recs` : '#/'} aria-label="戻る"><ChevronLeft size={24} /></a><span className="t" /><button className="ib" aria-label="録音の操作" onClick={() => setMenu(true)}><MoreHorizontal size={22} /></button></header>
      <div className="pad" style={{ paddingBottom: 8 }}>
        {!!path.length && <nav className="crumb" aria-label="階層">{path.map((p, i) => <span key={p.id}>{i ? '/ ' : ''}<a href={`#/p/${p.id}`}>{p.title}</a></span>)}</nav>}
        <h1 style={{ overflowWrap: 'anywhere' }}>{rec.title}</h1>
        <p className="tiny num">{fmtDate(rec.createdAt, true)}　{rec.source === 'text' ? '文字だけの記録' : fmtDur(rec.duration)}{rec.recovered ? '　異常終了から復旧' : ''}</p>
        {!!rec.gaps.length && <p className="note warn" style={{ marginTop: 8 }}>録音できていない区間: {rec.gaps.map((g) => `${fmtTime(g.start)}〜${fmtTime(g.end)}`).join('、')}（{rec.gaps[0].reason}）</p>}
      </div>
      {two ? <div className="two"><main className="pad">{main}</main><aside><Tabs cur={side} set={pickTab} tabs={TABS.slice(1)} /><div className="pad"><Busy t={task} />{pane(side)}</div></aside></div>
        : <><Tabs cur={tab} set={pickTab} tabs={TABS} /><main className="pad" style={{ paddingTop: 14 }}><Busy t={task} />{tab === 'text' ? main : pane(tab)}</main></>}
      {rec.status === 'saved' && rec.duration > 0 && rec.source !== 'text' && <PlayBar rec={rec} utts={utts} marks={marks} />}
      {menu && <Sheet title={rec.title} onClose={() => setMenu(false)}><div>
        <Act icon={<Pencil size={20} />} onClick={async () => { setMenu(false); const t = await promptDlg('題名を変える', '題名', rec.title); if (t) await db.recordings.update(id, { title: t }) }}>題名を変える</Act>
        <Act icon={<FolderInput size={20} />} onClick={() => { setMenu(false); setMove(true) }}>別のテーマへ移す</Act>
        <Act icon={<Share2 size={20} />} disabled={!utts.length} onClick={exportText}>文字起こしを書き出す</Act><Act icon={<Captions size={20} />} disabled={!utts.length} onClick={() => { setMenu(false); setSubs(true) }}>字幕を書き出す</Act><Act icon={<MessageCircle size={20} />} disabled={!utts.length} onClick={() => { setMenu(false); setTalk(true) }}>Claudeに渡して相談する</Act><Act icon={<Download size={20} />} onClick={exportAudio}>音声を書き出す</Act>
        <Act icon={<RotateCw size={20} />} disabled={busy || rec.status !== 'saved'} onClick={again}>文字起こしをやり直す</Act>
        <Act icon={<Trash2 size={20} />} danger disabled={rec.status !== 'saved'} onClick={remove}>録音を削除</Act>
      </div></Sheet>}
      {move && <PagePicker title="移動先のテーマ" pages={pages} none="未分類" onClose={() => setMove(false)} onPick={async (p) => { await moveRecording(id, p); setMove(false); toast('移動しました') }} />}
      {talk && <ClaudeSheet scope={{ recordingId: id }} name={rec.title} onClose={() => setTalk(false)} />}
      {ears && <EarsSheet rec={rec} utts={utts} onClose={() => setEars(false)} />}
      {subs && <SubtitleSheet rec={rec} utts={utts} onClose={() => setSubs(false)} />}
      {people && <SpeakersSheet rec={rec} onClose={() => setPeople(false)} />}
      {making && <MakeDoc scope={{ recordingId: id }} onClose={() => setMaking(false)} />}
      {adding && <AddNodeSheet rec={rec} text="" onClose={() => setAdding(false)} />}
    </div>
  )
}

// ---------- 再生 ----------
function PlayBar({ rec, utts, marks }: { rec: Recording; utts: Utterance[]; marks: Mark[] }) {
  const p = usePlayer(), on = p.id === rec.id, away = useLiveQuery(async () => { const ps = await db.parts.where('recordingId').equals(rec.id).toArray(), ids: string[] = []; for (const x of ps) if (!x.blob && x.size > 0 && x.state === 'closed' && !(await db.bin.where('id').equals(x.id).count())) ids.push(x.id); const up = (await db.cloud.bulkGet(ids)).filter((c) => !!c); return { none: ids.length - up.length, all: ids.length > up.length && ids.length - up.length === ps.length, size: up.reduce((n, c) => n + c.size, 0) } }, [rec.id])
  useEffect(() => { player.fail = (why) => toast(`音声を受け取れませんでした。${why}`, undefined, 6000) }, [])
  const RATES = [1, 1.25, 1.5, 2, 0.75]
  return <div className="play"><div>
    {away && (away.none > 0 ? <p className="tiny" style={{ padding: '6px 2px 0' }}>音声は、録音した端末にだけあります。その端末の 設定 &gt; 同期 で「音声も預ける」を入れると、ここでも再生できます。</p> : away.size > 0 && <p className="tiny num" style={{ padding: '6px 2px 0' }}>{p.wait && on ? '音声を受け取っています…' : `音声は、再生すると受け取ります（${fmtSize(away.size)}）`}</p>)}
    <Strip rec={rec} utts={utts} marks={marks} t={on ? p.t : 0} />
    <div className="ctrl">
      <button className="go" aria-label={p.playing ? '一時停止' : '再生'} disabled={!!away?.all} aria-busy={p.wait || undefined} onClick={() => player.toggle()}>{p.playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}</button><button className="ib" aria-label="10秒戻す" onClick={() => player.seek(p.t - 10)}><RotateCcw size={21} /></button><button className="ib" aria-label="10秒進める" onClick={() => player.seek(p.t + 10)}><RotateCw size={21} /></button>
      <span className="num tiny grow" style={{ textAlign: 'center' }}>{fmtTime(on ? p.t : 0)} / {fmtTime(rec.duration)}</span>
      <button className="ib" aria-label="ここにしおりを付ける" onClick={async () => { await db.marks.add({ id: uid(), recordingId: rec.id, t: p.t, kind: 'bookmark', label: '重要', text: '', createdAt: Date.now() }); toast(`${fmtTime(p.t)} にしおりを付けました`) }}><Bookmark size={21} /></button><button className="ib num" style={{ fontSize: 14, fontWeight: 700 }} aria-label={`再生速度 ${p.rate}倍`} onClick={() => player.rate(RATES[(RATES.indexOf(p.rate) + 1) % RATES.length])}>{p.rate}x</button>
    </div>
  </div></div>
}
/** 誰がいつ話したかをマーカーの線で見せる。なぞると再生位置が動く */
function Strip({ rec, utts, marks, t }: { rec: Recording; utts: Utterance[]; marks: Mark[]; t: number }) {
  const ref = useRef<HTMLCanvasElement>(null), [w, setW] = useState(0)
  useEffect(() => { const ro = new ResizeObserver(() => setW(ref.current?.clientWidth ?? 0)); ro.observe(ref.current!); return () => ro.disconnect() }, [])
  useEffect(() => {
    const c = ref.current!, g = c.getContext('2d')!, dpr = devicePixelRatio || 1, h = 46
    if (!w) return
    c.width = w * dpr; c.height = h * dpr; g.scale(dpr, dpr); g.clearRect(0, 0, w, h)
    // light-dark() は canvas で使えないため、計算済みの色を取り出す
    const probe = document.createElement('i'); c.parentElement!.append(probe)
    const real = (v: string) => { probe.style.color = v; return getComputedStyle(probe).color }
    const x = (s: number) => 4 + (s / Math.max(1, rec.duration)) * (w - 8)
    const rows = Math.max(1, Math.min(4, rec.speakers.length)), rh = Math.min(7, 24 / rows)
    g.fillStyle = real('var(--line)'); g.fillRect(4, 41, w - 8, 2)
    for (const gp of rec.gaps) { g.fillStyle = real('var(--rec)'); g.globalAlpha = .25; g.fillRect(x(gp.start), 12, Math.max(2, x(gp.end) - x(gp.start)), 26); g.globalAlpha = 1 }
    for (const u of utts) {
      const i = Math.max(0, rec.speakers.findIndex((s) => s.id === u.spk))
      g.fillStyle = real(mc(rec.speakers[i]?.color ?? 0))
      const y = 13 + Math.min(i, rows - 1) * (rh + 1), a = x(u.start), b = Math.max(a + 2, x(u.end) - .5)
      g.beginPath(); g.moveTo(a + 1, y); g.lineTo(b + 1, y); g.lineTo(b - 1, y + rh); g.lineTo(a - 1, y + rh); g.fill()
    }
    g.fillStyle = real('var(--m4)')
    for (const m of marks) { const a = x(m.t); g.beginPath(); g.moveTo(a - 4, 1); g.lineTo(a + 4, 1); g.lineTo(a + 4, 10); g.lineTo(a, 7); g.lineTo(a - 4, 10); g.fill() }
    g.fillStyle = real('var(--ink)'); g.fillRect(x(t) - 1, 10, 2, 34); g.beginPath(); g.arc(x(t), 42, 4.5, 0, 7); g.fill()
    probe.remove()
  }, [w, rec, utts, marks, t, document.documentElement.dataset.theme])
  const at = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left - 4) / (r.width - 8))) * rec.duration }
  return <canvas ref={ref} className="strip" role="slider" tabIndex={0} aria-label="再生位置" aria-valuemin={0} aria-valuemax={Math.round(rec.duration)} aria-valuenow={Math.round(t)} aria-valuetext={fmtTime(t)}
    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); void player.seek(at(e)) }} onPointerMove={(e) => { if (e.buttons) void player.seek(at(e)) }} onKeyDown={(e) => { if (e.key === 'ArrowLeft') void player.seek(t - 5); if (e.key === 'ArrowRight') void player.seek(t + 5) }} />
}

// ---------- 文字起こし ----------
type Sel = { u: Utterance; s: Suspect }
function Transcript({ rec, utts, marks, focus, find, hideFillers }: { rec: Recording; utts: Utterance[]; marks: Mark[]; focus: string | null; find: string; hideFillers: boolean }) {
  const p = usePlayer(), [edit, setEdit] = useState<string | null>(null), [sel, setSel] = useState<Sel | null>(null), [who, setWho] = useState<Utterance | null>(null), [node, setNode] = useState<Utterance | null>(null), [learn, setLearn] = useState<Replacement[] | null>(null)
  const words = useLiveQuery(() => glossary(rec.pageId), [rec.pageId], [] as string[])
  const now = p.id === rec.id && p.t > 0 ? utts.findLast((u) => u.start <= p.t + .05)?.id : undefined
  const [every, setEvery] = useState(false), full = useMemo(() => new Map(utts.map((u) => [u.id, suspectsOf(u, words)])), [utts, words]), all = useMemo(() => utts.map((u) => u.text).join('\n'), [utts])
  // 弱い聞き取りとの食い違いは、確かそうなものだけを先に見せる
  const sus = useMemo(() => (every ? full : new Map(utts.map((u) => [u.id, full.get(u.id)!.filter((s) => likely(s, earOf(u, rec.asrEngine), u.alts ?? [], words, all))]))), [every, full, words, all, rec.asrEngine]), more = useMemo(() => utts.reduce((n, u) => n + full.get(u.id)!.length, 0), [full])
  const count = useMemo(() => [...sus.values()].reduce((s, x) => s + x.length, 0), [sus])
  useEffect(() => { const el = focus && document.getElementById(`u-${focus}`); if (el) el.scrollIntoView({ block: 'center' }) }, [focus, utts.length > 0])
  useEffect(() => { if (!p.playing || edit || !now) return; const el = document.getElementById(`u-${now}`), r = el?.getBoundingClientRect(); if (r && (r.top > innerHeight - 230 || r.bottom < 100) && r.top < innerHeight * 2 && r.bottom > -innerHeight) el!.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, [now])
  const play = useCallback((t: number) => player.start(rec.id, t), [rec.id])
  const save = useCallback(async (u: Utterance, text: string) => {
    setEdit(null)
    text = text.trim()
    if (text === u.text) return
    if (!text) { await db.utterances.delete(u.id); toast('発言を削除しました', { label: '元に戻す', run: () => { void db.utterances.put(u) } }); return }
    const reps = replacements(u.text, text)
    await db.utterances.update(u.id, { text, edited: true, low: shiftLow(u, reps, text), fixes: undefined })
    const good = reps.filter(learnable)
    if (good.length) setLearn(good)
  }, [])
  const step = (dir: 1 | -1) => { const list = utts.filter((u) => sus.get(u.id)!.length); const y = 180; const els = list.map((u) => document.getElementById(`u-${u.id}`)!); const el = dir > 0 ? els.find((e) => e.getBoundingClientRect().top > y + 5) ?? els[0] : [...els].reverse().find((e) => e.getBoundingClientRect().top < y - 5) ?? els.at(-1); if (el) scrollTo({ top: scrollY + el.getBoundingClientRect().top - y, behavior: 'smooth' }) }
  let k = 0
  const items: React.ReactNode[] = []
  for (const u of utts) {
    for (; k < marks.length && marks[k].t < u.start; k++) items.push(<MarkInline key={marks[k].id} m={marks[k]} play={play} />)
    const sp = rec.speakers.find((s) => s.id === u.spk)
    items.push(<Row key={u.id} u={u} name={speakerName(rec, u.spk)} color={mc(sp?.color ?? 0)} now={u.id === now} editing={edit === u.id} sus={sus.get(u.id)!} find={find} hideFillers={hideFillers} play={play} setEdit={setEdit} setSel={setSel} setWho={setWho} setNode={setNode} save={save} />)
  }
  for (; k < marks.length; k++) items.push(<MarkInline key={marks[k].id} m={marks[k]} play={play} />)
  return <>
    {!!count && <div className="row sub" style={{ marginBottom: 10 }}><span className="grow">不自然かもしれない箇所 <b className="num">{count}</b></span><button className="btn sm" onClick={() => step(-1)}>前へ</button><button className="btn sm" onClick={() => step(1)}>次へ</button></div>}
    {(every || more > count) && <button className="btn sm" style={{ marginBottom: 12 }} onClick={() => setEvery(!every)}>{every ? '確かそうなものだけにする' : `聞き取りの食い違いをすべて見る（${more}）`}</button>}
    {items}
    {sel && <FixSheet rec={rec} sel={sel} onClose={() => setSel(null)} play={play} edit={() => { setEdit(sel.u.id); setSel(null) }} apply={async (right) => { const { u, s } = sel; setSel(null); const wrong = u.text.slice(s.start, s.end), text = u.text.slice(0, s.start) + right + u.text.slice(s.end); const reps = replacements(u.text, text); await db.utterances.update(u.id, { text, edited: true, low: shiftLow(u, [{ wrong, right, at: s.start }], text), fixes: u.fixes?.filter((f) => f.at !== s.start).map((f) => (f.at > s.start ? { ...f, at: f.at + right.length - wrong.length } : f)) }); const good = (reps.some(learnable) ? reps : [{ wrong, right, at: s.start }]).filter(learnable); if (s.kind !== 'repeat' && good.length) setLearn(good) }}
      ignore={async () => { const { u, s } = sel; setSel(null); await db.utterances.update(u.id, { low: s.kind === 'low' ? u.low.filter(([a, b]) => b <= s.start || a >= s.end) : u.low, fixes: u.fixes?.filter((f) => f.at !== s.start), ...(s.kind === 'term' || s.kind === 'repeat' || s.kind === 'ear' ? { ok: [...(u.ok ?? []), u.text.slice(s.start, s.end)] } : {}) }) }} />}
    {who && <WhoSheet rec={rec} u={who} onClose={() => setWho(null)} />}
    {node && <AddNodeSheet rec={rec} text={node.text} uttId={node.id} spk={node.spk} onClose={() => setNode(null)} />}
    {learn && <LearnSheet rec={rec} reps={learn} onClose={() => setLearn(null)} />}
  </>
}
function suspectsOf(u: Utterance, words: string[]): Suspect[] {
  const ai: Suspect[] = (u.fixes ?? []).filter((f) => u.text.startsWith(f.wrong, f.at)).map((f) => ({ start: f.at, end: f.at + f.wrong.length, kind: 'ai', right: f.right, reason: f.reason }))
  const ok = u.ok ?? [], alts = (u.alts ?? []).filter((a) => a.text), ear = u.edited ? [] : differ(u.text, alts)
  // 別の聞き取りでも同じだった所は、自信の低さだけでは指摘しない
  const own = findSuspects(u.text, u.low, words).filter((s) => !(s.kind === 'low' && alts.length) && !ear.some((e) => s.start < e.end && s.end > e.start && s.kind !== 'term')), rest = [...own, ...ear.filter((e) => !own.some((s) => e.start < s.end && e.end > s.start))]
  return [...ai, ...rest.filter((s) => !ai.some((a) => s.start < a.end && s.end > a.start) && !ok.includes(u.text.slice(s.start, s.end)))].sort((a, b) => a.start - b.start)
}
function shiftLow(u: Utterance, reps: Replacement[], text: string): [number, number][] {
  return u.low.filter(([a, b]) => !reps.some((r) => a < r.at + r.wrong.length && b > r.at)).map(([a, b]) => { const d = reps.filter((r) => r.at + r.wrong.length <= a).reduce((s, r) => s + r.right.length - r.wrong.length, 0); return [a + d, b + d] as [number, number] }).filter(([a, b]) => a >= 0 && b <= text.length)
}
const MarkInline = ({ m, play }: { m: Mark; play: (t: number) => void }) => <div className="mk" role="button" tabIndex={0} onClick={() => play(m.t)} onKeyDown={(e) => { if (e.key === 'Enter') play(m.t) }}><ul className="grow"><MarkRow m={m} /></ul></div>

interface RowP { u: Utterance; name: string; color: string; now: boolean; editing: boolean; sus: Suspect[]; find: string; hideFillers: boolean; play: (t: number) => void; setEdit: (id: string | null) => void; setSel: (s: Sel) => void; setWho: (u: Utterance) => void; setNode: (u: Utterance) => void; save: (u: Utterance, t: string) => void }
const Row = memo(function Row({ u, name, color, now, editing, sus, find, hideFillers, play, setEdit, setSel, setWho, setNode, save }: RowP) {
  const [t, setT] = useState(u.text), ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (editing) { setT(u.text); setTimeout(() => ref.current?.focus({ preventScroll: true }), 0) } }, [editing])
  const split = async () => {
    const i = ref.current?.selectionStart ?? 0
    if (i <= 0 || i >= t.length) { toast('分けたい位置にカーソルを置いてください'); return }
    const at = u.start + (u.end - u.start) * (i / t.length)
    await db.transaction('rw', db.utterances, async () => { await db.utterances.update(u.id, { text: t.slice(0, i).trim(), end: at, edited: true, low: u.low.filter(([, b]) => b <= i), fixes: undefined }); await db.utterances.add({ ...u, id: uid(), start: at, text: t.slice(i).trim(), edited: true, low: [], fixes: undefined }) })
    setEdit(null)
  }
  const merge = async () => {
    const all = await db.utterances.where('recordingId').equals(u.recordingId).sortBy('start'), prev = all[all.findIndex((x) => x.id === u.id) - 1]
    if (!prev) { toast('前の発言がありません'); return }
    await db.transaction('rw', db.utterances, async () => { await db.utterances.update(prev.id, { text: prev.text + t, end: u.end, edited: true, low: [...prev.low, ...u.low.map(([a, b]) => [a + prev.text.length, b + prev.text.length] as [number, number])] }); await db.utterances.delete(u.id) })
    setEdit(null)
  }
  return (
    <div className={`u${now ? ' now' : ''}`} id={`u-${u.id}`} style={{ '--c': color } as React.CSSProperties}>
      <div className="h"><button className="who" onClick={() => setWho(u)} aria-label={`話者 ${name}。変更する`}>{name}</button><button className="tm" onClick={() => play(u.start)} aria-label={`${fmtTime(u.start)}から再生`}>{fmtTime(u.start)}</button><span className="grow" />{!editing && <button className="tm" aria-label="この発言を編集" onClick={() => setEdit(u.id)}><Pencil size={15} /></button>}</div>
      {editing ? <><textarea ref={ref} value={t} rows={Math.max(2, Math.ceil(t.length / 20))} aria-label="発言の内容" onChange={(e) => setT(e.target.value)} onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(u, t) } if (e.key === 'Escape') { e.preventDefault(); setEdit(null) } }} />
        <div className="chips" style={{ paddingTop: 8 }}><button className="chip on" onClick={() => save(u, t)}><Check size={16} />保存</button><button className="chip" onClick={() => play(u.start)}><Play size={15} />聞く</button><button className="chip" onClick={() => setNode(u)}><NotebookPen size={15} />論点へ</button><button className="chip" onClick={split}><Scissors size={15} />ここで分ける</button><button className="chip" onClick={merge}><Merge size={15} />前とつなぐ</button><button className="chip" onClick={() => setEdit(null)}>取り消す</button></div></>
        : <div className="x" onClick={(e) => { if ((e.target as HTMLElement).tagName !== 'MARK' && !getSelection()?.toString()) setEdit(u.id) }}><Text u={u} sus={sus} find={find} hideFillers={hideFillers} pick={(s) => setSel({ u, s })} /></div>}
    </div>
  )
})
function Text({ u, sus, find, hideFillers, pick }: { u: Utterance; sus: Suspect[]; find: string; hideFillers: boolean; pick: (s: Suspect) => void }) {
  const show = (s: string) => (hideFillers ? stripFillers(s) : s)
  const plain = (s: string, key: number) => {
    const marks = [...(find ? [find] : []), ...(u.learned ?? []).map((l) => l.right)]
    if (!marks.length) return <span key={key}>{show(s)}</span>
    const re = new RegExp(`(${marks.map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
    return <span key={key}>{show(s).split(re).map((x, i) => (i % 2 ? <mark key={i} className={find && x.toLowerCase() === find.toLowerCase() ? 'hit' : 'learn'} title="学習した修正を反映">{x}</mark> : x))}</span>
  }
  const out: React.ReactNode[] = []
  let at = 0
  sus.forEach((s, i) => { if (s.start < at) return; if (s.start > at) out.push(plain(u.text.slice(at, s.start), i * 2)); out.push(<mark key={i * 2 + 1} className={s.kind} role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); pick(s) }} onKeyDown={(e) => { if (e.key === 'Enter') pick(s) }}>{u.text.slice(s.start, s.end)}</mark>); at = s.end })
  if (at < u.text.length) out.push(plain(u.text.slice(at), -1))
  return <>{out}</>
}

function FixSheet({ rec, sel: { u, s }, onClose, apply, ignore, play, edit }: { rec: Recording; sel: Sel; onClose: () => void; apply: (r: string) => void; ignore: () => void; play: (t: number) => void; edit: () => void }) {
  const wrong = u.text.slice(s.start, s.end), [v, setV] = useState(s.right ?? wrong)
  const near = u.start + (u.end - u.start) * (s.start / Math.max(1, u.text.length)) - 1.5
  return <Sheet title={`「${wrong}」`} onClose={onClose}>
    <p className="sub">{s.reason}</p><p style={{ lineHeight: 1.8 }}>{u.text.slice(Math.max(0, s.start - 24), s.start)}<b style={{ background: 'var(--mark)' }}>{wrong}</b>{u.text.slice(s.end, s.end + 24)}</p>
    <button className="btn" onClick={() => play(Math.max(u.start, near))}><Play size={18} />この箇所を聞く</button>
    <Field label="正しい表記"><input className="in" value={v} onChange={(e) => setV(e.target.value)} /></Field>
    <div className="row"><button className="btn grow" onClick={ignore}>このままでよい</button><button className="btn pri grow" disabled={!v.trim() || v === wrong} onClick={() => apply(v.trim())}>直す</button></div>
    <button className="act" onClick={edit}><Pencil size={18} />発言全体を編集<span className="tiny">（{speakerName(rec, u.spk)}）</span></button>
  </Sheet>
}
/** 直した語を覚える。同じ誤りはこの録音でまとめて直し、次回から自動で直す */
function LearnSheet({ rec, reps, onClose }: { rec: Recording; reps: Replacement[]; onClose: () => void }) {
  const uniq = reps.filter((r, i) => reps.findIndex((x) => x.wrong === r.wrong) === i)
  const [list, setList] = useState(uniq.map((r) => ({ ...r, on: true }))), [all, setAll] = useState(true)
  const hits = useLiveQuery(async () => { const us = await db.utterances.where('recordingId').equals(rec.id).toArray(); return uniq.map((r) => us.reduce((n, u) => n + (applyRules(u.text, [], [r]).used.length ? u.text.split(r.wrong).length - 1 : 0), 0)) }, [], uniq.map(() => 0))
  const run = async () => {
    const pick = list.filter((r) => r.on && r.wrong.trim() && r.right.trim())
    await db.transaction('rw', db.rules, db.utterances, async () => {
      for (const r of pick) { const old = await db.rules.where('wrong').equals(r.wrong).first(); if (old) await db.rules.update(old.id, { right: r.right, enabled: true }); else await db.rules.add({ id: uid(), wrong: r.wrong, right: r.right, pageId: all ? null : rec.pageId, hits: 0, enabled: true, createdAt: Date.now() }) }
      let n = 0
      await db.utterances.where('recordingId').equals(rec.id).modify((u) => { const x = applyRules(u.text, u.low, pick); if (x.used.length) { u.text = x.text; u.low = x.low; delete u.fixes; u.learned = [...(u.learned ?? []), ...x.used.map(({ wrong, right }) => ({ wrong, right }))]; n++ } })
      toast(n ? `覚えました。ほかの${n}発言も直しました` : '覚えました。次の文字起こしから自動で直します')
    })
    await applyToKnowledge(rec.id, pick)
    onClose()
  }
  return <Sheet title="この修正を覚えますか？" onClose={onClose}>
    {list.map((r, i) => <label key={r.wrong} className="row" style={{ minHeight: 48 }}><input type="checkbox" checked={r.on} style={{ width: 22, height: 22 }} onChange={(e) => setList(list.map((x, k) => (k === i ? { ...x, on: e.target.checked } : x)))} /><span className="grow" style={{ overflowWrap: 'anywhere' }}><s className="sub">{r.wrong}</s> → <b>{r.right}</b>{!!hits[i] && <span className="tiny">　この録音にあと{hits[i]}か所</span>}</span></label>)}
    <p className="sub">覚えた語は、この録音の同じ誤りと、これからの文字起こしで自動的に直します。似た誤りも「不自然な箇所」として示します。</p>
    {rec.pageId && <label className="row"><input type="checkbox" checked={!all} style={{ width: 20, height: 20 }} onChange={(e) => setAll(!e.target.checked)} />このテーマだけで使う</label>}
    <div className="row"><button className="btn grow" onClick={onClose}>今回だけ</button><button className="btn pri grow" disabled={!list.some((r) => r.on)} onClick={() => run().catch((e) => toast(errText(e)))}>覚える</button></div>
  </Sheet>
}

// ---------- 話者 ----------
async function nameSpeaker(rec: Recording, sp: Speaker, m: { id: string; name: string; color: number }) {
  // 同じ人が2人の話者に分かれていたら、名前を付けた時点で1人にまとめる
  const dup = rec.speakers.find((s) => s.memberId === m.id && s.id !== sp.id)
  await db.transaction('rw', db.recordings, db.utterances, db.nodes, async () => {
    if (dup) { await db.utterances.where('recordingId').equals(rec.id).modify((u) => { if (u.spk === sp.id) u.spk = dup.id }); await db.nodes.where('recordingId').equals(rec.id).modify((n) => { if (n.spk === sp.id) n.spk = dup.id }) }
    await db.recordings.where('id').equals(rec.id).modify((r) => { if (dup) { r.speakers = r.speakers.filter((s) => s.id !== sp.id); r.speakers.find((s) => s.id === dup.id)!.seconds += sp.seconds } else Object.assign(r.speakers.find((s) => s.id === sp.id)!, { name: m.name, memberId: m.id, color: m.color }) })
  })
  await learnVoice(m.id, sp)
  toast(dup ? `${m.name}さんにまとめました` : `${m.name}さんの声を覚えました`)
}
function MemberPick({ onPick, cur }: { onPick: (m: { id: string; name: string; color: number }) => void; cur?: string }) {
  const members = useLiveQuery(() => db.members.orderBy('name').toArray(), [], [])
  const add = async () => { const n = await promptDlg('参加者を追加', '名前', '', '追加'); if (!n) return; const m = { id: uid(), name: n, color: members.length % 8, voiceSec: 0, createdAt: Date.now() }; await db.members.add(m); onPick(m) }
  return <div className="chips">{members.map((m) => <button key={m.id} className="chip" aria-pressed={m.id === cur} onClick={() => onPick(m)}>{m.name}</button>)}<button className="chip" onClick={add}><Plus size={16} />新しい人</button></div>
}
function WhoSheet({ rec, u, onClose }: { rec: Recording; u: Utterance; onClose: () => void }) {
  const sp = rec.speakers.find((s) => s.id === u.spk)
  const only = async (id: string) => { await db.utterances.update(u.id, { spk: id, edited: true }); onClose() }
  return <Sheet title={speakerName(rec, u.spk)} onClose={onClose}>
    {sp && <div className="col"><h3>この話者は誰ですか</h3><p className="sub">この話者の発言すべてに名前が付き、声を覚えて次回から自動で名前を付けます。</p><MemberPick cur={sp.memberId} onPick={(m) => { void nameSpeaker(rec, sp, m); onClose() }} /></div>}
    <div className="col"><h3>この発言だけ別の人にする</h3><div className="chips">{rec.speakers.filter((s) => s.id !== u.spk).map((s) => <button key={s.id} className="chip" onClick={() => only(s.id)}><i style={{ width: 9, height: 9, borderRadius: 5, background: mc(s.color) }} />{speakerName(rec, s.id)}</button>)}<button className="chip" onClick={async () => { const id = `S${uid().slice(0, 6)}`; await db.recordings.where('id').equals(rec.id).modify((r) => { r.speakers.push({ id, color: r.speakers.length % 8, seconds: 0 }) }); await only(id) }}><Plus size={16} />新しい話者</button></div></div>
  </Sheet>
}
function SpeakersSheet({ rec, onClose }: { rec: Recording; onClose: () => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const total = rec.speakers.reduce((s, x) => s + x.seconds, 0) || 1
  const mergeInto = async (from: Speaker, to: string) => {
    await db.transaction('rw', db.recordings, db.utterances, db.nodes, async () => { await db.utterances.where('recordingId').equals(rec.id).modify((u) => { if (u.spk === from.id) u.spk = to }); await db.nodes.where('recordingId').equals(rec.id).modify((n) => { if (n.spk === from.id) n.spk = to }); await db.recordings.where('id').equals(rec.id).modify((r) => { r.speakers = r.speakers.filter((s) => s.id !== from.id); r.speakers.find((s) => s.id === to)!.seconds += from.seconds }) })
    setOpen(null)
  }
  return <Sheet title="話者" onClose={onClose}>{rec.speakers.map((s) => <div key={s.id} style={{ borderBottom: '1px solid var(--line)', paddingBottom: 12 }}>
    <button className="row" style={{ width: '100%', minHeight: 48, textAlign: 'left' }} aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}><i style={{ width: 6, height: 26, background: mc(s.color), borderRadius: 2, transform: 'skewX(-9deg)' }} /><b className="grow">{speakerName(rec, s.id)}</b><span className="tiny num">{fmtTime(s.seconds)}（{Math.round((s.seconds / total) * 100)}%）</span></button>
    <div className="bar"><i style={{ width: `${(s.seconds / total) * 100}%`, background: mc(s.color) }} /></div>
    {open === s.id && <div className="col" style={{ paddingTop: 12 }}><span className="sub">名前を付ける</span><MemberPick cur={s.memberId} onPick={(m) => { void nameSpeaker(rec, s, m); setOpen(null) }} />{rec.speakers.length > 1 && <><span className="sub">同じ人なら、次の話者にまとめる</span><div className="chips">{rec.speakers.filter((x) => x.id !== s.id).map((x) => <button key={x.id} className="chip" onClick={() => mergeInto(s, x.id)}>{speakerName(rec, x.id)}</button>)}</div></>}</div>}
  </div>)}</Sheet>
}

// ---------- メモ ----------
function MarksTab({ rec, marks }: { rec: Recording; marks: Mark[] }) {
  const [sel, setSel] = useState<Mark | null>(null)
  return <><button className="btn" onClick={async () => { const text = await promptDlg('メモを足す', `${fmtTime(player.getSnapshot().t)} の位置に残します`, '', '残す', true); if (text) await db.marks.add({ id: uid(), recordingId: rec.id, t: player.getSnapshot().t, kind: 'memo', label: '', text, createdAt: Date.now() }) }}><Plus size={18} />メモを足す</button>
    <div style={{ height: 12 }} />{marks.map((m) => <button className="mk" key={m.id} onClick={() => setSel(m)}><ul className="grow"><MarkRow m={m} /></ul></button>)}{!marks.length && <p className="empty">録音中に残したしおり・メモ・写真がここに並びます。</p>}
    {sel && <MarkSheet rec={rec} m={sel} onClose={() => setSel(null)} />}</>
}
function MarkSheet({ rec, m, onClose }: { rec: Recording; m: Mark; onClose: () => void }) {
  const [text, setText] = useState(m.text), [label, setLabel] = useState(m.label)
  const done = async () => { await db.marks.update(m.id, { text: text.trim(), label }); onClose() }
  return <Sheet title={fmtTime(m.t)} onClose={() => { void done() }}>
    {m.kind === 'bookmark' && <div className="chips">{LABELS.map((l) => <button key={l} className="chip" aria-pressed={label === l} onClick={() => setLabel(l)}>{l}</button>)}</div>}
    <textarea className="in" aria-label="メモ" placeholder="メモ" value={text} onChange={(e) => setText(e.target.value)} />
    <div><Act icon={<Play size={20} />} onClick={() => { player.start(rec.id, Math.max(0, m.t - 3)) }}>この時点から聞く</Act>{m.refId && <Act icon={<FileText size={20} />} onClick={() => go(`ref/${m.refId}`)}>文献を開く</Act>}<Act icon={<ListTree size={20} />} disabled={!text.trim()} onClick={async () => { await addNode(rec, { text: text.trim(), type: label === '決定' ? 'decision' : label === '宿題' ? 'todo' : label === '疑問' ? 'question' : 'issue' }); toast('論点に加えました') }}>論点に加える</Act><Act icon={<Trash2 size={20} />} danger onClick={async () => { undoToast('メモ', await trashMark(m.id)); onClose() }}>削除</Act></div>
    <button className="btn pri" onClick={done}>保存</button>
  </Sheet>
}
