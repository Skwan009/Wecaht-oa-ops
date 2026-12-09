/**
 * draft.mjs — 把本地成稿灌进公众号后台，保存为草稿（不群发）
 *
 * 链路：
 *   渲染好的 wx.html + meta.json + images.json
 *     → 打开「新建图文」编辑器
 *     → 填标题 / 摘要 /（可选）作者
 *     → 逐张点编辑器自带「图片 → 本地上传」，抓回 mmbiz CDN 链接
 *     → 把 CDN 链接回填进 HTML
 *     → 以 paste 事件把全内联样式 HTML 粘进正文
 *     → 保存为草稿
 *
 * 为什么不直接调上传接口：
 *   filetransfer 需要 ticket / ticket_id（页面级签名，会过期），
 *   走编辑器自己的上传入口最省事也最抗改版；抓回来的 cdn_url 一样能用。
 *
 * 安全边界：
 *   本脚本只会点「保存为草稿」，永远不会点「发表 / 群发」。
 *   群发不可撤回、一天只有一次，必须人工点。
 *
 * 用法：
 *   node scripts/draft.mjs examples/long.md                    # 从 md 全自动到草稿
 *   node scripts/draft.mjs examples/long.md --dry-run          # 只填不发，用来验证粘贴效果
 *   node scripts/draft.mjs out/long --author 老张              # 已有产物，指定作者
 *   node scripts/draft.mjs examples/long.md --headful          # 有头，肉眼盯流程
 *
 * 产物：out/<name>.draft.json
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'fs';
import { resolve, join, basename, dirname } from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { loadPlaywright, resolveAccountPaths, SKILL_ROOT } from './deps.mjs';

const SRC = dirname(fileURLToPath(import.meta.url));
const { chromium } = loadPlaywright({ required: true });
const MP = 'https://mp.weixin.qq.com';

function arg(n, d) {
  const i = process.argv.indexOf(n);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
}
const has = (n) => process.argv.includes(n);

const ACCOUNT = arg('--account', 'default');
const ACC_PATHS = resolveAccountPaths(ACCOUNT);
const SESSION_FILE = ACC_PATHS.sessionFile;
const PROFILE_DIR = ACC_PATHS.profileDir;
const OUT = resolve(arg('--out', join(SKILL_ROOT, 'out')));
const AUTHOR = arg('--author', '');
const THEME = arg('--theme', 'red');
const HEADFUL = has('--headful');
const DRY = has('--dry-run');
const COVER = arg('--cover', '');

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ────────────────────────── 准备产物 ──────────────────────────

let target = process.argv.slice(2).find((a, i, arr) => !a.startsWith('--') && arr[i - 1] !== '--author' && arr[i - 1] !== '--theme' && arr[i - 1] !== '--out' && arr[i - 1] !== '--cover' && arr[i - 1] !== '--account');
if (!target) {
  console.error('用法: node scripts/draft.mjs <文稿.md | 产物前缀> [--theme red] [--author 名] [--dry-run] [--headful]');
  process.exit(1);
}
target = resolve(target);

let prefix;
if (target.endsWith('.md')) {
  prefix = join(OUT, basename(target, '.md'));
  // 文稿改过就重渲染；默认每次重渲染，避免改了主题脚本却发旧稿（想省时间加 --no-build）
  const stale = !existsSync(`${prefix}.wx.html`) || !has('--no-build');
  if (stale) {
    log('产物缺失或文稿更新，先跑一遍构建…');
    const r = spawnSync(process.execPath, [
      join(SRC, 'build.mjs'), target, '--theme', THEME, '--out', prefix,
      ...(COVER ? ['--cover', resolve(COVER)] : ['--cover-auto']),
    ], { stdio: 'inherit' });
    if (r.status !== 0) { console.error('构建失败'); process.exit(1); }
  }
} else {
  prefix = target.replace(/\.(wx\.html|meta\.json|images\.json|preview\.html)$/, '');
}

const HTML_FILE = `${prefix}.wx.html`;
const META_FILE = `${prefix}.meta.json`;
const IMG_FILE = `${prefix}.images.json`;

for (const f of [HTML_FILE, META_FILE]) {
  if (!existsSync(f)) { console.error('缺文件：' + f); process.exit(1); }
}
const meta = JSON.parse(readFileSync(META_FILE, 'utf-8'));
let html = readFileSync(HTML_FILE, 'utf-8');
const imgManifest = existsSync(IMG_FILE) ? JSON.parse(readFileSync(IMG_FILE, 'utf-8')) : { items: [] };

const expectPlain = html.replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;

// ────────────────────────── 会话 ──────────────────────────

if (!existsSync(SESSION_FILE)) {
  console.error('缺 .calibration/session.json，先跑 node scripts/login.mjs');
  process.exit(1);
}
const session = JSON.parse(readFileSync(SESSION_FILE, 'utf-8'));
if (!session.ok || !session.token) {
  console.error('登录态无效，重跑 node scripts/login.mjs');
  process.exit(1);
}

const report = {
  ok: false, dryRun: DRY,
  title: meta.title, digestLen: meta.digestLen ?? meta.digest?.length,
  images: [], bodyChars: 0, expectChars: expectPlain,
  saved: false, steps: [],
};
const step = (s) => { report.steps.push(s); log('·', s); };

// ────────────────────────── 浏览器 ──────────────────────────

const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
  headless: !HEADFUL,
  viewport: { width: 1440, height: 960 },
  locale: 'zh-CN',
  permissions: ['clipboard-read', 'clipboard-write'],
  args: ['--disable-blink-features=AutomationControlled'],
});
const page = ctx.pages()[0] || (await ctx.newPage());

const net = [];
page.on('request', (r) => {
  const u = r.url();
  if (/cgi-bin\/(filetransfer|operate_appmsg|appmsg)/.test(u)) {
    net.push({ phase: 'req', m: r.method(), path: u.split('?')[0], q: u.split('?')[1] || '' });
  }
});

const editorUrl = `${MP}/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10&token=${session.token}&lang=zh_CN`;
await page.goto(editorUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.ProseMirror', { timeout: 30000 });
await sleep(2500);
step('编辑器已打开');

// 关引导弹窗
for (let round = 0; round < 4; round++) {
  let closed = 0;
  for (const label of ['我知道了', '稍后再说', '暂不需要']) {
    const els = await page.$$(`button:has-text("${label}")`);
    for (const el of els) {
      if (await el.isVisible().catch(() => false)) {
        await el.click({ timeout: 2000 }).catch(() => {});
        closed++; await sleep(350);
      }
    }
  }
  if (!closed) break;
}
step('引导弹窗已清理');

const pmTitle = page.locator('.ProseMirror').nth(0);
const pmBody = page.locator('.ProseMirror').nth(1);

// ── 标题 ──
await pmTitle.click();
await sleep(300);
await page.keyboard.type(meta.title, { delay: 10 });
await sleep(500);
const titleRead = (await pmTitle.innerText()).replace(/\s+/g, '');
report.titleFilled = titleRead;
step(`标题已填（${titleRead.length} 字）`);

// ── 摘要 ──
if (meta.digest && (await page.$('#js_description'))) {
  await page.fill('#js_description', meta.digest).catch(() => {});
  step('摘要已填');
}

// ── 作者（可选，留空则用账号默认）──
if (AUTHOR && (await page.$('#author'))) {
  await page.fill('#author', AUTHOR).catch(() => {});
  step('作者已填');
}

// ────────────────────────── 图片上传 ──────────────────────────

/** 点开工具栏「图片」下拉，返回成功的选择器（失败返回 null） */
async function openImageMenu() {
  const sels = [
    '.edui-for-insertimage',
    'a[title*="图片"]',
    '.edui-toolbar a:has-text("图片")',
    'text=图片',
  ];
  const menuItem = () => page.locator('.tpl_dropdown_menu_item', { hasText: '本地上传' }).first();

  for (const s of sels) {
    const loc = page.locator(s).first();
    if ((await loc.count()) === 0) continue;
    if (!(await loc.isVisible().catch(() => false))) continue;

    // 先收掉可能残留的下拉，避免点一下是「关」
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(200);
    await loc.click({ timeout: 4000 }).catch(() => {});
    await sleep(1000);

    if (await menuItem().isVisible().catch(() => false)) return s;
    // 有的版本要先点一下别处再点
    await sleep(500);
  }
  return null;
}

async function uploadOne(file) {
  const sel = await openImageMenu();
  if (!sel) throw new Error('打不开图片菜单');

  // 这两个 Promise 必须先挂 catch，否则后面抛错时会变成未捕获拒绝
  const respP = page.waitForResponse(
    (r) => /cgi-bin\/filetransfer/.test(r.url()) && r.status() === 200,
    { timeout: 90000 }
  ).catch(() => null);
  const chooserP = page.waitForEvent('filechooser', { timeout: 15000 }).catch(() => null);

  await page.locator('.tpl_dropdown_menu_item', { hasText: '本地上传' }).first().click({ timeout: 6000 });
  const chooser = await chooserP;
  if (!chooser) throw new Error('没弹出文件选择器');
  await chooser.setFiles(file);

  const resp = await respP;
  if (!resp) throw new Error('没等到 filetransfer 响应');
  const j = await resp.json();
  if (!j || !j.cdn_url) throw new Error('上传响应没有 cdn_url：' + JSON.stringify(j).slice(0, 200));

  await sleep(1500);
  for (const label of ['确定', '我知道了']) {
    const b = page.locator(`button:has-text("${label}")`).first();
    if (await b.isVisible().catch(() => false)) await b.click().catch(() => {});
  }

  // 上传会把图插进正文，我们稍后要整段重贴，这里立刻撤销插入，避免残留空图节点
  await page.keyboard.press('Escape').catch(() => {});
  await sleep(300);
  await page.keyboard.press('Control+Z').catch(() => {});
  await sleep(500);

  return j.cdn_url;
}

const files = (imgManifest.items || [])
  .filter((x) => x.output && x.output.path && existsSync(x.output.path))
  .map((x) => x.output.path);

const cdnUrls = [];
for (let i = 0; i < files.length; i++) {
  try {
    const url = await uploadOne(files[i]);
    cdnUrls.push(url);
    report.images.push({ file: basename(files[i]), url, ok: true });
    step(`图 ${i + 1}/${files.length} 已上传 → ${url.slice(0, 56)}…`);
  } catch (e) {
    cdnUrls.push('');
    report.images.push({ file: basename(files[i]), url: '', ok: false, err: e.message });
    step(`图 ${i + 1}/${files.length} 失败：${e.message}`);
  }
}

// 回填 CDN 链接（按第 N 个 img 定位）
if (cdnUrls.filter(Boolean).length) {
  let n = 0;
  html = html.replace(/<img\b[^>]*\bsrc="([^"]*)"[^>]*>/g, (tag) => {
    const u = cdnUrls[n++];
    return u ? tag.replace(/src="[^"]*"/, `src="${u}"`) : tag;
  });
  step(`已回填 ${cdnUrls.filter(Boolean).length} 个 CDN 链接`);
}

writeFileSync(`${prefix}.draft.wx.html`, html, 'utf-8');

// ────────────────────────── 设置封面 ──────────────────────────

/**
 * 封面是发表的硬前提。路径：
 *   点封面区 → 从图片库选择 → 上传文件（把 900×383 传进素材库）
 *   → 选中最新的那张 → 下一步 →（可能的裁切页）确定
 * 900/383 = 2.35，正好是公众号首图比例，通常不用裁。
 */
async function setCover(file) {
  const area = page.locator('.setting-group__cover_primary').first();
  if ((await area.count()) === 0) throw new Error('找不到封面区');
  await area.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(500);
  await area.click({ timeout: 6000 });
  await sleep(1500);
  step('封面：封面区已点开');

  const libBtn = page.locator('.js_imagedialog:visible').first();
  if ((await libBtn.count()) === 0) throw new Error('没出现「从图片库选择」');
  await libBtn.click({ timeout: 6000 });
  await sleep(3000);
  step('封面：图片库对话框已打开');

  // 上传封面到素材库，并抓回 cdn_url（后面靠它精确定位这张图）
  const coverRespP = page.waitForResponse(
    (r) => /cgi-bin\/filetransfer/.test(r.url()) && r.status() === 200,
    { timeout: 90000 }
  ).catch(() => null);

  // 不去点「上传文件」按钮（文案选择器容易打空），直接往对话框内的 file input 塞文件
  const fuIdx = await page.evaluate(() => {
    const ins = [...document.querySelectorAll('input[type=file]')];
    return ins.findIndex((i) => i.closest('[class*="dialog"],[class*="modal"],[id*="dialog"]'));
  });
  const totalFu = await page.locator('input[type=file]').count();
  const pick = fuIdx >= 0 ? fuIdx : totalFu - 1;
  if (totalFu === 0) throw new Error('页面没有 file input');
  await page.locator('input[type=file]').nth(pick).setInputFiles(file);
  step(`封面：已向对话框 file input 提交（第 ${pick + 1}/${totalFu} 个）`);

  const coverResp = await coverRespP;
  let coverUrl = '';
  if (coverResp) {
    try { coverUrl = (await coverResp.json()).cdn_url || ''; } catch { /* noop */ }
  }
  await sleep(5000);

  // cdn 路径里的 hash 段，缩略图 URL 里同样存在，用它定位刚上传的那张
  const hash = (coverUrl.match(/\/(?:sz_)?mmbiz_[a-z]+\/([^/]+)\//) || [])[2] || '';

  // 定位刚上传的那张：优先按文件名（列表会显示 cover-900x383.jpg），退而用 cdn hash
  const baseName = basename(file);
  let idx = await page.evaluate((bn) => {
    const items = [...document.querySelectorAll('.weui-desktop-img-picker__item')];
    return items.findIndex((it) => (it.innerText || '').includes(bn.replace(/\.[a-z]+$/i, '')));
  }, baseName);
  const total = await page.locator('.weui-desktop-img-picker__item').count();
  if (idx < 0 && hash) {
    idx = await page.evaluate((h) => {
      const items = [...document.querySelectorAll('.weui-desktop-img-picker__item')];
      return items.findIndex((it) => (it.innerHTML || '').includes(h));
    }, hash);
  }
  step(`封面：素材库共 ${total} 张，命中索引 ${idx}`);
  if (idx < 0 || idx >= total) idx = 0;

  // 单击 = 切换选中。必须检查状态后再点，多点一次会取消选中。
  const isSelected = () => page.evaluate((i) => {
    const it = document.querySelectorAll('.weui-desktop-img-picker__item')[i];
    return Boolean(it && /selected/.test(it.className));
  }, idx);

  const item = page.locator('.weui-desktop-img-picker__item').nth(idx);
  for (let t = 0; t < 4; t++) {
    if (await isSelected()) break;
    await item.click({ timeout: 6000 }).catch(() => {});
    await sleep(900);
  }
  const selected = await isSelected();
  step(`封面：${selected ? '已选中' : '未能选中（下一步会不可用）'}`);

  const nextBtn = page.locator('button:has-text("下一步")').first();
  const nextDisabled = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button,a')].find((x) => (x.innerText || '').trim() === '下一步');
    return b ? /disabled/.test(String(b.className)) : true;
  });
  if (nextDisabled) throw new Error('「下一步」不可用，封面未选中');

  await nextBtn.click({ timeout: 8000 });
  await sleep(2000);
  await page.screenshot({ path: `${prefix}.cover-1.png` }).catch(() => {});

  // 裁切页的图是异步加载的，没加载完点确认会白点（弹窗关了但封面没设置上）
  await page.waitForFunction(() => {
    const dlg = [...document.querySelectorAll('[class*="dialog"],[class*="modal"]')]
      .find((d) => /编辑封面/.test(d.innerText || ''));
    if (!dlg) return true;
    const imgs = [...dlg.querySelectorAll('img')];
    return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
  }, { timeout: 20000 }).catch(() => {});
  await sleep(1500);

  await page.locator('button:has-text("确认")').first().click({ timeout: 8000 }).catch(() => {});

  // 成功判定：封面区的「拖拽或选择封面」消失
  const coverApplied = await page.waitForFunction(() => {
    const a = document.querySelector('.setting-group__cover_primary');
    return Boolean(a) && !/拖拽或选择封面/.test(a.innerText || '');
  }, { timeout: 15000 }).then(() => true).catch(() => false);

  await sleep(1500);
  await page.screenshot({ path: `${prefix}.cover-2.png` }).catch(() => {});
  if (!coverApplied) throw new Error('点了确认但封面区仍显示「拖拽或选择封面」');

  const state = await page.evaluate(() => {
    const a = document.querySelector('.setting-group__cover_primary');
    const img = a ? a.querySelector('img') : null;
    return {
      text: a ? (a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 30) : '',
      hasImg: Boolean(img && img.src && img.src.startsWith('http')),
      src: img ? img.src.slice(0, 60) : '',
    };
  });
  return { ...state, pickedIndex: idx, coverUrl: coverUrl.slice(0, 60) };
}

const coverPath = imgManifest.cover?.main?.path;
const TRY_COVER = has('--try-cover');

if (TRY_COVER && coverPath && existsSync(coverPath)) {
  try {
    const c = await setCover(coverPath);
    report.cover = { ok: c.hasImg, ...c };
    step(c.hasImg ? `封面已设置（${c.src.slice(0, 40)}…）` : '封面可能没设上');
  } catch (e) {
    report.cover = { ok: false, err: e.message };
    step('封面自动设置失败：' + e.message);
    await page.screenshot({ path: `${prefix}.cover-fail.png` }).catch(() => {});
  }
} else {
  step('封面：跳过（公众号封面裁切页确认后不落库，实测不可靠；请在后台「文章设置→封面」手动选一次，约 10 秒）');
}

// ────────────────────────── 清空正文（上传会插图）──────────────────────────

await pmBody.click();
await sleep(300);
await page.keyboard.press('Control+A');
await sleep(200);
await page.keyboard.press('Delete');
await sleep(600);

// 清空后核对：正文必须没有残留节点（尤其是空 src 的 img，粘贴后会显示成破图）
let residual = await page.evaluate(() => {
  const el = document.querySelectorAll('.ProseMirror')[1];
  return { imgs: el.querySelectorAll('img').length, chars: (el.innerText || '').replace(/\s+/g, '').length };
});
if (residual.imgs || residual.chars) {
  await page.keyboard.press('Control+A');
  await sleep(200);
  await page.keyboard.press('Backspace');
  await sleep(600);
  residual = await page.evaluate(() => {
    const el = document.querySelectorAll('.ProseMirror')[1];
    return { imgs: el.querySelectorAll('img').length, chars: (el.innerText || '').replace(/\s+/g, '').length };
  });
}
report.residualAfterClear = residual;
step(`正文已清空（残留 ${residual.imgs} 图 / ${residual.chars} 字）`);

// ────────────────────────── 粘贴正文 ──────────────────────────

const plain = html.replace(/<[^>]+>/g, '\n').replace(/\n{2,}/g, '\n').slice(0, 4000);

async function pasteHtml(mode) {
  if (mode === 'event') {
    await page.evaluate(({ html, plain }) => {
      const el = document.querySelectorAll('.ProseMirror')[1];
      el.focus();
      const dt = new DataTransfer();
      dt.setData('text/html', html);
      dt.setData('text/plain', plain);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { html, plain });
  } else {
    await page.evaluate(async ({ html, plain }) => {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
    }, { html, plain });
    await pmBody.click();
    await page.keyboard.press('Control+V');
  }
  await sleep(2500);
  return page.evaluate(() => {
    const el = document.querySelectorAll('.ProseMirror')[1];
    return {
      text: (el.innerText || '').replace(/\s+/g, '').length,
      imgs: el.querySelectorAll('img').length,
      nodes: el.querySelectorAll('p,section,h1,h2,h3,ul,ol,blockquote').length,
    };
  });
}

let pasted = await pasteHtml('event');
step(`粘贴（paste 事件）：${pasted.text} 字 / ${pasted.imgs} 图 / ${pasted.nodes} 块`);

if (pasted.text < expectPlain * 0.5) {
  step('粘进去太少，改用系统剪贴板重试');
  await pmBody.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await sleep(500);
  pasted = await pasteHtml('clipboard');
  step(`粘贴（剪贴板）：${pasted.text} 字 / ${pasted.imgs} 图 / ${pasted.nodes} 块`);
}

report.bodyChars = pasted.text;
report.bodyImgs = pasted.imgs;
report.pasteOk = pasted.text >= expectPlain * 0.5;

// 诊断：正文里到底有几张图、src 分别是什么、开头几块是什么
report.bodyDiag = await page.evaluate(() => {
  const el = document.querySelectorAll('.ProseMirror')[1];
  return {
    imgs: [...el.querySelectorAll('img')].map((i, n) => {
      const r = i.getBoundingClientRect();
      return {
        n,
        src: (i.getAttribute('src') || '').slice(0, 70),
        w: i.naturalWidth, h: i.naturalHeight,
        visible: r.width > 0 && r.height > 0,
        parent: i.parentElement ? `${i.parentElement.tagName}.${String(i.parentElement.className).slice(0, 40)}` : '',
        parentStyle: i.parentElement ? getComputedStyle(i.parentElement).display : '',
        outer: i.outerHTML.slice(0, 160),
      };
    }),
    leading: [...el.children].slice(0, 5).map((c) => ({
      tag: c.tagName, cls: String(c.className).slice(0, 40),
      text: (c.innerText || '').replace(/\s+/g, ' ').slice(0, 40),
    })),
  };
});

// 把正文滚到最上面再截图，否则截到的是中段
await page.evaluate(() => {
  const el = document.querySelectorAll('.ProseMirror')[1];
  el.scrollIntoView({ block: 'start' });
  let p = el.parentElement;
  while (p) { p.scrollTop = 0; p = p.parentElement; }
  window.scrollTo(0, 0);
});
await sleep(800);

await page.screenshot({ path: `${prefix}.draft.png` });
await pmBody.screenshot({ path: `${prefix}.draft-body.png` }).catch(() => {});

// ────────────────────────── 保存草稿 ──────────────────────────

if (DRY) {
  step('dry-run：不保存，直接退出');
} else {
  const saveBtn = await page.$('text=保存为草稿');
  if (!saveBtn) {
    step('找不到「保存为草稿」按钮');
  } else {
    const respP = page.waitForResponse(
      (r) => /cgi-bin\/(operate_appmsg|appmsg)/.test(r.url()) && r.request().method() === 'POST',
      { timeout: 60000 }
    ).catch(() => null);
    await saveBtn.click({ timeout: 5000 }).catch((e) => step('点保存异常：' + e.message));
    const resp = await respP;
    await sleep(2500);
    if (resp) {
      let body = '';
      try { body = await resp.text(); } catch { /* noop */ }
      // 全量存档：body 里带 filter_content_html，是服务端清洗后的正文，用来真校验样式存活
      writeFileSync(`${prefix}.save-response.json`, body, 'utf-8');

      report.saveResponse = { url: resp.url().split('?')[0], status: resp.status(), head: body.slice(0, 300) };
      const okRet = /"ret":\s*0/.test(body);
      report.saved = okRet;
      step(`保存响应 ${resp.status()}${okRet ? '（ret=0）' : ''}`);

      // 服务端清洗后与本地发出的样式数量对比
      try {
        const j = JSON.parse(body);
        report.appMsgId = String(j.appMsgId || '');
        const fc = Array.isArray(j.filter_content_html) ? j.filter_content_html.map((x) => x.content || '').join('') : '';
        if (fc) {
          const countDecl = (s) => (s.match(/[a-z-]+\s*:\s*[^;"]+;/gi) || []).length;
          const sent = countDecl(html);
          const back = countDecl(fc);
          report.styleSurvival = {
            sent, back,
            ratio: sent ? Math.round((back / sent) * 100) : 0,
            imgsBack: (fc.match(/<img/g) || []).length,
          };
          step(`服务端清洗后样式 ${back}/${sent} 条存活（${report.styleSurvival.ratio}%）`);
        }
      } catch { /* 非 JSON 就跳过 */ }
    } else {
      step('未捕获到保存请求，需人工确认');
    }

    // ── 回执不算数：按 appMsgId 重新打开，逐项核对 ──
    if (report.appMsgId) {
      const checkUrl = `${MP}/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&type=10&appmsgid=${report.appMsgId}&token=${session.token}&lang=zh_CN`;
      await page.goto(checkUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await page.waitForSelector('.ProseMirror', { timeout: 30000 }).catch(() => {});
      await sleep(5000);
      const st = await page.evaluate(() => {
        const t = document.querySelectorAll('.ProseMirror')[0];
        const b = document.querySelectorAll('.ProseMirror')[1];
        const digestEl = document.querySelector('#js_description');
        return {
          title: t ? (t.innerText || '').replace(/\s+/g, '') : '',
          bodyChars: b ? (b.innerText || '').replace(/\s+/g, '').length : 0,
          imgs: b ? [...b.querySelectorAll('img')].filter((i) => (i.getAttribute('src') || '').startsWith('http')).length : 0,
          digest: digestEl ? (digestEl.value || '').slice(0, 40) : '',
        };
      });
      report.verifiedState = st;
      report.verified = st.title === report.titleFilled
        && Math.abs(st.bodyChars - pasted.text) < 30
        && st.imgs >= 1;
      await page.screenshot({ path: `${prefix}.draft-verified.png` });
      step(`重开草稿核对：标题「${st.title.slice(0, 12)}…」 ${st.bodyChars} 字 / ${st.imgs} 图 → ${report.verified ? '一致' : '不一致'}`);
    } else {
      step('没拿到 appMsgId，无法重开核对');
    }
  }
}

report.net = net.slice(0, 20);
report.ok = report.pasteOk && (DRY || (report.saved && report.verified));
writeFileSync(`${prefix}.draft.json`, JSON.stringify(report, null, 2), 'utf-8');

await ctx.close();

console.log('\n' + JSON.stringify({
  ok: report.ok,
  dryRun: DRY,
  appMsgId: report.appMsgId || '-',
  title: report.titleFilled,
  body: `${pasted.text}/${expectPlain} 字`,
  images: report.images.map((i) => (i.ok ? '✓' : '✗')),
  styleSurvival: report.styleSurvival,
  saved: report.saved,
  verified: report.verified,
  artifacts: [`${prefix}.draft.json`, `${prefix}.draft.png`, `${prefix}.draft-verified.png`],
}, null, 2));

if (!report.ok) process.exitCode = 2;
