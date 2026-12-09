/**
 * shot.mjs — 用 playwright 把预览页截图，用于肉眼确认排版没塌
 * 复用 toutiao-ops 已装的 playwright，不重复下载浏览器
 *
 * 用法：node src/shot.mjs out/long.preview.html out/long.png
 */
import { resolve } from 'path';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { loadPlaywright } from './deps.mjs';

const { chromium } = loadPlaywright({ required: true });

const [page_, out, selector] = process.argv.slice(2);
if (!page_ || !out) {
  console.error('用法: node src/shot.mjs <preview.html> <out.png> [selector]');
  process.exit(1);
}

const browser = await chromium.launch({ headless: true });
// 视口要够宽，否则双栏预览会被 flex-wrap 折成一栏
const page = await browser.newPage({ viewport: { width: 1240, height: 1200 }, deviceScaleFactor: 2 });
await page.goto('file:///' + resolve(page_).replace(/\\/g, '/'), { waitUntil: 'load' });
await page.waitForTimeout(400);

const el = await page.$(selector || '.phone');
mkdirSync(dirname(resolve(out)), { recursive: true });
await el.screenshot({ path: out });
const box = await el.boundingBox();

console.log(JSON.stringify({ ok: true, out, width: Math.round(box.width), height: Math.round(box.height) }, null, 2));
await browser.close();
