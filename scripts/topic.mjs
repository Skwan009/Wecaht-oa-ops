/**
 * topic.mjs — 环节① 选题与域级排重（门 A）
 *
 * 用法：
 *   node scripts/topic.mjs init                       # 生成域定义表骨架
 *   node scripts/topic.mjs list                       # 看各域冷却状态与可用落点池
 *   node scripts/topic.mjs card --domain 家电能效 --form long --angle 差价回本周期
 *   node scripts/topic.mjs record <选题卡.json>        # 稿件发布后登记进历史索引
 *   node scripts/topic.mjs check <选题卡.json>         # 单独跑一次门 A 校验
 *
 * 纪律：
 *   - 排重单位是「域」，不是题材
 *   - 同域相邻两篇「落点」必须不同（落点池轮换）
 *   - 同域距上次发布 ≥ minCooldownDays 天（强时效节点可用 --urgency 豁免并留痕）
 *   - evidence 为空直接打回，至少 1 条官方/可核实来源
 *   - 标题草案 3 个，每个 ≤32 字
 */

import { existsSync } from 'fs';
import { join } from 'path';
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

// 策略参数来自 config.yaml
const CFG = loadConfig();
const TITLE_MAX = CFG.spec.titleMax;
const DIGEST_MAX = CFG.spec.digestMax;
const DEFAULT_COOLDOWN = CFG.topic.defaultCooldownDays;

// ─────────────────────────── 域定义表 ───────────────────────────

const DEFAULT_DOMAINS = {
  _readme: '排重单位是域。同域相邻两篇必须换落点，且距上次发布满足冷却天数。落点池用完必须补新落点，不要复用。',
  updatedAt: null,
  domains: {
    家电能效: {
      label: '家电能效',
      minCooldownDays: 2,
      angles: ['差价回本周期', '待机功耗', '能效标识猫腻', '以旧换新算账', '安装与售后成本'],
      used: [],
    },
    水电燃气: {
      label: '水电燃气',
      minCooldownDays: 2,
      angles: ['阶梯电价档位', '供暖缴费率', '燃气安检收费', '水表口径', '峰谷电价']
    },
    车险用车: {
      label: '车险用车',
      minCooldownDays: 2,
      angles: ['保费浮动规则', '多交的险种', '免赔与理赔流程', '车检年审', '违章罚款档位'],
    },
    社保医保: {
      label: '社保医保',
      minCooldownDays: 3,
      angles: ['断缴影响', '报销比例', '缴费基数', '异地就医备案', '退休年龄口径'],
    },
    生鲜时令: {
      label: '生鲜时令',
      minCooldownDays: 1,
      angles: ['价差对比', '储存损耗', '产地与等级', '称重猫腻', '季节波动'],
    },
  },
};

function loadDomains() {
  const d = readJson(PATHS.domains);
  if (!d || !d.domains) return null;
  return d;
}

function saveDomains(d) {
  d.updatedAt = new Date().toISOString();
  writeJson(PATHS.domains, d);
  return d;
}

// ─────────────────────────── 历史索引 ───────────────────────────

function loadHistory() {
  return readJson(PATHS.history, { _readme: '已发布稿件索引，排重唯一依据。topic record 追加，不手改。', items: [] });
}

function saveHistory(h) {
  writeJson(PATHS.history, h);
  return h;
}

/**
 * 从历史索引里算每个域的状态：上次发布日期、上次落点、已用落点集合
 */
function domainStatus(history, domainName) {
  const items = (history.items || []).filter((x) => x.domain === domainName);
  items.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const last = items[items.length - 1] || null;
  const usedAngles = [...new Set(items.map((x) => x.angle).filter(Boolean))];
  return {
    publishedCount: items.length,
    lastDate: last?.date || null,
    lastAngle: last?.angle || null,
    lastTitle: last?.title || null,
    usedAngles,
    items,
  };
}

// ─────────────────────────── 门 A 校验 ───────────────────────────

/**
 * 校验选题卡。返回 { pass, errors[], warnings[] }
 */
export function checkCard(card, { domains, history, date = today(), urgency = false } = {}) {
  const errors = [];
  const warnings = [];

  if (!card || typeof card !== 'object') {
    return { pass: false, errors: ['选题卡为空或不是对象'], warnings };
  }

  const { domain, angle, form, title_draft, audience, evidence, reason } = card;

  // 1. 域必须在表内
  const def = domains?.domains?.[domain];
  if (!domain) errors.push('缺少 domain');
  else if (!def) errors.push(`域「${domain}」不在域定义表内。现有域：${Object.keys(domains?.domains || {}).join('、')}`);

  // 2. 形态
  if (!['long', 'tute'].includes(form)) errors.push(`form 必须是 long 或 tute，当前「${form}」`);

  if (!def) {
    return { pass: false, errors, warnings };
  }

  // 3. 落点必须在池内
  const pool = def.angles || [];
  if (!angle) {
    errors.push('缺少 angle（落点），同域相邻两篇必须换落点');
  } else if (!pool.includes(angle)) {
    errors.push(`落点「${angle}」不在「${domain}」的落点池内。可用：${pool.join('、')}`);
  }

  // 4. 冷却检查与落点轮换
  const st = domainStatus(history, domain);
  if (st.lastDate) {
    const gap = daysBetween(st.lastDate, date);
    const need = Number(def.minCooldownDays ?? DEFAULT_COOLDOWN);
    if (gap !== null && gap < need) {
      const msg = `域「${domain}」距上次发布（${st.lastDate}）仅 ${gap} 天，冷却要求 ≥${need} 天`;
      if (urgency) warnings.push(`${msg}；已用 --urgency 豁免，请在 reason 里写清强时效理由`);
      else errors.push(`${msg}。若确为强时效节点，加 --urgency 并在 reason 写明理由`);
    }
    if (angle && st.lastAngle === angle) {
      errors.push(`同域相邻两篇落点重复：上一篇落点也是「${angle}」，必须换一个`);
    }
  }
  if (angle && st.usedAngles.includes(angle)) {
    warnings.push(`落点「${angle}」在「${domain}」历史上用过 ${st.usedAngles.filter((a) => a === angle).length || 1} 次，确认这次有新信息增量`);
  }

  // 5. 证据必须非空
  const ev = Array.isArray(evidence) ? evidence.filter((x) => String(x || '').trim()) : [];
  if (!ev.length) errors.push('evidence 为空。至少 1 条官方/可核实来源，否则直接打回');
  else if (ev.length < 2) warnings.push('只有 1 条来源，涉及多个数字时建议补第二条');

  // 6. 标题草案 3 个且每个 ≤32 字
  const titles = Array.isArray(title_draft) ? title_draft.map((t) => String(t || '').trim()).filter(Boolean) : [];
  if (titles.length < 3) errors.push(`标题草案需 3 个，当前 ${titles.length} 个`);
  for (const t of titles) {
    if (t.length > TITLE_MAX) errors.push(`标题草案「${t.slice(0, 16)}…」${t.length} 字，超过 ${TITLE_MAX} 字上限`);
    if (!/\d/.test(t)) warnings.push(`标题草案「${t}」不含数字。公众号首屏窄，数字要前置到前 12 字`);
  }

  // 7. 受众与理由
  if (!audience || countCharsSafe(audience) < 4) errors.push('缺少 audience（写给谁），至少要具体到一类人');
  if (!reason || countCharsSafe(reason) < 6) warnings.push('reason 太短，写不清「为什么现在写」，审稿时容易被打回');

  return { pass: errors.length === 0, errors, warnings };
}

function countCharsSafe(s) {
  return String(s || '').replace(/\s/g, '').length;
}

// ─────────────────────────── 子命令 ───────────────────────────

function cmdInit() {
  if (existsSync(PATHS.domains)) {
    const d = loadDomains();
    emit({
      ok: true,
      existed: true,
      path: PATHS.domains,
      domains: Object.keys(d?.domains || {}),
      message: '域定义表已存在，未覆盖。要重置请手动删除该文件',
    });
    return;
  }
  ensureDirs();
  const d = { ...DEFAULT_DOMAINS, createdAt: new Date().toISOString() };
  saveDomains(d);
  if (!existsSync(PATHS.history)) saveHistory({ _readme: '已发布稿件索引，排重唯一依据。topic record 追加，不手改。', items: [] });
  emit({
    ok: true,
    path: PATHS.domains,
    historyPath: PATHS.history,
    domains: Object.keys(d.domains),
    message: '已生成域定义表骨架。按自己的赛道改 domains 与 angles，每个域建议 3-5 个落点',
  });
}

function cmdList() {
  const domains = loadDomains();
  if (!domains) {
    emit({ ok: false, error: `域定义表不存在：${PATHS.domains}，先跑 topic.mjs init` }, 1);
    return;
  }
  const history = loadHistory();
  const t = today();
  const rows = Object.entries(domains.domains).map(([name, def]) => {
    const st = domainStatus(history, name);
    const gap = st.lastDate ? daysBetween(st.lastDate, t) : null;
    const need = Number(def.minCooldownDays ?? DEFAULT_COOLDOWN);
    const ready = gap === null || gap >= need;
    const unusedAngles = (def.angles || []).filter((a) => a !== st.lastAngle);
    return {
      domain: name,
      minCooldownDays: need,
      publishedCount: st.publishedCount,
      lastDate: st.lastDate,
      lastAngle: st.lastAngle,
      gapDays: gap,
      ready,
      remainingCooldown: ready ? 0 : need - gap,
      availableAngles: unusedAngles,
      allAngles: def.angles,
      usedAngles: st.usedAngles,
    };
  });
  emit({
    ok: true,
    date: t,
    dataRoot: PATHS.root,
    readyCount: rows.filter((r) => r.ready).length,
    domains: rows,
  });
}

function cmdCard(opts) {
  const domains = loadDomains();
  if (!domains) {
    emit({ ok: false, error: `域定义表不存在：${PATHS.domains}，先跑 topic.mjs init` }, 1);
    return;
  }
  ensureDirs();
  const history = loadHistory();
  const date = opts.date || today();
  const urgency = Boolean(opts.urgency);

  const card = {
    cardId: null,
    date,
    domain: opts.domain,
    angle: opts.angle,
    form: opts.form || 'long',
    title_draft: splitList(opts.title),
    audience: opts.audience,
    evidence: splitList(opts.evidence),
    reason: opts.reason,
    urgency,
    createdAt: new Date().toISOString(),
  };

  const r = checkCard(card, { domains, history, date, urgency });
  if (!r.pass) {
    emit({ ok: false, gate: 'A', pass: false, errors: r.errors, warnings: r.warnings, card }, 1);
    return;
  }

  const stamp = `${date}-${card.domain}`;
  let file = join(PATHS.cards, `${stamp}.json`);
  let n = 1;
  while (existsSync(file)) {
    n++;
    file = join(PATHS.cards, `${stamp}-${n}.json`);
  }
  card.cardId = `${stamp}${n > 1 ? `-${n}` : ''}`;
  card.path = file;
  writeJson(file, card);

  log(`门 A 通过：${card.cardId}`);
  emit({
    ok: true,
    gate: 'A',
    pass: true,
    cardPath: file,
    card,
    warnings: r.warnings,
    next: `写稿：node scripts/write.mjs init ${file}`,
  });
}

function splitList(v) {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) return v;
  return String(v)
    .split(/\s*(?:\||｜|;|；)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function cmdCheck(file) {
  const domains = loadDomains();
  if (!domains) {
    emit({ ok: false, error: `域定义表不存在：${PATHS.domains}，先跑 topic.mjs init` }, 1);
    return;
  }
  const card = readJson(file);
  if (!card) {
    emit({ ok: false, error: `读不到选题卡：${file}` }, 1);
    return;
  }
  const history = loadHistory();
  const r = checkCard(card, { domains, history, date: card.date || today(), urgency: Boolean(card.urgency) });
  emit({ ok: r.pass, gate: 'A', pass: r.pass, cardPath: file, errors: r.errors, warnings: r.warnings }, r.pass ? 0 : 1);
}

function cmdRecord(file, opts) {
  const card = readJson(file);
  if (!card) {
    emit({ ok: false, error: `读不到选题卡：${file}` }, 1);
    return;
  }
  const history = loadHistory();
  const entry = {
    date: opts.date || card.date || today(),
    domain: card.domain,
    angle: card.angle,
    form: card.form,
    title: opts.title || card.chosenTitle || (card.title_draft || [])[0] || '',
    digest: opts.digest || '',
    appMsgId: opts.appmsgid || opts['app-msg-id'] || null,
    url: opts.url || null,
    domain_evidence: card.evidence || [],
    cardId: card.cardId || null,
    recordedAt: new Date().toISOString(),
  };

  const dup = (history.items || []).find(
    (x) => x.domain === entry.domain && x.angle === entry.angle && x.date === entry.date
  );
  if (dup) {
    emit({ ok: false, error: `同日同域同落点已登记过：${entry.domain}/${entry.angle}/${entry.date}`, existing: dup }, 1);
    return;
  }

  history.items = history.items || [];
  history.items.push(entry);
  history.items.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  saveHistory(history);

  emit({ ok: true, recorded: entry, total: history.items.length, historyPath: PATHS.history });
}

// ─────────────────────────── 入口 ───────────────────────────

const argv = process.argv.slice(2);
const sub = argv[0];
const rest = argv.slice(1);
const opts = parseArgs(rest, { urgency: 'bool' });

switch (sub) {
  case 'init':
    cmdInit();
    break;
  case 'list':
    cmdList();
    break;
  case 'card':
    cmdCard(opts);
    break;
  case 'check':
    cmdCheck(opts._[0]);
    break;
  case 'record':
    cmdRecord(opts._[0], opts);
    break;
  case 'hot': {
    const { fetchHotspots } = await import('./hotspot.mjs');
    const res = await fetchHotspots({
      source: opts.source || 'all',
      limit: Math.max(1, Number(opts.limit || 20)),
      matchedOnly: Boolean(opts['matched-only']),
    });
    emit(res, res.ok ? 0 : 1);
    break;
  }
  default:
    emit(
      {
        ok: false,
        error: '未知子命令',
        usage: [
          'node scripts/topic.mjs init',
          'node scripts/topic.mjs list',
          'node scripts/topic.mjs card --domain <域> --angle <落点> --form long|tute --title "标题1|标题2|标题3" --audience "写给谁" --evidence "来源1|来源2" --reason "为什么现在写" [--urgency]',
          'node scripts/topic.mjs check <选题卡.json>',
          'node scripts/topic.mjs record <选题卡.json> [--title "终稿标题"] [--appmsgid 123456] [--url ...]',
        ],
      },
      1
    );
}
