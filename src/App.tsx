import { BookOpen, FolderTree, Mic, Search as SearchI, Waypoints } from 'lucide-react'
import { Component, lazy, Suspense, useEffect, type ReactNode } from 'react'
import { useSettings } from './db/settings'
import { AskHost, Toasts, useRoute } from './ui/kit'
import { Home, Unfiled } from './ui/Home'
import { PageView } from './ui/PageView'
import { Clock, RecordScreen, useRec } from './ui/RecordScreen'
import { RecordingView } from './ui/RecordingView'
import { isDesk, WIDE } from './lib/device'
import { HandoffHost } from './ui/Claude'
import { DropHost } from './ui/Drop'
import { Side, useKeys } from './ui/Side'
import { useWide } from './ui/wide'
import { FileView } from './ui/Files'
import { Library, RefView } from './ui/Library'
import { ReviewView } from './ui/Review'
import { DocView } from './ui/DocView'
import { Search } from './ui/Search'
import { Members, Rules, Settings, Terms } from './ui/Settings'
import { AllMarks } from './ui/Marks'
import { Trash } from './ui/Trash'
import { BringHost } from './ui/Bring'
import { useLeave } from './ui/Spaces'
import { SyncView } from './ui/Sync'
const Graph = lazy(() => import('./ui/Graph').then((m) => ({ default: m.Graph })))

class Guard extends Component<{ children: ReactNode; at: string }, { err: Error | null }> {
  state = { err: null as Error | null }
  static getDerivedStateFromError(err: Error) { return { err } }
  componentDidUpdate(p: { at: string }) { if (p.at !== this.props.at && this.state.err) this.setState({ err: null }) }
  render() { return this.state.err ? <div className="app"><div className="empty"><p>この画面を表示できませんでした。録音やデータは残っています。</p><p className="tiny">{this.state.err.message}</p><button className="btn" onClick={() => location.reload()}>読み込み直す</button></div></div> : this.props.children }
}
export function App() {
  const { parts: [a = '', b = '', c], query } = useRoute(), rec = useRec(), st = useSettings(), wide = useWide(WIDE)
  useKeys(a, b); useLeave(rec.state === 'idle')
  useEffect(() => { if (st.theme === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = st.theme }, [st.theme])
  useEffect(() => { if (!query.has('u')) scrollTo(0, 0) }, [a, b, c])
  const screen = a === 'p' ? <PageView key={b} id={b} query={query} /> : a === 'r' ? <RecordingView key={b} id={b} query={query} /> : a === 'rec' ? <RecordScreen query={query} /> : a === 'refs' ? <Library /> : a === 'ref' ? <RefView key={b} id={b} /> : a === 'file' ? <FileView key={b} id={b} query={query} /> : a === 'review' ? <ReviewView key={b} id={b} /> : a === 'd' ? <DocView key={b} id={b} /> : a === 'graph' ? <Graph key={query.get('c') ?? ''} query={query} /> : a === 'search' ? <Search /> : a === 'settings' ? (b === 'rules' ? <Rules /> : b === 'terms' ? <Terms /> : b === 'members' ? <Members /> : b === 'trash' ? <Trash /> : b === 'sync' ? <SyncView /> : <Settings />) : a === 'unfiled' ? <Unfiled /> : a === 'marks' ? <AllMarks /> : <Home />
  const live = rec.state !== 'idle', cur = (x: string[]) => (x.includes(a) ? ('page' as const) : undefined)
  return <>
    <Guard at={location.hash}><Suspense fallback={<div className="app" />}>{screen}</Suspense></Guard>
    {live && a !== 'rec' && <div className="recbar" style={a === 'r' && b !== rec.id ? { bottom: 'calc(var(--tab) + var(--safe-b) + 108px)' } : undefined}><a href="#/rec"><Mic size={18} /><Clock /><span>{rec.interrupted ? 'マイク停止中' : rec.state === 'paused' ? '一時停止中' : '録音中'}</span></a></div>}
    <BringHost />{wide && <Side at={a} id={b} live={live} />}
    {!wide && !(a === 'rec' && live) && <nav className="tabs" aria-label="メニュー"><div>
      <a href="#/" aria-current={cur(['', 'p', 'r', 'd', 'unfiled', 'marks'])}><FolderTree size={22} />テーマ</a><a href="#/refs" aria-current={cur(['refs', 'ref', 'file', 'review'])}><BookOpen size={22} />文献</a><a className="mic" href={a === 'p' && !live ? `#/rec?page=${b}` : '#/rec'} aria-label={live ? '録音画面へ' : '録音する'}><i><Mic size={25} /></i>録音</a><a href="#/graph" aria-current={cur(['graph'])}><Waypoints size={22} />つながり</a><a href="#/search" aria-current={cur(['search'])}><SearchI size={22} />検索</a>
    </div></nav>}
    {isDesk && <DropHost at={a} id={b} />}<HandoffHost /><AskHost /><Toasts />
  </>
}
