/**
 * paste_save.mjs — 复用已回填 CDN 的 wx.html，只做「填标题摘要 → 清正文 → 粘贴 → 保存草稿 → 重开核对」
 *
 * 为什么单独一个脚本：
 *   draft.mjs 把上传和粘贴绑在一起，粘贴一失败就要重跑上传、在素材库堆重复图。
 *   本脚本不碰上传，输入必须是 draft.wx.html（img src 已是 mmbiz.qpic.cn）。
 *
 * 相对 draft.mjs 的修复：
 *   1. 粘贴前主动清理遮挡弹窗（#js_vue_dialog / article-preview iframe），
 *      draft.mjs 里 click 正文会被它拦截 → 报 "iframe intercepts pointer events"
 *   2. 粘贴后打印块级结构诊断，字数不足时能看到到底粘进去哪几块
 *   3. 粘贴失败不保存，避免往草稿箱塞废稿
 *
 * 用法：
 *   node scripts/paste_save.mjs <draft.wx.html> <meta.json> [--dry-run] [--headful]
 */
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { resolve, join, basename, dirname } from 'path';
import { loadPlaywright, SKILL_ROOT } from './deps.mjs';

const { chromium } = loadPlaywright({ required: true });
const MP = 'https://mp.weixin.qq.com';

const argv = process.argv.slice(2);
const flags = argv.filter((a) => a.startsWith('--'));
const pos = argv.filter((a) => !a.startsWith('--'));
const HTML_FILE = pos[0];
const META_FILE = pos[1];
const DRY = flags.includes('--dry-run');
const HEADFUL = flags.includes('--headful');
if (!HTML_FILE || !META_FILE) {
  console.error('用法: node scripts/paste_save.mjs <draft.wx.html> <meta.json> [--dry-run] [--headful]');
  process.exit(1);
}

let html = readFileSync(HTML_FILE, 'utf-8');
const meta = JSON.parse(readFileSync(META_FILE, 'utf-8'));
const session = JSON.parse(readFileSync(join(SKILL_ROOT, '.calibration', 'session.json'), 'utf-8'));
if (!session.ok || !session.token) { console.error('session 无效，先跑 login.mjs'); process.exit(1); }
if (!/mmbiz\.qpic\.cn/.test(html)) { console.error('这个 HTML 里没有 CDN 图，先跑 draft.mjs 上传'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const expectPlain = html.replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, 'x').replace(/\s+/g, '').length;
log('期望正文字数（实体按 1 字计）:', expectPlain);

const report = { ok: false, steps: [], images: [], expectPlain };

const ctx = await chromium.launchPersistentContext(resolve(SKILL_ROOT, '.wechat-profile'), {
  headless: !HEADFUL, viewport: { width: 1440, height: 960 }, locale: 'zh-CN',
  permissions: ['clipboard-read', 'clipboard-write'],
  args: ['--disable-blink-features=AutomationControlled'],
});
const page = ctx.pages()[0] || (await ctx.newPage());

const editorUrl = `${MP}/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10&token=${session.token}&lang=zh_CN`;
await page.goto(editorUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.ProseMirror', { timeout: 30000 });
await sleep(2500);
report.steps.push('编辑器已打开');

/** 清掉所有挡路弹窗：先 Escape，再点可见遮罩的关闭键，最后核对 article-preview 是否消失 */
async function clearOverlays() {
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(400);
  }
  for (const label of ['我知道了', '稍后再说', '暂不需要', '取消', '关闭']) {
    const els = await page.$$(`button:has-text("${label}")`);
    for (const el of els) {
      if (await el.isVisible().catch(() => false)) {
        await el.click({ timeout: 2000 }).catch(() => {});
        await sleep(300);
      }
    }
  }
  const left = await page.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
    };
    return {
      previewIframe: [...document.querySelectorAll('iframe')].filter((f) => vis(f) && /article-preview/.test(f.title)).length,
      dialogs: [...document.querySelectorAll('[class*="dialog"],[class*="modal"]')].filter(vis).length,
    };
  });
  return left;
}

const afterClear = await clearOverlays();
log('弹窗清理后:', JSON.stringify(afterClear));
report.steps.push(`弹窗清理：previewIframe=${afterClear.previewIframe} dialogs=${afterClear.dialogs}`);

const pmTitle = page.locator('.ProseMirror').nth(0);
const pmBody = page.locator('.ProseMirror').nth(1);

// ── 标题 ──
await pmTitle.click({ timeout: 8000 }).catch(() => {});
await sleep(300);
await page.keyboard.type(meta.title, { delay: 10 });
await sleep(600);
const titleRead = (await pmTitle.innerText()).replace(/\s+/g, '');
report.titleFilled = titleRead;
log(`标题已填：${titleRead}（${titleRead.length} 字）`);

// ── 摘要 ──
if (meta.digest && (await page.$('#js_description'))) {
  await page.fill('#js_description', meta.digest).catch(() => {});
  log('摘要已填');
}

// ── 清空正文 ──
await pmBody.click({ timeout: 8000 }).catch((e) => log('点正文异常:', e.message.slice(0, 80)));
await sleep(300);
await page.keyboard.press('Control+A');
await sleep(200);
await page.keyboard.press('Delete');
await sleep(600);
let residual = await page.evaluate(() => {
  const el = document.querySelectorAll('.ProseMirror')[1];
  return { imgs: el.querySelectorAll('img').length, chars: (el.innerText || '').replace(/\s+/g, '').length };
});
if (residual.imgs || residual.chars > 10) {
  await page.keyboard.press('Control+A');
  await sleep(200);
  await page.keyboard.press('Backspace');
  await sleep(500);
  residual = await page.evaluate(() => {
    const el = document.querySelectorAll('.ProseMirror')[1];
    return { imgs: el.querySelectorAll('img').length, chars: (el.innerText || '').replace(/\s+/g, '').length };
  });
}
log('正文已清空:', JSON.stringify(residual));

// ── 粘贴 ──
const plain = html.replace(/<[^>]+>/g, '\n').replace(/\n{2,}/g, '\n').slice(0, 4000);

async function pasteViaEvent() {
  await page.evaluate(({ html, plain }) => {
    const el = document.querySelectorAll('.ProseMirror')[1];
    el.focus();
    const dt = new DataTransfer();
    dt.setData('text/html', html);
    dt.setData('text/plain', plain);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { html, plain });
  await sleep(3000);
}

async function pasteViaClipboard() {
  await page.evaluate(async ({ html, plain }) => {
    const item = new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([plain], { type: 'text/plain' }),
    });
    await navigator.clipboard.write([item]);
  }, { html, plain });
  await page.locator('.ProseMirror').nth(1).click({ timeout: 8000 }).catch(() => {});
  await sleep(300);
  await page.keyboard.press('Control+V');
  await sleep(3000);
}

function inspect() {
  return page.evaluate(() => {
    const el = document.querySelectorAll('.ProseMirror')[1];
    const kids = [...el.children];
    return {
      chars: (el.innerText || '').replace(/\s+/g, '').length,
      imgs: el.querySelectorAll('img').length,
      cdnImgs: [...el.querySelectorAll('img')].filter((i) => (i.getAttribute('src') || '').includes('mmbiz.qpic.cn')).length,
      nodes: el.querySelectorAll('p,section,h1,h2,h3,ul,ol,blockquote').length,
      topKids: kids.length,
      kidTags: kids.slice(0, 8).map((c) => `${c.tagName}${c.querySelectorAll(':scope>section').length ? '+' + c.querySelectorAll(':scope>section').length : ''}:${(c.innerText || '').replace(/\s+/g, '').slice(0, 14)}`),
    };
  });
}

await pasteViaEvent();
let st = await inspect();
log('粘贴(event):', JSON.stringify(st));
report.paste1 = st;

if (st.chars < expectPlain * 0.85) {
  log('字数不足，改用系统剪贴板重试…');
  await page.keyboard.press('Control+A');
  await sleep(200);
  await page.keyboard.press('Delete');
  await sleep(500);
  await clearOverlays();
  await pasteViaClipboard();
  st = await inspect();
  log('粘贴(clipboard):', JSON.stringify(st));
  report.paste2 = st;
}

report.bodyChars = st.chars;
report.bodyImgs = st.cdnImgs;
report.pasteOk = st.chars >= expectPlain * 0.85 && st.cdnImgs >= 3;

await page.screenshot({ path: HTML_FILE.replace(/\.draft\.wx\.html$/, '.paste.png'), fullPage: false }).catch(() => {});

if (!report.pasteOk) {
  log('粘贴未达标，不保存，退出');
  const dumpPath = HTML_FILE.replace(/\.draft\.wx\.html$/, '.paste-fail.html');
  const inner = await page.evaluate(() => document.querySelectorAll('.ProseMirror')[1].innerHTML);
  writeFileSync(dumpPath, inner, 'utf-8');
  log('正文实际内容已 dump →', dumpPath);
  writeFileSync(HTML_FILE.replace(/\.draft\.wx\.html$/, '.paste.json'), JSON.stringify(report, null, 2), 'utf-8');
  await ctx.close();
  process.exit(3);
}
report.steps.push('粘贴达标');

// ── 保存草稿 ──
if (DRY) {
  log('dry-run：不保存');
  report.ok = true;
  writeFileSync(HTML_FILE.replace(/\.draft\.wx\.html$/, '.paste.json'), JSON.stringify(report, null, 2), 'utf-8');
  await ctx.close();
  process.exit(0);
}

const respP = page.waitForResponse(
  (r) => /cgi-bin\/(operate_appmsg|appmsg)/.test(r.url()) && r.request().method() === 'POST',
  { timeout: 60000 }
).catch(() => null);
await page.locator('text=保存为草稿').first().click({ timeout: 8000 }).catch((e) => log('点保存异常:', e.message.slice(0, 80)));
const resp = await respP;
await sleep(2500);

if (resp) {
  let body = '';
  try { body = await resp.text(); } catch { /* noop */ }
  writeFileSync(HTML_FILE.replace(/\.draft\.wx\.html$/, '.save-response.json'), body, 'utf-8');
  const okRet = /"ret":\s*0/.test(body);
  report.saved = okRet;
  log(`保存响应 ${resp.status()}${okRet ? '（ret=0）' : ''}`);
  try {
    const j = JSON.parse(body);
    report.appMsgId = String(j.appMsgId || '');
    const fc = Array.isArray(j.filter_content_html) ? j.filter_content_html.map((x) => x.content || '').join('') : '';
    if (fc) {
      const countDecl = (s) => (s.match(/[a-z-]+\s*:\s*[^;"]+;/gi) || []).length;
      report.styleSurvival = {
        sent: countDecl(html), back: countDecl(fc),
        ratio: Math.round((countDecl(fc) / countDecl(html)) * 100),
        imgsBack: (fc.match(/<img/g) || []).length,
        widthPctBack: (fc.match(/width:100%/g) || []).length,
        textIndentBack: (fc.match(/text-indent/g) || []).length,
        skewBack: (fc.match(/skewX\(-18deg\)/g) || []).length,
      };
      log('服务端清洗后:', JSON.stringify(report.styleSurvival));
    }
  } catch { /* noop */ }
}

// ── 重开核对 ──
if (report.appMsgId) {
  const checkUrl = `${MP}/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&type=10&appmsgid=${report.appMsgId}&token=${session.token}&lang=zh_CN`;
  await page.goto(checkUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await page.waitForSelector('.ProseMirror', { timeout: 30000 }).catch(() => {});
  await sleep(5000);
  const vs = await page.evaluate(() => {
    const t = document.querySelectorAll('.ProseMirror')[0];
    const b = document.querySelectorAll('.ProseMirror')[1];
    const d = document.querySelector('#js_description');
    return {
      title: t ? (t.innerText || '').replace(/\s+/g, '') : '',
      bodyChars: b ? (b.innerText || '').replace(/\s+/g, '').length : 0,
      imgs: b ? [...b.querySelectorAll('img')].filter((i) => (i.getAttribute('src') || '').startsWith('http')).length : 0,
      digest: d ? (d.value || '').slice(0, 40) : '',
      indentOk: b ? [...b.querySelectorAll('p')].filter((p) => getComputedStyle(p).textIndent === '30px').length : 0,
      skewOk: b ? [...b.querySelectorAll('span')].filter((s) => /matrix\(1, 0, -0\.32492/.test(getComputedStyle(s).transform)).length : 0,
    };
  });
  report.verifiedState = vs;
  report.verified = vs.title === report.titleFilled && Math.abs(vs.bodyChars - st.chars) < 40 && vs.imgs >= 3;
  await page.screenshot({ path: HTML_FILE.replace(/\.draft\.wx\.html$/, '.verified.png'), fullPage: false }).catch(() => {});
  log('重开核对:', JSON.stringify(vs), '→', report.verified ? '一致' : '不一致');
}

report.ok = report.pasteOk && report.saved && report.verified;
writeFileSync(HTML_FILE.replace(/\.draft\.wx\.html$/, '.paste.json'), JSON.stringify(report, null, 2), 'utf-8');
await ctx.close();

console.log('\n' + JSON.stringify({
  ok: report.ok, appMsgId: report.appMsgId || '-',
  title: report.titleFilled,
  body: `${report.bodyChars}/${expectPlain} 字`, imgs: report.bodyImgs,
  saved: report.saved, verified: report.verified,
  styleSurvival: report.styleSurvival,
}, null, 2));
if (!report.ok) process.exitCode = 2;
