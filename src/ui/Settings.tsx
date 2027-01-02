import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, ChevronRight, Download, Plus, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { db, uid, type Member, type Rule } from '../db/schema'
import { setSetting, useSettings, type Settings as S } from '../db/settings'
import { listModels } from '../ai/gemini'
import { registerKey } from '../ai/key'
import { llmReady } from '../ai/llm'
import { testSpeech, testText } from '../ai/selftest'
import { applyRulesToAll, kick } from '../ai/transcribe'
import { deleteModels, downloadModels, FULL_SET, modelReady, SPEAKER_SET } from '../engine/models'
import { fmtDate, fmtSize, fmtTime } from '../lib/text'
import { BackupSheet, runImport } from './Backup'
import { isDesk } from '../lib/device'
import { useHearing, usePrecise } from './Bring'
import { useSpaces } from './Spaces'
import { useSyncLabel } from './Sync'
import { Busy, confirmDlg, errText, Field, promptDlg, Sheet, Switch, toast, useDraft, useTask } from './kit'

const Row = ({ label, sub, children }: { label: string; sub?: string; children: React.ReactNode }) => <div className="row" style={{ minHeight: 52, borderBottom: '1px solid var(--line)', padding: '8px 0' }}><span className="grow">{label}{sub && <><br /><span className="tiny">{sub}</span></>}</span>{children}</div>
const Link = ({ href, label, n }: { href: string; label: string; n?: string }) => <a className="item" href={href}><span className="grow">{label}</span><span className="tiny num">{n}</span><ChevronRight size={18} color="var(--sub)" /></a>
const Head = ({ title, to }: { title: string; to: string }) => <header className="top"><a className="ib" href={`#/${to}`} aria-label="戻る"><ChevronLeft size={24} /></a><h1 className="t">{title}</h1></header>
function Text({ k, label, type = 'text', placeholder }: { k: 'geminiKey' | 'claudeKey' | 'geminiModel' | 'geminiAsrModel' | 'claudeModel' | 'modelBase' | 'syncBase'; label: string; type?: string; placeholder?: string }) {
  const s = useSettings(), d = useDraft(s[k], (v) => setSetting(k, v.trim()), 400)
  return <Field label={label}><input className="in" type={type} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={placeholder} value={d.v} onChange={(e) => d.set(e.target.value)} onBlur={d.flush} /></Field>
}

export function Settings() {
  const spaces = useSpaces(), label = useSyncLabel(), s = useSettings(), t = useTask(), file = useRef<HTMLInputElement>(null)
  const [ready, setReady] = useState<{ full: boolean; spk: boolean } | null>(null), [dl, setDl] = useState<number | null>(null), [use, setUse] = useState<StorageEstimate & { persisted?: boolean } | null>(null), [exp, setExp] = useState(false), [models, setModels] = useState<string[]>([]), [said, setSaid] = useState<{ k: string; ok: boolean; text: string } | null>(null)
  const counts = useLiveQuery(async () => ({ rules: await db.rules.count(), terms: await db.terms.count(), members: await db.members.count(), trash: await db.trash.count() }))
  const refresh = () => { void Promise.all([modelReady(FULL_SET), modelReady(SPEAKER_SET)]).then(([full, spk]) => setReady({ full, spk })); void navigator.storage?.estimate?.().then(async (e) => setUse({ ...e, persisted: await navigator.storage.persisted?.() })) }
  useEffect(refresh, [])
  const load = (set: typeof FULL_SET) => t.run('音声モデルをダウンロードしています', async (signal) => { try { setDl(0); await downloadModels(set, s.modelBase, (a, b) => setDl(a / b), signal); toast('ダウンロードしました。オフラインでも使えます'); await db.recordings.where('asr').equals('error').modify({ asr: 'queued' }); void kick() } finally { setDl(null); refresh() } })
  const check = () => t.run('接続を確かめています', async () => { const m = await listModels(s.geminiKey); setModels(m); toast('Gemini に接続できました'); if (!m.includes(s.geminiAsrModel)) toast(`「${s.geminiAsrModel}」が見つかりません。モデル名を確認してください`, undefined, 7000) })
  const attempt = (k: string, label: string, f: (x: AbortSignal) => Promise<string>) => t.run(label, async (signal) => { setSaid(null); try { setSaid({ k, ok: true, text: await f(signal) }) } catch (e) { if (!signal.aborted) setSaid({ k, ok: false, text: errText(e) }) } })
  /** 貼り付け・見分け・確認・切り替え・試運転までを一度に行う。iPhone は押した直後しか貼り付けを読めないので、最初に読む */
  const paste = () => { const got = navigator.clipboard?.readText?.() ?? Promise.reject(new Error()); void t.run('キーを確かめています', async (signal, say) => {
    const text = await got.catch(() => { throw new Error('コピーした内容を読めませんでした。もう一度押して「ペースト」を選ぶか、下の欄に貼り付けてください。') }), name = await registerKey(text)
    toast(`${name} のキーを登録しました`); say('短い会話で試しています'); setSaid(null); try { setSaid({ k: 'text', ok: true, text: await testText(signal) }) } catch (e) { if (!signal.aborted) setSaid({ k: 'text', ok: false, text: `キーは登録しましたが、試運転に失敗しました。${errText(e)}` }) }
  }) }
  const Said = ({ k }: { k: string }) => said?.k === k ? <p className={`note${said.ok ? '' : ' warn'}`} role="status">{said.ok ? '動作しました。' : ''}{said.text}</p> : null
  const set = <K extends keyof S>(k: K, v: S[K]) => { void setSetting(k, v) }
  const size = FULL_SET.reduce((a, m) => a + m.size, 0)
  return (
    <div className="app"><Head title="設定" to="" />
      <main className="pad col" style={{ gap: 34 }}>
        <Busy t={t} />{dl !== null && <div className="bar"><i style={{ width: `${dl * 100}%` }} /></div>}
        <section><h2>同期</h2><Link href="#/settings/sync" label="端末とワークスペースの同期" n={label || '始めていません'} /></section>
        {spaces.length > 1 && <p className="tiny">「文字起こしの方法」「録音後すぐに文字起こし」「どのAIを使うか」「声を覚える」は、ワークスペースごとに変えられます。AIのキーなど、ほかの設定は全体で共通です。</p>}
        <section className="col"><h2>文字起こしの方法</h2>
          <div className="chips"><button className="chip" aria-pressed={s.engine === 'local'} onClick={() => set('engine', 'local')}>端末内で処理</button><button className="chip" aria-pressed={s.engine === 'gemini'} onClick={() => set('engine', 'gemini')}>Gemini を使う</button></div>
          {s.engine === 'local' ? <><p className="sub">無料で、音声は端末の外に出ません。最初に音声モデル（約{Math.round(size / 1048576)}MB）をダウンロードします。専門用語は間違えやすいので、修正の学習と用語集を活用してください。</p>{ready && (ready.full ? <Row label="音声モデル" sub="ダウンロード済み"><button className="btn sm" onClick={async () => { if (await confirmDlg('音声モデルを削除しますか？', '端末内の文字起こしに再び使うには、ダウンロードし直す必要があります。', '削除')) { await deleteModels(); refresh() } }}>削除</button></Row> : <button className="btn pri" disabled={!!t.busy} onClick={() => load(FULL_SET)}><Download size={18} />音声モデルをダウンロード</button>)}</>
            : <><p className="sub">端末内より正確で、長い録音も短時間で終わります。音声は Google に送信されます。</p><p className="note warn">Gemini の無料枠で送った内容は、Google の製品改善に使われることがあります。未発表の研究や個人情報を扱う場合は、有料枠のキーか「端末内で処理」を選んでください。</p><Text k="geminiKey" label="Gemini APIキー" type="password" placeholder="AIza…" /><div className="row wrap"><button className="btn sm" disabled={!s.geminiKey || !!t.busy} onClick={check}>接続を確かめる</button><a className="sub" href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">キーを取得</a></div><Text k="geminiAsrModel" label="文字起こしモデル" /><button className="btn sm" disabled={!s.geminiKey || !!t.busy} onClick={() => attempt('speech', '最新の録音の冒頭で試しています', testSpeech)}>文字起こしを試す</button><Said k="speech" />
              {ready && !ready.spk && <div className="note col"><span>約10分ごとに分けて処理するため、同じ人を録音全体で見分けるには声紋モデル（約30MB）が必要です。</span><button className="btn sm" disabled={!!t.busy} onClick={() => load(SPEAKER_SET)}><Download size={16} />声紋モデルをダウンロード</button></div>}</>}
          {isDesk && <Precise on={s.relisten} set={(v) => set('relisten', v)} />}
          <Row label="録音後すぐに文字起こしする"><Switch label="録音後すぐに文字起こしする" on={s.autoTranscribe} set={(v) => set('autoTranscribe', v)} /></Row>
        </section>
        <section className="col"><h2>論点整理・校正・資料作成のAI</h2>
          {!llmReady(s) && <div className="note col"><b>AIのキーを登録する（任意）</b><span className="sub">1. 開いた画面でログインし、キーを作って「コピー」を押します。</span><a className="btn" style={{ color: 'var(--ink)', textDecoration: 'none' }} href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">キーを作る画面を開く（Gemini）</a><span className="sub">2. ここに戻って押すと、確認と設定まで自動で済みます。</span><button className="btn pri" disabled={!!t.busy} onClick={paste}>コピーしたキーで登録する</button><span className="tiny">Gemini の無料枠で送った内容は、Google の製品改善に使われることがあります。録音の音声は、上で「Gemini を使う」を選ばない限り送りません。Claude のキーもそのまま使えます。</span><button className="btn" onClick={() => set('llm', 'chat')}>キーなしで、Claudeアプリに頼む</button></div>}
          <div className="chips">{([['none', '使わない'], ['chat', 'Claudeアプリ'], ['gemini', 'Gemini'], ['claude', 'Claude（キー）']] as const).map(([k, l]) => <button key={k} className="chip" aria-pressed={s.llm === k} onClick={() => set('llm', k)}>{l}</button>)}</div>
          {s.llm === 'chat' && <p className="sub">キーは不要です。AIを使うボタンを押すと依頼文ができるので、お使いのClaudeアプリに送り、返事をコピーして戻します。APIの料金はかからず、Claudeの利用上限に数えられます。文字起こしや文献の本文がAnthropicに送られます。</p>}
          {s.llm === 'none' && <p className="sub">AIなしでも、手がかり語による論点の下書き、用語の抽出、資料の組み立てが使えます。</p>}
          {s.llm === 'claude' && <><Text k="claudeKey" label="Claude APIキー" type="password" placeholder="sk-ant-…" /><Text k="claudeModel" label="モデル" /><p className="tiny">文字起こしの文章が Anthropic に送信され、30日間保持されます。<a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener noreferrer">キーを取得</a></p></>}
          {s.llm === 'gemini' && <>{s.engine !== 'gemini' && <Text k="geminiKey" label="Gemini APIキー" type="password" placeholder="AIza…" />}<Text k="geminiModel" label="モデル" />{!!models.length && <div className="hs">{models.filter((m) => /^gemini.*(flash|pro)/.test(m) && !/image|tts|live|audio/.test(m)).slice(0, 14).map((m) => <button key={m} className="chip" aria-pressed={s.geminiModel === m} onClick={() => set('geminiModel', m)}>{m}</button>)}</div>}<p className="tiny">文字起こしの文章が Google に送信されます。</p></>}
          {s.llm !== 'none' && <><button className="btn sm" disabled={!!t.busy || !llmReady(s)} onClick={() => attempt('text', '短い会話で試しています', testText)}>AIの動作を試す</button><Said k="text" /></>}
          {(s.llm === 'gemini' || s.llm === 'claude') && <p className="tiny">APIキーはこの端末のブラウザーにだけ保存され、バックアップには含まれません。利用料は各社からキーの持ち主に請求されます。</p>}
        </section>
        <section><h2>学習</h2><Link href="#/settings/rules" label="覚えた修正" n={`${counts?.rules ?? 0}件`} /><Link href="#/settings/terms" label="用語集" n={`${counts?.terms ?? 0}語`} /><Link href="#/settings/members" label="参加者と声" n={`${counts?.members ?? 0}人`} />
          <Row label="名前を付けた話者の声を覚える" sub="声の特徴は、自分の端末どうしでだけ共有します"><Switch label="名前を付けた話者の声を覚える" on={s.learnVoices} set={(v) => set('learnVoices', v)} /></Row></section>
        <section className="col"><h2>録音と表示</h2><div className="f"><span>マイクの使い方</span><div className="chips"><button className="chip" aria-pressed={s.micMode === 'room'} onClick={() => set('micMode', 'room')}>机に置いて全員の声</button><button className="chip" aria-pressed={s.micMode === 'near'} onClick={() => set('micMode', 'near')}>近くの声・騒がしい場所</button></div></div>
          <div className="f"><span>音質</span><div className="chips">{[[32000, '節約'], [48000, '標準'], [96000, '高音質']].map(([b, l]) => <button key={b} className="chip" aria-pressed={s.bitrate === b} onClick={() => set('bitrate', b as number)}>{l}（1時間 約{Math.round(((b as number) / 8) * 3600 / 1e6)}MB）</button>)}</div></div>
          <Row label="「えーと」「あのー」を隠す" sub="元の文字は残ります"><Switch label="えーと、あのーを隠す" on={s.hideFillers} set={(v) => set('hideFillers', v)} /></Row>
          <div className="f"><span>画面の明るさ</span><div className="chips">{([['auto', '端末に合わせる'], ['light', '明るい'], ['dark', '暗い']] as const).map(([k, l]) => <button key={k} className="chip" aria-pressed={s.theme === k} onClick={() => set('theme', k)}>{l}</button>)}</div></div></section>
        <section className="col"><h2>バックアップ</h2><p className="sub">同期していれば、つないだ端末のどれかが残っているかぎり中身は失われません。念のための控えや、同期を使わないときのために、ファイルに書き出せます。読み込むときは、これまでのファイルをまとめて選べます。</p>
          <details><summary className="sub" style={{ minHeight: 40 }}>同期を使わずに、ファイルで受け渡す</summary><ol className="steps" style={{ lineHeight: 1.75 }}><li>片方で「書き出す」を押し、Google ドライブや iCloud Drive など、両方から開ける場所に保存します。ワークスペースを分けている場合は「すべてのワークスペース」を選べます。</li><li>もう片方で「読み込む」を押して、そのファイルを選びます（パソコンなら画面に落とすだけ）。</li><li>直したら、同じことを逆向きに行います。</li></ol><p className="tiny">自動では同期しません。両方で直した場合は、発言やメモの1件ごとに新しいほうが残ります。片方で録音・テーマ・文献を丸ごと消しても、もう片方に残っていれば読み込んだときに戻ります。AIのキーと音声モデルは、端末ごとに設定してください。</p></details>
          {use && <Row label="使用量" sub={use.persisted ? '自動削除から保護されています' : 'ブラウザーが自動で削除する可能性があります'}><span className="num">{fmtSize(use.usage ?? 0)}</span>{!use.persisted && <button className="btn sm" onClick={async () => { const ok = await navigator.storage.persist(); refresh(); toast(ok ? '保護しました' : 'ホーム画面に追加すると保護されます', undefined, 5000) }}>保護する</button>}</Row>}
          <div className="row"><button className="btn grow" disabled={!!t.busy} onClick={() => setExp(true)}><Download size={18} />書き出す</button><button className="btn grow" disabled={!!t.busy} onClick={() => file.current?.click()}><Upload size={18} />読み込む</button></div>
          <input ref={file} hidden type="file" multiple accept=".zip,application/zip" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) void runImport(t, f).then(refresh) }} />
          <Link href="#/settings/trash" label="ごみ箱" n={`${counts?.trash ?? 0}件`} />
          <details><summary className="sub" style={{ minHeight: 40 }}>詳細設定</summary><Text k="modelBase" label="音声モデルの配布元" /><Text k="syncBase" label="同期の保存先" /></details>
          <p className="tiny">端末内の文字起こしには SenseVoiceSmall（FunAudioLLM）、高精度の聞き直しには Haas-ja-v1.5（Third Intelligence、Apache-2.0）、話者分離には pyannote segmentation 3.0 と 3D-Speaker CAM++、文字の読み取りには PP-OCRv5 を使っています。</p></section>
      </main>
      {exp && <BackupSheet t={t} onClose={() => setExp(false)} />}
    </div>
  )
}
/** パソコンで、届いた録音を高精度に聞き直す */
function Precise({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  const x = usePrecise(), now = useHearing()
  return <div className="note col"><b>このパソコンで、より正確に聞き直す</b><span className="sub">録音した端末の文字起こしを、新しい聞き取り（Haas）でもう一度確かめます。会話の音声での比較では、誤りが約3分の1減りました（12.4% → 8.1%）。無料で、音声はこのパソコンの外に出ません。結果は同期で、ほかの端末にも届きます。</span><Busy t={x.t} />{x.p !== null && <div className="bar"><i style={{ width: `${x.p * 100}%` }} /></div>}
    {x.ready === false && <button className="btn" style={{ justifySelf: 'start' }} disabled={!!x.t.busy} onClick={() => { void x.load() }}><Download size={17} />ダウンロード（{fmtSize(x.size)}）</button>}
    {x.ready && <Row label="届いた録音を自動で聞き直す" sub={now ? `聞き直しています ${Math.round(now.p * 100)}%` : 'このパソコンでゼミログを開いているあいだに進めます'}><Switch label="届いた録音を自動で聞き直す" on={on} set={set} /></Row>}</div>
}
export function Rules() {
  const list = useLiveQuery(() => db.rules.toArray(), [], []), pages = useLiveQuery(() => db.pages.toArray(), [], []), [e, setE] = useState<Rule | null>(null)
  return <div className="app"><Head title="覚えた修正" to="settings" /><main className="pad"><button className="btn" onClick={() => setE({ id: '', wrong: '', right: '', pageId: null, hits: 0, enabled: true, createdAt: Date.now() })}><Plus size={18} />修正を加える</button>{!!list.length && <button className="btn" style={{ marginLeft: 8 }} onClick={() => applyRulesToAll().then((n) => toast(n ? `${n}発言を直しました` : '直す箇所はありませんでした'), (x) => toast(errText(x)))}>過去の録音にも反映</button>}
    {list.sort((a, b) => b.createdAt - a.createdAt).map((r) => <button className="item" key={r.id} onClick={() => setE(r)}><span className="grow"><s className="sub">{r.wrong}</s> → <b>{r.right}</b><br /><span className="tiny num">{r.hits ? `${r.hits}回 反映` : '未使用'}{r.pageId ? `　「${pages.find((p) => p.id === r.pageId)?.title ?? ''}」だけ` : ''}{r.enabled ? '' : '　停止中'}</span></span></button>)}{!list.length && <p className="empty">文字起こしを直すと「覚えますか？」と尋ねます。覚えた修正は、次の文字起こしから自動で反映されます。</p>}</main>
    {e && <Sheet title={e.id ? '修正を編集' : '修正を加える'} onClose={() => setE(null)}><Field label="誤って起こされる表記"><input className="in" value={e.wrong} onChange={(x) => setE({ ...e, wrong: x.target.value })} /></Field><Field label="正しい表記"><input className="in" value={e.right} onChange={(x) => setE({ ...e, right: x.target.value })} /></Field><Field label="使う範囲"><select className="in" value={e.pageId ?? ''} onChange={(x) => setE({ ...e, pageId: x.target.value || null })}><option value="">すべてのテーマ</option>{pages.map((p) => <option key={p.id} value={p.id}>{p.title} だけ</option>)}</select></Field><Row label="自動で直す"><Switch label="自動で直す" on={e.enabled} set={(v) => setE({ ...e, enabled: v })} /></Row><div className="row">{e.id && <button className="btn dan" aria-label="削除" onClick={async () => { await db.rules.delete(e.id); setE(null) }}><Trash2 size={18} /></button>}<button className="btn pri grow" disabled={!e.wrong.trim() || !e.right.trim() || e.wrong === e.right} onClick={async () => { await db.rules.put({ ...e, id: e.id || uid(), wrong: e.wrong.trim(), right: e.right.trim() }); setE(null) }}>保存</button></div></Sheet>}</div>
}
export function Terms() {
  const list = useLiveQuery(() => db.terms.orderBy('term').toArray(), [], []), [v, setV] = useState('')
  const add = async () => { const have = new Set(list.map((t) => t.term)), ts = [...new Set(v.split(/[\n,、\t]/).map((x) => x.trim()).filter((x) => x.length >= 2 && !have.has(x)))]; await db.terms.bulkAdd(ts.map((term) => ({ id: uid(), term, note: '', pageId: null, createdAt: Date.now() }))); setV(''); toast(`${ts.length}語を加えました`) }
  return <div className="app"><Head title="用語集" to="settings" /><main className="pad col"><p className="sub">専門用語や人名の正しい表記を登録すると、似た誤りを「不自然な箇所」として示し、AIの校正や文字起こしのヒントにも使います。</p><Field label="用語（改行か「、」で区切って、まとめて登録できます）"><textarea className="in" rows={3} value={v} onChange={(e) => setV(e.target.value)} /></Field><button className="btn pri" disabled={!v.trim()} onClick={() => add().catch((e) => toast(errText(e)))}>加える</button><div className="chips">{list.map((t) => <span className="chip" key={t.id}>{t.term}<button aria-label={`${t.term}を削除`} onClick={() => db.terms.delete(t.id)}>×</button></span>)}</div></main></div>
}
export function Members() {
  const list = useLiveQuery(() => db.members.orderBy('name').toArray(), [], []), [m, setM] = useState<Member | null>(null)
  return <div className="app"><Head title="参加者と声" to="settings" /><main className="pad"><button className="btn" onClick={async () => { const n = await promptDlg('参加者を追加', '名前', '', '追加'); if (n) await db.members.add({ id: uid(), name: n, color: list.length % 8, voiceSec: 0, createdAt: Date.now() }) }}><Plus size={18} />参加者を追加</button>{list.map((x) => <button className="item" key={x.id} onClick={() => setM(x)}><i style={{ width: 6, height: 28, borderRadius: 2, background: `var(--m${x.color % 8})`, transform: 'skewX(-9deg)' }} /><span className="grow"><span className="n">{x.name}</span><br /><span className="tiny num">{x.voice?.length ? `声を${fmtTime(x.voiceSec)}ぶん覚えています` : 'まだ声を覚えていません'}</span></span></button>)}{!list.length && <p className="empty">文字起こしで話者に名前を付けると、声を覚えて次回から自動で名前が付きます。</p>}</main>
    {m && <Sheet title={m.name} onClose={() => setM(null)}><p className="sub">{fmtDate(m.createdAt)} に登録</p><button className="btn" onClick={async () => { const n = await promptDlg('名前を変える', '名前', m.name); if (n) { await db.members.update(m.id, { name: n }); await db.recordings.toCollection().modify((r) => { r.speakers.forEach((s) => { if (s.memberId === m.id) s.name = n }) }); setM(null) } }}>名前を変える</button><button className="btn" disabled={!m.voice?.length} onClick={async () => { await db.members.update(m.id, { voice: undefined, voiceSec: 0 }); setM(null); toast('声の記録を消しました') }}>声の記録を消す</button><button className="btn dan" onClick={async () => { if (await confirmDlg(`${m.name}さんを削除しますか？`, '声の記録も消えます。過去の文字起こしの名前は残ります。', '削除')) { await db.members.delete(m.id); setM(null) } }}>削除</button></Sheet>}</div>
}
