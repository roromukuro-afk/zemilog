import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Trash2 } from 'lucide-react'
import { db } from '../db/schema'
import { KEEP_DAYS, purge, restore } from '../db/trash'
import { fmtDate } from '../lib/text'
import { confirmDlg, errText, toast } from './kit'

export function Trash() {
  const list = useLiveQuery(async () => (await db.trash.orderBy('at').reverse().toArray()).map(({ rows, links: _l, ...t }) => ({ ...t, n: rows.pages ? rows.pages.length - 1 : 0 })), [])
  if (!list) return <div className="app" />
  const back = (id: string, title: string) => restore(id).then(() => toast(`「${title}」を元に戻しました`), (e) => toast(errText(e)))
  const kill = async (ids: string[], what: string) => { if (await confirmDlg(`${what}を完全に消しますか？`, 'この操作は取り消せません。', '完全に消す')) await purge(ids) }
  return <div className="app"><header className="top"><a className="ib" href="#/settings" aria-label="戻る"><ChevronLeft size={24} /></a><h1 className="t">ごみ箱</h1>{!!list.length && <button className="btn sm" onClick={() => kill(list.map((t) => t.id), 'ごみ箱の中身すべて')}>空にする</button>}</header>
    <main className="pad"><p className="sub">消したものは{KEEP_DAYS}日間ここに残り、元に戻せます。音声やファイルの容量は、完全に消すまで空きません。</p>
      {list.map((t) => <div className="item" key={t.id}><span className="grow"><span className="n">{t.title.slice(0, 60)}</span><br /><span className="tiny num">{t.kind}{t.n ? `（子ページ${t.n}件）` : ''}　{fmtDate(t.at)}に削除　あと{Math.max(0, KEEP_DAYS - Math.floor((Date.now() - t.at) / 86400_000))}日</span></span><button className="btn sm" onClick={() => back(t.id, t.title)}>元に戻す</button><button className="ib" aria-label={`${t.title}を完全に消す`} onClick={() => kill([t.id], `「${t.title.slice(0, 20)}」`)}><Trash2 size={19} /></button></div>)}
      {!list.length && <p className="empty">ごみ箱は空です。</p>}</main></div>
}
