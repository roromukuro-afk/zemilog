import { Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { db } from '../db/schema'
import { linkRef } from '../ai/analyze'
import { kick } from '../ai/transcribe'
import { storeFile } from '../lib/files'
import { importAudio } from '../rec/recorder'
import { runImport } from './Backup'
import { Busy, confirmDlg, go, toast, useTask } from './kit'
import { dropTalk } from './Bring'
import { addFiles } from './Library'

const AUDIO = /\.(m4a|mp3|wav|ogg|oga|opus|webm|aac|flac|mp4|mov|m4v)$/i, DOCS = /\.(pdf|docx?|txt|md|bib|png|jpe?g|webp|heic|gif)$/i
/** 画面のどこにファイルを落としても、種類と今いる場所に合わせて取り込む */
export function DropHost({ at, id }: { at: string; id: string }) {
  const [over, setOver] = useState(false), depth = useRef(0), t = useTask(), place = useRef({ at, id })
  place.current = { at, id }
  useEffect(() => {
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => { if (has(e)) { e.preventDefault(); depth.current++; setOver(true) } }, leave = (e: DragEvent) => { if (has(e) && --depth.current <= 0) { depth.current = 0; setOver(false) } }, move = (e: DragEvent) => { if (has(e)) e.preventDefault() }
    const drop = (e: DragEvent) => { if (!has(e)) return; e.preventDefault(); depth.current = 0; setOver(false); void take([...(e.dataTransfer?.files ?? [])]) }
    const take = async (fs: File[]) => {
      const { at, id } = place.current, zip = fs.filter((f) => /\.zip$/i.test(f.name)), audio = fs.filter((f) => AUDIO.test(f.name) || /^(audio|video)\//.test(f.type)), talk = fs.filter((f) => /\.(vtt|srt)$/i.test(f.name)), docs = fs.filter((f) => !audio.includes(f) && !talk.includes(f) && (DOCS.test(f.name) || /^(image|text)\//.test(f.type) || f.type === 'application/pdf')), skip = fs.length - zip.length - audio.length - docs.length - talk.length
      const rec = at === 'r' ? await db.recordings.get(id) : undefined, pageId = at === 'p' ? id : rec?.pageId ?? undefined
      if (skip) toast(`${skip}件は取り込めない種類のファイルです`)
      if (zip.length && (await confirmDlg('バックアップを読み込みますか？', '今のデータに重ねます。同じものは、新しく直したほうが残ります。', '読み込む', false))) await runImport(t, zip)
      if (talk.length) await t.run('文字起こしを読み込んでいます', async () => { for (const f of talk) await dropTalk(f, pageId ?? null, rec) })
      if (audio.length) await t.run('音声を読み込んでいます', async () => { let last = ''; for (const f of audio) last = await importAudio(f, { pageId: pageId ?? null }); void kick(); if (audio.length === 1) go(`r/${last}`); else toast(`${audio.length}件の音声を取り込みました`) })
      if (docs.length && at === 'ref') await t.run('ファイルを添付しています', async () => { const ids: string[] = []; for (const f of docs) { const x = await storeFile(f); if (x.warning) toast(x.warning, undefined, 6000); ids.push(x.id) } await db.refs.where('id').equals(id).modify((r) => { r.fileIds.push(...ids); r.updatedAt = Date.now() }); void linkRef(id); toast(`${ids.length}件を添付しました`) })
      else if (docs.length) await t.run('文献に登録しています', async (_s, say) => { const last = await addFiles(docs, pageId, (n) => say(`文献に登録しています（${n}/${docs.length}件 済み）`)); if (docs.length === 1) go(`ref/${last}`); else toast(`${docs.length}件を文献に登録しました`, { label: '開く', run: () => go(pageId ? `p/${pageId}?tab=refs` : 'refs') }) })
    }
    addEventListener('dragenter', enter); addEventListener('dragleave', leave); addEventListener('dragover', move); addEventListener('drop', drop)
    return () => { removeEventListener('dragenter', enter); removeEventListener('dragleave', leave); removeEventListener('dragover', move); removeEventListener('drop', drop) }
  }, [])
  return <>{over && <div className="drop"><div><Upload size={34} /><b>{at === 'ref' ? 'この文献に添付' : 'ここに落として取り込む'}</b><span>{at === 'ref' ? 'PDF・Word・画像' : '音声・動画は録音に、PDF・Word・画像は文献に入ります'}</span></div></div>}{t.busy && <div className="dropbusy"><Busy t={t} /></div>}</>
}
