import type { LocalResult } from './worker'
import { isIOS } from '../lib/device'

let w: Worker | null = null
let seq = 0
type Job = { ok: (v: any) => void; ng: (e: Error) => void; progress?: (p: number, stage: string) => void }
const jobs = new Map<number, Job>()

function call<T>(msg: object, tr: Transferable[] = [], progress?: Job['progress'], signal?: AbortSignal): Promise<T> {
  const id = ++seq
  return new Promise<T>((ok, ng) => {
    if (signal?.aborted) return ng(new DOMException('中止しました', 'AbortError'))
    jobs.set(id, { ok, ng, progress })
    // 推論は途中で止められないため、中止時は Worker ごと終了する
    signal?.addEventListener('abort', () => { if (jobs.has(id)) stopEngine(new DOMException('中止しました', 'AbortError')) }, { once: true })
    w!.postMessage({ id, ...msg }, tr)
  })
}
/** 並列処理で起動できない端末では、1スレッドに落として続ける */
let single = false
export const threadCount = () => self.crossOriginIsolated && !single ? Math.min(isIOS ? 2 : 4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 1
async function ensure() {
  if (w) return
  w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  w.onmessage = (e) => {
    const { id, progress, stage, error, result } = e.data
    const j = jobs.get(id)
    if (!j) return
    if (progress !== undefined) return j.progress?.(progress, stage)
    jobs.delete(id)
    if (error) j.ng(new Error(error)); else j.ok(result)
  }
  w.onerror = (e) => stopEngine(new Error(e.message || '端末内エンジンが停止しました。端末のメモリが不足している可能性があります。'))
  const threads = threadCount()
  try {
    await call({ op: 'init', wasm: new URL('ort/', document.baseURI).href, threads })
  } catch (e) {
    stopEngine()
    if (threads === 1) throw e
    console.warn('並列処理で起動できなかったため、1スレッドで続けます', e)
    single = true
    await ensure()
  }
}
export const engineBusy = () => jobs.size > 0
export function stopEngine(err = new Error('停止しました')) {
  w?.terminate(); w = null
  for (const j of jobs.values()) j.ng(err)
  jobs.clear()
}
export async function localTranscribe(pcm: Float32Array, o: { maxSpeakers?: number; onProgress?: Job['progress']; signal?: AbortSignal }): Promise<LocalResult> {
  await ensure()
  return call<LocalResult>({ op: 'transcribe', pcm, maxSpeakers: o.maxSpeakers }, [pcm.buffer], o.onProgress, o.signal)
}
export async function embedClips(clips: Float32Array[], signal?: AbortSignal): Promise<Float32Array[]> {
  await ensure()
  return call<Float32Array[]>({ op: 'embed', clips }, clips.map((c) => c.buffer), undefined, signal)
}
/** すでに分けてある発言の区間だけを、もう一度聞く */
export async function listen(pcm: Float32Array, ranges: [number, number][], ear: 'sense' | 'haas', o: { onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<string[]> {
  await ensure()
  return call<string[]>({ op: 'listen', pcm, ranges, ear }, [pcm.buffer], (p) => o.onProgress?.(p), o.signal)
}
