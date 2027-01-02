import { useLiveQuery } from 'dexie-react-hooks'
import { Download, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { exportBackup, importBackup, markDone, peekBackup, pending, type BackupOptions } from '../db/backup'
import { db } from '../db/schema'
import { getSpace, listSpaces, spaceId, type Space } from '../db/spaces'
import { createSpace, statsOf, within } from '../db/workspace'
import { isIOS } from '../lib/device'
import { deliver } from '../lib/files'
import { fmtDate, fmtSize } from '../lib/text'
import { Busy, chooseDlg, Sheet, Switch, toast, useTask } from './kit'
import { switchSpace, useSpaces } from './Spaces'
import { useSyncPrompt } from './Sync'

type Task = ReturnType<typeof useTask>
type Options = BackupOptions & { /** 新しい分だけ */ fresh?: boolean; /** ほかのワークスペースも */ every?: boolean }
/** 書き出して保存先を選んでもらい、保存できたときだけ「済み」にする。ワークスペースごとに別のファイルになる */
export const runBackup = (t: Task, { fresh, every, ...o }: Options) => t.run('バックアップを作っています', async (_s, say) => {
  const list = await listSpaces(), spaces = every ? list : list.filter((s) => s.id === spaceId), day = new Date().toLocaleDateString('sv'), files: File[] = [], done: { id: string; ids: string[] }[] = []
  for (const s of spaces) await within(s.id, async (d) => {
    const only = fresh ? (await pending(d)).ids : undefined, { blobs, ids } = await exportBackup({ ...o, only }, (p) => say(`${list.length > 1 ? `「${s.name}」の` : ''}バックアップを作っています ${Math.round(p * 100)}%`), d, { id: s.id, name: s.name, color: s.color })
    blobs.forEach((b, i) => files.push(new File([b], `zemilog_${list.length > 1 ? `${s.name.replace(/[\\/:*?"<>|\s]/g, '_')}_` : ''}${day}${blobs.length > 1 ? `_${i + 1}of${blobs.length}` : ''}.zip`, { type: 'application/zip' }))); done.push({ id: s.id, ids })
  })
  say('保存先を選んでください')
  if (await deliver(files, 'バックアップができました', isIOS ? '「“ファイル”に保存」を選び、保存先を iCloud Drive にすると、iPhoneが壊れても残ります。Windowsのパソコンへ渡すなら、Google ドライブなどパソコンからも開ける場所を選んでください。' : '別の端末やクラウドに保存してください。')) { for (const x of done) await within(x.id, (d) => markDone(x.ids, Date.now(), d)); toast('バックアップしました') }
})
/** どのワークスペースのものかを見て、合った所へ読み込む */
export const runImport = (t: Task, fs: File[]) => t.run('読み込んでいます', async () => {
  const all = await peekBackup(fs), groups = new Map<string, { space: Pick<Space, 'id' | 'name' | 'color'> | null; files: File[] }>()
  for (const x of all) { const k = x.space?.id ?? spaceId, g = groups.get(k) ?? { space: x.space, files: [] }; g.files.push(x.file); groups.set(k, g) }
  const others = [...groups].filter(([id]) => id !== spaceId), here = (await getSpace(spaceId))!
  if (others.length) {
    const names = others.map(([, g]) => `「${g.space!.name}」`).join('、'), pick = await chooseDlg('どこに読み込みますか？', `${names}のバックアップです。今は「${here.name}」を開いています。`, [{ id: 'own', label: others.length > 1 ? 'それぞれのワークスペースに読み込む' : `${names}に読み込む`, sub: 'まだなければ作ります' }, { id: 'here', label: `今の「${here.name}」に重ねる`, sub: '2つの中身が混ざります' }])
    if (!pick) return
    if (pick === 'here') { const files = [...groups.values()].flatMap((g) => g.files); groups.clear(); groups.set(spaceId, { space: null, files }) }
  }
  let pages = 0, recordings = 0, refs = 0
  for (const [id, g] of groups) { if (id !== spaceId && !(await getSpace(id))) await createSpace({ id, name: g.space!.name, color: g.space!.color }); const r = await within(id, (d) => importBackup(g.files, d)); pages += r.pages; recordings += r.recordings; refs += r.refs }
  const away = [...groups.keys()].filter((id) => id !== spaceId)
  toast(`テーマ${pages}件、録音${recordings}件、文献${refs}件を読み込みました`, away.length ? { label: '開く', run: () => { void switchSpace(away[0]) } } : undefined, away.length ? 12000 : undefined)
})
const SNOOZE = `zemilog-backup-later:${spaceId}`
/** 録音が増えたままになっていれば、ホームで知らせる */
export function BackupCard() {
  const p = useLiveQuery(() => pending()), t = useTask(), [hide, setHide] = useState(() => { try { return Number(localStorage.getItem(SNOOZE) ?? 0) > Date.now() } catch { return false } }), spaces = useSpaces(), [away, setAway] = useState(0), quiet = useSyncPrompt()
  useEffect(() => { let on = true; if (spaces.length > 1) void statsOf().then((x) => { if (on) setAway(Object.entries(x).reduce((n, [id, s]) => n + (id === spaceId ? 0 : s.waiting), 0)) }); return () => { on = false } }, [spaces.length, t.busy])
  if (t.busy) return <Busy t={t} />
  if (!p || hide || quiet || !(p.recordings + away)) return null
  const later = () => { setHide(true); try { localStorage.setItem(SNOOZE, String(Date.now() + 20 * 3600_000)) } catch { /* 次に開いたときにまた出す */ } }
  return <section className="note col" aria-label="バックアップのお知らせ"><div className="row" style={{ alignItems: 'flex-start' }}><span className="grow"><b>バックアップしていない録音が{p.recordings + away}件あります</b><br /><span className="sub">録音はこの端末の中だけにあります。{p.at ? `前回は${fmtDate(p.at)}。` : p.recordings ? 'まだ一度も書き出していません。' : ''}{!!away && `ほかのワークスペースの${away}件を含みます。`}</span></span><button className="ib" style={{ margin: '-8px -10px 0 0' }} aria-label="あとで" onClick={later}><X size={19} /></button></div>
    <button className="btn pri" onClick={() => runBackup(t, { audio: true, files: true, voices: true, fresh: true, every: !!away })}><Download size={18} />新しい分をバックアップ{!away && `（${fmtSize(p.size)}）`}</button></section>
}
export function BackupSheet({ t, onClose }: { t: Task; onClose: () => void }) {
  const p = useLiveQuery(() => pending()), total = useLiveQuery(async () => { let audio = 0, files = 0; await db.parts.each((x) => { audio += x.size }); await db.files.each((x) => { files += x.size }); return { audio, files } }), spaces = useSpaces()
  const [all, setAll] = useState(false), [every, setEvery] = useState(false), [o, set] = useState({ audio: true, files: true, voices: true })
  if (!p || !total) return null
  const row = (k: keyof typeof o, label: string, sub: string) => <div className="row" style={{ minHeight: 52, borderBottom: '1px solid var(--line)' }}><span className="grow">{label}<br /><span className="tiny">{sub}</span></span><Switch label={`${label}を含める`} on={o[k]} set={(v) => set({ ...o, [k]: v })} /></div>, size = (n: number) => (every ? '' : `（${fmtSize(n)}）`)
  return <Sheet title="バックアップを書き出す" onClose={onClose}>
    {spaces.length > 1 && <div className="chips"><button className="chip" aria-pressed={!every} onClick={() => setEvery(false)}>このワークスペース</button><button className="chip" aria-pressed={every} onClick={() => setEvery(true)}>すべてのワークスペース</button></div>}
    <div className="chips"><button className="chip" aria-pressed={!all} onClick={() => setAll(false)}>新しい分だけ{size(p.size)}</button><button className="chip" aria-pressed={all} onClick={() => setAll(true)}>すべて{size(total.audio + total.files)}</button></div>
    <p className="sub">{all ? '端末を替えるときや、保存したファイルをなくしたときに選びます。' : '前回から増えた音声とファイルだけを入れます。戻すときは、これまでのバックアップをまとめて選んで読み込みます。'}テーマ、文字起こし、メモ、文献情報は毎回すべて入ります。</p>
    <div>{row('audio', '音声', '録音の音声ファイル')}{row('files', '添付ファイルと写真', 'PDF・Word・板書の写真など')}{row('voices', '参加者の声の特徴', '自分用なら含めます。ほかの人に渡すときは外してください')}</div>
    <button className="btn pri" onClick={() => { onClose(); void runBackup(t, { ...o, fresh: !all, every }) }}><Download size={18} />書き出す</button>
  </Sheet>
}
