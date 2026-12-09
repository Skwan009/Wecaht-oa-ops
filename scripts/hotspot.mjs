#!/usr/bin/env node
/**
 * hotspot.mjs — 站外多源热点选题雷达（零依赖，内置公开热榜抓取 + 赛道自动匹配）
 *
 * 解决什么：
 *   告别每天「打开对话框不知道今天写什么」的冷启动。
 *   并发拉取今日头条 / 百度 / 微博公开热榜，自动对照 域定义表.json 与 历史索引.json，
 *   标注哪些热点命中了「当前已过冷却期、可直接开写」的赛道。
 *
 * 用法：
 *   node scripts/hotspot.mjs [--limit 20] [--source all|toutiao|baidu|weibo] [--matched-only] [--json]
 */

import { readJson, parseArgs, emit, today, daysBetween, PATHS } from './ops-data.mjs';
import { loadConfig } from './config.mjs';

const CFG = loadConfig();
const DEFAULT_COOLDOWN = CFG.topic?.defaultCooldownDays ?? 2;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// 常见民生/消费赛道补充扩展词，提升中文热榜召回率
const DOMAIN_SYNONYMS = {
  家电能效: ['家电', '空调', '冰箱', '洗衣机', '电视', '热水器', '能耗', '能效', '省电', '以旧换新', '待机'],
  水电燃气: ['电费', '水费', '燃气', '供暖', '暖气', '阶梯电价', '峰谷', '停水', '停电', '物业'],
  车险用车: ['车险', '油价', '新能源', '充电', '年检', '年审', '高速', '违章', '停车', '汽车', '智驾'],
  社保医保: ['社保', '医保', '养老金', '退休', '公积金', '报销', '断缴', '门诊', '住院', '个税'],
  生鲜时令: ['菜价', '猪肉', '水果', '超市', '外卖', '物价', '生鲜', '蔬菜', '大米', '食用油', '食品'],
};

async function fetchJson(url, headers = {}) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', ...headers },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return await r.json();
}

async function fetchToutiao() {
  const j = await fetchJson('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc');
  const arr = Array.isArray(j?.data) ? j.data : [];
  return arr.map((x, idx) => ({
    source: 'toutiao',
    rank: idx + 1,
    title: String(x.Title || x.title || '').trim(),
    hotValue: Number(x.HotValue || 0),
    url: String(x.Url || ''),
  })).filter((x) => x.title);
}

async function fetchBaidu() {
  const j = await fetchJson('https://top.baidu.com/api/board?platform=wise&tab=realtime');
  const cards = j?.data?.cards || [];
  const content = cards[0]?.content || [];
  return content.map((x, idx) => ({
    source: 'baidu',
    rank: idx + 1,
    title: String(x.word || x.query || '').trim(),
    hotValue: Number(x.hotScore || 0),
    url: String(x.url || ''),
  })).filter((x) => x.title);
}

async function fetchWeibo() {
  const j = await fetchJson('https://weibo.com/ajax/side/hotSearch', { Referer: 'https://weibo.com/' });
  const arr = Array.isArray(j?.data?.realtime) ? j.data.realtime : [];
  return arr.map((x, idx) => ({
    source: 'weibo',
    rank: idx + 1,
    title: String(x.note || x.word || '').trim(),
    hotValue: Number(x.num || x.raw_hot || 0),
    url: x.word ? `https://s.weibo.com/weibo?q=${encodeURIComponent(x.word)}` : '',
  })).filter((x) => x.title);
}

const SOURCES = {
  toutiao: fetchToutiao,
  baidu: fetchBaidu,
  weibo: fetchWeibo,
};

/**
 * 纯函数：把热点列表与 域定义表 + 历史索引 做赛道匹配与冷却状态标注。
 */
export function matchHotspotsToDomains(items, domainTable, history = [], refDate = today()) {
  const domains = Array.isArray(domainTable?.domains) ? domainTable.domains : [];
  const domainMeta = domains.map((d) => {
    const hist = history
      .filter((h) => h.domain === d.domain && h.date)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const lastDate = hist[0]?.date || null;
    const minCooldown = Number(d.minCooldownDays ?? DEFAULT_COOLDOWN);
    const gap = lastDate ? daysBetween(lastDate, refDate) : null;
    const ready = gap === null || gap >= minCooldown;

    const kwSet = new Set([
      d.domain,
      ...(Array.isArray(d.angles) ? d.angles : []),
      ...(Array.isArray(d.keywords) ? d.keywords : []),
      ...(DOMAIN_SYNONYMS[d.domain] || []),
    ]);
    // 拆出 2 字以上词片段用于模糊命中
    const keywords = [...kwSet]
      .flatMap((k) => String(k).split(/[与和、/，,\s]+/))
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);

    return { domain: d.domain, ready, minCooldown, lastDate, keywords };
  });

  // 按标题去重合并多源
  const dedup = new Map();
  for (const it of items) {
    const key = it.title.replace(/\s+/g, '');
    if (!key) continue;
    if (!dedup.has(key)) {
      dedup.set(key, { ...it, sources: [it.source] });
    } else {
      const prev = dedup.get(key);
      if (!prev.sources.includes(it.source)) prev.sources.push(it.source);
      prev.rank = Math.min(prev.rank, it.rank);
      prev.hotValue = Math.max(prev.hotValue, it.hotValue);
    }
  }

  return [...dedup.values()]
    .map((it) => {
      const matched = [];
      for (const dm of domainMeta) {
        const hitKw = dm.keywords.find((kw) => it.title.includes(kw));
        if (hitKw) {
          matched.push({ domain: dm.domain, ready: dm.ready, keyword: hitKw });
        }
      }
      const hasReadyDomain = matched.some((m) => m.ready);
      const priority = (hasReadyDomain ? 1000 : matched.length ? 500 : 0) + it.sources.length * 40 - it.rank;
      return {
        ...it,
        matchedDomains: matched,
        recommended: hasReadyDomain,
        priority,
      };
    })
    .sort((a, b) => b.priority - a.priority);
}

export async function fetchHotspots({ source = 'all', limit = 20, matchedOnly = false } = {}) {
  const keys = source === 'all' ? Object.keys(SOURCES) : String(source).split(',').filter((k) => SOURCES[k]);
  const errors = [];
  const all = [];

  await Promise.all(
    keys.map(async (k) => {
      try {
        const list = await SOURCES[k]();
        all.push(...list);
      } catch (e) {
        errors.push({ source: k, error: e.message });
      }
    })
  );

  const domainTable = readJson(PATHS.domains, { domains: [] });
  const rawHist = readJson(PATHS.history, { items: [] });
  const history = Array.isArray(rawHist) ? rawHist : (Array.isArray(rawHist?.items) ? rawHist.items : []);
  let ranked = matchHotspotsToDomains(all, domainTable, history);
  if (matchedOnly) ranked = ranked.filter((x) => x.matchedDomains.length > 0);

  return {
    ok: all.length > 0,
    date: today(),
    sourcesTried: keys,
    sourceErrors: errors,
    totalRaw: all.length,
    matchedCount: ranked.filter((x) => x.matchedDomains.length > 0).length,
    items: ranked.slice(0, limit),
  };
}

const isDirect = process.argv[1] && process.argv[1].endsWith('hotspot.mjs');
if (isDirect) {
  const opts = parseArgs(process.argv.slice(2), { json: 'bool', 'matched-only': 'bool' });
  const res = await fetchHotspots({
    source: opts.source || 'all',
    limit: Math.max(1, Number(opts.limit || 20)),
    matchedOnly: Boolean(opts['matched-only']),
  });

  if (opts.json || !process.stdout.isTTY) {
    emit(res, res.ok ? 0 : 1);
  } else {
    console.log(`\n=== 公众号热点选题雷达 (${res.date}) ===`);
    console.log(`来源：${res.sourcesTried.join('/')} | 抓取 ${res.totalRaw} 条 | 命中赛道 ${res.matchedCount} 条`);
    if (res.sourceErrors.length) {
      console.log('部分源抓取失败：', res.sourceErrors.map((e) => `${e.source}(${e.error})`).join('、'));
    }
    console.log('');
    res.items.forEach((it, idx) => {
      const tag = it.matchedDomains.length
        ? it.matchedDomains.map((m) => `${m.ready ? '🟢' : '🟡'}${m.domain}(${m.keyword})`).join(' ')
        : '⚪通用热榜';
      console.log(`${String(idx + 1).padStart(2)}. [${it.sources.join('+')}] ${it.title}`);
      console.log(`    ${tag}`);
    });
    console.log('');
    process.exit(res.ok ? 0 : 1);
  }
}
