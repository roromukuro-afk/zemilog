import { useLiveQuery } from 'dexie-react-hooks'
import { Captions, ClipboardPaste, Ear as EarI, FileAudio, Headphones, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { attachTalk, bringTalk, compareTalk } from '../ai/bring'
import { hearing } from '../ai/relisten'
import { askToHear } from '../ai/transcribe'
import { db, type Recording, type Utterance } from '../db/schema'
import { getSettings, useSettings } from '../db/settings'
import { downloadModels, FULL_SET, modelReady, PRECISE_SET } from '../engine/models'
import { isDesk } from '../lib/device'
import { EARS } from '../lib/ears'
import { docxText } from '../lib/files'
import { fmtSize } from '../lib/text'
import { parseTalk, type Talk } from '../lib/transcript'
import { Act, Busy, chooseDlg, errText, Field, go, Sheet, toast, useTask } from './kit'
import { PagePicker } from './PageView'

export const openBring = (pageId?: string | null) => dispatchEvent(new CustomEvent('zemi-bring', { detail: pageId ?? null }))
/** 音声・動画・ほかのアプリの文字起こしを入れる入口。どの画面からでも同じものを開く */
export function BringHost() {
  const [page, setPage] = useState<string | null | undefined>(undefined)
  useEffect(() => { const h = (e: Event) => setPage((e as CustomEvent<string | null>).detail); addEventListener('zemi-bring', h); return () => removeEventListener('zemi-bring', h) }, [])
  return page === undefined ? null : createPortal(<BringSheet pageId={page} onClose={() => setPage(undefined)} />, document.body)
}
function BringSheet({ pageId, onClose }: { pageId: string | null; onClose: () => void }) {
  const [talk, setTalk] = useState(false)
  if (talk) return <TalkSheet pageId={pageId} onClose={onClose} />
  return <Sheet title="取り込む" onClose={onClose}><div>
    <Act icon={<FileAudio size={21} />} onClick={() => { onClose(); go(`rec?import=1${pageId ? `&page=${pageId}` : ''}`) }}><b>音声・動画ファイル</b><br /><span className="tiny">ボイスメモ、ICレコーダー、Zoomの録画など。文字起こしから始めます</span></Act>
    <Act icon={<Captions size={21} />} onClick={() => setTalk(true)}><b>ほかのアプリの文字起こし</b><br /><span className="tiny">Zoom・Teams・Meet・CLOVA Note・Notta などの書き出しや、コピーした文章</span></Act>
  </div><p className="tiny">{isDesk ? 'ファイルは、画面のどこに落としても取り込めます。' : ''}音声がなくても、文字だけで論点の整理や資料作りができます。</p></Sheet>
}
export async function readTalkFile(f: File): Promise<Talk> {
  const text = /\.docx$/i.test(f.name) ? await docxText(f) : new TextDecoder(await sjis(f) ? 'shift_jis' : 'utf-8').decode(await f.arrayBuffer()), t = parseTalk(text)
  if (!t.said.length) throw new Error('文章が見つかりませんでした'); return t
}
/** Windowsのアプリが書き出す Shift_JIS にも対応する */
async function sjis(f: File) { try { new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer()); return false } catch { return true } }
const nameOf = (f: File) => f.name.replace(/\.[^.]+$/, '')
/** 新しい回として入れる。compare があれば、その録音の文字起こしと突き合わせる */
export function TalkSheet({ pageId, compare, onClose }: { pageId?: string | null; compare?: Recording; onClose: () => void }) {
  const t = useTask(), file = useRef<HTMLInputElement>(null), pages = useLiveQuery(() => db.pages.toArray(), [], []), [page, setPage] = useState(pageId ?? null), [pick, setPick] = useState(false), [text, setText] = useState(''), [title, setTitle] = useState(''), [from, setFrom] = useState('')
  const talk = text.trim() ? parseTalk(text) : null
  const take = (f: File) => t.run('読み込んでいます', async () => { const x = await readTalkFile(f); setText(/\.docx$/i.test(f.name) ? await docxText(f) : x.said.map((s) => s.text).length ? new TextDecoder(await sjis(f) ? 'shift_jis' : 'utf-8').decode(await f.arrayBuffer()) : ''); setTitle((v) => v || nameOf(f)); setFrom(nameOf(f)) })
  const save = () => t.run('取り込んでいます', async () => {
    if (!talk) return
    if (compare) { const n = await compareTalk(compare.id, talk, from.trim() || 'ほかのアプリ'); onClose(); toast(`${n}個の発言を突き合わせました。色の付いた語をタップすると、別の聞き取りを選べます`, undefined, 7000); return }
    const id = await bringTalk(talk, { title: title.trim() || `${new Date().toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' })}の記録`, pageId: page }); onClose(); go(`r/${id}`); toast(`発言${talk.said.length}件を取り込みました`)
  })
  return <Sheet title={compare ? 'ほかの文字起こしと突き合わせる' : 'ほかのアプリの文字起こし'} onClose={onClose}><Busy t={t} />
    {compare && <p className="sub">同じ回を、ほかのアプリでも文字起こししていたら入れてください。今の文章はそのままで、食い違う所だけを示します。</p>}
    <input ref={file} type="file" hidden accept=".vtt,.srt,.txt,.md,.docx,text/plain,text/vtt" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void take(f) }} />
    <button className="btn" onClick={() => file.current?.click()}><Captions size={18} />ファイルを選ぶ（VTT・SRT・TXT・Word）</button>
    <Field label="または、文章を貼り付ける"><textarea className="in" rows={6} value={text} placeholder={'田中：今日はナッジの話をします。\n佐藤：外的妥当性が気になります。'} onChange={(e) => setText(e.target.value)} /></Field>
    {talk && <p className="sub" role="status">発言{talk.said.length}件{talk.who.length ? `、話した人${talk.who.length}人（${talk.who.slice(0, 4).join('、')}${talk.who.length > 4 ? 'など' : ''}）` : '、話した人の区別なし'}、時刻{talk.timed ? 'あり' : 'なし'}</p>}
    {compare ? <Field label="どのアプリのものか（任意）"><input className="in" value={from} placeholder="Zoom など" onChange={(e) => setFrom(e.target.value)} /></Field>
      : <><Field label="題名"><input className="in" value={title} onChange={(e) => setTitle(e.target.value)} /></Field><Field label="研究テーマ"><button type="button" className="in" style={{ textAlign: 'left' }} onClick={() => setPick(true)}>{pages.find((p) => p.id === page)?.title ?? '未分類'}</button></Field></>}
    <button className="btn pri" disabled={!talk?.said.length || !!t.busy} onClick={save}><ClipboardPaste size={18} />{compare ? '突き合わせる' : '取り込む'}</button>
    {pick && <PagePicker title="テーマを選ぶ" pages={pages} none="未分類" onClose={() => setPick(false)} onPick={(p) => { setPage(p); setPick(false) }} />}
  </Sheet>
}
/** 字幕ファイルを録音の画面に落としたとき。その録音と突き合わせるか、新しい回にするか */
export async function dropTalk(f: File, pageId: string | null, rec?: Recording) {
  const t = await readTalkFile(f), has = rec && (await db.utterances.where('recordingId').equals(rec.id).count())
  const pick = rec ? await chooseDlg('この文字起こしをどうしますか？', `「${f.name}」には、発言が${t.said.length}件あります。`, [{ id: 'here', label: has ? `「${rec.title}」と突き合わせる` : `「${rec.title}」の文字起こしにする`, sub: has ? '今の文章はそのままで、食い違う所を示します' : '' }, { id: 'new', label: '新しい回として入れる' }]) : 'new'
  if (!pick) return
  if (pick === 'here' && rec) { if (has) toast(`${await compareTalk(rec.id, t, nameOf(f))}個の発言を突き合わせました`); else { await attachTalk(rec.id, t); toast('文字起こしを付けました') } return }
  go(`r/${await bringTalk(t, { title: nameOf(f), pageId })}`); toast(`発言${t.said.length}件を取り込みました`)
}

// ───── 聞き比べ
export const useHearing = () => useSyncExternalStore(hearing.subscribe, hearing.get)
/** 高精度の聞き取りをダウンロードする */
export function usePrecise() {
  const [ready, setReady] = useState<boolean | null>(null), [p, setP] = useState<number | null>(null), t = useTask()
  useEffect(() => { void modelReady(PRECISE_SET).then(setReady) }, [])
  const size = PRECISE_SET.reduce((n, m) => n + m.size, 0)
  const load = (then?: () => void) => t.run('高精度の聞き取りをダウンロードしています', async (signal) => { try { setP(0); await downloadModels(PRECISE_SET, (await getSettings()).modelBase, (a, b) => setP(a / b), signal); setReady(true); void import('../ai/transcribe').then((m) => m.kick()); then?.() } finally { setP(null) } })
  return { ready, p, t, size, load }
}
export function EarsSheet({ rec, utts, onClose }: { rec: Recording; utts: Utterance[]; onClose: () => void }) {
  const st = useSettings(), now = useHearing(), x = usePrecise(), [talk, setTalk] = useState(false), [sense, setSense] = useState(false), text = rec.source === 'text', main = utts.find((u) => !u.edited)?.by ?? (rec.asrEngine === 'gemini' ? 'gemini' : 'sense'), heard = new Set([...(rec.ears ?? []), ...utts.slice(0, 50).flatMap((u) => (u.alts ?? []).map((a) => a.by))])
  useEffect(() => { void modelReady(FULL_SET).then(setSense) }, [])
  if (talk) return <TalkSheet compare={rec} onClose={onClose} />
  const ask = (by: 'sense' | 'haas' | 'gemini') => { onClose(); toast('聞き直しています。ほかの画面を見ていてもかまいません', undefined, 4500); void askToHear(rec.id, by).then((n) => toast(n ? `聞き直して、${n}個の発言がよくなりました` : '聞き直しました。食い違う所に色を付けています', undefined, 7000), (e) => { if ((e as Error)?.name !== 'AbortError') toast(errText(e), undefined, 7000) }) }
  return <Sheet title="別の聞き取りで確かめる" onClose={onClose}><Busy t={x.t} />{x.p !== null && <div className="bar"><i style={{ width: `${x.p * 100}%` }} /></div>}
    <p className="sub">違う方法でもう一度聞くと、食い違った所が聞き間違いの目印になります。手で直した発言は変えません。</p>
    <p className="tiny">今の文章：{EARS[main]}{[...heard].filter((e) => e !== main).length ? `　確かめ済み：${[...heard].filter((e) => e !== main).map((e) => EARS[e]).join('、')}` : ''}{now?.id === rec.id ? `　聞き直しています ${Math.round(now.p * 100)}%` : ''}</p>
    <div>
      {!text && main !== 'haas' && !heard.has('haas') && (isDesk ? <Act icon={<Headphones size={21} />} disabled={!!x.t.busy || !!now || x.ready === null} onClick={() => (x.ready ? ask('haas') : void x.load(() => ask('haas')))}><b>高精度で聞き直す</b><br /><span className="tiny">無料。音声はこのパソコンの外に出ません。{x.ready ? '1時間の録音で15分ほどかかります' : `初めに${fmtSize(x.size)}をダウンロードします`}</span></Act> : <div className="act" style={{ cursor: 'default' }}><Headphones size={21} /><span className="grow"><b>高精度で聞き直す</b><br /><span className="tiny">パソコンでゼミログを開くと使えます。同期していれば、結果はこの端末にも届きます</span></span></div>)}
      {!text && main !== 'gemini' && !heard.has('gemini') && <Act icon={<Sparkles size={21} />} disabled={!st.geminiKey || !!now} onClick={() => ask('gemini')}><b>Gemini で聞き直す</b><br /><span className="tiny">{st.geminiKey ? '音声は Google に送られます。無料枠の範囲で使えます' : 'キーを登録すると使えます'}</span></Act>}
      {!text && main !== 'sense' && !heard.has('sense') && sense && <Act icon={<EarI size={21} />} disabled={!!now} onClick={() => ask('sense')}><b>端末内の聞き取りと比べる</b><br /><span className="tiny">無料。音声は端末の外に出ません</span></Act>}
      <Act icon={<Captions size={21} />} onClick={() => setTalk(true)}><b>ほかのアプリの文字起こしと比べる</b><br /><span className="tiny">Zoom・Teams・CLOVA Note・Notta などの書き出しを入れます</span></Act>
    </div></Sheet>
}
