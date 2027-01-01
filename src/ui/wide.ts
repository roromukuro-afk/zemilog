import { useSyncExternalStore } from 'react'

/** 画面の幅がこれ以上あるか。窓の大きさを変えるとすぐ変わる */
export function useWide(px: number) {
  const q = `(min-width: ${px}px)`
  return useSyncExternalStore((f) => { const m = matchMedia(q); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, () => matchMedia(q).matches)
}
