/**
 * ops-data.mjs — 运营数据根目录与共享工具（topic / write / analytics 共用）
 *
 * 默认数据根：%WECHAT_OPS_DATA% > config.yaml paths.dataRoot > <SKILL_ROOT>/data
 *   ├── 域定义表.json        域 → 落点池 → 冷却天数
 *   ├── 历史索引.json        已发布稿件索引（排重唯一依据）
 *   ├── 选题卡/*.json        门 A 产物
 *   ├── 稿件/*.md + meta    门 B 产物
 *   ├── 数据日报/*.md        环节⑤ 产物
 *   └── 兜底包/<appMsgId>/   假失败时的自包含手工发布包
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { SKILL_ROOT } from './deps.mjs';
import { loadConfig } from './config.mjs';

const _cfg = loadConfig();
export const DATA_ROOT = resolve(
  process.env.WECHAT_OPS_DATA || _cfg.paths?.dataRoot || join(SKILL_ROOT, 'data')
);

export const PATHS = {
  root: DATA_ROOT,
  domains: join(DATA_ROOT, '域定义表.json'),
  history: join(DATA_ROOT, '历史索引.json'),
  cards: join(DATA_ROOT, '选题卡'),
  drafts: join(DATA_ROOT, '稿件'),
  reports: join(DATA_ROOT, '数据日报'),
  bundles: join(DATA_ROOT, '兜底包'),
};

export function ensureDirs() {
  for (const d of [PATHS.root, PATHS.cards, PATHS.drafts, PATHS.reports, PATHS.bundles]) {
    mkdirSync(d, { recursive: true });
  }
}

export function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf-8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export function writeJson(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf-8');
}

/** 今天（本地时区）YYYY-MM-DD */
export function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 两个 YYYY-MM-DD 相差天数 */
export function daysBetween(a, b) {
  if (!a || !b) return null;
  const t1 = new Date(`${a}T00:00:00`).getTime();
  const t2 = new Date(`${b}T00:00:00`).getTime();
  if (Number.isNaN(t1) || Number.isNaN(t2)) return null;
  return Math.round((t2 - t1) / 86400000);
}

/** 去空格去换行计字（微信后台口径） */
export function countChars(text = '') {
  return String(text).replace(/\s/g, '').length;
}

/** 统一的命令参数解析（极简，不引 commander） */
export function parseArgs(argv, spec = {}) {
  const flags = new Set();
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (k.startsWith('--')) {
      const name = k.slice(2);
      const next = argv[i + 1];
      const isBool = spec[name] === 'bool' || next === undefined || next.startsWith('--');
      if (isBool) {
        opts[name] = true;
        flags.add(name);
      } else {
        opts[name] = next;
        i++;
      }
      continue;
    }
    positional.push(k);
  }
  opts._ = positional;
  opts._flags = flags;
  return opts;
}

/** 统一的 JSON 输出（所有命令 stdout 只输出 JSON，日志走 stderr） */
export function emit(data, exitCode = 0) {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  process.exit(exitCode);
}

export function log(...args) {
  process.stderr.write(args.join(' ') + '\n');
}

export { SKILL_ROOT };
