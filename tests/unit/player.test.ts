import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import { db } from '../../src/db/schema'
import { newRecording } from '../../src/db/ops'
import { putBin } from '../../src/db/bin'
class A { src = ''; preload = ''; currentTime = 0; ended = false; seeking = false; playbackRate = 1; onplay?: () => void; onpause?: () => void; ontimeupdate?: () => void; onloadedmetadata?: () => void
  constructor() { setInterval(() => { if (this.src) this.onloadedmetadata?.() }, 1) } async play() { this.onplay?.() } pause() { this.onpause?.() } }
it('再生の開始と画面の表示が同時に読み込んでも、頼んだ場面から再生が続く', async () => {
  vi.stubGlobal('Audio', A); const { player } = await import('../../src/rec/player')
  for (const id of ['a', 'b']) { await db.recordings.add(newRecording({ id, title: id, pageId: null, duration: 60 })); await db.parts.add({ id: `p${id}`, recordingId: id, idx: 0, offset: 0, duration: 60, mime: 'audio/wav', size: 1, state: 'closed' }); await putBin(`p${id}`, new Blob(['x'])) }
  const wait = () => new Promise((r) => setTimeout(r, 60))
  for (const gap of [0, 1, 2, 4]) { player.stop(); player.start('a', 40); if (gap) await new Promise((r) => setTimeout(r, gap)); void player.load('a'); await wait(); expect(player.getSnapshot(), `${gap}ms`).toMatchObject({ id: 'a', t: 40, playing: true }) }
  player.start('a', 10); player.start('b', 20); await wait(); expect(player.getSnapshot()).toMatchObject({ id: 'b', t: 20, playing: true }) // 続けて押したら、後のほうだけ
  player.stop(); vi.unstubAllGlobals()
})
