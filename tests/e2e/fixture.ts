import 'fake-indexeddb/auto'
import fs from 'node:fs'
import path from 'node:path'
import { db } from '../../src/db/schema'
import { quietly } from '../../src/db/stamp'
import { addPage, emptyRef, newRecording } from '../../src/db/ops'
import { assemble } from '../../src/ai/transcribe'
import { exportBackup } from '../../src/db/backup'
import { putBin } from '../../src/db/bin'
import { wavBlob } from '../../src/lib/media'
import { seedFlow } from '../fixtures/flow-data'
/** 実際のエンジン出力から、画面テスト用のデータ一式（バックアップzip）を作る */
export default async function make() {
  const dir = path.resolve('test-results'); fs.mkdirSync(dir, { recursive: true })
  await quietly(() => Promise.all(db.tables.map((t) => t.clear())))
  const a = await addPage(null, 'ナッジと自己決定'), b = await addPage(a, '先行研究'), c = await addPage(a, '質問紙調査'); await addPage(b, '透明性ナッジの実験'); await addPage(null, '統計勉強会')
  await db.pages.update(a, { body: '## 問い\n\nナッジは本人の**自己決定**を損なうか。\n\n- デフォルト設定の効果\n- 透明性の確保' })
  const r = newRecording({ id: 'rec1', title: '第3回 ナッジと自己決定', pageId: a, duration: 117, createdAt: Date.UTC(2026, 11, 20, 5, 0) })
  await db.recordings.add(r)
  await db.segments.add({ id: 's0', recordingId: r.id, partId: 'p1', start: 0, end: 117, result: JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/engine-output.json'), 'utf8')) })
  await assemble(r.id); await db.recordings.update(r.id, { asr: 'done' })
  const tone = Float32Array.from({ length: 16000 * 117 }, (_, i) => Math.sin(i * .05) * .05), blob = wavBlob(tone)
  await db.parts.add({ id: 'p1', recordingId: r.id, idx: 0, offset: 0, duration: 117, mime: 'audio/wav', size: blob.size, state: 'closed', blob })
  await db.marks.bulkAdd([{ id: 'm1', recordingId: r.id, t: 12, kind: 'memo', label: '', text: '年金の加入率の出典を確認', createdAt: 1 }, { id: 'm2', recordingId: r.id, t: 40, kind: 'bookmark', label: '重要', text: '', createdAt: 1 }])
  await db.refs.add(emptyRef({ id: 'ref1', title: 'Warning: You are about to be nudged', authors: ['Loewenstein, George', 'Bryce, Cindy'], year: '2015', container: 'Behavioral Science & Policy', doi: '10.1353/bsp.2015.0000', pageIds: [b], status: 'reading', tags: ['透明性'] }))
  void c
  fs.writeFileSync(path.join(dir, 'fixture.zip'), Buffer.from(await (await exportBackup({ audio: true, files: true, voices: true })).blobs[0].arrayBuffer()))
  // 議論の変遷と文献レビュー用
  await quietly(() => Promise.all(db.tables.map((t) => t.clear()))); await seedFlow(); await putBin('pA-f', new Blob([fs.readFileSync(path.resolve('tests/fixtures/paper.pdf'))]))
  await db.files.where('id').equals('pA-f').modify((f) => { f.text = f.text.replaceAll('\f', '') }) // 以前の版で取り込んだPDF（ページの区切りがない）
  for (const i of [1, 2, 3]) { const t = wavBlob(Float32Array.from({ length: 16000 * 60 }, (_, k) => Math.sin(k * .05) * .05)); await db.parts.add({ id: `fp${i}`, recordingId: `f${i}`, idx: 0, offset: 0, duration: 60, mime: 'audio/wav', size: t.size, state: 'closed', blob: t }) }
  fs.writeFileSync(path.join(dir, 'flow.zip'), Buffer.from(await (await exportBackup({ audio: true, files: true, voices: true })).blobs[0].arrayBuffer()))
}
