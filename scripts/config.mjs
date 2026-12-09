/**
 * config.mjs — 读 config.yaml，带默认值兜底
 *
 * 策略参数（冷却天数、归因门槛、标题长度、禁词）都放 config.yaml，
 * 改策略不用改代码。这个文件只负责解析 + 合并默认值。
 *
 * 不引入 yaml 依赖是刻意的：config.yaml 的结构是固定的两级嵌套 + 一个数组，
 * 手写解析比多装一个包更省事，也避免沙箱里 npm 装包失败。
 */

import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { SKILL_ROOT } from './deps.mjs';

// ── 默认值：config.yaml 缺失或解析失败时用这套 ──
export const DEFAULTS = {
  paths: {
    dataRoot: '',
    mediaRoot: '',
    playwrightDir: '',
    accountsDir: '',
  },
  spec: {
    titleMax: 32,
    digestMax: 128,
    digestCut: 54,
    long: { label: '长图文', minLen: 1000, maxLen: 1500, imageMin: 1, imageMax: 9 },
    tute: { label: '贴图', minLen: 0, maxLen: 300, imageMin: 1, imageMax: 9 },
  },
  attribution: { minSamples: 6, windowDays: 7 },
  topic: { defaultCooldownDays: 2 },
  discipline: {
    banned: [
      '震惊', '重磅', '全网', '血本无归', '速看', '最后机会', '速转', '不转不是',
      '转发领', '集赞', '点赞送', '发朋友圈领', '分享得', '关注领取', '转发抽奖',
    ],
  },
};

/**
 * 极简 YAML 解析：只支持本项目 config.yaml 用到的写法
 *   - 任意层级的嵌套映射（靠缩进判断）
 *   - 块数组（- item，挂在最近的 map 键上）
 *   - 数字 / 布尔 / 字符串
 *   - # 注释
 * 不支持：多行字符串、锚点、流式写法、行内注释在引号内的场景
 */
export function parseSimpleYaml(text) {
  const root = {};
  // 栈：每层 { indent, parent, key, container }，indent 是这一层键的缩进量
  const stack = [{ indent: -1, parent: null, key: null, container: root }];
  // 最近一个「值写成空」的键，块数组就挂在它下面
  let pending = null; // { parent, key }

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').replace(/\s+$/, '');
    if (!line.trim()) continue;

    const indent = line.match(/^\s*/)[0].length;
    const body = line.trim();

    // 数组项：直接挂到最近那个空键上，不参与弹栈
    if (body.startsWith('- ')) {
      const item = body.slice(2).trim();
      if (pending) {
        const host = pending.parent;
        if (!Array.isArray(host[pending.key])) host[pending.key] = [];
        host[pending.key].push(coerce(item));
      }
      continue;
    }

    // 回到正确的层级
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }
    const cur = stack[stack.length - 1].container;

    const kv = body.match(/^([^:]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const val = kv[2].trim();

    if (val === '') {
      cur[key] = {};
      stack.push({ indent, parent: cur, key, container: cur[key] });
      pending = { parent: cur, key }; // 后面可能跟数组
    } else {
      cur[key] = coerce(val);
      pending = null;
    }
  }

  return root;
}

function coerce(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+$/.test(v)) return Number(v);
  if (/^-?\d+\.\d+$/.test(v)) return Number(v);
  return v.replace(/^["']|["']$/g, '');
}

/** 深合并：overlay 覆盖 base，数组整体替换 */
function deepMerge(base, overlay) {
  if (Array.isArray(overlay)) return overlay;
  if (typeof overlay !== 'object' || overlay === null) return overlay;
  const out = { ...base };
  for (const [k, v] of Object.entries(overlay)) {
    out[k] = k in out && typeof out[k] === 'object' && !Array.isArray(out[k])
      ? deepMerge(out[k], v)
      : v;
  }
  return out;
}

let cached = null;

/** 读配置（带缓存）。WECHAT_OPS_CONFIG 可指向别的文件，测试用得上。 */
export function loadConfig() {
  if (cached) return cached;
  const path = process.env.WECHAT_OPS_CONFIG || join(SKILL_ROOT, 'config.yaml');
  if (!existsSync(path)) {
    cached = { ...DEFAULTS, _source: 'defaults', _path: path, _warnings: ['config.yaml 不存在，用内置默认值'] };
    return cached;
  }
  try {
    const parsed = parseSimpleYaml(readFileSync(path, 'utf-8').replace(/^\uFEFF/, ''));
    cached = { ...deepMerge(DEFAULTS, parsed), _source: 'file', _path: path, _warnings: [] };
  } catch (e) {
    cached = { ...DEFAULTS, _source: 'defaults', _path: path, _warnings: [`config.yaml 解析失败：${e.message}`] };
  }
  return cached;
}

/** 测试用：清缓存 */
export function resetConfig() {
  cached = null;
}
