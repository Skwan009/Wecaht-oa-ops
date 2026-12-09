/**
 * preview_shot.mjs — 把裸 section 的 wx.html 包成手机宽度页面并整页截图
 * 用途：灌库前肉眼核对排版（章节斜切条、导语卡、图注、缩进是否都到位）
 *
 * 用法：node preview_shot.mjs <wx.html> <out.png> [baseDir]
 *   baseDir = 图片相对路径的基准目录（默认 wx.html 所在目录）。
 *   预览页必须生成在 baseDir 里，否则 img 相对路径解析错，截图全是破图。
 */
import { readFileSync, writeFileSync } from 'fs';
import { resolve, join, dirname } from 'path';
import { loadPlaywright } from './deps.mjs';

const { chromium } = loadPlaywright({ required: true });
const SRC = process.argv[2];
const OUT_PNG = process.argv[3];
const BASE = resolve(process.argv[4] || dirname(resolve(SRC)));
if (!SRC || !OUT_PNG) { console.error('用法: node preview_shot.mjs <wx.html> <out.png> [baseDir]'); process.exit(1); }

const body = readFileSync(SRC, 'utf-8');
const preview = `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>
  body{margin:0;padding:0;background:#eef0f3;}
  #phone{max-width:677px;margin:0 auto;background:#fff;padding:20px 16px 40px;box-sizing:border-box;}
</style></head><body><div id="phone">${body}</div></body></html>`;
const PREVIEW = join(BASE, '_preview.html');
writeFileSync(PREVIEW, preview, 'utf-8');

// 预览不需要登录态，用独立实例，避免和扫码进程抢 .wechat-profile（并行会落假文件）
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 677, height: 1200 }, locale: 'zh-CN' });
await page.goto('file:///' + PREVIEW.replace(/\\/g, '/'), { waitUntil: 'networkidle', timeout: 30000 });
await page.waitForTimeout(1500);

// 量坐标，不靠肉眼。注意：卡片内的 p 没有 text-indent，只取顶层容器的 p
const metrics = await page.evaluate(() => {
  const root = document.querySelector('#phone > section') || document.getElementById('phone');
  const topPs = [...root.querySelectorAll(':scope > p')].filter((p) => p.innerText.trim().length > 30);
  const first = topPs[0];
  const cs = first ? getComputedStyle(first) : null;
  const bar = document.querySelector('#phone p span span');
  const barCs = bar ? getComputedStyle(bar.parentElement) : null;
  const barTxtCs = bar ? getComputedStyle(bar) : null;
  const imgs = [...document.querySelectorAll('#phone img')];
  const cap = [...root.querySelectorAll(':scope > p')].find((p) => /图源|素材来源/.test(p.innerText));
  return {
    顶层正文段数: topPs.length,
    正文首段前20字: first ? first.innerText.trim().slice(0, 20) : '',
    字号: cs?.fontSize, 行高: cs?.lineHeight,
    首行缩进: cs?.textIndent, 对齐: cs?.textAlign,
    图注字号: cap ? getComputedStyle(cap).fontSize : '',
    图注颜色: cap ? getComputedStyle(cap).color : '',
    色条transform: barCs?.transform, 文字transform: barTxtCs?.transform,
    色条渐变: barCs?.backgroundImage?.slice(0, 60),
    图片张数: imgs.length,
    图片宽度: imgs.map((i) => Math.round(i.getBoundingClientRect().width)),
    图片自然尺寸: imgs.map((i) => i.naturalWidth + 'x' + i.naturalHeight),
    破图: imgs.filter((i) => i.naturalWidth === 0).length,
    卡片数: root.querySelectorAll(':scope > section').length,
    页面总高: document.getElementById('phone').getBoundingClientRect().height,
  };
});
console.log(JSON.stringify(metrics, null, 2));

await page.screenshot({ path: OUT_PNG, fullPage: true });
console.log('已截图 →', OUT_PNG);
await browser.close();
