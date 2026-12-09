/**
 * login.mjs — 扫码登录公众号后台，一次拿到「会话 + token + 编辑器真实结构」
 *
 * 为什么把两件事塞进一个脚本：
 *   扫码这一步必须人工。人工介入一次就要把能拿的信息全拿到，
 *   否则用户扫完还得再等一轮。所以登录成功后立刻：
 *     1. 保存 token / cookies（后续 headless 直接复用）
 *     2. 打开「新建图文」编辑器页，dump DOM 结构 + 网络请求
 *     3. 截图，供人眼确认后台长什么样
 *
 * 关键修复：
 *   旧 --login 实现里每秒 page.goto('/') 一次，等价于不停刷新登录页，
 *   二维码会被反复重建，人根本扫不上。这里改成只导航一次，之后纯轮询 URL/DOM。
 *
 * 用法：
 *   node scripts/login.mjs                        # 有头窗口 + 每 20s 导出一张二维码图
 *   node scripts/login.mjs --timeout 900          # 等更久
 *   WECHAT_LOGIN_HEADLESS=1 node scripts/login.mjs # 无头（只看导出的二维码图扫）
 *
 * 产物（默认 .calibration/）：
 *   qr.png          当前二维码截图
 *   session.json    token / url / cookies
 *   editor.png      新建图文页截图
 *   editor.json     编辑器结构 dump
 */

import { mkdirSync, writeFileSync } from 'fs';
import { resolve, join } from 'path';
import { loadPlaywright, resolveAccountPaths } from './deps.mjs';

const pw = loadPlaywright({ required: true });
const { chromium } = pw;

const MP = 'https://mp.weixin.qq.com';

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const ACCOUNT = arg('--account', 'default');
const ACC_PATHS = resolveAccountPaths(ACCOUNT);
const PROFILE = resolve(arg('--profile', ACC_PATHS.profileDir));
const OUT = resolve(arg('--out', ACC_PATHS.calibrationDir));
const WAIT_S = Number(arg('--timeout', '600'));
const HEADLESS = process.env.WECHAT_LOGIN_HEADLESS === '1';

mkdirSync(PROFILE, { recursive: true });
mkdirSync(OUT, { recursive: true });

const QR = join(OUT, 'qr.png');
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (...a) => console.log(stamp(), ...a);

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: HEADLESS,
  viewport: { width: 1280, height: 900 },
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  args: ['--disable-blink-features=AutomationControlled'],
});

const page = ctx.pages()[0] || (await ctx.newPage());

// 把后台的所有 cgi-bin 请求都记下来，编辑器上传接口就在里面
const reqLog = [];
page.on('request', (r) => {
  const u = r.url();
  if (/mp\.weixin\.qq\.com\/cgi-bin\//.test(u)) {
    reqLog.push({ m: r.method(), path: u.split('?')[0], q: u.split('?')[1] || '' });
  }
});

async function grabQr(tag) {
  try {
    const sels = [
      'img.login__type__container__scan__qrcode',
      '.login__type__container__scan__qrcode img',
      '.login__type__container__scan__qrcode',
      '.qrcode img',
    ];
    for (const s of sels) {
      const el = await page.$(s);
      if (el) {
        await el.screenshot({ path: QR });
        log(`已导出二维码(${tag}) → ${QR}`);
        return true;
      }
    }
    await page.screenshot({ path: QR });
    log(`未定位到二维码元素，导出整页(${tag}) → ${QR}`);
    return true;
  } catch (e) {
    log('导出二维码失败：', e.message);
    return false;
  }
}

function tokenOf(url) {
  try {
    return new URL(url).searchParams.get('token') || '';
  } catch {
    return '';
  }
}

// ── 1. 打开后台 ──
await page.goto(`${MP}/`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log('导航告警：', e.message));
await page.waitForTimeout(2500);
log('已打开：', page.url());
log('窗口模式：', HEADLESS ? '无头（请扫图）' : '有头（可直接扫窗口）');

// ── 2. 轮询登录，期间定时刷新二维码图 ──
let token = '';
let lastShot = 0;
const deadline = Date.now() + WAIT_S * 1000;
let firstShot = false;

while (Date.now() < deadline) {
  const url = page.url();
  let fromDom = '';
  try {
    fromDom = await page.evaluate(() => {
      try {
        if (window.wx_t) return window.wx_t;
        if (window.wx && wx.commonData && wx.commonData.data && wx.commonData.data.t) return wx.commonData.data.t;
      } catch (e) { /* noop */ }
      return '';
    });
  } catch { /* 页面切换中，忽略 */ }

  const t = fromDom || tokenOf(url);
  if (t) {
    token = t;
    break;
  }

  const now = Date.now();
  if (!firstShot) {
    await grabQr('首次');
    firstShot = true;
    lastShot = now;
  } else if (now - lastShot > 20000) {
    await grabQr('刷新');
    lastShot = now;
  }

  await page.waitForTimeout(1500);
}

if (!token) {
  const out = { ok: false, reason: `${WAIT_S}s 内未检测到登录`, url: page.url(), qr: QR };
  writeFileSync(join(OUT, 'session.json'), JSON.stringify(out, null, 2), 'utf-8');
  log('未登录，退出。');
  await ctx.close();
  process.exit(3);
}

log('登录成功，token =', token.slice(0, 6) + '…');

// ── 3. 保存会话 ──
const cookies = await ctx.cookies();
const session = {
  ok: true,
  token,
  homeUrl: page.url(),
  savedAt: new Date().toISOString(),
  profile: PROFILE,
  cookieCount: cookies.length,
};
writeFileSync(join(OUT, 'session.json'), JSON.stringify(session, null, 2), 'utf-8');

// ── 4. 摸编辑器结构（新建图文页） ──
const editorUrl =
  `${MP}/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10` +
  `&token=${token}&lang=zh_CN`;

let editorDump = { ok: false };
let ed = null;
try {
  ed = await ctx.newPage();
  ed.on('request', (r) => {
    const u = r.url();
    if (/mp\.weixin\.qq\.com\/cgi-bin\//.test(u)) {
      reqLog.push({ m: r.method(), path: u.split('?')[0], q: u.split('?')[1] || '' });
    }
  });
  await ed.goto(editorUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await ed.waitForTimeout(6000);
  log('编辑器已打开：', ed.url());

  const dom = await ed.evaluate(() => {
    const txt = (e) => (e.innerText || e.value || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return {
      url: location.href,
      title: document.title,
      iframes: [...document.querySelectorAll('iframe')].map((f) => ({
        id: f.id, name: f.name, src: (f.src || '').slice(0, 140),
      })),
      editables: [...document.querySelectorAll('[contenteditable="true"]')].map((e) => ({
        tag: e.tagName, id: e.id, cls: (e.className || '').toString().slice(0, 80),
        ph: e.getAttribute('data-placeholder') || e.getAttribute('placeholder') || '',
      })),
      inputs: [...document.querySelectorAll('input,textarea')].map((i) => ({
        tag: i.tagName, id: i.id, name: i.name, type: i.type,
        ph: i.placeholder || '', cls: (i.className || '').toString().slice(0, 60),
      })).slice(0, 80),
      buttons: [...document.querySelectorAll('button,a.btn,.weui-desktop-btn,.js_btn')]
        .map((b) => ({ t: txt(b), id: b.id || '', cls: (b.className || '').toString().slice(0, 50) }))
        .filter((b) => b.t)
        .slice(0, 120),
    };
  });

  const frames = ed.frames().map((f) => ({ name: f.name(), url: (f.url() || '').slice(0, 120) }));
  const ups = reqLog.filter((r) => /upload|filetransfer|material/i.test(r.path));

  editorDump = { ok: true, ...dom, frames, uploadCandidates: ups };
  await ed.screenshot({ path: join(OUT, 'editor.png'), fullPage: false });
  log('编辑器截图 →', join(OUT, 'editor.png'));
} catch (e) {
  editorDump = { ok: false, error: e.message };
  log('摸编辑器失败：', e.message);
}

writeFileSync(join(OUT, 'editor.json'), JSON.stringify(editorDump, null, 2), 'utf-8');
writeFileSync(join(OUT, 'requests.json'), JSON.stringify(reqLog, null, 2), 'utf-8');

log('完成。产物目录：', OUT);
await ctx.close();

console.log(JSON.stringify({
  ok: true,
  token: token.slice(0, 6) + '…',
  out: OUT,
  editor: editorDump.ok ? '已 dump' : '失败',
  uploadCandidates: (editorDump.uploadCandidates || []).length,
}, null, 2));
