/**
 * upload-wechat.mjs — 把本地图上传到公众号，拿到 mmbiz.qpic.cn 链接并回填 HTML
 *
 * 为什么必须做这一步：
 *   公众号正文只认自家域名的图（mmbiz.qpic.cn / mmbiz.qlogo.cn）。
 *   外链图、Base64、本地路径一律不显示，粘贴后得到的是空白框。
 *   个人订阅号没有 API 权限，所以只能借浏览器里已登录的会话去调后台接口。
 *
 * 两条通路（优先 A，失败自动降级 B）：
 *   A 页内 fetch 调 cgi-bin/uploadimg2cdn —— 快、不用找选择器
 *   B 打开素材库页，setInputFiles 走真实 UI 上传 —— 抗接口改版
 *
 * 登录态：
 *   用 playwright 持久化 profile（默认 .wechat-profile），扫码一次可长期复用。
 *   首次运行会打开有头浏览器，请在窗口里扫码；登录后 cookie 会留在 profile 里。
 *
 * 用法：
 *   # 首次/过期：有头登录
 *   node src/upload-wechat.mjs --login
 *
 *   # 上传并回填
 *   node src/upload-wechat.mjs --images out/long.images.json --inject out/long.wx.html
 *
 *   # 只检查登录态
 *   node src/upload-wechat.mjs --check
 *
 *   # 对接本地 mock 服务做自测（不需要公众号）
 *   node src/upload-wechat.mjs --mock --images out/imgtest.json
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { loadPlaywright } from './deps.mjs';

const { chromium } = loadPlaywright({ required: true });

const MP = 'https://mp.weixin.qq.com';
const UPLOAD_API = `${MP}/cgi-bin/uploadimg2cdn?lang=zh_CN&token=`;
const MATERIAL_PAGE = (token) => `${MP}/cgi-bin/appmsg?t=media/image_list&begin=0&count=10&token=${token}&lang=zh_CN`;

// ────────────────────────── 参数 ──────────────────────────

function parseArgs(argv) {
  const a = {
    login: false, check: false, mock: false,
    images: null, inject: null,
    profile: '.wechat-profile',
    pageUrl: null, endpoint: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--login') { a.login = true; continue; }
    if (k === '--check') { a.check = true; continue; }
    if (k === '--mock') { a.mock = true; continue; }
    if (k === '--images') { a.images = argv[++i]; continue; }
    if (k === '--inject') { a.inject = argv[++i]; continue; }
    if (k === '--profile') { a.profile = argv[++i]; continue; }
    if (k === '--page') { a.pageUrl = argv[++i]; continue; }
    if (k === '--endpoint') { a.endpoint = argv[++i]; continue; }
  }
  return a;
}

// ────────────────────────── 浏览器 ──────────────────────────

async function launch(a, headed) {
  const userDataDir = resolve(a.profile);
  mkdirSync(userDataDir, { recursive: true });
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: !headed,
    viewport: { width: 1280, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  return { ctx, page };
}

// ────────────────────────── 登录态与 token ──────────────────────────

/** 判断是否已登录：后台首页出现「新的创作」或 URL 带 token 即视为登录 */
async function getSession(page) {
  await page.goto(`${MP}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);

  const urlToken = new URL(page.url()).searchParams.get('token');
  const pageToken = await page.evaluate(() => {
    try {
      if (window.wx_t) return window.wx_t;
      if (window.wx && wx.commonData && wx.commonData.data && wx.commonData.data.t) return wx.commonData.data.t;
    } catch (e) { /* noop */ }
    return '';
  });
  const token = pageToken || urlToken || '';
  const loggedIn = Boolean(token) && !/loginpage|bizlogin/i.test(page.url());

  return { token, loggedIn, url: page.url() };
}

// ────────────────────────── 通路 A：页内 fetch ──────────────────────────

async function uploadViaFetch(page, items, endpointBase) {
  const results = [];
  for (const it of items) {
    const buf = readFileSync(it.output.path);
    const b64 = buf.toString('base64');
    const name = it.output.path.split(/[\\/]/).pop();

    const resp = await page.evaluate(
      async ({ b64, name, endpointBase }) => {
        try {
          const bin = atob(b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          const blob = new Blob([arr], { type: 'image/jpeg' });

          const fd = new FormData();
          fd.append('file', blob, name);
          fd.append('name', name);
          fd.append('type', 'image/jpeg');
          fd.append('size', String(blob.size));

          const r = await fetch(endpointBase, { method: 'POST', body: fd, credentials: 'include' });
          const text = await r.text();
          return { status: r.status, text };
        } catch (e) {
          return { status: 0, text: String(e && e.message) };
        }
      },
      { b64, name, endpointBase }
    );

    let url = '';
    let err = '';
    if (resp.status === 200) {
      try {
        const j = JSON.parse(resp.text);
        url = j.url || j.cdn_url || j.content_url || '';
        // 微信现在会返回 {"base_resp":{"ret":0},"errcode":-1} 这类"HTTP 200 但业务失败"的响应。
        // 只看 base_resp.ret 会把 errcode 的非 0 漏掉，必须在拿不到 url 时把 errcode 报出来。
        if (j.base_resp && j.base_resp.ret !== 0) {
          err = `ret=${j.base_resp.ret} ${j.base_resp.err_msg || ''}`;
        } else if (!url) {
          const ec = j.errcode !== undefined ? j.errcode : j.err_code;
          err = ec !== undefined && ec !== 0
            ? `errcode=${ec}${j.errmsg ? ' ' + j.errmsg : ''}（接口已不接受 FormData 直接 POST）`
            : `响应里没有 url 字段：${resp.text.slice(0, 120)}`;
        }
      } catch {
        // 非 JSON：可能是登录失效返回的 HTML
        if (/login|登录/i.test(resp.text)) err = '登录态失效';
        else err = `响应非 JSON：${resp.text.slice(0, 120)}`;
      }
    } else if (resp.status === 0) {
      err = resp.text;
    } else {
      err = `HTTP ${resp.status}`;
    }

    results.push({ file: it.output.path, url, err, ok: Boolean(url) && !err });
  }
  return results;
}

// ────────────────────────── 通路 B：UI 上传（兜底） ──────────────────────────

async function uploadViaUI(page, items, token) {
  const results = [];
  await page.goto(MATERIAL_PAGE(token), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  for (const it of items) {
    const captured = [];
    const onResp = async (r) => {
      const u = r.url();
      if (!/filetransfer|uploadimg2cdn|upload_material/i.test(u)) return;
      if (r.status() !== 200) return;
      try {
        const j = await r.json();
        const url = j.url || j.cdn_url || j.content_url || '';
        if (url) captured.push(url);
      } catch { /* 忽略非 JSON */ }
    };
    page.on('response', onResp);

    let ok = false;
    try {
      // 素材库页的「上传图片」隐藏 input；找不到就点按钮再找
      let input = await page.$('input[type="file"]');
      if (!input) {
        const btn = await page.$('text=上传图片');
        if (btn) {
          await btn.click();
          await page.waitForTimeout(800);
          input = await page.$('input[type="file"]');
        }
      }
      if (!input) throw new Error('页面上找不到 file input');
      await input.setInputFiles(it.output.path);
      // 等响应回来
      for (let t = 0; t < 30 && captured.length === 0; t++) await page.waitForTimeout(500);
      ok = captured.length > 0;
    } catch (e) {
      results.push({ file: it.output.path, url: '', err: String(e.message), ok: false });
      page.off('response', onResp);
      continue;
    }

    page.off('response', onResp);
    results.push({
      file: it.output.path,
      url: captured[0] || '',
      err: ok ? '' : '未捕获到上传响应',
      ok,
    });
  }
  return results;
}

// ────────────────────────── HTML 回填 ──────────────────────────

/**
 * 按顺序把 wx.html 里的本地 src 换成 mmbiz url。
 * 用「第 N 个 img」定位而不是按 src 字符串匹配 —— 同一张图可能在正文出现两次。
 */
function injectUrls(htmlPath, items, urls) {
  let html = readFileSync(htmlPath, 'utf-8');
  let i = 0;
  const before = [];
  html = html.replace(/<img\b[^>]*\bsrc="([^"]*)"[^>]*>/g, (tag, src) => {
    const n = i++;
    before.push(src);
    const url = urls[n];
    if (!url) return tag;
    return tag.replace(/src="[^"]*"/, `src="${url}"`);
  });

  const outPath = htmlPath.replace(/\.html$/, '.uploaded.html');
  const replaced = urls.filter(Boolean).length;
  // 一张都没替换成功时不要产出 .uploaded.html：这个文件名叫"已上传"，
  // 内容却全是本地路径，留着只会害下一个用它的人。
  if (replaced === 0) {
    return { outPath: null, replaced, total: i, before };
  }
  writeFileSync(outPath, html, 'utf-8');
  return { outPath, replaced, total: i, before };
}

// ────────────────────────── 主流程 ──────────────────────────

async function main() {
  const a = parseArgs(process.argv.slice(2));

  // ── 登录模式 ──
  if (a.login) {
    console.log('打开有头浏览器，请在弹出的窗口里扫码登录公众号后台。登录成功后窗口会在 3 分钟后自动关闭。');
    const { ctx, page } = await launch(a, true);
    await page.goto(`${MP}/`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    for (let t = 0; t < 180; t++) {
      await page.waitForTimeout(1000);
      const s = await getSession(page).catch(() => ({ loggedIn: false }));
      if (s.loggedIn && t > 5) {
        console.log(JSON.stringify({ ok: true, loggedIn: true, token: s.token.slice(0, 8) + '...', profile: resolve(a.profile) }, null, 2));
        await ctx.close();
        return;
      }
    }
    console.log(JSON.stringify({ ok: false, loggedIn: false, message: '3 分钟内未检测到登录' }, null, 2));
    await ctx.close();
    return;
  }

  // ── mock 模式：不需要公众号，验证上传链路 ──
  const isMock = a.mock;
  const pageUrl = a.pageUrl || (isMock ? 'http://127.0.0.1:8899/mock.html' : `${MP}/`);
  const endpoint = a.endpoint || (isMock ? 'http://127.0.0.1:8899/cgi-bin/uploadimg2cdn?lang=zh_CN&token=mocktoken' : null);

  if (!a.images) {
    console.error('需要 --images <清单.json>（由 image-pipeline.mjs 生成）');
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(a.images, 'utf-8'));
  const items = (manifest.items || []).filter((x) => x.output && x.output.path);
  if (!items.length) {
    console.log(JSON.stringify({ ok: true, message: '清单里没有待上传的图' }, null, 2));
    return;
  }

  const { ctx, page } = await launch(a, isMock ? false : false);

  let token = 'mocktoken';
  let loggedIn = true;
  if (!isMock) {
    const s = await getSession(page);
    token = s.token;
    loggedIn = s.loggedIn;
    if (a.check) {
      console.log(JSON.stringify({ ok: true, loggedIn, token: token ? token.slice(0, 8) + '...' : '', profile: resolve(a.profile) }, null, 2));
      await ctx.close();
      return;
    }
    if (!loggedIn) {
      console.log(JSON.stringify({
        ok: false, loggedIn: false,
        message: '未登录或登录态已过期。先跑：node src/upload-wechat.mjs --login',
      }, null, 2));
      await ctx.close();
      return;
    }
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
  } else {
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
  }

  // ── 通路 A ──
  const ep = endpoint || `${UPLOAD_API}${token}`;
  let results = await uploadViaFetch(page, items, ep);

  // ── 通路 B 兜底 ──
  let strategy = 'A:页内fetch';
  if (results.some((r) => !r.ok) && !isMock) {
    console.log('[warn] 通路 A 有失败项，降级到 UI 上传');
    // B 只补失败项，避免把已成功的图重复上传（重复上传会浪费素材库配额）
    const failedItems = items.filter((_, i) => !results[i] || !results[i].ok);
    const b = await uploadViaUI(page, failedItems, token);
    let bi = 0;
    results = results.map((r) => {
      if (r.ok) return r;
      const nb = b[bi++];
      // 两条通路都失败时，把 A 的原因也留在错误信息里，否则排错时看不到真实原因
      if (!nb || !nb.ok) {
        const aErr = r.err || '未知';
        const bErr = nb?.err || '未执行';
        return { ...r, err: `A:${aErr} | B:${bErr}` };
      }
      return nb;
    });
    strategy = 'B:UI上传';
  }

  const urls = results.map((r) => (r.ok ? r.url : ''));

  let injection = null;
  if (a.inject) {
    injection = injectUrls(a.inject, items, urls);
  }

  await ctx.close();

  const summary = {
    ok: results.every((r) => r.ok),
    strategy,
    uploaded: results.filter((r) => r.ok).length,
    total: results.length,
    results: results.map((r) => ({
      file: r.file.split(/[\\/]/).slice(-2).join('/'),
      ok: r.ok,
      url: r.url,
      err: r.err || undefined,
    })),
    injection,
  };
  console.log(JSON.stringify(summary, null, 2));

  if (!summary.ok) process.exitCode = 2;
}

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, error: String(e && e.message) }, null, 2));
  process.exit(1);
});
