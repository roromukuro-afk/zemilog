import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowDown, ArrowUp, CornerDownRight, Play, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { db, uid, type DNode, type NodeType, type Recording } from '../db/schema'
import { speakerName } from '../db/ops'
import { NODE_TYPES } from '../ai/analyze'
import { fmtTime } from '../lib/text'
import { player } from '../rec/player'
import { Act, Field, Sheet } from './kit'

export const TYPE_COLOR: Record<NodeType, string> = { issue: 'var(--ink)', claim: 'var(--m0)', evidence: 'var(--m2)', counter: 'var(--m1)', question: 'var(--m3)', answer: 'var(--m5)', decision: 'var(--m2)', open: 'var(--m4)', todo: 'var(--m6)' }
const kidsOf = (nodes: DNode[], id: string | null) => nodes.filter((n) => n.parentId === id).sort((a, b) => a.order - b.order)
export async function addNode(rec: Recording, p: Partial<DNode>) {
  const sib = await db.nodes.where('recordingId').equals(rec.id).filter((n) => n.parentId === (p.parentId ?? null)).toArray()
  const n: DNode = { id: uid(), recordingId: rec.id, pageId: rec.pageId, parentId: null, type: 'issue', text: '', uttIds: [], order: Math.max(0, ...sib.map((s) => s.order)) + 1, origin: 'manual', ...p }
  await db.nodes.add(n)
  return n.id
}
export function NodeTree({ rec, nodes, editable }: { rec: Recording; nodes: DNode[]; editable?: boolean }) {
  const [sel, setSel] = useState<string | null>(null)
  const ids = new Set(nodes.map((n) => n.id))
  const roots = [...kidsOf(nodes, null), ...nodes.filter((n) => n.parentId && !ids.has(n.parentId))]
  const row = (n: DNode, depth: number): React.ReactNode => (
    <li className={`nd${depth ? '' : ' root'}`} key={n.id} style={{ '--c': TYPE_COLOR[n.type] } as React.CSSProperties}>
      <button className="nb" onClick={() => setSel(n.id)}><span className="ty">{NODE_TYPES[n.type]}</span><span className={`tx grow${n.done ? ' done' : ''}`}>{n.text}{n.spk && rec.speakers.find((s) => s.id === n.spk)?.name && <span className="tiny" style={{ fontWeight: 400 }}>　{speakerName(rec, n.spk)}</span>}</span></button>
      {!!kidsOf(nodes, n.id).length && <ul>{kidsOf(nodes, n.id).map((c) => row(c, depth + 1))}</ul>}
    </li>
  )
  const cur = nodes.find((n) => n.id === sel)
  return <><ul>{roots.map((n) => row(n, 0))}</ul>{cur && <NodeSheet key={cur.id} rec={rec} n={cur} nodes={nodes} editable={editable !== false} onClose={() => setSel(null)} open={setSel} />}</>
}
function NodeSheet({ rec, n, nodes, onClose, open }: { rec: Recording; n: DNode; nodes: DNode[]; editable: boolean; onClose: () => void; open: (id: string) => void }) {
  const [text, setText] = useState(n.text)
  const utts = useLiveQuery(async () => (await db.utterances.bulkGet(n.uttIds)).filter((u) => !!u), [n.uttIds.join()], [])
  const save = (p: Partial<DNode>) => db.nodes.update(n.id, { ...p, origin: 'manual' })
  const commit = () => { if (text.trim() && text !== n.text) void save({ text: text.trim() }) }
  const desc = (id: string): string[] => [id, ...nodes.filter((x) => x.parentId === id).flatMap((x) => desc(x.id))]
  const mine = desc(n.id)
  const shift = async (d: -1 | 1) => { const s = kidsOf(nodes, n.parentId), i = s.findIndex((x) => x.id === n.id), j = i + d; if (j < 0 || j >= s.length) return; [s[i], s[j]] = [s[j], s[i]]; await Promise.all(s.map((x, k) => db.nodes.update(x.id, { order: k + 1 }))) }
  const remove = async () => { await db.nodes.where('parentId').equals(n.id).modify({ parentId: n.parentId }); await db.nodes.delete(n.id); onClose() }
  return (
    <Sheet title="論点の項目" onClose={() => { commit(); onClose() }}>
      <div className="chips">{(Object.keys(NODE_TYPES) as NodeType[]).map((t) => <button key={t} className="chip" aria-pressed={n.type === t} onClick={() => save({ type: t })}>{NODE_TYPES[t]}</button>)}</div>
      <textarea className="in" aria-label="内容" rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} />
      {n.type === 'todo' && <label className="row"><input type="checkbox" checked={!!n.done} onChange={(e) => save({ done: e.target.checked })} style={{ width: 22, height: 22 }} />完了した</label>}
      <Field label="どの項目の下に置くか"><select className="in" value={n.parentId ?? ''} onChange={(e) => save({ parentId: e.target.value || null })}><option value="">いちばん上</option>{nodes.filter((x) => !mine.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{NODE_TYPES[x.type]}: {x.text.slice(0, 40)}</option>)}</select></Field>
      {!!utts.length && <div><h3>もとの発言</h3>{utts.map((u) => <button key={u.id} className="act" onClick={async () => { await player.load(rec.id); void player.play(u.start); location.hash = `/r/${rec.id}?u=${u.id}`; onClose() }}><Play size={18} /><span className="grow sub"><b className="num">{fmtTime(u.start)}</b> {speakerName(rec, u.spk)}: {u.text}</span></button>)}</div>}
      <div>
        <Act icon={<Plus size={20} />} onClick={async () => { commit(); open(await addNode(rec, { parentId: n.id, type: n.type === 'issue' ? 'claim' : 'evidence', text: '新しい項目' })) }}>この下に項目を足す</Act>
        <Act icon={<ArrowUp size={20} />} onClick={() => shift(-1)}>上へ</Act><Act icon={<ArrowDown size={20} />} onClick={() => shift(1)}>下へ</Act>
        <Act icon={<Trash2 size={20} />} danger onClick={remove}>削除（下の項目は残す）</Act>
      </div>
    </Sheet>
  )
}
/** 発言から論点を作るときに、種類と親を選ばせる */
export function AddNodeSheet({ rec, text, uttId, spk, onClose }: { rec: Recording; text: string; uttId?: string; spk?: string; onClose: () => void }) {
  const nodes = useLiveQuery(() => db.nodes.where('recordingId').equals(rec.id).toArray(), [rec.id], [])
  const [type, setType] = useState<NodeType>('issue'), [t, setT] = useState(text), [parent, setParent] = useState('')
  return <Sheet title="論点に加える" onClose={onClose}>
    <div className="chips">{(Object.keys(NODE_TYPES) as NodeType[]).map((k) => <button key={k} className="chip" aria-pressed={type === k} onClick={() => setType(k)}>{NODE_TYPES[k]}</button>)}</div>
    <textarea className="in" aria-label="内容" rows={3} value={t} onChange={(e) => setT(e.target.value)} />
    <Field label="どの項目の下に置くか"><select className="in" value={parent} onChange={(e) => setParent(e.target.value)}><option value="">いちばん上</option>{nodes.map((x) => <option key={x.id} value={x.id}>{NODE_TYPES[x.type]}: {x.text.slice(0, 40)}</option>)}</select></Field>
    <button className="btn pri" disabled={!t.trim()} onClick={async () => { await addNode(rec, { type, text: t.trim(), parentId: parent || null, uttIds: uttId ? [uttId] : [], spk }); onClose() }}><CornerDownRight size={18} />加える</button>
  </Sheet>
}
