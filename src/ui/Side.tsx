import { useLiveQuery } from 'dexie-react-hooks'
import { BookOpen, FolderTree, Keyboard, Mic, Plus, Search as SearchI, Settings as Gear, Waypoints, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { db, uid } from '../db/schema'
import { isMac } from '../lib/device'
import { fmtTime } from '../lib/text'
import { player } from '../rec/player'
import { createPage, Tree } from './Home'
import { go, Sheet, toast } from './kit'
import { openBring } from './Bring'
import { SpaceButton } from './Spaces'

const LINKS = [['', 'テーマ', FolderTree, ['', 'p', 'r', 'd', 'unfiled', 'marks']], ['refs', '文献', BookOpen, ['refs', 'ref', 'file', 'review']], ['graph', 'つながり', Waypoints, ['graph']], ['search', '検索', SearchI, ['search']], ['settings', '設定', Gear, ['settings']]] as const
/** 広い画面で左に出し続けるメニュー。どの画面からでもテーマへ移れる */
export function Side({ at, id, live }: { at: string; id: string; live: boolean }) {
  const d = useLiveQuery(async () => ({ pages: await db.pages.toArray(), recs: await db.recordings.toArray() })), [help, setHelp] = useState(false)
  useEffect(() => { const h = () => setHelp(true); addEventListener('zemi-help', h); return () => removeEventListener('zemi-help', h) }, [])
  return <aside className="side"><SpaceButton />
    <a className="btn red" href={at === 'p' && !live ? `#/rec?page=${id}` : '#/rec'}><Mic size={19} />{live ? '録音画面へ' : '録音する'}</a>
    <button className="btn" onClick={() => openBring(at === 'p' ? id : null)}><Upload size={18} />取り込む</button>
    <nav aria-label="メニュー">{LINKS.map(([to, l, I, on]) => <a key={to} href={`#/${to}`} aria-current={(on as readonly string[]).includes(at) ? 'page' : undefined}><I size={20} />{l}</a>)}</nav>
    <div className="row stitle"><span className="grow">テーマ</span><button className="ib" aria-label="テーマを作る" onClick={() => createPage(null)}><Plus size={18} /></button></div>
    <div className="stree">{d && <Tree pages={d.pages} recs={d.recs} parent={null} current={at === 'p' ? id : at === 'r' ? d.recs.find((r) => r.id === id)?.pageId ?? undefined : undefined} />}</div>
    <button className="keys" onClick={() => setHelp(true)}><Keyboard size={18} />キーボード操作</button>
    {help && createPortal(<KeyHelp onClose={() => setHelp(false)} />, document.body)}</aside>
}
const ALT = isMac ? 'option' : 'Alt', CMD = isMac ? '⌘' : 'Ctrl'
export const KEYS: [string, [string, string][]][] = [
  ['どの画面でも', [['/', '検索する'], ['W', 'ワークスペースを切り替える'], ['?', 'この一覧を開く'], ['Esc', '開いている画面を閉じる']]],
  ['録音を開いているとき', [['Space', '再生・一時停止'], ['← →', '5秒戻す・進める'], ['Shift + ← →', '前・次の発言へ'], ['< >', '再生を遅く・速く'], ['B', '今の位置にしおり']]],
  ['発言を直しているとき', [[`${ALT} + K`, '再生・一時停止'], [`${ALT} + J / L`, '3秒戻す・進める'], [`${CMD} + Enter`, '保存する'], ['Esc', '直さずにやめる']]],
  ['録音中', [['B', '「重要」のしおり'], ['M', 'メモを書く'], ['P', '一時停止・再開']]],
]
function KeyHelp({ onClose }: { onClose: () => void }) {
  return <Sheet title="キーボード操作" onClose={onClose}>{KEYS.map(([h, l]) => <section key={h}><h3>{h}</h3><dl className="kbd">{l.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl></section>)}<p className="tiny">音声・動画・PDF・Word・画像・バックアップは、画面のどこにでもドラッグして取り込めます。</p></Sheet>
}

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !(t instanceof HTMLInputElement && /^(checkbox|radio|button|range)$/.test(t.type)))
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
/** 画面全体で使うキー。文字を打っている間は、Alt（option）と組み合わせたものだけが効く */
export function useKeys(at: string, id: string) {
  useEffect(() => {
    const key = async (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      const s = player.getSnapshot(), rec = at === 'r' && s.id === id, seek = (d: number) => { e.preventDefault(); void player.seek(s.t + d) }
      // option を押すと別の文字になるので、文字ではなくキーの位置で見る
      if (e.altKey && !e.ctrlKey && !e.metaKey && rec) { if (e.code === 'KeyK') { e.preventDefault(); return player.toggle() } if (e.code === 'KeyJ') return seek(-3); if (e.code === 'KeyL') return seek(3) }
      if (e.altKey || e.ctrlKey || e.metaKey || typing(e.target) || document.querySelector('.ov')) return
      if (e.key === '/') { e.preventDefault(); go('search'); return void setTimeout(() => document.querySelector<HTMLInputElement>('main input[type=search]')?.focus(), 60) }
      if (e.key === '?') { e.preventDefault(); return void dispatchEvent(new Event('zemi-help')) }
      const button = e.target instanceof HTMLElement && !!e.target.closest('button,a,summary,[role=button],[role=slider],[role=tab]')
      if (at === 'r' && !rec && e.key === ' ' && !button) { e.preventDefault(); return player.start(id, 0) } // 開いた直後で、音声の準備が終わっていないとき
      if (e.key.toLowerCase() === 'w') return void dispatchEvent(new Event('zemi-spaces'))
      if (!rec) return
      if (e.key === ' ' && !button) { e.preventDefault(); return player.toggle() }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !(e.target instanceof HTMLElement && e.target.closest('[role=slider],[role=tablist],.wide'))) {
        const d = e.key === 'ArrowLeft' ? -1 : 1
        if (!e.shiftKey) return seek(5 * d)
        e.preventDefault(); const us = await db.utterances.where('recordingId').equals(id).sortBy('start'), i = us.findLastIndex((u) => u.start <= s.t + .05), to = us[d < 0 && i >= 0 && s.t - us[i].start > 1.5 ? i : Math.max(0, i + d)]
        return to && void player.seek(to.start)
      }
      if (e.key === '<' || e.key === '>') { const r = RATES[Math.max(0, Math.min(RATES.length - 1, RATES.indexOf(s.rate) + (e.key === '>' ? 1 : -1)))] ?? 1; player.rate(r); return toast(`再生速度 ${r}倍`, undefined, 1200) }
      if (e.key.toLowerCase() === 'b') { await db.marks.add({ id: uid(), recordingId: id, t: s.t, kind: 'bookmark', label: '重要', text: '', createdAt: Date.now() }); toast(`${fmtTime(s.t)} にしおりを付けました`) }
    }
    addEventListener('keydown', key); return () => removeEventListener('keydown', key)
  }, [at, id])
}
