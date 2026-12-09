/**
 * crop_img.mjs — 指定源矩形裁切 + 缩放 + 质量控制，零额外依赖（复用 playwright 的 canvas）
 *
 * 用法:
 *   node crop_img.mjs --src <源图> --out <输出.jpg> --sx 0 --sy 76 --sw 1536 --sh 654 [--w 1536] [--h 654] [--q 0.95]
 *
 * 说明:
 *   --sx/--sy/--sw/--sh 指定从源图哪个矩形取像素（不填则取原点起整幅）
 *   --w/--h 输出尺寸（不填则等于源矩形尺寸，即纯裁切不缩放）
 *   不指定源矩形时可用 --fit <比例> 例如 --fit 2.35 居中裁切到该宽高比，再按 --w 缩放
 */
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { chromium } from 'playwright'

function detectMime(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf.slice(0, 4).toString() === 'RIFF') return 'image/webp'
  return 'image/png'
}

const argv = process.argv.slice(2)
const a = { q: 0.95 }
for (let i = 0; i < argv.length; i++) {
  const k = argv[i]
  if (k === '--src') a.src = argv[++i]
  else if (k === '--out') a.out = argv[++i]
  else if (k === '--sx') a.sx = Number(argv[++i])
  else if (k === '--sy') a.sy = Number(argv[++i])
  else if (k === '--sw') a.sw = Number(argv[++i])
  else if (k === '--sh') a.sh = Number(argv[++i])
  else if (k === '--w') a.w = Number(argv[++i])
  else if (k === '--h') a.h = Number(argv[++i])
  else if (k === '--fit') a.fit = Number(argv[++i])
  else if (k === '--q') a.q = Number(argv[++i])
}

if (!a.src || !a.out) {
  console.error('用法: node crop_img.mjs --src <源图> --out <输出.jpg> --sx 0 --sy 76 --sw 1536 --sh 654 [--w 1536 --h 654 --q 0.95]')
  process.exit(1)
}

const buf = readFileSync(a.src)
const mime = detectMime(buf)
const b64 = buf.toString('base64')

const browser = await chromium.launch()
const page = await browser.newPage()
const res = await page.evaluate(
  async ({ b64, mime, a }) => {
    const img = await new Promise((res, rej) => {
      const i = new Image()
      i.onload = () => res(i)
      i.onerror = () => rej(new Error('图片解码失败'))
      i.src = `data:${mime};base64,${b64}`
    })
    const ow = img.naturalWidth
    const oh = img.naturalHeight

    let sx = a.sx ?? 0
    let sy = a.sy ?? 0
    let sw = a.sw ?? ow - sx
    let sh = a.sh ?? oh - sy

    if (a.fit) {
      // 居中裁到指定宽高比
      if (ow / oh > a.fit) {
        sh = oh
        sw = Math.round(oh * a.fit)
      } else {
        sw = ow
        sh = Math.round(ow / a.fit)
      }
      sx = Math.round((ow - sw) / 2)
      sy = Math.round((oh - sh) / 2)
    }

    const w = a.w ?? sw
    const h = a.h ?? sh

    const cv = document.createElement('canvas')
    cv.width = w
    cv.height = h
    const ctx = cv.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h)
    return { dataUrl: cv.toDataURL('image/jpeg', a.q), ow, oh, sx, sy, sw, sh, w, h }
  },
  { b64, mime, a }
)
await browser.close()

const out = Buffer.from(res.dataUrl.slice(res.dataUrl.indexOf(',') + 1), 'base64')
writeFileSync(a.out, out)
console.log(
  JSON.stringify(
    {
      ok: true,
      out: a.out,
      source: `${res.ow}x${res.oh}`,
      crop: `x${res.sx} y${res.sy} ${res.sw}x${res.sh}`,
      output: `${res.w}x${res.h}`,
      kb: Math.round(statSync(a.out).size / 1024),
    },
    null,
    2
  )
)
