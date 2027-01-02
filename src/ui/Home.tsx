import { useLiveQuery } from 'dexie-react-hooks'
import { Bookmark, ChevronDown, ChevronRight, FileText, Mic, Plus, Settings as Gear, Share, SquarePlus } from 'lucide-react'
import { useState } from 'react'
import { db, type Page, type Recording } from '../db/schema'
import { addPage, childrenOf, subtree } from '../db/ops'
import { fmtDate, fmtDur } from '../lib/text'
import { isDesk, isIOS, isStandalone, WIDE } from '../lib/device'
import { SpaceButton, useSpaces } from './Spaces'
import { Join } from './Sync'
import { useWide } from './wide'
import { BackupCard } from './Backup'
import { go, mc, promptDlg } from './kit'

export async function createPage(parentId: string | null) {
  const t = await promptDlg(parentId ? '子ページを作る' : 'テーマを作る', parentId ? '題名（例: 先行研究の整理）' : 'テーマ名（例: ナッジと自己決定）', '', '作成')
  if (t) go(`p/${await addPage(parentId, t)}`)
}
const openKey = 'zemilog-closed'
const readClosed = (): string[] => { try { return JSON.parse(localStorage.getItem(openKey) ?? '[]') } catch { return [] } }

export function Tree({ pages, recs, parent, depth = 0, current }: { pages: Page[]; recs: Recording[]; parent: string | null; depth?: number; current?: string }) {
  const [closed, setClosed] = useState(readClosed)
  const kids = childrenOf(pages, parent)
  const toggle = (id: string) => { const n = closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id]; setClosed(n); try { localStorage.setItem(openKey, JSON.stringify(n)) } catch { /* 記憶できなくても表示は続ける */ } }
  return (
    <ul className={depth ? '' : 'tree'}>
      {kids.map((p) => {
        const has = pages.some((x) => x.parentId === p.id), shut = closed.includes(p.id)
        const ids = subtree(pages, p.id), n = recs.filter((r) => r.pageId && ids.includes(r.pageId)).length
        return (
          <li key={p.id}>
            <div className={depth ? '' : 'root'} style={{ paddingLeft: Math.min(depth, 6) * 18 }}>
              {has ? <button className="tg" onClick={() => toggle(p.id)} aria-label={shut ? `${p.title}の子ページを開く` : `${p.title}の子ページを閉じる`} aria-expanded={!shut}>{shut ? <ChevronRight size={18} /> : <ChevronDown size={18} />}</button> : <span className="tg" />}
              <a href={`#/p/${p.id}`} aria-current={current === p.id ? 'page' : undefined}><i className="dot" style={{ background: mc(p.color), opacity: depth ? .45 : 1 }} /><span className="n" style={p.status === 'done' ? { color: 'var(--sub)' } : undefined}>{p.title}</span><span className="c num">{p.status === 'done' ? '完了' : p.status === 'paused' ? '休止' : ''}{n ? ` 録音${n}` : ''}</span></a>
            </div>
            {has && !shut && <Tree pages={pages} recs={recs} parent={p.id} depth={depth + 1} current={current} />}
          </li>
        )
      })}
    </ul>
  )
}
export const RecItem = ({ r, sub }: { r: Recording; sub?: string }) => (
  <a className="item" href={`#/r/${r.id}`}><Mic size={20} color={r.status === 'recording' ? 'var(--rec)' : 'var(--sub)'} />
    <span className="grow"><span className="n">{r.title}</span><br /><span className="tiny num">{fmtDate(r.createdAt)}　{fmtDur(r.duration)}{sub ? `　${sub}` : ''}　{asrLabel(r)}</span></span></a>
)
export const asrLabel = (r: Recording) => r.status === 'recording' ? '録音中' : ({ none: '未文字起こし', queued: '文字起こし待ち', running: `文字起こし中 ${Math.round((r.asrProgress ?? 0) * 100)}%`, done: '', error: '文字起こし失敗' })[r.asr]

export function Home() {
  const wide = useWide(WIDE), spaces = useSpaces(), [joining, setJoining] = useState(false)
  const d = useLiveQuery(async () => {
    const marks = await db.marks.count()
    const [pages, recs, todos] = await Promise.all([db.pages.toArray(), db.recordings.toArray(), db.nodes.where('type').equals('todo').filter((n) => !n.done).toArray()])
    return { pages, recs, todos, marks }
  })
  if (!d) return <div className="app" />
  const recent = [...d.recs].sort((a, b) => b.createdAt - a.createdAt).slice(0, 5)
  const loose = d.recs.filter((r) => !r.pageId).length
  return (
    <div className="app">
      <header className="top"><h1 className="t" style={{ fontSize: 19, padding: 0 }}>{!wide && <SpaceButton compact />}</h1><a className="ib" href="#/settings" aria-label="設定"><Gear size={22} /></a></header>
      <main className="pad col home" style={{ gap: 30 }}>
        {isIOS && !isStandalone && <AddToHome />}
        <BackupCard />
        {isDesk && spaces.length === 1 && !d.pages.length && !d.recs.length && <section className="note col"><b>スマホのデータをこのパソコンで使うには</b><ol className="steps"><li>スマホのゼミログで、設定 &gt; 同期 を開き、使うワークスペースをオンにする</li><li>「別の端末をつなぐ」を押す</li><li>出てきたコードを、ここに入れる</li></ol><button className="btn pri" style={{ justifySelf: 'start' }} onClick={() => setJoining(true)}>コードを入れる</button><span className="tiny">バックアップの zip ファイルがあれば、この画面に落としても読み込めます。</span></section>}{joining && <Join onClose={() => setJoining(false)} />}
        <section className="first">
          <div className="row" style={{ minHeight: 48 }}><h2 className="grow">研究テーマ</h2>{!!d.pages.length && <button className="btn sm" onClick={() => createPage(null)}><Plus size={17} />テーマ</button>}</div>
          {d.pages.length ? <Tree pages={d.pages} recs={d.recs} parent={null} /> : (
            <div className="empty note"><p>研究テーマを作ると、録音・文献・論点・資料をまとめて管理できます。テーマの下には子ページを何段でも作れます。</p><button className="btn pri" onClick={() => createPage(null)}><Plus size={18} />最初のテーマを作る</button></div>
          )}
          {!!loose && !!d.pages.length && <a className="item" href="#/unfiled"><FileText size={20} color="var(--sub)" /><span className="grow n">未分類の録音</span><span className="tiny num">{loose}</span></a>}
        </section>
        {!!d.todos.length && (
          <section><h2>残っている宿題</h2>
            {d.todos.slice(0, 6).map((n) => { const r = d.recs.find((x) => x.id === n.recordingId); return (
              <div className="item" key={n.id}><input type="checkbox" aria-label={`${n.text} を完了にする`} style={{ width: 22, height: 22, accentColor: 'var(--m2)' }} checked={false} onChange={() => db.nodes.update(n.id, { done: true })} /><a className="grow" style={{ color: 'inherit', textDecoration: 'none' }} href={`#/r/${n.recordingId}?tab=nodes`}><span className="n" style={{ fontWeight: 400 }}>{n.text}</span><br /><span className="tiny">{r?.title}</span></a></div>
            ) })}
          </section>
        )}
        {!!d.marks && <a className="item" style={{ marginBottom: -20 }} href="#/marks"><Bookmark size={20} color="var(--sub)" /><span className="grow n">しおり・メモを見返す</span><span className="tiny num">{d.marks}件</span></a>}
        {!!recent.length && <section><h2>最近の録音</h2>{recent.map((r) => <RecItem key={r.id} r={r} sub={d.pages.find((p) => p.id === r.pageId)?.title} />)}</section>}
      </main>
    </div>
  )
}
export function Unfiled() {
  const recs = useLiveQuery(() => db.recordings.filter((r) => !r.pageId).toArray(), [], [])
  return <div className="app"><header className="top"><a className="ib" href="#/" aria-label="戻る"><ChevronRight size={24} style={{ transform: 'scaleX(-1)' }} /></a><h1 className="t">未分類の録音</h1></header><main className="pad">{recs.sort((a, b) => b.createdAt - a.createdAt).map((r) => <RecItem key={r.id} r={r} />)}{!recs.length && <p className="empty">未分類の録音はありません。</p>}</main></div>
}
/** iPhone は Safari とホーム画面のアプリで保存場所が分かれるため、使い始める前に追加してもらう */
function AddToHome() {
  return <section className="note col"><b>先にホーム画面へ追加してください</b>
    <ol className="steps"><li>Safari の<b>共有ボタン</b> <Share size={17} style={{ display: 'inline', verticalAlign: '-3px' }} aria-hidden /> を押す</li><li><b>「ホーム画面に追加」</b> <SquarePlus size={17} style={{ display: 'inline', verticalAlign: '-3px' }} aria-hidden /> を選ぶ</li><li>ホーム画面の「ゼミログ」から開く</li></ol>
    <span className="sub">Safari で録ったデータは、ホーム画面のアプリには引き継がれません。Safari のままだと、7日間使わないとデータが消えることもあります。</span></section>
}
