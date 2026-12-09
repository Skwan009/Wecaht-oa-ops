/**
 * image-pipeline.mjs — 正文图片预处理（零依赖，用已装的 playwright + 浏览器 canvas）
 *
 * 为什么需要这一步：
 *   公众号上传图片有实际限制 —— 单图不得超过 2MB（超了后台直接报错），
 *   封面要 900×383（2.35:1）和 383×383 两套，正文图在 677px 宽容器里显示，
 *   原图动辄 4000px 宽纯属浪费、还会拖慢加载。
 *
 * 做什么：
 *   1. 扫 Markdown 里引用的本地图
 *   2. 超过 1080px 宽的等比缩到 1080（677 显示宽 × 1.6 倍图，肉眼无差）
 *   3. 统一转 JPEG、压到 2MB 以内
 *   4. 生成封面主图 900×383 与方图 383×383（居中裁切）
 *   5. 输出清单 json，供 upload-wechat.mjs 消费
 *
 * 用法：
 *   node src/image-pipeline.mjs samples/long.md --out out/long.images [--cover ./img/cover.png]
 *   node src/image-pipeline.mjs samples/long.md --out out/long.images --cover-auto   （用第一张正文图做封面）
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'fs';
import { resolve, dirname, join } from 'path';
import { loadPlaywright } from './deps.mjs';

// 图片缩放/压缩靠浏览器 canvas。
// 没有 playwright 时降级为「只检查不处理」——仍能报缺图和尺寸，只是不缩放不裁封面。
const pw = loadPlaywright({ required: false });
const HAS_PW = Boolean(pw);
const chromium = HAS_PW ? pw.chromium : null;

const MAX_BYTES = 2 * 1024 * 1024; // 公众号单图上限
const TARGET_W = 1080;

// ────────────────────────── 参数 ──────────────────────────

function parseArgs(argv) {
  const out = { file: null, outBase: 'out/images', cover: null, coverAuto: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') { out.outBase = argv[++i]; continue; }
    if (a === '--cover') { out.cover = argv[++i]; continue; }
    if (a === '--cover-auto') { out.coverAuto = true; continue; }
    if (!a.startsWith('--') && !out.file) out.file = a;
  }
  return out;
}

// ────────────────────────── 收集图片 ──────────────────────────

function collectImages(mdPath) {
  const raw = readFileSync(mdPath, 'utf-8');
  const mdDir = dirname(resolve(mdPath));
  const re = /!\[[^\]]*\]\(([^)]+)\)/g;
  const list = [];
  let m;
  while ((m = re.exec(raw))) {
    const src = m[1].trim();
    if (/^(https?:|data:)/i.test(src)) {
      list.push({ src, local: null, remote: true });
      continue;
    }
    const abs = resolve(mdDir, src.replace(/^\.\//, ''));
    list.push({ src, local: abs, remote: false, exists: existsSync(abs) });
  }
  return list;
}

// ────────────────────────── canvas 处理 ──────────────────────────

/** 在浏览器页面里跑：返回处理后的 base64、原尺寸、输出字节数 */
async function processInPage(page, buf, opts) {
  const b64 = buf.toString('base64');
  const mime = detectMime(buf);
  return page.evaluate(
    async ({ b64, mime, opts }) => {
      const load = (dataUrl) =>
        new Promise((res, rej) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = () => rej(new Error('图片解码失败'));
          img.src = dataUrl;
        });

      const img = await load(`data:${mime};base64,${b64}`);
      const ow = img.naturalWidth;
      const oh = img.naturalHeight;

      // 目标尺寸
      let tw = ow;
      let th = oh;
      if (opts.fit) {
        // 居中裁切到指定宽高比后缩放
        const { w, h } = opts.fit;
        const scale = Math.max(w / ow, h / oh);
        const sw = w / scale;
        const sh = h / scale;
        const sx = (ow - sw) / 2;
        const sy = (oh - sh) / 2;
        const cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        cv.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
        return { dataUrl: cv.toDataURL('image/jpeg', opts.quality), ow, oh, tw: w, th: h };
      }

      if (ow > opts.maxW) {
        tw = opts.maxW;
        th = Math.round((oh * opts.maxW) / ow);
      }
      const cv = document.createElement('canvas');
      cv.width = tw;
      cv.height = th;
      const ctx = cv.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, tw, th);

      let quality = opts.quality;
      let dataUrl = cv.toDataURL('image/jpeg', quality);
      // 体积超标就降质量重来
      while (approxBytes(dataUrl) > opts.maxBytes && quality > 0.5) {
        quality -= 0.08;
        dataUrl = cv.toDataURL('image/jpeg', quality);
      }
      return { dataUrl, ow, oh, tw, th, quality };

      function approxBytes(u) {
        const i = u.indexOf(',');
        return Math.floor(((u.length - i - 1) * 3) / 4);
      }
    },
    { b64, mime, opts }
  );
}

function detectMime(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x46) return 'image/gif';
  if (buf.slice(0, 4).toString() === 'RIFF') return 'image/webp';
  return 'image/png';
}

/**
 * 直接读文件头拿宽高，零依赖。
 * 降级模式（没有 playwright）下靠它至少能报告图片尺寸。
 */
function probeSize(buf) {
  // PNG：IHDR 的 width/height 各 4 字节大端
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf.length > 24) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  // GIF：宽高各 2 字节小端
  if (buf.slice(0, 3).toString() === 'GIF' && buf.length > 10) {
    return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
  }
  // JPEG：扫段找 SOF0/SOF2，段内 height 在前 width 在后，都是 2 字节大端
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      i += 2 + len;
    }
  }
  return { w: 0, h: 0 };
}

function writeDataUrl(outPath, dataUrl) {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  writeFileSync(outPath, Buffer.from(b64, 'base64'));
  return statSync(outPath).size;
}

// ────────────────────────── 主流程 ──────────────────────────

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.file) {
    console.error('用法: node src/image-pipeline.mjs <markdown> [--out <前缀>] [--cover <图>] [--cover-auto]');
    process.exit(1);
  }

  const images = collectImages(a.file);
  if (!images.length) {
    console.log(JSON.stringify({ ok: true, message: '文中没有图片', count: 0 }, null, 2));
    return;
  }

  const outDir = dirname(resolve(a.outBase));
  mkdirSync(outDir, { recursive: true });

  // ── 降级模式：没有 playwright 就只做检查，不处理 ──
  if (!HAS_PW) {
    const result = { ok: true, mode: 'check-only', outBase: a.outBase, items: [], cover: null, warnings: [] };
    for (let i = 0; i < images.length; i++) {
      const it = images[i];
      if (it.remote) {
        result.items.push({ index: i, src: it.src, action: 'skip', reason: '已是网络图' });
        continue;
      }
      if (!it.exists) {
        result.items.push({ index: i, src: it.src, action: 'missing', reason: '本地文件不存在' });
        result.warnings.push(`第 ${i + 1} 张图找不到：${it.local}`);
        continue;
      }
      const buf = readFileSync(it.local);
      const dim = probeSize(buf);
      result.items.push({
        index: i,
        src: it.src,
        local: it.local,
        action: 'check-only',
        original: { w: dim.w, h: dim.h, bytes: buf.length, kb: Math.round(buf.length / 1024) },
        output: null,
        notes: buf.length > MAX_BYTES ? '超过 2MB，需缩放压缩（需要 playwright）' : '体积合格，但仍建议压缩',
      });
    }
    result.cover = { path: null, note: '降级模式不生成封面（需要 playwright 做裁切）' };
    result.hint = '未找到 playwright，仅做了检查。安装后可缩放压缩：npm install playwright && npx playwright install chromium';
    writeFileSync(`${a.outBase}.json`, JSON.stringify(result, null, 2), 'utf-8');
    console.log(JSON.stringify({
      ok: true, mode: 'check-only', out: `${a.outBase}.json`,
      images: result.items.map((x) => ({ n: x.index + 1, action: x.action, size: x.original ? `${x.original.w}x${x.original.h} ${x.original.kb}KB` : x.reason })),
      warnings: result.warnings, hint: result.hint,
    }, null, 2));
    return;
  }

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const result = { ok: true, outBase: a.outBase, items: [], cover: null, warnings: [] };

  // ── 正文图 ──
  for (let i = 0; i < images.length; i++) {
    const it = images[i];
    if (it.remote) {
      result.items.push({ index: i, src: it.src, action: 'skip', reason: '已是网络图，无需处理' });
      continue;
    }
    if (!it.exists) {
      result.items.push({ index: i, src: it.src, action: 'missing', reason: '本地文件不存在' });
      result.warnings.push(`第 ${i + 1} 张图找不到：${it.local}`);
      continue;
    }
    const buf = readFileSync(it.local);
    const before = buf.length;
    const r = await processInPage(page, buf, {
      maxW: TARGET_W,
      quality: 0.86,
      maxBytes: MAX_BYTES,
    });
    const outPath = join(outDir, `body-${i + 1}.jpg`);
    const after = writeDataUrl(outPath, r.dataUrl);

    result.items.push({
      index: i,
      src: it.src,
      local: it.local,
      action: 'optimized',
      original: { w: r.ow, h: r.oh, bytes: before, kb: Math.round(before / 1024) },
      output: { path: outPath, w: r.tw, h: r.th, bytes: after, kb: Math.round(after / 1024) },
      resizeRatio: `${Math.round((r.tw / r.ow) * 100)}%`,
      saved: `${Math.round((1 - after / before) * 100)}%`,
      inLimit: after <= MAX_BYTES,
    });
    if (after > MAX_BYTES) result.warnings.push(`第 ${i + 1} 张图压缩后仍超 2MB`);
  }

  // ── 封面 ──
  let coverSrc = a.cover ? resolve(a.cover) : null;
  if (!coverSrc && a.coverAuto) {
    const first = result.items.find((x) => x.output);
    if (first) coverSrc = first.output.path;
  }
  if (coverSrc && existsSync(coverSrc)) {
    const buf = readFileSync(coverSrc);
    const main1 = await processInPage(page, buf, { fit: { w: 900, h: 383 }, quality: 0.9 });
    const main2 = await processInPage(page, buf, { fit: { w: 383, h: 383 }, quality: 0.9 });
    const p1 = join(outDir, 'cover-900x383.jpg');
    const p2 = join(outDir, 'cover-383x383.jpg');
    writeDataUrl(p1, main1.dataUrl);
    writeDataUrl(p2, main2.dataUrl);
    result.cover = {
      source: coverSrc,
      main: { path: p1, w: 900, h: 383, kb: Math.round(statSync(p1).size / 1024) },
      square: { path: p2, w: 383, h: 383, kb: Math.round(statSync(p2).size / 1024) },
      note: '900x383 用于分享大图卡；383x383 用于小图卡与列表。两者都从同一张图居中裁切。',
    };
  } else if (!coverSrc) {
    result.cover = { path: null, note: '未指定封面。加 --cover <图> 或 --cover-auto 用第一张正文图裁封面。' };
  }

  writeFileSync(`${a.outBase}.json`, JSON.stringify(result, null, 2), 'utf-8');
  await browser.close();

  console.log(JSON.stringify({
    ok: true,
    out: `${a.outBase}.json`,
    images: result.items.map((x) => ({
      n: x.index + 1,
      action: x.action,
      size: x.original ? `${x.original.w}x${x.original.h} ${x.original.kb}KB -> ${x.output.w}x${x.output.h} ${x.output.kb}KB (省${x.saved})` : x.reason,
    })),
    cover: result.cover,
    warnings: result.warnings,
  }, null, 2));
}

main();
