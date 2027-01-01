import { useLiveQuery } from 'dexie-react-hooks'
import { Download, X } from 'lucide-react'
import { useState } from 'react'
import { exportBackup, importBackup, markDone, pending, type BackupOptions } from '../db/backup'
import { db } from '../db/schema'
import { isIOS } from '../lib/device'
import { deliver } from '../lib/files'
import { fmtDate, fmtSize } from '../lib/text'
import { Busy, Sheet, Switch, toast, useTask } from './kit'

type Task = ReturnType<typeof useTask>
/** 書き出して保存先を選んでもらい、保存できたときだけ「済み」にする */
export const runBackup = (t: Task, o: BackupOptions) => t.run('バックアップを作っています', async (_s, say) => {
  const { blobs, ids } = await exportBackup(o, (p) => say(`バックアップを作っています ${Math.round(p * 100)}%`)), day = new Date().toLocaleDateString('sv')
  const files = blobs.map((b, i) => new File([b], `zemilog_${day}${blobs.length > 1 ? `_${i + 1}of${blobs.length}` : ''}.zip`, { type: 'application/zip' }))
  say('保存先を選んでください')
  if (await deliver(files, 'バックアップができました', isIOS ? '「“ファイル”に保存」を選び、保存先を iCloud Drive にすると、iPhoneが壊れても残ります。' : '別の端末やクラウドに保存してください。')) { await markDone(ids); toast('バックアップしました') }
})
export const runImport = (t: Task, fs: File[]) => t.run('読み込んでいます', async () => { const r = await importBackup(fs); toast(`テーマ${r.pages}件、録音${r.recordings}件、文献${r.refs}件を読み込みました`) })
const SNOOZE = 'zemilog-backup-later'
/** 録音が増えたままになっていれば、ホームで知らせる */
export function BackupCard() {
  const p = useLiveQuery(pending), t = useTask(), [hide, setHide] = useState(() => { try { return Number(localStorage.getItem(SNOOZE) ?? 0) > Date.now() } catch { return false } })
  if (t.busy) return <Busy t={t} />
  if (!p || hide || !p.recordings) return null
  const later = () => { setHide(true); try { localStorage.setItem(SNOOZE, String(Date.now() + 20 * 3600_000)) } catch { /* 次に開いたときにまた出す */ } }
  return <section className="note col" aria-label="バックアップのお知らせ"><div className="row" style={{ alignItems: 'flex-start' }}><span className="grow"><b>バックアップしていない録音が{p.recordings}件あります</b><br /><span className="sub">録音はこの端末の中だけにあります。{p.at ? `前回は${fmtDate(p.at)}。` : 'まだ一度も書き出していません。'}</span></span><button className="ib" style={{ margin: '-8px -10px 0 0' }} aria-label="あとで" onClick={later}><X size={19} /></button></div>
    <button className="btn pri" onClick={() => runBackup(t, { audio: true, files: true, voices: true, only: p.ids })}><Download size={18} />新しい分をバックアップ（{fmtSize(p.size)}）</button></section>
}
export function BackupSheet({ t, onClose }: { t: Task; onClose: () => void }) {
  const p = useLiveQuery(pending), total = useLiveQuery(async () => { let audio = 0, files = 0; await db.parts.each((x) => { audio += x.size }); await db.files.each((x) => { files += x.size }); return { audio, files } })
  const [all, setAll] = useState(false), [o, set] = useState({ audio: true, files: true, voices: true })
  if (!p || !total) return null
  const row = (k: keyof typeof o, label: string, sub: string) => <div className="row" style={{ minHeight: 52, borderBottom: '1px solid var(--line)' }}><span className="grow">{label}<br /><span className="tiny">{sub}</span></span><Switch label={`${label}を含める`} on={o[k]} set={(v) => set({ ...o, [k]: v })} /></div>
  return <Sheet title="バックアップを書き出す" onClose={onClose}>
    <div className="chips"><button className="chip" aria-pressed={!all} onClick={() => setAll(false)}>新しい分だけ（{fmtSize(p.size)}）</button><button className="chip" aria-pressed={all} onClick={() => setAll(true)}>すべて（{fmtSize(total.audio + total.files)}）</button></div>
    <p className="sub">{all ? '端末を替えるときや、保存したファイルをなくしたときに選びます。' : '前回から増えた音声とファイルだけを入れます。戻すときは、これまでのバックアップをまとめて選んで読み込みます。'}テーマ、文字起こし、メモ、文献情報は毎回すべて入ります。</p>
    <div>{row('audio', '音声', '録音の音声ファイル')}{row('files', '添付ファイルと写真', 'PDF・Word・板書の写真など')}{row('voices', '参加者の声の特徴', '自分用なら含めます。ほかの人に渡すときは外してください')}</div>
    <button className="btn pri" onClick={() => { onClose(); void runBackup(t, { ...o, ...(all ? {} : { only: p.ids }) }) }}><Download size={18} />書き出す</button>
  </Sheet>
}
