import { useLiveQuery } from 'dexie-react-hooks'
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation } from 'd3-force'
import { Filter, GitMerge, Link2, Minus, Pencil, Play, Plus, Scan, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { db, type Concept, type ConceptKind } from '../db/schema'
import { subtree } from '../db/ops'
import { trashConcept } from '../db/trash'
import { linkConcepts, mergeConcepts, relinkConcept, upsertConcept } from '../ai/analyze'
import { shortCite } from '../lib/bib'
import { fmtDate, fmtTime } from '../lib/text'
import { Act, confirmDlg, Field, promptDlg, Sheet, toast, undoToast } from './kit'
import { PagePicker } from './PageView'

const KIND: Record<ConceptKind, string> = { concept: '概念', method: '手法', person: '人物', work: '文献・作品', data: 'データ' }
const KCOL: Record<ConceptKind, string> = { concept: 'var(--m0)', method: 'var(--m2)', person: 'var(--m6)', work: 'var(--m4)', data: 'var(--m5)' }
interface N { id: string; kind: 'concept' | 'ref' | 'recording'; label: string; r: number; color: string; href?: string; x?: number; y?: number; vx?: number; vy?: number; fx?: number | null; fy?: number | null }
interface L { source: N; target: N; label: string; w: number; dash: boolean }

export function Graph({ query }: { query: URLSearchParams }) {
  const [theme, setTheme] = useState<string | null>(query.get('page')), [layers, setLayers] = useState({ ref: true, recording: false }), [limit, setLimit] = useState(40)
  const pin = query.get('c'), [sel, setSel] = useState<string | null>(pin), [filter, setFilter] = useState(false), [pick, setPick] = useState(false)
  const d = useLiveQuery(async () => { const [concepts, edges, mentions, recs, refs, pages] = await Promise.all([db.concepts.toArray(), db.edges.toArray(), db.mentions.toArray(), db.recordings.toArray(), db.refs.toArray(), db.pages.toArray()]); return { concepts, edges, mentions, recs, refs, pages } })
  const g = useMemo(() => {
    if (!d) return null
    const ids = theme ? new Set(subtree(d.pages, theme)) : null
    const recOk = new Set(d.recs.filter((r) => !ids || (r.pageId && ids.has(r.pageId))).map((r) => r.id)), refOk = new Set(d.refs.filter((r) => !ids || r.pageIds.some((p) => ids.has(p))).map((r) => r.id))
    const ms = d.mentions.filter((m) => (m.kind === 'recording' ? recOk : refOk).has(m.targetId))
    const cnt = new Map<string, number>(), deg = new Map<string, number>()
    ms.forEach((m) => cnt.set(m.conceptId, (cnt.get(m.conceptId) ?? 0) + Math.min(6, m.count) + 1))
    const pool = d.concepts.filter((c) => cnt.has(c.id) || (!ids && c.origin === 'manual'))
    const inPool = new Set(pool.map((c) => c.id))
    d.edges.forEach((e) => { if (inPool.has(e.from) && inPool.has(e.to)) for (const k of [e.from, e.to]) deg.set(k, (deg.get(k) ?? 0) + 1) })
    const score = (c: Concept) => (cnt.get(c.id) ?? 0) + (deg.get(c.id) ?? 0) * 1.5 + (c.origin === 'manual' ? 8 : c.origin === 'ai' ? 3 : 0) + (c.id === pin ? 1e6 : 0)
    const top = [...pool].sort((a, b) => score(b) - score(a)).slice(0, limit)
    const nodes: N[] = top.map((c) => ({ id: c.id, kind: 'concept', label: c.label, r: 7 + Math.min(15, Math.sqrt(score(c) > 1e5 ? cnt.get(c.id) ?? 1 : score(c)) * 2.2), color: KCOL[c.kind] }))
    const by = new Map(nodes.map((n) => [n.id, n])), links: L[] = []
    for (const e of d.edges) { const a = by.get(e.from), b = by.get(e.to); if (a && b) links.push({ source: a, target: b, label: e.label, w: e.weight, dash: false }) }
    for (const m of ms) {
      if (!layers[m.kind as 'ref' | 'recording'] || !by.has(m.conceptId)) continue
      if (!by.has(m.targetId)) { const r = m.kind === 'ref' ? d.refs.find((x) => x.id === m.targetId) : d.recs.find((x) => x.id === m.targetId); if (!r) continue; const n: N = { id: r.id, kind: m.kind as 'ref' | 'recording', label: m.kind === 'ref' ? shortCite(r as (typeof d.refs)[0]) : r.title, r: 8, color: m.kind === 'ref' ? 'var(--m4)' : 'var(--sub)', href: `#/${m.kind === 'ref' ? 'ref' : 'r'}/${r.id}` }; nodes.push(n); by.set(n.id, n) }
      links.push({ source: by.get(m.conceptId)!, target: by.get(m.targetId)!, label: '', w: .6, dash: true })
    }
    return { nodes, links, total: pool.length }
  }, [d, theme, layers, limit, pin])
  const add = async () => { const t = await promptDlg('用語を加える', '用語・概念・人名など', '', '加える'); if (t) { const c = await upsertConcept(t, { origin: 'manual' }); await db.concepts.update(c.id, { origin: 'manual' }); await relinkConcept(c.id); setSel(c.id) } }
  const node = g?.nodes.find((n) => n.id === sel), concept = d?.concepts.find((c) => c.id === sel)
  return (
    <div className="app wide">
      <header className="top"><h1 className="t" style={{ fontSize: 22 }}>つながり</h1><button className="ib" aria-label="表示の設定" onClick={() => setFilter(true)}><Filter size={21} /></button><button className="ib" aria-label="用語を加える" onClick={add}><Plus size={24} /></button></header>
      {g && (g.nodes.length ? <Canvas nodes={g.nodes} links={g.links} sel={sel} onPick={(n) => { if (n?.href) location.hash = n.href.slice(1); else setSel(n?.id ?? null) }} head={<div className="ghud"><span className="tiny">{theme ? d!.pages.find((p) => p.id === theme)?.title : 'すべてのテーマ'}　{g.total > limit ? `${g.total}語のうち主な${limit}語` : `${g.total}語`}</span></div>} />
        : <div className="empty"><p>録音の画面で「用語のつながり」を押すと、議論に出た用語とその関係がここに集まります。回やテーマをまたいで同じ用語は1つにまとまります。</p><button className="btn" onClick={add}><Plus size={18} />用語を手で加える</button></div>)}
      {filter && <Sheet title="表示の設定" onClose={() => setFilter(false)}>
        <Field label="テーマ"><button type="button" className="in" style={{ textAlign: 'left' }} onClick={() => setPick(true)}>{theme ? d!.pages.find((p) => p.id === theme)?.title : 'すべてのテーマ'}</button></Field>
        <div className="f"><span>いっしょに表示</span><div className="chips"><button className="chip" aria-pressed={layers.ref} onClick={() => setLayers({ ...layers, ref: !layers.ref })}>文献</button><button className="chip" aria-pressed={layers.recording} onClick={() => setLayers({ ...layers, recording: !layers.recording })}>録音</button></div></div>
        <div className="f"><span>用語の数</span><div className="chips">{[20, 40, 80, 160].map((n) => <button key={n} className="chip" aria-pressed={limit === n} onClick={() => setLimit(n)}>{n}</button>)}</div></div>
        <div className="f"><span>色</span><div className="row wrap" style={{ gap: 14 }}>{(Object.keys(KIND) as ConceptKind[]).map((k) => <span key={k} className="row" style={{ gap: 5 }}><i style={{ width: 12, height: 12, borderRadius: 6, background: KCOL[k] }} />{KIND[k]}</span>)}</div></div>
      </Sheet>}
      {pick && d && <PagePicker title="テーマで絞り込む" pages={d.pages} none="すべてのテーマ" onClose={() => setPick(false)} onPick={(p) => { setTheme(p); setPick(false) }} />}
      {concept && <ConceptSheet key={concept.id} c={concept} near={node ? g!.links.flatMap((l) => (l.source === node && l.target.kind === 'concept' ? [{ n: l.target, label: l.label }] : l.target === node && l.source.kind === 'concept' ? [{ n: l.source, label: l.label }] : [])) : []} all={d!.concepts} open={setSel} onClose={() => setSel(null)} />}
    </div>
  )
}
const memory = new Map<string, { x: number; y: number }>()
function Canvas({ nodes, links, sel, onPick, head }: { nodes: N[]; links: L[]; sel: string | null; onPick: (n: N | null) => void; head: React.ReactNode }) {
  const ref = useRef<HTMLCanvasElement>(null), view = useRef({ x: 0, y: 0, k: 1, auto: true }), sim = useRef<Simulation<N, undefined> | null>(null), draw = useRef(() => {}), cur = useRef({ sel, onPick })
  cur.current = { sel, onPick }
  const fit = () => {
    const c = ref.current
    if (!c || !nodes.length) return
    const xs = nodes.map((n) => n.x ?? 0), ys = nodes.map((n) => n.y ?? 0), w = c.clientWidth, h = c.clientHeight
    const x0 = Math.min(...xs) - 50, x1 = Math.max(...xs) + 50, y0 = Math.min(...ys) - 34, y1 = Math.max(...ys) + 44
    const k = Math.max(.25, Math.min(1.5, Math.min(w / (x1 - x0), (h - 34) / (y1 - y0))))
    Object.assign(view.current, { k, x: w / 2 - ((x0 + x1) / 2) * k, y: (h + 24) / 2 - ((y0 + y1) / 2) * k })
  }
  useEffect(() => {
    const c = ref.current!, ctx = c.getContext('2d')!
    nodes.forEach((n, i) => { const m = memory.get(n.id); if (m) Object.assign(n, m); else { const a = i * 2.4, r = 16 * Math.sqrt(i + 1); n.x = Math.cos(a) * r; n.y = Math.sin(a) * r } })
    const probe = document.createElement('i'); probe.style.display = 'none'; c.parentElement!.append(probe)
    const cache = new Map<string, string>()
    const col = (v: string) => { if (!cache.has(v)) { probe.style.color = v; cache.set(v, getComputedStyle(probe).color) } return cache.get(v)! }
    const paint = () => {
      const w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1, v = view.current, s = cur.current.sel
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h); ctx.translate(v.x, v.y); ctx.scale(v.k, v.k)
      const near = new Set<string>(s ? [s] : [])
      if (s) links.forEach((l) => { if (l.source.id === s) near.add(l.target.id); if (l.target.id === s) near.add(l.source.id) })
      const dim = (on: boolean) => { ctx.globalAlpha = !s || on ? 1 : .18 }
      for (const l of links) { const on = !!s && (l.source.id === s || l.target.id === s); dim(on); ctx.strokeStyle = col(on ? 'var(--ink)' : 'var(--line)'); ctx.lineWidth = Math.min(4, 1 + l.w * .6); ctx.setLineDash(l.dash ? [3, 4] : []); ctx.beginPath(); ctx.moveTo(l.source.x!, l.source.y!); ctx.lineTo(l.target.x!, l.target.y!); ctx.stroke() }
      ctx.setLineDash([])
      const fs = Math.max(12, 12.5 / v.k)
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'
      for (const l of links) if (l.label && (s ? l.source.id === s || l.target.id === s : v.k > 1.15)) { ctx.globalAlpha = 1; ctx.font = `${fs * .92}px sans-serif`; const x = (l.source.x! + l.target.x!) / 2, y = (l.source.y! + l.target.y!) / 2; ctx.strokeStyle = col('var(--bg)'); ctx.lineWidth = 4 / v.k; ctx.strokeText(l.label, x, y); ctx.fillStyle = col('var(--sub)'); ctx.fillText(l.label, x, y) }
      const boxes: [number, number, number, number][] = []
      for (const n of nodes) {
        dim(near.has(n.id)); ctx.fillStyle = col(n.color)
        ctx.beginPath()
        if (n.kind === 'concept') ctx.arc(n.x!, n.y!, n.r, 0, 7)
        else if (n.kind === 'ref') ctx.rect(n.x! - 6, n.y! - 8, 12, 16)
        else ctx.roundRect(n.x! - 9, n.y! - 6, 18, 12, 4)
        ctx.fill()
        if (n.id === s) { ctx.strokeStyle = col('var(--ink)'); ctx.lineWidth = 3; ctx.stroke() }
      }
      // 大きい用語から名前を書き、重なるものは省く
      ctx.textBaseline = 'top'
      for (const n of [...nodes].sort((a, b) => Number(near.has(b.id)) - Number(near.has(a.id)) || b.r - a.r)) {
        const text = n.label.length > 14 ? n.label.slice(0, 13) + '…' : n.label
        ctx.font = `${n.kind === 'concept' && n.r > 13 ? '700 ' : ''}${fs}px "Hiragino Sans","Noto Sans JP",sans-serif`
        const tw = ctx.measureText(text).width / 2, y = n.y! + n.r + 3, b: [number, number, number, number] = [n.x! - tw, y, n.x! + tw, y + fs * 1.15]
        if (!near.has(n.id) && boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue
        boxes.push(b); dim(near.has(n.id)); ctx.strokeStyle = col('var(--bg)'); ctx.lineWidth = 4 / v.k; ctx.strokeText(text, n.x!, y); ctx.fillStyle = col(n.kind === 'concept' ? 'var(--ink)' : 'var(--sub)'); ctx.fillText(text, n.x!, y)
      }
      ctx.globalAlpha = 1
    }
    let raf = 0
    draw.current = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(paint) }
    const s = (sim.current = forceSimulation<N>(nodes)
      .force('link', forceLink<N, L>(links).distance((l) => 66 + l.source.r + l.target.r).strength((l) => Math.min(.5, .12 + l.w * .08)))
      .force('charge', forceManyBody<N>().strength(-210).distanceMax(420)).force('x', forceX<N>().strength(.055)).force('y', forceY<N>().strength(.045))
      .force('hit', forceCollide<N>((n) => n.r + Math.min(34, n.label.length * 4.2)).strength(.7)).stop())
    const fresh = nodes.some((n) => !memory.has(n.id))
    // 最初の配置は計算し終えてから見せる
    s.alpha(fresh ? 1 : .1); for (let i = 0; i < (fresh ? 220 : 20); i++) s.tick()
    if (view.current.auto) fit()
    s.on('tick', () => draw.current()); draw.current()
    const ro = new ResizeObserver(() => { if (view.current.auto) fit(); draw.current() }); ro.observe(c)
    const mo = new MutationObserver(() => { cache.clear(); draw.current() }); mo.observe(document.documentElement, { attributes: true })
    return () => { s.stop(); ro.disconnect(); mo.disconnect(); cancelAnimationFrame(raf); probe.remove(); nodes.forEach((n) => memory.set(n.id, { x: n.x!, y: n.y! })) }
  }, [nodes, links])
  useEffect(() => draw.current(), [sel])
  useEffect(() => {
    const c = ref.current!, ps = new Map<number, { x: number; y: number }>()
    let drag: N | null = null, moved = 0, dist = 0
    const pos = (e: PointerEvent | WheelEvent) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
    const hit = (p: { x: number; y: number }) => { const v = view.current, x = (p.x - v.x) / v.k, y = (p.y - v.y) / v.k; let best: N | null = null, bd = Infinity; for (const n of nodes) { const d = Math.hypot(n.x! - x, n.y! - y) - n.r; const lab = Math.abs(n.x! - x) < n.label.length * 6 && y > n.y! && y < n.y! + n.r + 20 / v.k; if ((d < 14 / v.k || lab) && d < bd) { bd = d; best = n } } return best }
    const zoom = (p: { x: number; y: number }, f: number) => { const v = view.current, k = Math.max(.2, Math.min(4, v.k * f)); v.x = p.x - ((p.x - v.x) * k) / v.k; v.y = p.y - ((p.y - v.y) * k) / v.k; v.k = k; v.auto = false; draw.current() }
    const down = (e: PointerEvent) => { c.setPointerCapture(e.pointerId); ps.set(e.pointerId, pos(e)); if (ps.size === 1) { moved = 0; drag = hit(pos(e)) } else { drag = null; moved = 99; const [a, b] = [...ps.values()]; dist = Math.hypot(a.x - b.x, a.y - b.y) } }
    const move = (e: PointerEvent) => {
      const o = ps.get(e.pointerId); if (!o) return
      const p = pos(e); ps.set(e.pointerId, p)
      if (ps.size === 2) { const [a, b] = [...ps.values()], n = Math.hypot(a.x - b.x, a.y - b.y); view.current.x += (p.x - o.x) / 2; view.current.y += (p.y - o.y) / 2; zoom({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, n / (dist || n)); dist = n; return }
      moved += Math.hypot(p.x - o.x, p.y - o.y); if (moved < 6) return
      const v = view.current; v.auto = false
      if (drag) { drag.fx = (p.x - v.x) / v.k; drag.fy = (p.y - v.y) / v.k; if (sim.current!.alpha() < .15) sim.current!.alpha(.3).restart() } else { v.x += p.x - o.x; v.y += p.y - o.y; draw.current() }
    }
    const up = (e: PointerEvent) => { if (!ps.delete(e.pointerId)) return; if (moved < 6 && e.type === 'pointerup') cur.current.onPick(hit(pos(e))); if (drag) { drag.fx = drag.fy = null; drag = null } }
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoom(pos(e), Math.exp(-e.deltaY * .0016)) }
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up); c.addEventListener('wheel', wheel, { passive: false })
    return () => { c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up); c.removeEventListener('wheel', wheel) }
  }, [nodes])
  const zoomBtn = (f: number) => { const c = ref.current!, v = view.current, x = c.clientWidth / 2, y = c.clientHeight / 2; v.x = x - (x - v.x) * f; v.y = y - (y - v.y) * f; v.k *= f; v.auto = false; draw.current() }
  return <div className="graph"><canvas ref={ref} role="img" aria-label={`用語のつながり: ${nodes.filter((n) => n.kind === 'concept').map((n) => n.label).join('、')}`} />{head}<div className="gzoom"><button className="ib" aria-label="拡大" onClick={() => zoomBtn(1.3)}><Plus size={20} /></button><button className="ib" aria-label="縮小" onClick={() => zoomBtn(1 / 1.3)}><Minus size={20} /></button><button className="ib" aria-label="全体を表示" onClick={() => { view.current.auto = true; fit(); draw.current() }}><Scan size={19} /></button></div></div>
}
function ConceptSheet({ c, near, all, open, onClose }: { c: Concept; near: { n: N; label: string }[]; all: Concept[]; open: (id: string) => void; onClose: () => void }) {
  const [note, setNote] = useState(c.note), [mode, setMode] = useState<'' | 'link' | 'merge'>(''), [q, setQ] = useState('')
  const d = useLiveQuery(async () => { const ms = await db.mentions.where('conceptId').equals(c.id).toArray(); const rm = ms.filter((m) => m.kind === 'recording'); const recs = await db.recordings.bulkGet(rm.map((m) => m.targetId)); const refs = (await db.refs.bulkGet(ms.filter((m) => m.kind === 'ref').map((m) => m.targetId))).filter((x) => !!x); return { refs, recs: await Promise.all(rm.map(async (m, i) => ({ rec: recs[i], n: m.uttIds.length, utts: (await db.utterances.bulkGet(m.uttIds.slice(0, 4))).filter((u) => !!u) }))) } }, [c.id])
  const saveNote = () => { if (note !== c.note) void db.concepts.update(c.id, { note, origin: 'manual' }) }
  const target = async (o: Concept) => { if (mode === 'link') { const l = await promptDlg(`「${c.label}」と「${o.label}」の関係`, '関係（例: 前提とする、批判する）', '', '結ぶ'); if (l !== null) await linkConcepts(c.id, o.id, l, 'manual', 3); setMode('') } else if (await confirmDlg(`「${c.label}」を「${o.label}」にまとめますか？`, 'つながりと出てきた場面を引き継ぎ、今の名前は別名として残します。', 'まとめる', false)) { await mergeConcepts(c.id, o.id); toast('まとめました'); open(o.id) } }
  if (mode) return <Sheet title={mode === 'link' ? `「${c.label}」と結ぶ用語` : `「${c.label}」をまとめる先`} onClose={() => setMode('')}><input className="in" type="search" aria-label="用語を探す" placeholder="用語を探す" value={q} onChange={(e) => setQ(e.target.value)} /><div>{all.filter((o) => o.id !== c.id && o.label.toLowerCase().includes(q.toLowerCase())).slice(0, 60).map((o) => <button className="act" key={o.id} onClick={() => target(o)}>{o.label}</button>)}</div></Sheet>
  return <Sheet title={c.label} onClose={() => { saveNote(); onClose() }}>
    <div className="chips">{(Object.keys(KIND) as ConceptKind[]).map((k) => <button key={k} className="chip" aria-pressed={c.kind === k} onClick={() => db.concepts.update(c.id, { kind: k, origin: 'manual' })}>{KIND[k]}</button>)}</div>
    {!!c.aliases.length && <p className="sub">別名: {c.aliases.join('、')}</p>}
    <textarea className="in" rows={3} aria-label="この用語のメモ" placeholder="定義や自分の理解" value={note} onChange={(e) => setNote(e.target.value)} onBlur={saveNote} />
    {!!near.length && <div className="f"><span>つながる用語</span><div className="chips">{near.map(({ n, label }) => <button key={n.id} className="chip" onClick={() => open(n.id)}>{label && <span className="tiny">{label}</span>}{n.label}</button>)}</div></div>}
    {!!d?.recs.length && <div><h3>出てきた場面</h3>{d.recs.map(({ rec, utts, n }) => rec && <div key={rec.id} style={{ paddingTop: 8 }}><p className="tiny num">{fmtDate(rec.createdAt)}　{rec.title}（{n}回）</p>{utts.map((u) => <a className="act" style={{ color: 'inherit', textDecoration: 'none', fontSize: 15 }} key={u.id} href={`#/r/${rec.id}?u=${u.id}&q=${encodeURIComponent(c.label)}`}><Play size={16} /><span className="grow"><b className="num">{fmtTime(u.start)}</b>　{u.text.length > 90 ? u.text.slice(0, 90) + '…' : u.text}</span></a>)}</div>)}</div>}
    {!!d?.refs.length && <div><h3>関わる文献</h3>{d.refs.map((r) => <a className="act" style={{ color: 'inherit', textDecoration: 'none' }} key={r.id} href={`#/ref/${r.id}`}>{r.title}</a>)}</div>}
    <div><Act icon={<Link2 size={20} />} onClick={() => setMode('link')}>ほかの用語と結ぶ</Act><Act icon={<GitMerge size={20} />} onClick={() => setMode('merge')}>同じ意味の用語にまとめる</Act><Act icon={<Pencil size={20} />} onClick={async () => { const t = await promptDlg('名前を変える', '用語', c.label); if (t) { await db.concepts.update(c.id, { label: t, aliases: [...new Set([...c.aliases, c.label])], origin: 'manual' }); await relinkConcept(c.id) } }}>名前を変える</Act><Act icon={<Trash2 size={20} />} danger onClick={async () => { onClose(); undoToast('用語', await trashConcept(c.id)) }}>削除</Act></div>
  </Sheet>
}
