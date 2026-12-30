import { Download } from 'lucide-react'
import { useMemo, useState } from 'react'
import { speakerName } from '../db/ops'
import type { Recording, Utterance } from '../db/schema'
import { useSettings } from '../db/settings'
import { shareOrSave } from '../lib/files'
import { toCues, toSrt, toVtt, type SubOptions } from '../lib/subtitle'
import { fmtTime } from '../lib/text'
import { errText, Sheet, Switch, toast } from './kit'

export function SubtitleSheet({ rec, utts, onClose }: { rec: Recording; utts: Utterance[]; onClose: () => void }) {
  const st = useSettings(), [kind, setKind] = useState<'srt' | 'vtt'>('srt'), [names, setNames] = useState<SubOptions['names']>('change'), [line, setLine] = useState(20), [skip, setSkip] = useState<boolean | null>(null), fillers = skip ?? st.hideFillers
  const cues = useMemo(() => toCues(utts.map((u) => ({ start: u.start, end: u.end, name: speakerName(rec, u.spk), text: u.text })), { line, names, fillers }), [utts, rec, line, names, fillers])
  const save = () => { const body = kind === 'srt' ? toSrt(cues) : toVtt(cues); void shareOrSave(new Blob([body], { type: kind === 'srt' ? 'application/x-subrip' : 'text/vtt' }), `${rec.title}.${kind}`).then((ok) => { if (ok) onClose() }, (e) => toast(errText(e))) }
  const chips = <T extends string | number>(label: string, now: T, set: (v: T) => void, list: readonly (readonly [T, string])[]) => <div className="f"><span>{label}</span><div className="chips">{list.map(([v, l]) => <button key={v} className="chip" aria-pressed={now === v} onClick={() => set(v)}>{l}</button>)}</div></div>
  return <Sheet title="字幕を書き出す" onClose={onClose}>
    {chips('形式', kind, setKind, [['srt', 'SRT（動画編集・YouTube）'], ['vtt', 'VTT（Webページ）']])}
    {chips('話者名', names, setNames, [['change', '変わったとき'], ['all', '毎回'], ['none', '入れない']])}
    {chips('1行の長さ（1枚は2行まで）', line, setLine, [[14, '14字'], [20, '20字'], [28, '28字']])}
    <div className="row" style={{ minHeight: 48 }}><span className="grow">「えーと」「あのー」を除く</span><Switch label="字幕から、えーと、あのーを除く" on={fillers} set={setSkip} /></div>
    <div className="note cues" aria-label="字幕の見本">{cues.slice(0, 4).map((c, i) => <div className="row" style={{ alignItems: 'flex-start' }} key={i}><span className="tiny num" style={{ minWidth: 40 }}>{fmtTime(c.start)}</span><span style={{ whiteSpace: 'pre-line' }}>{c.text}</span></div>)}</div>
    <p className="tiny">「音声を書き出す」で保存した音声や、取り込む前の元の動画と時刻が合います。長い発言を分けたときの切り替わりは、文字数から割り出した目安です。</p>
    <button className="btn pri" disabled={!cues.length} onClick={save}><Download size={18} />{cues.length}枚の字幕を書き出す</button>
  </Sheet>
}
