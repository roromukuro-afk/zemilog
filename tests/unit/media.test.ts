import fs from 'node:fs'
import { expect, it } from 'vitest'
import { encodeForUpload, joinParts, makeSeekable, probeDuration, wavBlob } from '../../src/lib/media'
const read = (n: string) => new Blob([fs.readFileSync(new URL(`../fixtures/${n}`, import.meta.url))], { type: 'audio/mp4' })
it('Safari 形式の録音（断片化した MP4）を、音声を捨てずに詰め直す', async () => {
  const { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } = await import('mediabunny')
  const count = async (b: Blob) => { const i = new Input({ source: new BlobSource(b), formats: ALL_FORMATS }), t: number[] = []; for await (const p of new EncodedPacketSink((await i.getPrimaryAudioTrack())!).packets()) t.push(p.timestamp); return t }
  const src = read('safari-fragmented.mp4'), before = await count(src), out = await makeSeekable(src), after = await count(out.blob)
  expect(before.some((t, i) => i && t < before[i - 1])).toBe(true) // 停止時に時刻が戻る実例
  expect(after).toHaveLength(before.length); expect(after.every((t, i) => !i || t > after[i - 1])).toBe(true)
  expect(Math.abs((await probeDuration(out.blob)) - out.duration)).toBeLessThan(.05)
})
it('つないだ録音は、区間の開始位置を保つ', async () => {
  const p = read('tone.m4a'), d = await probeDuration(p); const j = await joinParts([{ blob: p, offset: 0 }, { blob: p, offset: d + 3 }])
  expect(await probeDuration(j)).toBeCloseTo(d * 2 + 3, 1)
})
it('圧縮できない端末では、録音の AAC をそのまま切り出して送る', async () => {
  const b = await encodeForUpload(new Float32Array(16000 * 5), { blob: read('tone.m4a'), start: 1, end: 3 })
  expect(b.type).toBe('audio/aac'); const u = new Uint8Array(await b.arrayBuffer()); expect([u[0], u[1] & 0xf0]).toEqual([0xff, 0xf0]); expect(await probeDuration(b)).toBeCloseTo(2, 1); expect(b.size).toBeLessThan(wavBlob(new Float32Array(16000 * 2)).size / 2)
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, u)
})
