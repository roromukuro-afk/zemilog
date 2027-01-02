import { useLiveQuery } from 'dexie-react-hooks'
import { Check, ChevronsUpDown, Pencil, Plus, RefreshCw, Trash2, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { db } from '../db/schema'
import { firstSpace, listSpaces, MAIN, remember, shared, SPACE_DAYS, spaceId, type Space } from '../db/spaces'
import { createSpace, droppedSpaces, moveTheme, statsOf } from '../db/workspace'
import { bringBack, eraseNow, removeSpace, renameSpace } from '../sync/account'
import { fmtDate } from '../lib/text'
import { recorder } from '../rec/recorder'
import { useActive, useSyncLabel } from './Sync'
import { Busy, chooseDlg, confirmDlg, errText, Field, mc, settle, Sheet, Switch, toast, useTask } from './kit'

export const useSpaces = () => useLiveQuery(listSpaces, [], [firstSpace()])
export const useSpace = () => { const l = useSpaces(); return l.find((s) => s.id === spaceId) ?? firstSpace() }
export const Avatar = ({ s, size = 30 }: { s: Pick<Space, 'name' | 'color'>; size?: number }) => <span className="avatar" aria-hidden style={{ width: size, height: size, fontSize: size * .52, background: mc(s.color) }}>{[...s.name.trim()][0] ?? '？'}</span>

/** 切り替えると画面を開き直す。録音中は、録っているものを見失わないよう切り替えない */
export async function switchSpace(id: string, to = '') {
  if (id === spaceId && !to) return
  if (recorder.getSnapshot().state !== 'idle') { toast('録音中は切り替えられません。別のタブで開くことはできます', undefined, 5000); return }
  const busy = await db.recordings.where('asr').anyOf('running', 'queued').count()
  if (id !== spaceId && busy && !(await confirmDlg('文字起こしの途中です', '切り替えるといったん止まり、このワークスペースに戻ったときに続きから再開します。', '切り替える', false))) return
  await settle() // 書きかけの説明やメモを失わない
  remember(id); location.hash = `#/${to}`; location.reload()
}
/** 開いているワークスペースが（この端末か別の端末で）削除されたら、ほかのものを開き直す */
export function useLeave(idle: boolean) {
  const s = useLiveQuery(() => shared.spaces.get(spaceId)), gone = !!s?.deletedAt
  useEffect(() => {
    if (!gone || !idle) return
    void (async () => { const to = (await listSpaces())[0]; if (!to) return; await settle(); try { sessionStorage.setItem('zemi-say', `「${s!.name}」は削除されました。${SPACE_DAYS}日間は、ワークスペースの一覧から元に戻せます`) } catch { /* 知らせは出せなくてもよい */ } remember(to.id); location.hash = '#/'; location.reload() })()
  }, [gone, idle])
}
export function SpaceButton({ compact }: { compact?: boolean }) {
  const s = useSpace(), label = useSyncLabel(), [open, setOpen] = useState(false)
  useEffect(() => { document.title = s.id === MAIN && s.name === firstSpace().name ? 'ゼミログ' : `${s.name} - ゼミログ` }, [s.id, s.name])
  useEffect(() => { const h = () => setOpen(true); addEventListener('zemi-spaces', h); return () => removeEventListener('zemi-spaces', h) }, [])
  return <><button className={`spacebtn${compact ? ' compact' : ''}`} aria-label={`ワークスペース: ${s.name}。切り替える`} onClick={() => setOpen(true)}><Avatar s={s} size={compact ? 32 : 34} /><span className="grow"><b>{s.name}</b>{!compact && <small>{label || 'ゼミログ'}</small>}</span><ChevronsUpDown size={17} color="var(--sub)" /></button>{open && createPortal(<SpaceSheet onClose={() => setOpen(false)} />, document.body)}</>
}
function SpaceSheet({ onClose }: { onClose: () => void }) {
  const on = useActive(), list = useSpaces(), gone = useLiveQuery(droppedSpaces, [], []), [stat, setStat] = useState<Awaited<ReturnType<typeof statsOf>>>({}), [edit, setEdit] = useState<Space | 'new' | null>(null), key = list.map((s) => s.id).join()
  useEffect(() => { let on = true; void statsOf().then((x) => { if (on) setStat(x) }); return () => { on = false } }, [key])
  if (edit) return <EditSpace s={edit === 'new' ? null : edit} n={list.length} onClose={() => setEdit(null)} done={onClose} />
  return <Sheet title="ワークスペース" onClose={onClose}>
    <div>{list.map((s) => <div className="row spacerow" key={s.id}><button className="act grow" aria-current={s.id === spaceId ? 'true' : undefined} onClick={() => (s.id === spaceId ? onClose() : switchSpace(s.id))}><Avatar s={s} size={36} /><span className="grow"><b>{s.name}</b><br /><span className="tiny num">{stat[s.id] ? `テーマ・ページ${stat[s.id].pages}　録音${stat[s.id].recordings}${on && s.off ? '　この端末だけ' : ''}${stat[s.id].waiting ? `　未バックアップ${stat[s.id].waiting}` : ''}` : '　'}</span></span>{s.id === spaceId && <Check size={20} />}</button><button className="ib" aria-label={`${s.name}の名前と色を変える`} onClick={() => setEdit(s)}><Pencil size={17} /></button></div>)}</div>
    <button className="btn" onClick={() => setEdit('new')}><Plus size={18} />ワークスペースを作る</button>
    <a className="btn" style={{ color: 'var(--ink)', textDecoration: 'none' }} href="#/settings/sync" onClick={onClose}><RefreshCw size={17} />{on ? '同期の設定' : '同期を始める'}</a>
    <p className="tiny">中身は完全に分かれます。検索や用語のつながり、参加者、学習した修正も混ざりません。AIのキー、画面の明るさ、マイクと音質は全体で共通です。</p>
    {!!gone.length && <details><summary className="sub" style={{ minHeight: 36 }}>削除したワークスペース（{gone.length}）</summary>{gone.map((s) => <div className="row" key={s.id} style={{ minHeight: 48 }}><Avatar s={s} size={28} /><span className="grow">{s.name}<br /><span className="tiny num">{fmtDate(s.deletedAt! + SPACE_DAYS * 86400_000)}に完全に消えます</span></span><button className="btn sm" onClick={() => bringBack(s.id)}>元に戻す</button><button className="ib" aria-label={`${s.name}を完全に消す`} onClick={async () => { if (await confirmDlg(`「${s.name}」を完全に消しますか？`, `録音も文献もすべて消え、元に戻せません。${s.cloud && !s.only ? 'ほかの端末からも消えます。' : ''}`, '完全に消す')) await eraseNow(s.id).catch((e) => toast(errText(e))) }}><Trash2 size={17} /></button></div>)}</details>}
  </Sheet>
}
function EditSpace({ s, n, onClose, done }: { s: Space | null; n: number; onClose: () => void; done: () => void }) {
  const [name, setName] = useState(s?.name ?? ''), [color, setColor] = useState(s?.color ?? n % 8), [people, setPeople] = useState(false), t = useTask(), on = useActive(), [sync, setSync] = useState(true)
  const save = () => t.run('保存しています', async () => { if (s) { await renameSpace(s.id, { name: name.trim(), color }); onClose() } else { const x = await createSpace({ name, color, people }); if (on && !sync) await shared.spaces.update(x.id, { off: true }); await switchSpace(x.id) } })
  const remove = async () => {
    const what = `${SPACE_DAYS}日間は元に戻せます。その後、録音も文献もすべて消えます。`
    const pick = on && s!.cloud && !s!.off ? await chooseDlg(`「${s!.name}」を削除しますか？`, what, [{ id: 'all', label: 'すべての端末から削除' }, { id: 'here', label: 'この端末からだけ外す', sub: 'ほかの端末では、そのまま使えます' }]) : (await confirmDlg(`「${s!.name}」を削除しますか？`, what, '削除')) ? 'here' : null
    if (!pick) return
    await removeSpace(s!.id, pick === 'all'); if (s!.id === spaceId) return // 開いていたものなら、画面が自動で切り替わる
    toast('削除しました', { label: '元に戻す', run: () => { void bringBack(s!.id) } }, 9000); done()
  }
  return <Sheet title={s ? 'ワークスペースの設定' : 'ワークスペースを作る'} onClose={onClose}><Busy t={t} />
    <form className="col" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save() }}><div className="row"><Avatar s={{ name: name || '？', color }} size={46} /><div className="grow"><Field label="名前"><input className="in" autoFocus placeholder="社会学ゼミ、個人研究など" value={name} onChange={(e) => setName(e.target.value)} /></Field></div></div>
      <div className="f"><span>色</span><div className="chips">{Array.from({ length: 8 }, (_, i) => <button type="button" key={i} aria-label={`色${i + 1}`} aria-pressed={color === i} onClick={() => setColor(i)} style={{ width: 38, height: 38, borderRadius: 10, background: mc(i), outline: color === i ? '3px solid var(--ink)' : 'none', outlineOffset: 2 }} />)}</div></div>
      {!s && <label className="row" style={{ minHeight: 46 }}><span className="grow">参加者・用語集・覚えた修正を引き継ぐ<br /><span className="tiny">今のワークスペースから写します</span></span><Switch label="参加者・用語集・覚えた修正を引き継ぐ" on={people} set={setPeople} /></label>}
      {!s && on && <label className="row" style={{ minHeight: 46 }}><span className="grow">同期する<br /><span className="tiny">オフにすると、この端末だけに保存します</span></span><Switch label="同期する" on={sync} set={setSync} /></label>}
      <button className="btn pri" disabled={!name.trim() || !!t.busy}>{s ? '保存' : '作って開く'}</button></form>
    {s && n > 1 && <button className="btn sm dan" style={{ justifySelf: 'start' }} onClick={() => { void remove().catch((e) => toast(errText(e))) }}><Trash2 size={16} />このワークスペースを削除</button>}
  </Sheet>
}
/** テーマを別のワークスペースへ移す（または写す） */
export function MoveTheme({ pageId, title, onClose }: { pageId: string; title: string; onClose: () => void }) {
  const list = useSpaces().filter((s) => s.id !== spaceId), t = useTask(), [keep, setKeep] = useState(false)
  const run = async (s: Space) => { if (!(await confirmDlg(`「${s.name}」へ${keep ? '写し' : '移し'}ますか？`, `「${title}」と子ページを、録音・文献・論点・資料ごと${keep ? '写します。' : '移します。このワークスペースからはなくなります。'}`, keep ? '写す' : '移す', false))) return; await t.run('移しています', async (_s, say) => { const r = await moveTheme(pageId, s.id, { keep, say }); onClose(); if (!keep) location.hash = '#/'; toast(`録音${r.recordings}件、文献${r.refs}件と一緒に${keep ? '写しました' : '移しました'}`, { label: '開く', run: () => { void switchSpace(s.id, `p/${pageId}`) } }, 9000) }) }
  return <Sheet title="別のワークスペースへ" onClose={() => { if (!t.busy) onClose() }}><Busy t={t} />{!t.busy && <>{list.length ? <div>{list.map((s) => <button className="act" key={s.id} onClick={() => run(s)}><Avatar s={s} size={32} /><span className="grow">{s.name}</span><Upload size={17} style={{ transform: 'rotate(90deg)' }} /></button>)}</div> : <p className="sub">ほかのワークスペースがまだありません。</p>}<label className="row" style={{ minHeight: 46 }}><span className="grow">ここにも残す（複製する）</span><Switch label="ここにも残す" on={keep} set={setKeep} /></label></>}</Sheet>
}
