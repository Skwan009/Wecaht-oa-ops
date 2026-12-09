/**
 * analytics.mjs — 环节⑤ 数据核验与归因（门 C）
 *
 * 用法：
 *   node scripts/analytics.mjs report                  # 拉最近 N 篇的口径数据，出日报
 *   node scripts/analytics.mjs report --days 30 --limit 20
 *   node scripts/analytics.mjs one --appmsgid 100000001 # 只核一篇
 *   node scripts/analytics.mjs attach --msgdata <msgdata.json> --card <选题卡.json>
 *                                                      # 外部已有数据，只做归因，不开浏览器
 *   node scripts/analytics.mjs probe                    # 诊断：看后台返回了哪些字段
 *
 * 七项指标（口径固定，换指标等于换标准）：
 *   1 阅读量       2 完读率      3 分享数（含转发）
 *   4 收藏数       5 在看数      6 涨粉数      7 留言数
 *
 * 归因纪律（规格书第 3.4 节）：
 *   - 同域 ≥6 篇才归因，单篇结论一律不写
 *   - 归因窗口 7 天，超窗口数据记但标注「窗口外」
 *   - 一次性节日/事故类异常单独标异常，不并进归因样本
 */

import { writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, resolve } from 'path';
import { loadPlaywright, resolveAccountPaths } from './deps.mjs';
import { inspectMpResponse } from './lib/mp-session.mjs';
import {
  PATHS,
  ensureDirs,
  readJson,
  writeJson,
  today,
  daysBetween,
  parseArgs,
  emit,
  log,
} from './ops-data.mjs';
import { loadConfig } from './config.mjs';

const CFG = loadConfig();
const MP = 'https://mp.weixin.qq.com';
const _accountIdx = process.argv.indexOf('--account');
const ACCOUNT = _accountIdx > -1 && process.argv[_accountIdx + 1] ? process.argv[_accountIdx + 1] : 'default';
const ACC_PATHS = resolveAccountPaths(ACCOUNT);
const SESSION_FILE = ACC_PATHS.sessionFile;
const PROFILE_DIR = ACC_PATHS.profileDir;
const ATTRIBUTION_MIN = CFG.attribution.minSamples; // 同域最少样本数才归因
const ATTRIBUTION_WINDOW = CFG.attribution.windowDays; // 归因窗口天数

const METRIC_KEYS = [
  { key: 'readCount', label: '阅读量' },
  { key: 'finishRate', label: '完读率' },
  { key: 'shareCount', label: '分享数' },
  { key: 'favCount', label: '收藏数' },
  { key: 'likeCount', label: '在看数' },
  { key: 'subCount', label: '涨粉数' },
  { key: 'commentCount', label: '留言数' },
];

// ─────────────────────────── 数据获取 ───────────────────────────

function loadSession() {
  if (!existsSync(SESSION_FILE)) return null;
  const s = readJson(SESSION_FILE);
  return s && s.ok && s.token ? s : null;
}

/**
 * 在已登录页里直接用页面 fetch 打数据接口。
 * 个人订阅号没有 API 权限，但浏览器里有会话，页内 fetch 等价于用户点开页面看数据。
 *
 * 注意：必须传**函数**，不能传字符串。Playwright 的 evaluate 收到字符串时
 * 会当表达式求值且返回 undefined，拿不到结果（这里踩过）。
 */
const FETCH_SCRIPT = async ({ url, method }) => {
  const r = await fetch(url, {
    method: method || 'GET',
    credentials: 'include',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  return { status: r.status, json, head: text.slice(0, 500) };
};

async function withPage(fn, { headful = false } = {}) {
  const session = loadSession();
  if (!session) throw new Error(`缺登录态：${SESSION_FILE}，先跑 node scripts/login.mjs`);
  const { chromium } = loadPlaywright({ required: true });
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: !headful,
    viewport: { width: 1440, height: 960 },
    locale: 'zh-CN',
    args: ['--disable-blink-features=AutomationControlled'],
  });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    // 先落到首页把会话激活（token 与 cookie 需在同一来源下才带得动）
    await page.goto(`${MP}/cgi-bin/home?t=home/index&lang=zh_CN&token=${session.token}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    }).catch(() => {});
    await page.waitForTimeout(3000);
    const finalUrl = page.url();
    if (/\/cgi-bin\/login|\/cgi-bin\/bizlogin/.test(finalUrl)) {
      throw new Error('登录态已失效，重跑 node scripts/login.mjs');
    }
    return await fn({ page, session });
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** 拉图文列表（含基础阅读数），entry=4 是图文消息 */
async function fetchArticleList(page, session, { count = 20, offset = 0 } = {}) {
  // 用最朴素的分页接口：加日期参数反而会被后端忽略，不如不加
  const url =
    `${MP}/cgi-bin/appmsg?action=list_ex&begin=${offset}&count=${count}` +
    `&type=9&token=${session.token}&lang=zh_CN&f=json&ajax=1`;
  const r = await page.evaluate(FETCH_SCRIPT, { url });
  return r || { status: 0, json: null, head: '' };
}

/** 单篇数据（msgData / appmsg 详情接口，字段因版本而异） */
async function fetchOneArticle(page, session, appMsgId) {
  const candidates = [
    `${MP}/cgi-bin/appmsg?action=statistics&appmsgid=${appMsgId}&token=${session.token}&lang=zh_CN&f=json`,
    `${MP}/cgi-bin/appmsgstat?action=get_total&appmsgid=${appMsgId}&token=${session.token}&lang=zh_CN&f=json`,
    `${MP}/cgi-bin/appmsg?action=get_appmsg_stat&appmsgid=${appMsgId}&token=${session.token}&lang=zh_CN&f=json`,
  ];
  const results = [];
  for (const url of candidates) {
    const r = await page.evaluate(FETCH_SCRIPT, { url });
    results.push({ url: url.split('?')[0], status: r.status, json: r.json, head: r.head });
    if (r.json && (r.json.base_resp?.ret === 0 || r.json.app_msg_stat)) break;
  }
  return results;
}

/**
 * 把后台返回的原始数字映射成七项指标。
 * 微信各版本字段名不统一，这里做多别名兼容；找不到就标 null 而不是猜 0。
 */
function normalizeMetrics(raw = {}) {
  const pick = (...keys) => {
    for (const k of keys) {
      const v = raw[k] ?? raw?.app_msg_stat?.[k] ?? raw?.stat?.[k];
      if (v !== undefined && v !== null && v !== '') return Number(v);
    }
    return null;
  };
  const read = pick('read_num', 'readCount', 'int_page_read_count', 'total_read');
  const finish = pick('finish_rate', 'finishRate', 'read_finish_rate');
  return {
    readCount: read,
    // 完读率有些版本给百分比 0-100，有些给 0-1
    finishRate: finish === null ? null : finish > 1 ? Number((finish / 100).toFixed(4)) : Number(finish.toFixed(4)),
    shareCount: pick('share_num', 'shareCount', 'share_appmsg_mid_num', 'forward_num'),
    favCount: pick('fav_num', 'favCount', 'like_num_total', 'add_to_fav_num'),
    likeCount: pick('like_num', 'likeCount', 'zan_num', 'old_like_num'),
    subCount: pick('sub_num', 'subCount', 'new_fans_num', 'subscribe_num'),
    commentCount: pick('comment_num', 'commentCount', 'comment_count'),
  };
}

const ALL_NULL = (m) => METRIC_KEYS.every((k) => m[k.key] === null);

// ─────────────────────────── 日报 ───────────────────────────

function buildDailyReport(rows, history, { date = today() } = {}) {
  const withData = rows.filter((r) => !ALL_NULL(r.metrics));
  const missing = rows.filter((r) => ALL_NULL(r.metrics));

  // 按域聚合
  const byDomain = {};
  for (const r of withData) {
    const d = r.domain || '未标注';
    byDomain[d] = byDomain[d] || { domain: d, count: 0, readSum: 0, shareSum: 0, likeSum: 0, finishAvg: [], items: [] };
    const b = byDomain[d];
    b.count++;
    if (r.metrics.readCount !== null) b.readSum += r.metrics.readCount;
    if (r.metrics.shareCount !== null) b.shareSum += r.metrics.shareCount;
    if (r.metrics.likeCount !== null) b.likeSum += r.metrics.likeCount;
    if (r.metrics.finishRate !== null) b.finishAvg.push(r.metrics.finishRate);
    b.items.push(r.title);
  }

  const domainStats = Object.values(byDomain).map((b) => ({
    domain: b.domain,
    count: b.count,
    avgRead: b.count ? Math.round(b.readSum / b.count) : null,
    avgShare: b.count ? Number((b.shareSum / b.count).toFixed(1)) : null,
    avgLike: b.count ? Number((b.likeSum / b.count).toFixed(1)) : null,
    avgFinishRate: b.finishAvg.length
      ? Number((b.finishAvg.reduce((a, c) => a + c, 0) / b.finishAvg.length).toFixed(4))
      : null,
    attributionReady: b.count >= ATTRIBUTION_MIN,
    attributionHint:
      b.count >= ATTRIBUTION_MIN
        ? `样本 ${b.count} 篇，达到归因门槛（≥${ATTRIBUTION_MIN}）`
        : `样本 ${b.count} 篇，还差 ${ATTRIBUTION_MIN - b.count} 篇才能归因，此域不要下结论`,
    titles: b.items,
  }));

  const outWindow = withData.filter((r) => {
    if (!r.date) return false;
    const gap = daysBetween(r.date, date);
    return gap !== null && gap > ATTRIBUTION_WINDOW;
  });

  // 高完读与高转发拆解（仅基于有效数据行，用于观察结构特征）
  const topFinish = withData
    .filter((r) => r.finishRate !== null && r.finishRate !== undefined)
    .sort((a, b) => Number(b.finishRate) - Number(a.finishRate))
    .slice(0, 3)
    .map((r) => ({ title: r.title, domain: r.domain || '未归域', finishRate: r.finishRate, readCount: r.readCount }));

  const topShare = withData
    .filter((r) => Number(r.readCount || 0) > 0 && r.shareCount !== null && r.shareCount !== undefined)
    .map((r) => ({
      title: r.title,
      domain: r.domain || '未归域',
      shareCount: Number(r.shareCount),
      readCount: Number(r.readCount),
      shareRate: Number((Number(r.shareCount) / Number(r.readCount)).toFixed(4)),
    }))
    .sort((a, b) => b.shareRate - a.shareRate || b.shareCount - a.shareCount)
    .slice(0, 3);

  // 下周选题建议（严守归因门槛：仅对 attributionReady 的域下策略结论）
  const readyDomains = domainStats.filter((d) => d.attributionReady);
  const nextWeekSuggestions = [];
  if (readyDomains.length) {
    const byRead = [...readyDomains].sort((a, b) => (b.avgRead || 0) - (a.avgRead || 0));
    const best = byRead[0];
    nextWeekSuggestions.push(
      `优先加码「${best.domain}」（样本 ${best.count} 篇，均阅读 ${best.avgRead ?? '-'}，可轮换新落点深挖）`
    );
    for (const d of readyDomains) {
      if (d.avgFinishRate !== null && d.avgFinishRate < 0.35) {
        nextWeekSuggestions.push(`「${d.domain}」均完读率 ${(d.avgFinishRate * 100).toFixed(1)}% 偏低，建议压缩前 3 段铺垫、前置结论与数字算账`);
      }
      if (d.avgRead && d.avgShare !== null && d.avgShare / d.avgRead >= 0.03) {
        nextWeekSuggestions.push(`「${d.domain}」转发率较强（均分享 ${d.avgShare}），适合持续强化对比清单/避坑速查类干货`);
      }
    }
  } else {
    nextWeekSuggestions.push(`当前尚无单域满 ${ATTRIBUTION_MIN} 篇有效样本，下周优先按域冷却表补齐核心域样本后再做方向倾斜`);
  }

  return {
    date,
    dataRoot: PATHS.root,
    totalRows: rows.length,
    withData: withData.length,
    missingData: missing.length,
    attributionMin: ATTRIBUTION_MIN,
    attributionWindow: ATTRIBUTION_WINDOW,
    domainStats,
    highlights: { topFinish, topShare },
    nextWeekSuggestions,
    outOfWindow: outWindow.map((r) => ({ title: r.title, date: r.date })),
    anomalies: rows.filter((r) => r.anomaly).map((r) => ({ title: r.title, reason: r.anomaly })),
    warnings: [
      missing.length ? `${missing.length} 篇没抓到数据，不要用 0 当真实值。跑 probe 看后台返回字段` : null,
      withData.length && withData.length < ATTRIBUTION_MIN
        ? `本次样本 ${withData.length} 篇，少于归因门槛 ${ATTRIBUTION_MIN}，任何「哪种选题更好」的结论都不可写`
        : null,
      outWindow.length ? `${outWindow.length} 篇超过 ${ATTRIBUTION_WINDOW} 天归因窗口，数据仅存档` : null,
    ].filter(Boolean),
  };
}

function renderMarkdown(report) {
  const L = [];
  L.push(`# 数据日报 ${report.date}`);
  L.push('');
  L.push(`样本 ${report.withData}/${report.totalRows} 篇有数据，归因门槛 ≥${report.attributionMin} 篇，窗口 ${report.attributionWindow} 天。`);
  L.push('');
  L.push('## 分域统计');
  L.push('');
  L.push('| 域 | 篇数 | 均阅读 | 均分享 | 均在看 | 均完读率 | 能否归因 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const d of report.domainStats) {
    L.push(
      `| ${d.domain} | ${d.count} | ${d.avgRead ?? '-'} | ${d.avgShare ?? '-'} | ${d.avgLike ?? '-'} | ${
        d.avgFinishRate === null ? '-' : (d.avgFinishRate * 100).toFixed(2) + '%'
      } | ${d.attributionReady ? '可以' : '不行'} |`
    );
  }
  L.push('');
  for (const d of report.domainStats) {
    L.push(`- **${d.domain}**：${d.attributionHint}`);
  }
  if (report.highlights?.topFinish?.length || report.highlights?.topShare?.length) {
    L.push('');
    L.push('## 高完读 / 高转发特征观察');
    L.push('');
    if (report.highlights.topFinish.length) {
      L.push('**完读率靠前**：');
      for (const x of report.highlights.topFinish) {
        L.push(`- 《${x.title}》（${x.domain}）：完读 ${(Number(x.finishRate) * 100).toFixed(1)}%，阅读 ${x.readCount ?? '-'}`);
      }
    }
    if (report.highlights.topShare.length) {
      L.push('**分享率靠前**：');
      for (const x of report.highlights.topShare) {
        L.push(`- 《${x.title}》（${x.domain}）：分享率 ${(x.shareRate * 100).toFixed(2)}%（${x.shareCount}/${x.readCount}）`);
      }
    }
  }
  if (report.nextWeekSuggestions?.length) {
    L.push('');
    L.push('## 下周选题建议');
    L.push('');
    for (const s of report.nextWeekSuggestions) L.push(`- ${s}`);
  }
  if (report.warnings.length) {
    L.push('');
    L.push('## 注意');
    L.push('');
    for (const w of report.warnings) L.push(`- ${w}`);
  }
  if (report.anomalies.length) {
    L.push('');
    L.push('## 异常样本（不并进归因）');
    L.push('');
    for (const a of report.anomalies) L.push(`- ${a.title}：${a.reason}`);
  }
  L.push('');
  return L.join('\n');
}

// ─────────────────────────── 子命令 ───────────────────────────

async function cmdReport(opts) {
  ensureDirs();
  const limit = Number(opts.limit || 20);
  const days = Number(opts.days || 7);

  let rows = [];
  const fetchErrors = [];
  try {
    rows = await withPage(async ({ page, session }) => {
      const list = await fetchArticleList(page, session, { count: limit, offset: 0 });
      const verdict = inspectMpResponse(list);
      if (!verdict.ok) {
        fetchErrors.push(verdict.reason);
        return [];
      }
      const items = list.json.app_msg_list || list.json.appmsg_list || list.json.list || [];
      const out = [];
      for (const it of items.slice(0, limit)) {
        const id = String(it.appmsgid || it.app_msg_id || it.msgid || '');
        const base = {
          appMsgId: id,
          title: it.title || '',
          date: it.create_time ? new Date(Number(it.create_time) * 1000).toISOString().slice(0, 10) : '',
          domain: '',
          angle: '',
          metrics: normalizeMetrics(it),
        };
        if (id) {
          const detail = await fetchOneArticle(page, session, id);
          const ok = detail.find((d) => d.json);
          if (ok) base.rawDetail = ok.json;
          const detailed = normalizeMetrics(ok?.json || {});
          base.metrics = { ...base.metrics, ...Object.fromEntries(Object.entries(detailed).filter(([, v]) => v !== null)) };
        }
        out.push(base);
      }
      return out;
    }, { headful: Boolean(opts.headful) });
  } catch (e) {
    emit({ ok: false, error: e.message, hint: '先跑 node scripts/login.mjs 刷新会话，或加 --headful 盯流程' }, 1);
    return;
  }

  // 用历史索引补 domain/angle
  const history = readJson(PATHS.history, { items: [] });
  for (const r of rows) {
    const hit = (history.items || []).find((h) => String(h.appMsgId) === String(r.appMsgId));
    if (hit) {
      r.domain = hit.domain || '';
      r.angle = hit.angle || '';
      if (!r.date) r.date = hit.date;
    }
  }

  const report = buildDailyReport(rows, history, { date: opts.date || today() });
  if (fetchErrors.length) report.fetchErrors = fetchErrors;

  const mdPath = join(PATHS.reports, `${report.date}.md`);
  const jsonPath = join(PATHS.reports, `${report.date}.json`);
  writeFileSync(mdPath, renderMarkdown(report), 'utf-8');
  writeJson(jsonPath, { ...report, rows });
  log(`日报已写入 ${mdPath}`);

  emit({
    ok: true,
    report: mdPath,
    raw: jsonPath,
    withData: report.withData,
    totalRows: report.totalRows,
    attributionReady: report.domainStats.filter((d) => d.attributionReady).map((d) => d.domain),
    warnings: report.warnings,
    fetchErrors: fetchErrors.length ? fetchErrors : undefined,
  });
}

async function cmdOne(opts) {
  const id = opts.appmsgid || opts['app-msg-id'];
  if (!id) {
    emit({ ok: false, error: '缺 --appmsgid' }, 1);
    return;
  }
  try {
    const detail = await withPage(async ({ page, session }) => fetchOneArticle(page, session, id), {
      headful: Boolean(opts.headful),
    });
    emit({ ok: true, appMsgId: id, metrics: normalizeMetrics(detail.find((d) => d.json)?.json || {}), candidates: detail });
  } catch (e) {
    emit({ ok: false, error: e.message }, 1);
  }
}

async function cmdProbe(opts) {
  try {
    const out = await withPage(async ({ page, session }) => {
      const list = await fetchArticleList(page, session, { count: 5, offset: 0 });
      const verdict = inspectMpResponse(list);
      return {
        tokenPrefix: String(session.token).slice(0, 6) + '…',
        listStatus: list.status,
        ret: verdict.ret,
        sessionExpired: verdict.sessionExpired,
        verdictOk: verdict.ok,
        reason: verdict.reason,
        listHead: list.head,
        listKeys: list.json ? Object.keys(list.json) : [],
        firstItemKeys: list.json ? Object.keys((list.json.app_msg_list || [])[0] || {}) : [],
      };
    }, { headful: Boolean(opts.headful) });
    if (!out.verdictOk) {
      emit({
        ok: false,
        sessionExpired: out.sessionExpired,
        error: out.reason,
        probe: out,
        next: out.sessionExpired
          ? `请重新扫码登录：node scripts/cli.mjs login${ACCOUNT !== 'default' ? ` --account ${ACCOUNT}` : ''}`
          : undefined,
      }, 1);
      return;
    }
    emit({ ok: true, probe: out, hint: '把 firstItemKeys 里的读数字段名反馈进 normalizeMetrics' });
  } catch (e) {
    emit({ ok: false, error: e.message }, 1);
  }
}

function cmdAttach(opts) {
  const rawPath = opts.msgdata;
  if (!rawPath || !existsSync(rawPath)) {
    emit({ ok: false, error: `缺 --msgdata <文件>` }, 1);
    return;
  }
  ensureDirs();
  const raw = readJson(rawPath, []);
  const arr = Array.isArray(raw) ? raw : raw.app_msg_list || raw.list || [raw.app_msg_stat || raw];
  const rows = arr.map((it) => ({
    appMsgId: String(it.appmsgid || it.app_msg_id || it.msgid || ''),
    title: it.title || '',
    date: it.create_time ? new Date(Number(it.create_time) * 1000).toISOString().slice(0, 10) : it.date || '',
    domain: it.domain || '',
    angle: it.angle || '',
    metrics: normalizeMetrics(it),
  }));
  const history = readJson(PATHS.history, { items: [] });
  for (const r of rows) {
    const hit = (history.items || []).find((h) => String(h.appMsgId) === String(r.appMsgId));
    if (hit) {
      r.domain = r.domain || hit.domain || '';
      r.angle = r.angle || hit.angle || '';
    }
  }
  const report = buildDailyReport(rows, history, { date: opts.date || today() });
  const mdPath = join(PATHS.reports, `${report.date}.md`);
  writeFileSync(mdPath, renderMarkdown(report), 'utf-8');
  writeJson(join(PATHS.reports, `${report.date}.json`), { ...report, rows });
  emit({ ok: true, report: mdPath, withData: report.withData, warnings: report.warnings });
}

// ─────────────────────────── 入口 ───────────────────────────

const argv = process.argv.slice(2);
const sub = argv[0] || 'report';
const opts = parseArgs(argv.slice(1), { headful: 'bool' });

switch (sub) {
  case 'report':
    await cmdReport(opts);
    break;
  case 'one':
    await cmdOne(opts);
    break;
  case 'probe':
    await cmdProbe(opts);
    break;
  case 'attach':
    cmdAttach(opts);
    break;
  default:
    emit(
      {
        ok: false,
        error: '未知子命令',
        usage: [
          'node scripts/analytics.mjs report [--limit 20] [--days 7] [--date 2026-10-31] [--headful]',
          'node scripts/analytics.mjs one --appmsgid 100000001 [--headful]',
          'node scripts/analytics.mjs probe [--headful]',
          'node scripts/analytics.mjs attach --msgdata <json> [--date YYYY-MM-DD]',
        ],
      },
      1
    );
}
