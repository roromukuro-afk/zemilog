/** SenseVoice の CTC 出力を文字列へ。先頭4フレームは言語・感情・イベント・ITN のタグ。 */
export interface Decoded { text: string; low: [number, number][]; confidence: number }

export function parseTokens(txt: string): string[] {
  const out: string[] = []
  for (const line of txt.split('\n')) {
    const i = line.lastIndexOf(' ')
    if (i < 0) continue
    out[Number(line.slice(i + 1))] = line.slice(0, i)
  }
  return out
}

export function ctcDecode(logits: Float32Array, frames: number, vocab: number, tokens: string[], lowAt = 0.7): Decoded {
  const parts: { s: string; p: number }[] = []
  let prev = -1
  for (let t = 4; t < frames; t++) {
    const o = t * vocab
    let b = 0, bv = -Infinity
    for (let i = 0; i < vocab; i++) if (logits[o + i] > bv) { bv = logits[o + i]; b = i }
    if (b !== prev && b !== 0) {
      let z = 0
      for (let i = 0; i < vocab; i++) z += Math.exp(logits[o + i] - bv)
      parts.push({ s: tokens[b] ?? '', p: 1 / z })
    } else if (b === prev && b !== 0 && parts.length) {
      let z = 0
      for (let i = 0; i < vocab; i++) z += Math.exp(logits[o + i] - bv)
      parts[parts.length - 1].p = Math.max(parts[parts.length - 1].p, 1 / z)
    }
    prev = b
  }
  let text = ''
  const low: [number, number][] = []
  let sum = 0, cnt = 0
  for (const { s, p } of parts) {
    if (/^<\|.*\|>$/.test(s) || s === '<unk>') continue
    let piece = s.replace(/▁/g, ' ')
    if (!text || / $/.test(text)) piece = piece.replace(/^ /, '')
    const a = text.length
    text += piece
    if (/[^\s、。？！?!,.]/.test(piece)) {
      sum += p; cnt++
      // ひらがなだけの語は自信が低くても誤りとは限らず、指摘が増えすぎるため除く
      if (p < lowAt && /[\u30a0-\u30ff\u3400-\u9fffA-Za-z0-9]/.test(piece)) {
        const l = low[low.length - 1]
        if (l && a - l[1] <= 0) l[1] = text.length
        else low.push([a + (piece.startsWith(' ') ? 1 : 0), text.length])
      }
    }
  }
  return { text, low, confidence: cnt ? sum / cnt : 0 }
}
