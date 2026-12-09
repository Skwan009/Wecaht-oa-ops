/**
 * material-box.mjs — 图片素材箱：九宫格筛查 + 按题材归档（零额外依赖，复用 playwright canvas）
 *
 * 解决什么：
 *   抓下来的候选图要先「看一眼才知道哪张能用」，逐张看图是最贵的环节。
 *   本脚本把 N 张候选拼成一张带编号+文件名的九宫格，一次看完再决定留谁，
 *   然后按 map.json 批量改名、按题材归档，废图移进 _discard 不动原图。
 *
 * 两个子命令：
 *   node scripts/material-box.mjs contact --dir <图片目录> [--out <拼图.jpg>] [--cols 3]
 *     → 扫目录所有图片，拼成九宫格（格内已标「编号 文件名」），输出 sheet + 清单 JSON
 *
 *   node scripts/material-box.mjs apply --map <map.json> [--dir <源目录>] [--root <素材箱根>] [--dry-run]
 *     → 按 map.json 的 keep/drop 决定：改名、归档到 <root>/<题材>/、
 *       废图移 <root>/_discard/<题材>/（同样按题材归类，命名 <题材>弃<n>，理由记进 index.json）
 *
 *   node scripts/material-box.mjs list [--root <素材箱根>]
 *     → 列出素材箱各题材张数
 *
 * map.json 格式（我（Agent）看完九宫格后直接产出这个）：
 *   {
 *     "topic": "家电能效",
 *     "dir": "D:\\素材\\公众号\\_inbox",
 *     "items": [
 *       { "file": "img1.jpg", "keep": true, "name": "家电能效1" },
 *       { "file": "img2.jpg", "keep": false, "why": "推荐位污染" }
 *     ]
 *   }
 *   name 可省略，省略时用 <topic><序号>。name 里的横线/空格/下划线会被去掉（三铁律：纯连写）。
 */
import {
  readdirSync, statSync, writeFileSync, readFileSync, mkdirSync, existsSync,
  renameSync, copyFileSync, unlinkSync,
} from 'node:fs'
import { join, extname, resolve, dirname, basename } from 'node:path'
import { loadPlaywright, SKILL_ROOT } from './deps.mjs'
import { loadConfig } from './config.mjs'

const IMG_RE = /\.(jpe?g|png|webp|gif)$/i
const _cfg = loadConfig()
const DEFAULT_ROOT = resolve(
  process.env.WECHAT_OPS_MEDIA || _cfg.paths?.mediaRoot || join(SKILL_ROOT, 'media')
)
const CELL_W = 400          // 每格宽
const CELL_H = 300          // 每格高（不含标签条）
const LABEL_H = 40          // 格下标签条
const PAD = 12              // 格间距

// ────────────────────────── 参数解析 ──────────────────────────

function parseArgs(argv) {
  const out = { _sub: argv[0] }
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') { out.dryRun = true; continue }
    if (!a.startsWith('--') && !out.pos) { out.pos = a; continue }
    const key = a.replace(/^--/, '')
    out[key] = argv[++i]
  }
  return out
}

/** 三铁律清洗：去掉横线、空格、下划线，只留字母数字汉字 */
function cleanName(s) {
  return String(s || '').replace(/[\s\-_]+/g, '').trim()
}

function listImages(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(f => IMG_RE.test(f) && statSync(join(dir, f)).isFile())
    .sort((a, b) => a.localeCompare(b, 'zh'))
    .map(f => {
      const p = join(dir, f)
      return { file: f, path: p, kb: Math.round(statSync(p).size / 1024) }
    })
}

// ────────────────────────── contact：九宫格拼图 ──────────────────────────

async function cmdContact(a) {
  const dir = a.dir || a.pos
  if (!dir) { console.error('用法: node scripts/material-box.mjs contact --dir <图片目录> [--out 拼图.jpg] [--cols 3]'); process.exit(1) }
  const imgs = listImages(dir)
  if (!imgs.length) { console.error(JSON.stringify({ ok: false, error: '目录里没有图片', dir }, null, 2)); process.exit(2) }

  const cols = Math.max(1, Math.min(4, Number(a.cols) || 3))
  const perSheet = cols * cols                      // 每页最多 cols² 张
  const pw = loadPlaywright({ required: true })
  const browser = await pw.chromium.launch()
  const page = await browser.newPage()
  const outBase = a.out ? a.out.replace(/\.(jpe?g|png)$/i, '') : join(dir, 'contact')
  const sheets = []

  try {
    for (let start = 0; start < imgs.length; start += perSheet) {
      const chunk = imgs.slice(start, start + perSheet)
      const rows = Math.ceil(chunk.length / cols)
      const items = chunk.map((it, i) => {
        // 大图先转 base64，交给 canvas 解码缩放
        const buf = readFileSyncSafe(it.path)
        return { no: start + i + 1, file: it.file, b64: buf ? buf.toString('base64') : null, mime: mimeOf(it.path) }
      })
      const sheetPath = `${outBase}${sheets.length ? '_' + (sheets.length + 1) : ''}.jpg`

      const res = await page.evaluate(async ({ items, cols, rows, CELL_W, CELL_H, LABEL_H, PAD }) => {
        const W = cols * CELL_W + (cols + 1) * PAD
        const H = rows * (CELL_H + LABEL_H) + (rows + 1) * PAD
        const cv = document.createElement('canvas')
        cv.width = W; cv.height = H
        const ctx = cv.getContext('2d')
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H)
        ctx.imageSmoothingQuality = 'high'

        for (let i = 0; i < items.length; i++) {
          const it = items[i]
          const r = Math.floor(i / cols), c = i % cols
          const x = PAD + c * (CELL_W + PAD)
          const y = PAD + r * (CELL_H + LABEL_H + PAD)

          // 格子边框
          ctx.strokeStyle = '#d0d0d0'; ctx.lineWidth = 1
          ctx.strokeRect(x + 0.5, y + 0.5, CELL_W - 1, CELL_H - 1)

          if (it.b64) {
            try {
              const img = await new Promise((res, rej) => {
                const im = new Image()
                im.onload = () => res(im); im.onerror = () => rej(new Error('decode'))
                im.src = `data:${it.mime};base64,${it.b64}`
              })
              // contain 缩放，居中留白
              const scale = Math.min(CELL_W / img.naturalWidth, CELL_H / img.naturalHeight)
              const dw = img.naturalWidth * scale, dh = img.naturalHeight * scale
              ctx.drawImage(img, x + (CELL_W - dw) / 2, y + (CELL_H - dh) / 2, dw, dh)
            } catch { /* 解码失败就留空格 */ }
          }

          // 编号角标（黑底白字，左上角，不会被裁切）
          ctx.fillStyle = 'rgba(0,0,0,0.78)'
          ctx.fillRect(x, y, 46, 30)
          ctx.fillStyle = '#ffffff'
          ctx.font = 'bold 20px "Microsoft YaHei", sans-serif'
          ctx.textBaseline = 'middle'; ctx.textAlign = 'center'
          ctx.fillText(String(it.no), x + 23, y + 16)

          // 标签条：编号 + 原文件名（我在图上直接读到文件名，不必再读 JSON）
          ctx.fillStyle = '#666666'
          ctx.font = '15px "Microsoft YaHei", sans-serif'
          ctx.textAlign = 'left'
          ctx.fillText(`${it.no}  ${it.file}`, x + 4, y + CELL_H + LABEL_H / 2)
        }
        return { dataUrl: cv.toDataURL('image/jpeg', 0.85), w: W, h: H }
      }, { items, cols, rows, CELL_W, CELL_H, LABEL_H, PAD })

      const outBuf = Buffer.from(res.dataUrl.slice(res.dataUrl.indexOf(',') + 1), 'base64')
      writeFileSync(sheetPath, outBuf)
      sheets.push({
        sheet: sheetPath,
        size: `${res.w}x${res.h}`,
        kb: Math.round(outBuf.length / 1024),
        items: chunk.map((it, i) => ({ no: start + i + 1, file: it.file, kb: it.kb })),
      })
    }
  } finally {
    await browser.close()
  }

  const result = {
    ok: true,
    dir: resolve(dir),
    total: imgs.length,
    pages: sheets.length,
    sheets,
    hint: '看完拼图后产出 map.json，再跑 apply 归档',
  }
  writeFileSync(join(dir, 'contact.json'), JSON.stringify(result, null, 2), 'utf-8')
  console.log(JSON.stringify(result, null, 2))
}

function readFileSyncSafe(p) {
  try { return statSync(p).size > 0 ? readFileSync(p) : null } catch { return null }
}

function mimeOf(p) {
  const e = extname(p).toLowerCase()
  if (e === '.png') return 'image/png'
  if (e === '.webp') return 'image/webp'
  if (e === '.gif') return 'image/gif'
  return 'image/jpeg'
}

// ────────────────────────── apply：改名 + 归档 ──────────────────────────

function nextIndex(targetDir, topic) {
  // 找目标目录里已有的 <topic><n>，返回下一个可用序号
  let max = 0
  if (existsSync(targetDir)) {
    for (const f of readdirSync(targetDir)) {
      const m = f.match(new RegExp(`^${escapeRe(topic)}(\\d+)\\.[^.]+$`))
      if (m) max = Math.max(max, Number(m[1]))
    }
  }
  return max + 1
}

/** 在 dir 里找 <stem><n><ext> 的第一个空位，绝不覆盖 */
function nextFreeName(dir, stem, ext) {
  let n = 1
  while (existsSync(join(dir, `${stem}${n}${ext}`))) n++
  return `${stem}${n}${ext}`
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

function moveTo(src, dst) {
  if (resolve(src) === resolve(dst)) return
  try { renameSync(src, dst) }
  catch { copyFileSync(src, dst); unlinkSync(src) }  // 跨盘时 rename 会失败，退回复制+删
}

function cmdApply(a) {
  const mapPath = a.map || a.pos
  if (!mapPath) { console.error('用法: node scripts/material-box.mjs apply --map <map.json> [--dir 源目录] [--root 根] [--dry-run]'); process.exit(1) }
  const map = JSON.parse(readFileSync(resolve(mapPath), 'utf-8'))
  const root = a.root || map.root || DEFAULT_ROOT
  const topicRaw = a.topic || map.topic
  if (!topicRaw) { console.error(JSON.stringify({ ok: false, error: '缺少题材名：map.json 里要有 topic，或命令行给 --topic' }, null, 2)); process.exit(2) }
  const topic = cleanName(topicRaw)
  const srcDir = resolve(a.dir || map.dir || '.')
  const targetDir = join(root, topic)
  const discardDir = join(root, '_discard', topic)   // 废图也按题材归类，不堆在 _discard 根下

  // 读当前目录真实文件
  const present = new Set(listImages(srcDir).map(x => x.file))
  const plan = { moved: [], discarded: [], missing: [], renamed: [] }

  // 先算保留项的顺序，用于默认命名
  const keeps = map.items.filter(it => it.keep !== false)
  let seq = nextIndex(targetDir, topic)

  // 已占用集合：目标目录现有文件 + 本次已分配，保证绝不覆盖任何已有素材
  const occupied = new Set(existsSync(targetDir) ? readdirSync(targetDir) : [])
  function alloc(base, ext) {
    if (base && !occupied.has(`${base}${ext}`)) {
      occupied.add(`${base}${ext}`)
      return `${base}${ext}`
    }
    // 给了名字但已被占用（或没给名字）：退回 <topic><顺延序号>，绝不覆盖
    let name
    do { name = `${topic}${seq}${ext}`; seq++ } while (occupied.has(name))
    occupied.add(name)
    return name
  }

  const moves = []
  for (const it of keeps) {
    if (!present.has(it.file)) { plan.missing.push(it.file); continue }
    const ext = extname(it.file).toLowerCase()
    const finalName = alloc(cleanName(it.name), ext)
    moves.push({ from: join(srcDir, it.file), to: join(targetDir, finalName), file: it.file, final: finalName })
  }
  const drops = map.items.filter(it => it.keep === false)

  if (a.dryRun) {
    plan.dryRun = true
    plan.target = targetDir
    plan.moves = moves.map(m => ({ file: m.file, final: m.final }))
    plan.drops = drops.map(d => ({ file: d.file, why: d.why || '' }))
    console.log(JSON.stringify(plan, null, 2))
    return
  }

  if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true })
  for (const m of moves) {
    moveTo(m.from, m.to)
    plan.moved.push({ file: m.file, final: m.final })
    if (m.file !== m.final) plan.renamed.push({ from: m.file, to: m.final })
  }
  if (drops.length) {
    mkdirSync(discardDir, { recursive: true })
    // 废图索引：记住「改成了什么名 ← 原始文件名 + 为什么废」，方便日后回查
    const idxPath = join(discardDir, 'index.json')
    let idx = []
    if (existsSync(idxPath)) { try { idx = JSON.parse(readFileSync(idxPath, 'utf-8')) } catch { idx = [] } }
    for (const d of drops) {
      if (!present.has(d.file)) { plan.missing.push(d.file); continue }
      const ext = extname(d.file).toLowerCase()
      // 命名：<题材>弃<n>，纯连写无日期（三铁律）；若 map 里给了 name 就用 <name>弃<n>
      const finalName = nextFreeName(discardDir, `${cleanName(d.name) || topic}弃`, ext)
      moveTo(join(srcDir, d.file), join(discardDir, finalName))
      plan.discarded.push({ file: d.file, final: finalName, why: d.why || '' })
      idx.push({ file: finalName, original: d.file, why: d.why || '', at: new Date().toISOString() })
    }
    if (idx.length) writeFileSync(idxPath, JSON.stringify(idx, null, 2), 'utf-8')
  }

  const result = { ok: true, topic, target: targetDir, ...plan }
  console.log(JSON.stringify(result, null, 2))
}

// ────────────────────────── list：素材箱现状 ──────────────────────────

function cmdList(a) {
  const root = a.root || DEFAULT_ROOT
  if (!existsSync(root)) { console.log(JSON.stringify({ ok: true, root, topics: [], note: '素材箱还没有任何题材' }, null, 2)); return }
  const topics = []
  for (const name of readdirSync(root)) {
    const p = join(root, name)
    if (!statSync(p).isDirectory()) continue
    if (name.startsWith('_')) {
      // 下划线开头 = 系统目录（_discard 回收、_inbox 收件），不算题材，只报张数
      if (name === '_discard') {
        // 废图按题材分子目录，逐个子目录报张数
        const subs = readdirSync(p).filter(f => { try { return statSync(join(p, f)).isDirectory() } catch { return false } })
        let total = listImages(p).length
        const byTopic = subs.map(s => {
          const c = listImages(join(p, s)).length
          total += c
          return { topic: s, count: c }
        })
        topics.push({ topic: name, count: total, files: [], system: true, byTopic })
        continue
      }
      topics.push({ topic: name, count: listImages(p).length, files: [], system: true })
      continue
    }
    const imgs = listImages(p)
    topics.push({ topic: name, count: imgs.length, files: imgs.map(i => i.file) })
  }
  console.log(JSON.stringify({ ok: true, root, topics }, null, 2))
}

// ────────────────────────── 入口 ──────────────────────────

const a = parseArgs(process.argv.slice(2))
if (!a._sub || a._sub === '--help' || a._sub === '-h') {
  console.log(`material-box.mjs — 图片素材箱

  contact --dir <图片目录> [--out 拼图.jpg] [--cols 3]   拼九宫格筛查
  apply   --map <map.json> [--dir 源目录] [--root 根] [--dry-run]   改名+按题材归档
  list    [--root 根]                                    看素材箱现状

默认素材箱根：${DEFAULT_ROOT}`)
  process.exit(0)
}

if (a._sub === 'contact') await cmdContact(a)
else if (a._sub === 'apply') cmdApply(a)
else if (a._sub === 'list') cmdList(a)
else { console.error(`未知子命令: ${a._sub}`); process.exit(1) }
