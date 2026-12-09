#!/usr/bin/env node
/**
 * preview-card.mjs — 公众号「手机首屏 + 双尺寸封面 + 转发卡片」一站式合成审稿图
 *
 * 解决什么：
 *   发文前最容易翻车的是「900x383 大图 / 383x383 方图裁偏了」以及「手机首屏前 3 段太挤」。
 *   本脚本把 build.mjs 产出的 wx.html、meta.json 与双尺寸封面合成一张审稿总览 PNG，
 *   人眼看一眼即可决定是否送进草稿箱。
 *
 * 用法：
 *   node scripts/preview-card.mjs <产物前缀 | 文稿.md> [--out <输出.png>]
 */

import { existsSync, mkdirSync, readFileSync } from 'fs';
import { basename, dirname, extname, join, resolve } from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { loadPlaywright } from './deps.mjs';
import { parseArgs, emit } from './ops-data.mjs';

const SRC = dirname(fileURLToPath(import.meta.url));

function toDataUrl(filePath) {
  if (!filePath || !existsSync(filePath)) return '';
  const ext = extname(filePath).toLowerCase().replace('.', '');
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
  const b64 = readFileSync(filePath).toString('base64');
  return `data:${mime};base64,${b64}`;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function generatePreviewCard(targetInput, outPngOverride = '') {
  const abs = resolve(targetInput);
  let prefix;
  if (abs.endsWith('.md')) {
    prefix = join(dirname(abs), basename(abs, '.md'));
    if (!existsSync(`${prefix}.wx.html`)) {
      const r = spawnSync(process.execPath, [join(SRC, 'build.mjs'), abs, '--out', prefix, '--cover-auto'], {
        encoding: 'utf-8',
      });
      if (!existsSync(`${prefix}.wx.html`)) {
        throw new Error(`自动构建失败：${(r.stderr || r.stdout || '').slice(0, 200)}`);
      }
    }
  } else {
    prefix = abs.replace(/\.(wx\.html|meta\.json|images\.json|preview\.html)$/, '');
  }

  const htmlFile = `${prefix}.wx.html`;
  const metaFile = `${prefix}.meta.json`;
  const imagesFile = `${prefix}.images.json`;
  if (!existsSync(htmlFile) || !existsSync(metaFile)) {
    throw new Error(`缺少构建产物（需要 ${htmlFile} 与 ${metaFile}），请先跑 build.mjs`);
  }

  const wxHtml = readFileSync(htmlFile, 'utf-8');
  const meta = JSON.parse(readFileSync(metaFile, 'utf-8').replace(/^\uFEFF/, ''));
  const imgMan = existsSync(imagesFile)
    ? JSON.parse(readFileSync(imagesFile, 'utf-8').replace(/^\uFEFF/, ''))
    : {};

  // 定位双尺寸封面（image-pipeline.mjs 默认生成 cover_900x383 / cover_383x383 或 coverLarge / coverSquare）
  const coverDir = `${prefix}.images`;
  const findFirst = (cands) => cands.find((p) => p && existsSync(p)) || '';
  const largeCoverPath = findFirst([
    imgMan?.covers?.large?.out,
    imgMan?.covers?.feed?.path,
    imgMan?.cover?.large,
    join(coverDir, 'cover-900x383.jpg'),
    join(coverDir, 'cover-900x383.png'),
    join(coverDir, 'cover_900x383.jpg'),
    join(coverDir, 'cover_large.jpg'),
  ]);
  const squareCoverPath = findFirst([
    imgMan?.covers?.square?.out,
    imgMan?.covers?.card?.path,
    imgMan?.cover?.square,
    join(coverDir, 'cover-383x383.jpg'),
    join(coverDir, 'cover-383x383.png'),
    join(coverDir, 'cover_383x383.jpg'),
    join(coverDir, 'cover_square.jpg'),
  ]);

  const largeData = toDataUrl(largeCoverPath);
  const squareData = toDataUrl(squareCoverPath);
  const title = String(meta.title || '（无标题）');
  const digest = String(meta.digest || '（摘要为空，将机械截断正文前54字）');

  const pageHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px; background: #f3f4f6; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; color: #111827; }
  .header { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 18px; }
  .header h1 { margin: 0; font-size: 18px; }
  .header span { font-size: 12px; color: #6b7280; }
  .grid { display: flex; gap: 24px; align-items: flex-start; }
  .phone { width: 390px; background: #fff; border-radius: 20px; border: 1px solid #e5e7eb; box-shadow: 0 8px 24px rgba(0,0,0,.06); overflow: hidden; flex-shrink: 0; }
  .phone-bar { height: 34px; background: #fafafa; border-bottom: 1px solid #f0f0f0; display: flex; align-items: center; justify-content: center; font-size: 12px; color: #6b7280; }
  .phone-body { padding: 18px 18px 24px; max-height: 760px; overflow: hidden; position: relative; }
  .phone-title { font-size: 20px; font-weight: 700; line-height: 1.4; margin: 0 0 12px; color: #111; }
  .phone-fade { position: absolute; left: 0; right: 0; bottom: 0; height: 48px; background: linear-gradient(transparent, #fff); }
  .right { width: 470px; display: flex; flex-direction: column; gap: 20px; }
  .panel { background: #fff; border-radius: 14px; border: 1px solid #e5e7eb; padding: 16px; box-shadow: 0 4px 14px rgba(0,0,0,.04); }
  .label { font-size: 12px; font-weight: 600; color: #4b5563; margin-bottom: 10px; display: flex; justify-content: space-between; }
  .feed-card { border-radius: 10px; overflow: hidden; border: 1px solid #ececec; }
  .feed-cover { width: 100%; aspect-ratio: 900 / 383; background: #e5e7eb; display: flex; align-items: center; justify-content: center; color: #9ca3af; font-size: 13px; overflow: hidden; }
  .feed-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .feed-title { padding: 12px 14px; font-size: 16px; font-weight: 600; line-height: 1.45; }
  .share-card { width: 320px; border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px; background: #fff; }
  .share-title { font-size: 15px; font-weight: 600; line-height: 1.4; margin-bottom: 8px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .share-row { display: flex; gap: 10px; align-items: flex-start; }
  .share-digest { flex: 1; font-size: 12px; color: #6b7280; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .share-thumb { width: 54px; height: 54px; border-radius: 4px; background: #e5e7eb; flex-shrink: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; font-size: 10px; color: #9ca3af; }
  .share-thumb img { width: 100%; height: 100%; object-fit: cover; }
</style></head><body>
  <div class="header">
    <h1>公众号发文前视觉总览</h1>
    <span>标题 ${title.length} 字 · 摘要 ${digest.length} 字</span>
  </div>
  <div class="grid">
    <div class="phone">
      <div class="phone-bar">微信文章手机首屏（390px）</div>
      <div class="phone-body">
        <div class="phone-title">${escapeHtml(title)}</div>
        <div class="wx-content">${wxHtml}</div>
        <div class="phone-fade"></div>
      </div>
    </div>
    <div class="right">
      <div class="panel">
        <div class="label"><span>订阅号消息列表大图（900×383）</span><span>${largeData ? '已载入封面' : '未检测到封面'}</span></div>
        <div class="feed-card">
          <div class="feed-cover">${largeData ? `<img src="${largeData}"/>` : '无 900×383 封面图'}</div>
          <div class="feed-title">${escapeHtml(title)}</div>
        </div>
      </div>
      <div class="panel">
        <div class="label"><span>微信聊天转发卡片（383×383）</span><span>${squareData ? '已载入方图' : '未检测到方图'}</span></div>
        <div class="share-card">
          <div class="share-title">${escapeHtml(title)}</div>
          <div class="share-row">
            <div class="share-digest">${escapeHtml(digest)}</div>
            <div class="share-thumb">${squareData ? `<img src="${squareData}"/>` : '无方图'}</div>
          </div>
        </div>
      </div>
    </div>
  </div>
</body></html>`;

  const outPng = resolve(outPngOverride || `${prefix}.preview-card.png`);
  mkdirSync(dirname(outPng), { recursive: true });

  const { chromium } = loadPlaywright({ required: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 940, height: 900 }, deviceScaleFactor: 2 });
    await page.setContent(pageHtml, { waitUntil: 'load' });
    await page.screenshot({ path: outPng, fullPage: true });
  } finally {
    await browser.close();
  }

  return {
    ok: true,
    previewPng: outPng,
    hasLargeCover: Boolean(largeData),
    hasSquareCover: Boolean(squareData),
    titleLen: title.length,
  };
}

const isDirect = process.argv[1] && process.argv[1].endsWith('preview-card.mjs');
if (isDirect) {
  const opts = parseArgs(process.argv.slice(2));
  const target = opts._[0];
  if (!target) {
    emit({ ok: false, error: '用法: node scripts/preview-card.mjs <产物前缀 | 文稿.md> [--out <输出.png>]' }, 1);
  }
  try {
    const res = await generatePreviewCard(target, opts.out || '');
    emit(res, 0);
  } catch (e) {
    emit({ ok: false, error: e.message }, 1);
  }
}
