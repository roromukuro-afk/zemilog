import { expect, it } from 'vitest'
import { judge } from '../../src/rec/bgtest'
const SR = 16000
// 静かな部屋のマイク雑音（約 -70dB）
const room = (sec: number, mute?: [number, number]) => Float32Array.from({ length: sec * SR }, (_, i) => (mute && i >= mute[0] * SR && i < mute[1] * SR ? 0 : Math.sin(i * 12.9898) * 4e-4))
it('消している間も音が入っていれば合格', () => expect(judge(room(50), SR, 50, 5, 45)).toMatchObject({ ok: true, why: '' }))
it('完全な無音が続けば不合格（iPhone の画面ロックと同じ）', () => { const v = judge(room(50, [8, 45]), SR, 50, 5, 45); expect(v).toMatchObject({ ok: false, why: 'silent' }); expect(v.coverage).toBeLessThan(.1) })
it('途中から止まった場合も不合格', () => expect(judge(room(50, [30, 45]), SR, 50, 5, 45).ok).toBe(false))
it('録音そのものが短くなった場合は不合格', () => expect(judge(room(12), SR, 50, 5, 45)).toMatchObject({ ok: false, why: 'stopped' }))
it('消した時間が短ければ判定しない', () => expect(judge(room(20), SR, 20, 5, 14).why).toBe('short'))
