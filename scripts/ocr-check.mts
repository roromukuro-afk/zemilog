// 文字の読み取りの精度確認。使い方: npx tsx scripts/ocr-check.mts <モデルの場所> <rec: mobile|server> <正解の文> <画像...>
import * as ort from 'onnxruntime-web'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { layout, parseDict, recognize, type Img } from '../src/engine/ocr'
const [dir, rec, ref, ...files] = process.argv.slice(2)
ort.env.wasm.numThreads = Number(process.env.T ?? 2)
const load = (m: string) => ort.InferenceSession.create(new Uint8Array(fs.readFileSync(`${dir}/${m}/inference.onnx`)))
const dict = parseDict(fs.readFileSync(`${dir}/${rec}_rec/inference.yml`, 'utf8')), det = await load('mobile_det'), r = await load(`${rec}_rec`)
const MAX = Number(process.env.MAX ?? 2200)
export const image = (f: string): Img => { const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `scale='min(${MAX},iw)':'min(${MAX},ih)':force_original_aspect_ratio=decrease:flags=area`, '-f', 'image2pipe', '-c:v', 'pam', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 28 }), e = raw.indexOf('ENDHDR\n') + 7, hd = raw.subarray(0, e).toString(); return { data: raw.subarray(e), w: Number(/WIDTH (\d+)/.exec(hd)![1]), h: Number(/HEIGHT (\d+)/.exec(hd)![1]) } }
const norm = (s: string) => s.normalize('NFKC').replace(/[\s、。,.，．]/g, ''), dist = (a: string, b: string) => { let p = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q } return p[b.length] }
let e = 0, n = 0; const t0 = Date.now()
for (const f of files) {
  const l = await recognize(image(f), {
    async detect(x, h, w) { const o = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, h, w]) }); return o[det.outputNames[0]].data as Float32Array },
    async read(x, w) { const o = (await r.run({ [r.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, 48, w]) }))[r.outputNames[0]]; return { data: o.data as Float32Array, frames: o.dims[1], vocab: o.dims[2] } },
  }, dict, { side: Number(process.env.SIDE ?? 1280) }), t = layout(l)
  if (ref !== '-') { e += dist(norm(t), norm(ref)); n += norm(ref).length }
  console.log(f.split('/').pop(), ref !== '-' ? dist(norm(t), norm(ref)) : '', t.replace(/\n/g, ' / '))
}
console.log(`${rec} 辞書${dict.length}字 ${ref !== '-' ? `誤り ${e}/${n} = ${((e / n) * 100).toFixed(1)}%` : ''} ${((Date.now() - t0) / files.length / 1000).toFixed(2)}秒/枚`)
