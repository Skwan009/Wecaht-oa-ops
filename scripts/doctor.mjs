/**
 * doctor.mjs — 一条命令看清「现在哪些环节能用、卡在哪」
 *
 * 和「报错才知道错了」相反：这个脚本什么都不改，只做只读体检，
 * 最后给出**立即可用的模块**和**下一步该做什么**。
 *
 * 用法：
 *   node scripts/doctor.mjs              # 人读
 *   node scripts/doctor.mjs --json       # 机器读（CI / 流水线）
 *   node scripts/doctor.mjs --module 排版 # 只看某个模块
 *
 * 退出码：0 = 关键环节齐备  1 = 有环节不可用（非致命）  2 = 环境根本跑不起来
 */

import { existsSync, readFileSync, statSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { SKILL_ROOT, resolveAccountPaths } from './deps.mjs';
import { DATA_ROOT, PATHS, readJson } from './ops-data.mjs';
import { judgeRegistration } from './registration.mjs';
import { checkSessionOnline } from './lib/mp-session.mjs';

const argv = process.argv.slice(2);
const JSON_MODE = argv.includes('--json');
const ONLINE = argv.includes('--online');
const ACCOUNT = (() => {
  const i = argv.indexOf('--account');
  return i >= 0 && argv[i + 1] ? argv[i + 1] : 'default';
})();
const onlyModule = (() => {
  const i = argv.indexOf('--module');
  return i >= 0 ? argv[i + 1] : null;
})();

/** SKILL.md 的 front-matter，键值都是字符串（够用了，这里只关心调用策略） */
const FRONTMATTER = (() => {
  try {
    const md = readFileSync(join(SKILL_ROOT, 'SKILL.md'), 'utf-8');
    const m = md.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!m) return {};
    const out = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
      if (kv) out[kv[1]] = kv[2].trim();
    }
    return out;
  } catch {
    return {};
  }
})();

/** 本 Skill 的注册名，以 SKILL.md 的 front-matter 为准 */
const SKILL_NAME = FRONTMATTER.name || 'wechat-oa-ops';

/** workbuddy（旧版）的用户配置根 */
const WB_HOME = join(SKILL_ROOT, '..', '..');

/** DSH 的用户目录与 skill 安装位置（可用 WECHAT_OPS_DSH_SKILLS 覆盖，测试用） */
const DSH_HOME = join(homedir(), '.dsh');
const DSH_SKILLS = process.env.WECHAT_OPS_DSH_SKILLS || join(DSH_HOME, 'skills');

// ────────────────────────── 结果收集 ──────────────────────────

const results = [];
function ok(msg, detail = '') { results.push({ status: 'ok', msg, detail }); if (!JSON_MODE) console.log(`  ✓ ${msg}`); }
function warn(msg, detail = '') { results.push({ status: 'warn', msg, detail }); if (!JSON_MODE) console.log(`  ! ${msg}`); }
function fail(msg, detail = '') { results.push({ status: 'fail', msg, detail }); if (!JSON_MODE) console.log(`  ✗ ${msg}`); }
function info(msg) { if (!JSON_MODE) console.log(`    ${msg}`); }
function section(title) { if (!JSON_MODE) console.log(`\n${'─'.repeat(52)}\n  ${title}`); }

// ────────────────────────── 各环节体检 ──────────────────────────
// 每个检查器返回 { usable: bool, reason: string }

const CHECKS = {
  /** 浏览器：Chromium 二进制 + Playwright 可用 */
  '浏览器': () => {
    let exe = null;
    try {
      const { resolveChromiumExecutablePath } = require_deps();
      exe = resolveChromiumExecutablePath();
    } catch (e) {
      return { usable: false, reason: `deps.mjs 加载失败：${e.message}` };
    }
    if (!exe) {
      fail('找不到 Chromium 可执行文件');
      info('预期位置：D:/msPlaywright/chromium-1234/chrome-win64/chrome.exe');
      info('或用环境变量 CHROMIUM_EXECUTABLE_PATH 指定');
      return { usable: false, reason: 'Chromium 缺失' };
    }
    const size = statSync(exe).size;
    // chrome.exe 本身只有几 MB，体积都在同级 DLL 里，所以顺带报一下目录大小
    let dirSize = '';
    try {
      const dir = join(exe, '..');
      let sum = 0;
      for (const f of readdirSync(dir)) {
        try { sum += statSync(join(dir, f)).size; } catch {}
      }
      if (sum > 0) dirSize = `，目录 ${(sum / 1024 / 1024).toFixed(0)} MB`;
    } catch {}
    ok(`Chromium 就位（可执行文件 ${(size / 1024 / 1024).toFixed(1)} MB${dirSize}）`);
    info(exe);

    let pw = null;
    try {
      const { loadPlaywright, playwrightSource } = require_deps();
      pw = loadPlaywright();
      ok(`Playwright 已加载（来源：${playwrightSource()}）`);
    } catch (e) {
      fail('Playwright 加载失败');
      info(e.message.split('\n')[0]);
      return { usable: false, reason: 'Playwright 不可用' };
    }
    return { usable: Boolean(exe && pw), reason: exe && pw ? '就绪' : '浏览器依赖不全' };
  },

  /** 登录态：session.json 是否存在且未过期（传 --online 时发真实心跳验证） */
  '登录态': async () => {
    const acc = resolveAccountPaths(ACCOUNT);
    const sessionPath = acc.sessionFile;
    if (!existsSync(sessionPath)) {
      fail(`没有登录会话（账号：${ACCOUNT}）`);
      info(`先跑：node scripts/login.mjs${ACCOUNT !== 'default' ? ` --account ${ACCOUNT}` : ''}`);
      return { usable: false, reason: '未登录' };
    }
    const s = readJson(sessionPath, {});
    if (!s.ok || !s.token) {
      fail('会话文件存在但无效');
      info(`重新跑：node scripts/login.mjs${ACCOUNT !== 'default' ? ` --account ${ACCOUNT}` : ''}`);
      return { usable: false, reason: '会话无效' };
    }
    const ageDays = s.savedAt ? Math.floor((Date.now() - new Date(s.savedAt).getTime()) / 86400000) : null;
    if (ONLINE) {
      const live = await checkSessionOnline(ACCOUNT);
      if (!live.ok) {
        fail(`在线探活失败：${live.reason}`);
        info(`重新跑：node scripts/login.mjs${ACCOUNT !== 'default' ? ` --account ${ACCOUNT}` : ''}`);
        return { usable: false, reason: live.sessionExpired ? '在线会话已过期' : live.reason };
      }
      ok(`在线会话有效（token ${String(s.token).slice(0, 8)}…，已通过后台实时心跳）`);
    } else {
      ok(`本地会话文件存在（token ${String(s.token).slice(0, 8)}…，${s.cookieCount || 0} 个 cookie）`);
      info('提示：本地文件存在不代表服务端未过期，验证实时有效性请加 --online');
    }
    if (ageDays !== null) {
      if (ageDays > 14) {
        warn(`会话已保存 ${ageDays} 天，建议跑 doctor --online 验活或重扫`);
      } else {
        info(`保存于 ${ageDays} 天前`);
      }
    }
    if (!existsSync(acc.profileDir)) {
      warn('浏览器 profile 目录不存在，下次运行会重建（需重新扫码）', '');
    }
    return { usable: true, reason: ONLINE ? '在线就绪' : '本地就绪' };
  },

  /** 数据根：域定义表 + 历史索引 */
  '数据根': () => {
    // 只做只读检查：不存在的目录绝不自动创建，否则「没初始化」永远查不出来
    if (!existsSync(DATA_ROOT)) {
      fail('数据根目录不存在');
      info(`预期：${DATA_ROOT}`);
      info('先跑：node scripts/topic.mjs init');
      return { usable: false, reason: '数据根未初始化' };
    }
    ok(`数据根就位`);
    info(DATA_ROOT);

    const domainsFile = readJson(PATHS.domains, null);
    // 域定义表是 { _readme, updatedAt, domains: {...} }，真正的域在 .domains 里。
    // 早期版本可能直接是 { 域名: {...} }，两种都认。
    const domains = domainsFile?.domains || (domainsFile && !domainsFile._readme ? domainsFile : null);
    if (!domains || !Object.keys(domains).length) {
      warn('域定义表缺失或为空');
      info('先跑：node scripts/topic.mjs init');
      return { usable: false, reason: '域定义表缺失' };
    }
    const domainCount = Object.keys(domains).length;
    ok(`域定义表：${domainCount} 个域`);

    const history = readJson(PATHS.history, { entries: [] });
    const entryCount = Array.isArray(history.entries) ? history.entries.length : 0;
    ok(`历史索引：${entryCount} 条已登记稿件`);

    // 逐域算冷却，直接告诉用户「今天哪些域能写」
    const todayStr = new Date().toISOString().slice(0, 10);
    const readyDomains = [];
    for (const [name, d] of Object.entries(domains)) {
      const last = (history.entries || [])
        .filter((e) => e.domain === name)
        .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      if (!last) { readyDomains.push(name); continue; }
      const gap = Math.floor((new Date(todayStr) - new Date(last.date)) / 86400000);
      const cooldown = d.minCooldownDays ?? 2;
      if (gap >= cooldown) readyDomains.push(name);
    }
    if (readyDomains.length) ok(`今天可写：${readyDomains.join('、')}`);
    else warn('今天所有域都在冷却期内');

    return { usable: true, reason: '就绪' };
  },

  /** 排版：模板与校验脚本存在 */
  '排版': () => {
    const needed = ['md2wx.mjs', 'theme.mjs', 'verify.mjs', 'md2wx.mjs'];
    const missing = [...new Set(needed)].filter((f) => !existsSync(join(SKILL_ROOT, 'scripts', f)));
    if (missing.length) {
      fail(`缺少脚本：${missing.join('、')}`);
      return { usable: false, reason: '排版脚本不全' };
    }
    ok('排版与校验脚本齐全');
    return { usable: true, reason: '就绪' };
  },

  /** 发文：draft.mjs 走编辑器工具栏上传（唯一可靠通路） */
  '发文': () => {
    const draftPath = join(SKILL_ROOT, 'scripts', 'draft.mjs');
    if (!existsSync(draftPath)) {
      fail('draft.mjs 缺失');
      return { usable: false, reason: '发文脚本缺失' };
    }
    ok('发文脚本就位（draft.mjs，走编辑器工具栏）');
    const uploaded = join(SKILL_ROOT, 'out', 'long.wx.uploaded.html');
    if (existsSync(uploaded)) {
      warn('out/ 下有旧的 .uploaded.html，独立上传通路已失效，这个文件不可信');
      info('删掉它，避免误用');
    }
    return { usable: true, reason: '就绪' };
  },

  /** 选题/写稿/数据：三个运营脚本 */
  '运营脚本': () => {
    const needed = ['topic.mjs', 'write.mjs', 'analytics.mjs'];
    const missing = needed.filter((f) => !existsSync(join(SKILL_ROOT, 'scripts', f)));
    if (missing.length) {
      fail(`缺少：${missing.join('、')}`);
      return { usable: false, reason: '运营脚本不全' };
    }
    ok('选题 / 写稿 / 数据三个脚本齐全');
    return { usable: true, reason: '就绪' };
  },

  /**
   * 注册：本 Skill 能不能被模型自动调用
   *
   * DSH 只扫 ~/.dsh/skills/，调用策略写在 SKILL.md 的 front-matter 里：
   *   disable-model-invocation: true  → 模型看不见它
   *   user-invocable: false           → 只能由模型调，不能人工敲 /name
   *
   * 有个坑：front-matter 里写了旧字段名（disableModelInvocation / modelInvocable /
   * userInvocable）会让 DSH **整个忽略这个 skill**，而且只在日志里 warn 一句，
   * 表现就是「skill 明明在目录里，模型却说不知道」。
   */
  '注册': () => {
    const verdict = judgeRegistration({
      frontmatter: FRONTMATTER,
      skillName: SKILL_NAME,
      dshSkillsDir: DSH_SKILLS,
      wbHome: WB_HOME,
      skillRoot: SKILL_ROOT,
    });
    for (const line of verdict.lines) {
      if (line.level === 'ok') ok(line.msg);
      else if (line.level === 'warn') warn(line.msg);
      else if (line.level === 'fail') fail(line.msg);
      else info(line.msg);
    }
    return { usable: verdict.status !== 'fail', reason: verdict.reason };
  },
};


// deps.mjs 是 ESM，这里已经静态 import 过 SKILL_ROOT，再做一次动态拿函数
import * as deps from './deps.mjs';
function require_deps() {
  return deps;
}

// ────────────────────────── 跑 ──────────────────────────

const targets = onlyModule ? Object.keys(CHECKS).filter((k) => k.includes(onlyModule)) : Object.keys(CHECKS);

if (!JSON_MODE) {
  console.log(`\n公众号运营链路体检`);
  console.log(`  技能目录：${SKILL_ROOT}`);
  console.log(`  数据目录：${DATA_ROOT}`);
}

const readiness = {};
for (const name of targets) {
  section(name);
  try {
    readiness[name] = await CHECKS[name]();
  } catch (e) {
    fail(`${name} 检查异常`);
    info(e.message);
    readiness[name] = { usable: false, reason: e.message };
  }
}

// ────────────────────────── 汇总 ──────────────────────────

const okCount = results.filter((r) => r.status === 'ok').length;
const warnCount = results.filter((r) => r.status === 'warn').length;
const failCount = results.filter((r) => r.status === 'fail').length;
const usable = Object.entries(readiness).filter(([, v]) => v.usable).map(([k]) => k);
const broken = Object.entries(readiness).filter(([, v]) => !v.usable).map(([k]) => k);

if (JSON_MODE) {
  console.log(JSON.stringify({
    summary: { ok: okCount, warn: warnCount, fail: failCount },
    usable,
    broken,
    readiness,
    results,
    paths: { skillRoot: SKILL_ROOT, dataRoot: DATA_ROOT },
  }, null, 2));
} else {
  console.log(`\n${'═'.repeat(52)}`);
  console.log(`  体检完毕：${okCount} 项通过 | ${warnCount} 项提醒 | ${failCount} 项不可用`);
  console.log(`${'─'.repeat(52)}`);
  console.log(`  立即可用：${usable.length ? usable.join('、') : '无'}`);
  if (broken.length) {
    console.log(`  暂不可用：${broken.join('、')}`);
    console.log(`\n  下一步：`);
    for (const b of broken) {
      if (b === '浏览器') console.log(`    · 检查 PLAYWRIGHT_BROWSERS_PATH / config.yaml paths.playwrightDir，或执行 npx playwright install chromium`);
      if (b === '登录态') console.log(`    · node scripts/login.mjs   （扫码登录一次，可复用约 30 天）`);
      if (b === '数据根') console.log(`    · node scripts/topic.mjs init`);
      if (b === '排版' || b === '发文' || b === '运营脚本') console.log(`    · ${b}脚本缺失，检查 skills/wechat-oa-ops/scripts/ 目录完整性`);
    }
  }
  console.log('');
}

// 关键环节：浏览器 + 登录态 + 数据根 齐备才算能跑完整链路
const critical = ['浏览器', '登录态', '数据根'];
const criticalBroken = critical.filter((c) => targets.includes(c) && !readiness[c]?.usable);
process.exit(criticalBroken.length ? 1 : 0);
