export const isIOS = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
/** ホーム画面に追加して開いているか */
export const isStandalone = typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)
/** マウスやトラックパッドで使うパソコンか */
export const isDesk = typeof window !== 'undefined' && !isIOS && !!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches
/** macOS では ⌘・Option、ほかでは Ctrl・Alt と呼ぶ */
export const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
export const WIDE = 1024, TWO = 1240
/** つながっている端末の一覧に出す名前 */
export function deviceName() {
  const u = typeof navigator === 'undefined' ? '' : navigator.userAgent, os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) || isIOS ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'Mac' : 'パソコン'
  return `${os}（${isStandalone ? 'アプリ' : /Edg/.test(u) ? 'Edge' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : 'Safari'}）`
}
