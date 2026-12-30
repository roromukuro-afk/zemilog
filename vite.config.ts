import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/** 推論ランタイムと PDF の文字表を public へ置く（リポジトリには含めない） */
function vendor(): Plugin {
  const copy = (from: string, to: string) => { if (!fs.existsSync(to)) fs.cpSync(from, to, { recursive: true }) }
  return { name: 'vendor', buildStart() {
    const nm = (p: string) => path.resolve('node_modules', p)
    for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) copy(nm(`onnxruntime-web/dist/${f}`), `public/ort/${f}`)
    // iPhone の Safari は 4GB 分の共有メモリを予約できないことがある。取れる大きさまで順に下げる
    const js = 'public/ort/ort-wasm-simd-threaded.mjs', src = fs.readFileSync(js, 'utf8'), whole = 'new WebAssembly.Memory({initial:256,maximum:65536,shared:!0})'
    if (src.includes(whole)) fs.writeFileSync(js, src.replace(whole, '(()=>{let e;for(const m of globalThis.__ortPages??[65536,32768,24576,16384,12288,10240])try{return new WebAssembly.Memory({initial:256,maximum:m,shared:!0})}catch(x){e=x}throw e})()'))
    else if (!src.includes('__ortPages')) throw new Error('onnxruntime-web の構成が変わりました。メモリ予約の調整を見直してください')
    // 文字読み取り（日本語）。使うときだけ読み込む
    copy(nm('tesseract.js/dist/worker.min.js'), 'public/ocr/worker.min.js')
    for (const f of ['tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']) copy(nm(`tesseract.js-core/${f}`), `public/ocr/${f}`)
    copy(nm('@tesseract.js-data/jpn/4.0.0_best_int/jpn.traineddata.gz'), 'public/ocr/jpn.traineddata.gz')
    for (const d of ['cmaps', 'standard_fonts', 'wasm']) copy(nm(`pdfjs-dist/${d}`), `public/pdfjs/${d}`)
  } }
}
/** 画面に必要なファイルの一覧を Service Worker に埋め込む。大きな部品は初回利用時に保存する */
function serviceWorker(): Plugin {
  let out = 'dist'
  return { name: 'sw', apply: 'build', configResolved(c) { out = c.build.outDir }, closeBundle() {
    const list = fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.relative(out, path.join(d.parentPath, d.name)).replaceAll('\\', '/'))
    const shell = list.filter((f) => !/^(ort|pdfjs|fonts|ocr)\/|^_headers$|^sw\.js$|^index\.html$|\.map$|\.wasm$/.test(f)).sort()
    const hash = createHash('sha256'); for (const f of [...shell, 'index.html']) hash.update(f).update(fs.readFileSync(path.join(out, f)))
    const sw = path.join(out, 'sw.js')
    fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replace('__VERSION__', hash.digest('hex').slice(0, 12)).replace("['__FILES__']", JSON.stringify(['./', ...shell.map((f) => './' + f)])))
  } }
}
const iso = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
export default defineConfig({
  base: './',
  plugins: [react(), vendor(), serviceWorker()],
  // ランタイムの .wasm は public/ort から読むため、バンドルに二重に含めない版を使う
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', 'development|production'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  server: { headers: iso }, preview: { headers: iso },
  test: { include: ['tests/unit/**/*.test.ts'] },
} as Parameters<typeof defineConfig>[0])
