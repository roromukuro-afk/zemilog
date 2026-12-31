import { useLiveQuery } from 'dexie-react-hooks'
import { ClipboardPaste, Copy, Share2 } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { handoff, resumeHandoff } from '../ai/chat'
import { pack, saveReply, type PackOptions, type Scope } from '../ai/pack'
import { deliver } from '../lib/files'
import { errText, go, Sheet, Switch } from './kit'

const LONG = 60_000
const count = (n: number) => (n < 10_000 ? `${n.toLocaleString()}字` : `約${(n / 10_000).toFixed(n < 100_000 ? 1 : 0)}万字`)
/** 渡す → 返事を受け取る、の2つのボタン。どちらも iPhone では「押した直後」にしか許されない操作なので、押されてすぐ行う */
function Exchange({ text, name, images = [], action, onReply }: { text: string; name: string; images?: File[]; action: string; onReply: (reply: string) => unknown }) {
  const [sent, setSent] = useState(false), [err, setErr] = useState(''), [typed, setTyped] = useState('')
  const copy = () => { void navigator.clipboard.writeText(text).then(() => { setErr(''); setSent(true) }, () => setErr('コピーできませんでした。「ファイルで渡す」をお使いください。')) }
  const file = () => { void deliver([new File([text], `${name.replace(/[\\/:*?"<>|\n]/g, '_')}.txt`, { type: 'text/plain' }), ...images], '渡すファイルができました', '共有先に Claude を選ぶか、保存してからClaudeに添付してください。').then((ok) => { if (ok) setSent(true) }, (e) => setErr(errText(e))) }
  const take = async (reply: string) => { try { setErr(''); await onReply(reply) } catch (e) { setErr(errText(e)) } }
  const paste = () => { const got = navigator.clipboard?.readText?.() ?? Promise.reject(new Error()); void got.then(take, () => setErr('コピーした内容を読めませんでした。もう一度押して「ペースト」を選ぶか、下の欄に貼り付けてください。')) }
  const big = text.length > LONG, byCopy = !images.length
  return <>
    <p className="tiny num">{count(text.length)}{!!images.length && `と画像${images.length}枚`}{big && byCopy && '。長いので「ファイルで渡す」がおすすめです。'}{text.length > 200_000 && 'Claudeが一度に読める量を超えるかもしれません。'}</p>
    {byCopy && <a className={`btn${sent || big ? '' : ' pri'}`} style={{ textDecoration: 'none', color: sent || big ? 'var(--ink)' : undefined }} href="https://claude.ai/new" target="_blank" rel="noopener noreferrer" onClick={copy}><Copy size={17} />コピーしてClaudeを開く</a>}
    <button className={`btn${!sent && (big || !byCopy) ? ' pri' : ''}`} onClick={file}><Share2 size={17} />ファイルで渡す</button>
    <button className={`btn${sent ? ' pri' : ''}`} onClick={paste}><ClipboardPaste size={17} />{action}</button>
    {sent && !err && <p className="note" role="status">Claudeに送ったら、返事のコードブロックをコピーして、ここに戻って「{action}」を押してください。</p>}
    {err && <p className="note warn" role="alert">{err}</p>}
    <details><summary className="sub">手で貼り付ける・開かないとき</summary><div className="col" style={{ marginTop: 8 }}><p className="tiny">Claudeが開かないときは、アプリを自分で開いて貼り付けてください。</p><textarea className="in" rows={4} aria-label="Claudeの返事" placeholder="Claudeの返事をここに貼り付け" value={typed} onChange={(e) => setTyped(e.target.value)} /><button className="btn sm" disabled={!typed.trim()} onClick={() => void take(typed)}>この内容を使う</button></div></details>
  </>
}
/** 論点整理などの機能が Claude に頼むときに出る画面 */
export function HandoffHost() {
  const h = useSyncExternalStore(handoff.subscribe, handoff.get)
  useEffect(() => { void resumeHandoff().catch((e) => console.warn(e)) }, [])
  return h ? <Sheet key={h.id} title="Claudeに頼む" onClose={h.cancel}><p><b>{h.title}</b></p><p className="sub">依頼文をClaudeに送り、返事をコピーして戻ってきてください。</p><Exchange text={h.text} name={`ゼミログ_${h.title}`} images={h.images} action="コピーした返事を取り込む" onReply={h.done} /></Sheet> : null
}
/** 記録をまるごと渡して、自由に相談する */
export function ClaudeSheet({ scope, name, onClose }: { scope: Scope; name: string; onClose: () => void }) {
  const [o, set] = useState<PackOptions>({ talk: true, nodes: true, refs: true }), text = useLiveQuery(() => pack(scope, o), [o])
  const row = (k: keyof PackOptions, l: string) => <div className="row" style={{ minHeight: 46 }}><span className="grow">{l}</span><Switch label={`${l}を含める`} on={o[k]} set={(v) => set({ ...o, [k]: v })} /></div>
  return <Sheet title="Claudeに渡す" onClose={onClose}><p className="sub">記録を渡して、「論点の抜けは？」「次回の問いを3つ」のように自由に相談できます。参加者の名前と発言もClaudeに送られます。</p>
    <div>{row('talk', '発言の全文')}{row('nodes', '論点と変遷')}{row('refs', '文献の情報とメモ')}</div>
    {text === undefined ? <p className="sub">まとめています</p> : <Exchange text={text} name={`ゼミログ_${name}`} action="コピーした返事を資料にする" onReply={async (r) => { const id = await saveReply(r, scope); onClose(); go(`d/${id}`) }} />}</Sheet>
}
