#!/usr/bin/env node
/**
 * title-lab.mjs — 公众号标题/摘要多方案评分与微信卡片截断模拟器（只读，离线零依赖）
 *
 * 解决什么：
 *   公众号打开率 70% 决定于「订阅号列表前 18-20 字」和「转发卡片前 36 字摘要」。
 *   本脚本把多套候选标题放在同一标尺下打分、模拟首屏截断位置，辅助选出点击率最高的版本。
 *
 * 用法：
 *   node scripts/title-lab.mjs --titles "标题1|标题2|标题3" [--digest "摘要"] [--json]
 *   node scripts/title-lab.mjs <稿件.md> [--json]   # 自动提取 front-matter 标题/摘要 + 文末候选标题
 */

import { existsSync, readFileSync } from 'fs';
import { parseArgs, emit, countChars } from './ops-data.mjs';
import { loadConfig } from './config.mjs';

const CFG = loadConfig();
const TITLE_MAX = CFG.spec.titleMax || 32;
const DIGEST_MAX = CFG.spec.digestMax || 128;
const BANNED = CFG.discipline?.banned || [];

const CONTRAST_RE = /(却|反而|原来|真相|少花|多花|白交|亏了|省下|缩水|翻倍|暴跌|别再|千万别|为什么|到底|竟然|居然|其实)/;
const NUMBER_RE = /(\d+(?:\.\d+)?%?|[一二两三四五六七八九十百千万亿]+(?:元|块|万|倍|成|年|天|月|度|折|斤|公里))/;
const SCENE_RE = /(我家|家里|邻居|同事|老人|退休|电费|水费|物业|医保|社保|超市|菜市场|账单|工资|房租)/;

export function scoreTitle(title) {
  const t = String(title || '').trim();
  const len = t.length;
  const issues = [];
  const highlights = [];
  let score = 60;

  if (!len) {
    return { title: t, len: 0, score: 0, pass: false, hookType: '空', foldPreview: '', issues: ['标题为空'], highlights: [] };
  }

  // 1. 长度与首屏适配
  if (len > TITLE_MAX) {
    score -= 35;
    issues.push(`超平台硬上限（${len}/${TITLE_MAX} 字）`);
  } else if (len >= 15 && len <= 26) {
    score += 12;
    highlights.push(`字数黄金区间（${len} 字）`);
  } else if (len < 10) {
    score -= 8;
    issues.push(`偏短（${len} 字），信息量可能不足`);
  } else {
    score += 5;
  }

  // 2. 首屏前 18 字（订阅号列表露出区）
  const head14 = t.slice(0, 14);
  const head18 = t.slice(0, 18);
  const tail = t.slice(18);
  const foldPreview = tail ? `${head18} │ ${tail}` : head18;

  const hasNumHead = NUMBER_RE.test(head14);
  const hasNumAny = NUMBER_RE.test(t);
  const hasContrast = CONTRAST_RE.test(t);
  const hasScene = SCENE_RE.test(t);
  const hasQuestion = /[？?]$/.test(t) || /(为什么|到底|凭什么|怎么)/.test(t);

  if (hasNumHead) {
    score += 15;
    highlights.push('前 14 字含具体数字/量词（强抓眼）');
  } else if (hasNumAny) {
    score += 8;
    issues.push('数字落在 14 字之后，建议前置到首屏露出区');
  } else {
    score -= 6;
    issues.push('缺少具体数字，建议用金额/时长/比例增强可信度');
  }

  if (hasContrast) {
    score += 10;
    highlights.push('含反差/悬念词');
  }
  if (hasScene) {
    score += 6;
    highlights.push('含具体生活场景词');
  }
  if (hasQuestion) {
    score += 4;
    highlights.push('带疑问钩子');
  }

  // 3. 红线拦截
  const hitBanned = BANNED.filter((w) => t.includes(w));
  if (hitBanned.length) {
    score -= 40;
    issues.push(`命中禁词：${hitBanned.join('、')}`);
  }
  if (/[、]/.test(t)) {
    score -= 10;
    issues.push('含中文顿号（规范建议避免）');
  }
  if (/[“”‘’]/.test(t)) {
    score -= 10;
    issues.push('含全角引号（规范建议改为直角引号或去掉）');
  }

  score = Math.max(0, Math.min(100, score));
  const hookType =
    hasNumHead && hasContrast
      ? '数字+反差（高转化）'
      : hasNumAny
      ? '数字算账型'
      : hasContrast
      ? '反差揭秘型'
      : hasQuestion
      ? '疑问痛点型'
      : hasScene
      ? '场景代入型'
      : '平铺直叙型';

  return {
    title: t,
    len,
    score,
    pass: len > 0 && len <= TITLE_MAX && hitBanned.length === 0,
    hookType,
    foldPreview,
    highlights,
    issues,
  };
}

export function evaluateDigest(digest) {
  const d = String(digest || '').trim();
  const len = countChars(d);
  const issues = [];
  if (!len) {
    issues.push('摘要为空（系统会机械截断正文前 54 字，强烈建议手写）');
  } else if (len > DIGEST_MAX) {
    issues.push(`摘要超限（${len}/${DIGEST_MAX} 字）`);
  }
  const cardPreview = d.length > 36 ? `${d.slice(0, 36)} …（转发卡片 2 行截断）` : d;
  return { digest: d, len, ok: len > 0 && len <= DIGEST_MAX, cardPreview, issues };
}

function extractFromMarkdown(file) {
  const raw = readFileSync(file, 'utf-8').replace(/^\uFEFF/, '');
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  let title = '';
  let digest = '';
  if (fm) {
    // 仅匹配同行非换行空白，避免 digest: 留空时跨行吞掉下一行字段
    const tm = fm[1].match(/^title:[ \t]*([^\r\n]+)$/m);
    const dm = fm[1].match(/^digest:[ \t]*([^\r\n]+)$/m);
    if (tm) title = tm[1].trim().replace(/^["']|["']$/g, '');
    if (dm) digest = dm[1].trim().replace(/^["']|["']$/g, '');
  }
  const commentCands = [...raw.matchAll(/^#\s{2,}-\s+(.+)$/gm)]
    .map((m) => m[1].trim())
    .filter((s) => s && !s.includes('选题卡里没有标题草案'));
  const titles = [...new Set([title, ...commentCands].filter(Boolean))];
  return { titles, digest };
}

// 仅在作为独立脚本运行时执行 CLI
const isDirect = process.argv[1] && process.argv[1].endsWith('title-lab.mjs');
if (isDirect) {
  const opts = parseArgs(process.argv.slice(2), { json: 'bool' });
  let titles = [];
  let digest = opts.digest || '';

  if (opts.titles) {
    titles = String(opts.titles).split('|').map((s) => s.trim()).filter(Boolean);
  }
  if (opts._[0] && existsSync(opts._[0])) {
    const ext = extractFromMarkdown(opts._[0]);
    if (!titles.length) titles = ext.titles;
    if (!digest) digest = ext.digest;
  }

  if (!titles.length) {
    emit({
      ok: false,
      error: '请提供 --titles "标题1|标题2|标题3" 或传入稿件 .md 路径',
      usage: [
        'node scripts/title-lab.mjs --titles "标题1|标题2|标题3" [--digest "摘要"] [--json]',
        'node scripts/title-lab.mjs <稿件.md> [--json]',
      ],
    }, 1);
  }

  const ranked = titles.map(scoreTitle).sort((a, b) => b.score - a.score);
  const digestEval = digest ? evaluateDigest(digest) : null;
  const result = {
    ok: ranked[0]?.pass === true,
    recommended: ranked[0],
    ranked,
    digest: digestEval,
  };

  if (opts.json) {
    emit(result, result.ok ? 0 : 1);
  } else {
    console.log('\n=== 公众号标题评分与首屏截断模拟 ===');
    ranked.forEach((r, idx) => {
      console.log(`\n#${idx + 1} [${r.score}分 | ${r.hookType} | ${r.len}/${TITLE_MAX}字] ${r.pass ? '✅' : '❌'}`);
      console.log(`   首屏预览：${r.foldPreview}`);
      if (r.highlights.length) console.log(`   亮点：${r.highlights.join('；')}`);
      if (r.issues.length) console.log(`   建议：${r.issues.join('；')}`);
    });
    if (digestEval) {
      console.log(`\n=== 摘要卡片预览（${digestEval.len}/${DIGEST_MAX} 字）===`);
      console.log(`   ${digestEval.cardPreview || '（空）'}`);
      if (digestEval.issues.length) console.log(`   提醒：${digestEval.issues.join('；')}`);
    }
    console.log('');
    process.exit(result.ok ? 0 : 1);
  }
}
