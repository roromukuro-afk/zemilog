import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Copy } from 'lucide-react'
import { useMemo, useState } from 'react'
import { db, type Mark, type Recording } from '../db/schema'
import { speakerName } from '../db/ops'
import { fmtDate, fmtTime } from '../lib/text'
import { player } from '../rec/player'
import { back, go, toast } from './kit'
import { LABELS, MarkRow } from './RecordScreen'

interface Entry { m: Mark; rec: Recording; said: string }
/** しおりの時点で誰が何を話していたかを添えて、録音をまたいで集める */
async function gather(recs: Recording[]): Promise<Entry[]> {
  const by = new Map(recs.map((r) => [r.id, r])), marks = await db.marks.where('recordingId').anyOf([...by.keys()]).toArray()
  return (await Promise.all(marks.map(async (m) => {
    const rec = by.get(m.recordingId)!, u = await db.utterances.where('[recordingId+start]').between([rec.id, 0], [rec.id, m.t + .5], true, true).last()
    return { m, rec, said: u && m.t - u.end < 20 ? `${speakerName(rec, u.spk)}: ${u.text}` : '' }
  }))).sort((a, b) => b.rec.createdAt - a.rec.createdAt || a.m.t - b.m.t)
}
type Kind = '' | 'memo' | 'photo' | 'ref' | (typeof LABELS)[number]
export function MarksList({ recs }: { recs: Recording[] }) {
  const all = useLiveQuery(() => gather(recs), [recs.map((r) => r.id + r.speakers.map((s) => s.name).join()).join()]), [f, setF] = useState<Kind>('')
  const hit = (k: Kind) => (x: Entry) => !k || (k === 'memo' || k === 'photo' || k === 'ref' ? x.m.kind === k : x.m.kind === 'bookmark' && x.m.label === k)
  const list = useMemo(() => (all ?? []).filter(hit(f)), [all, f])
  if (!all) return null
  if (!all.length) return <p className="empty">録音中や再生中に付けたしおり・メモ・写真が、ここに集まります。</p>
  const chips: [Kind, string][] = [...LABELS.map((l): [Kind, string] => [l, l]), ['memo', 'メモ'], ['photo', '写真'], ['ref', '文献']]
  const copy = () => { let last = ''; const out = list.flatMap(({ m, rec, said }) => { const head = rec.id !== last ? [`\n■ ${rec.title}（${fmtDate(rec.createdAt)}）`] : []; last = rec.id; return [...head, `・${fmtTime(m.t)} ${m.kind === 'bookmark' ? `［${m.label}］` : m.kind === 'photo' ? '［写真］' : ''}${m.text}${said ? `\n　　${said}` : ''}`] }); void navigator.clipboard.writeText(out.join('\n').trim()).then(() => toast(`${list.length}件をコピーしました`)) }
  let prev = ''
  return <><div className="hs" style={{ marginBottom: 8 }}>{chips.map(([k, l]) => { const n = all.filter(hit(k)).length; return n ? <button key={k} className="chip" aria-pressed={f === k} onClick={() => setF(f === k ? '' : k)}>{l}<small className="num">{n}</small></button> : null })}</div>
    <div className="row"><span className="tiny grow num">{list.length}件</span><button className="btn sm" onClick={copy}><Copy size={15} />一覧をコピー</button></div>
    {list.map(({ m, rec, said }) => { const head = rec.id !== prev; prev = rec.id; return <div key={m.id}>{head && <h3 style={{ margin: '18px 0 8px' }}>{rec.title} <span className="tiny num" style={{ fontWeight: 400 }}>{fmtDate(rec.createdAt)}</span></h3>}
      <button className="mk" onClick={() => { player.start(rec.id, Math.max(0, m.t - 3)); go(`r/${rec.id}?t=${Math.floor(m.t)}`) }}><ul className="grow"><MarkRow m={m} />{said && <li className="tiny" style={{ paddingLeft: 56, overflowWrap: 'anywhere' }}>{said.length > 110 ? said.slice(0, 110) + '…' : said}</li>}</ul></button></div> })}</>
}
export function AllMarks() {
  const recs = useLiveQuery(() => db.recordings.toArray())
  return <div className="app"><header className="top"><button className="ib" aria-label="戻る" onClick={() => back('')}><ChevronLeft size={24} /></button><h1 className="t">しおり・メモ</h1></header><main className="pad">{recs && <MarksList recs={recs} />}</main></div>
}
