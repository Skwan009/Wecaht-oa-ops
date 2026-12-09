/**
 * lib/mp-session.mjs — 微信公众号后台会话、页内 fetch 与 base_resp.ret 统一守卫层
 *
 * 解决什么：
 *   1. 微信后台会话过期时依然返回 HTTP 200，只在 JSON 里写 {"base_resp":{"ret":200003,"err_msg":"invalid session"}}。
 *   2. 抽离统一守卫 assertMpResponse / isSessionInvalid，让 analytics / comments / doctor 共用一套逻辑，
 *      彻底杜绝把过期会话静默当成「0 条数据」的误报。
 */

import { existsSync } from 'fs';
import { loadPlaywright, resolveAccountPaths } from '../deps.mjs';
import { readJson } from '../ops-data.mjs';

export const MP_ORIGIN = 'https://mp.weixin.qq.com';

/** 微信后台常见会话失效错误码 */
const SESSION_EXPIRED_RETS = new Set([200003, 200040, -1, 10001]);

/**
 * 统一解析微信后台返回体中的 base_resp.ret，判断是否会话过期或接口报错。
 */
export function inspectMpResponse(res) {
  const status = Number(res?.status || 0);
  const json = res?.json || null;
  const head = String(res?.head || '');
  const ret = json?.base_resp?.ret ?? json?.ret ?? null;
  const errMsg = String(json?.base_resp?.err_msg ?? json?.err_msg ?? '');

  const sessionExpired =
    (ret !== null && SESSION_EXPIRED_RETS.has(Number(ret)) && /invalid\s*session|session|login|expired/i.test(errMsg || head)) ||
    Number(ret) === 200003 ||
    Number(ret) === 200040 ||
    /invalid session|请重新登录|扫码登录/i.test(head);

  const ok = status === 200 && !sessionExpired && (ret === null || Number(ret) === 0);
  return {
    ok,
    status,
    ret,
    errMsg,
    sessionExpired,
    reason: sessionExpired
      ? `公众号登录态已失效（ret=${ret ?? 'N/A'} ${errMsg || 'invalid session'}），请重新运行登录`
      : !ok
      ? `后台接口异常（HTTP ${status}, ret=${ret ?? 'N/A'}, msg=${errMsg || head.slice(0, 80)}）`
      : 'ok',
  };
}

/** 供 page.evaluate 使用的页内 fetch 函数（必须是函数字面量，不能传字符串） */
export const MP_FETCH_SCRIPT = async ({ url, method, body }) => {
  const opts = {
    method: method || 'GET',
    credentials: 'include',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  };
  if (body) {
    opts.headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    opts.body = body;
  }
  const r = await fetch(url, opts);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, head: text.slice(0, 500) };
};

/**
 * 在已登录的持久化浏览器上下文中执行回调（自动受 deps.mjs Profile 并发锁保护）。
 */
export async function withMpSessionPage({ account = 'default', headful = false } = {}, fn) {
  const acc = resolveAccountPaths(account);
  if (!existsSync(acc.sessionFile)) {
    const cmd = `node scripts/cli.mjs login${account !== 'default' ? ` --account ${account}` : ''}`;
    throw new Error(`缺登录态：${acc.sessionFile}，请先运行 ${cmd}`);
  }
  const session = readJson(acc.sessionFile);
  if (!session || !session.ok || !session.token) {
    throw new Error(`登录态文件无效：${acc.sessionFile}，请重新扫码登录`);
  }

  const { chromium } = loadPlaywright({ required: true });
  const ctx = await chromium.launchPersistentContext(acc.profileDir, {
    headless: !headful,
    viewport: { width: 1280, height: 860 },
    locale: 'zh-CN',
  });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto(`${MP_ORIGIN}/cgi-bin/home?t=home/index&lang=zh_CN&token=${session.token}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    return await fn({ page, token: session.token, session, acc });
  } finally {
    await ctx.close();
  }
}

/**
 * 轻量在线探活：真实调用一次后台列表接口（count=1），确认 token/cookie 未过期。
 */
export async function checkSessionOnline(account = 'default') {
  try {
    return await withMpSessionPage({ account, headful: false }, async ({ page, token }) => {
      const url = `${MP_ORIGIN}/cgi-bin/appmsgpublish?sub=list&begin=0&count=1&token=${token}&lang=zh_CN&f=json&ajax=1`;
      const res = await page.evaluate(MP_FETCH_SCRIPT, { url, method: 'GET' });
      const verdict = inspectMpResponse(res);
      return {
        ...verdict,
        tokenPrefix: String(token).slice(0, 6) + '…',
      };
    });
  } catch (e) {
    return {
      ok: false,
      sessionExpired: /登录态|invalid session/i.test(e.message),
      reason: e.message,
    };
  }
}
