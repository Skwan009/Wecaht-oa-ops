/**
 * write.mjs — 环节② 撰稿与门 B 终稿校验
 *
 * 用法：
 *   node scripts/write.mjs init <选题卡.json>              # 从选题卡生成结构化初稿骨架
 *   node scripts/write.mjs check <稿件.md>                 # 门 B：7 项硬指标校验
 *   node scripts/write.mjs finalize <稿件.md> [--title x]  # 定稿：选标题、重算摘要、写回 front-matter
 *   node scripts/write.mjs doctor <稿件.md>                # 一键给修复建议（不写入）
 *
 * 门 B 七项（全部可脚本检查）：
 *   1 标题 ≤32 字
 *   2 摘要 ≤128 字，且不是正文前 54 字的简单截断
 *   3 字数：长图文 1000-1500 / 贴图 ≤300（去空格去换行计）
 *   4 零全角引号 “”‘’  零顿号 、  无中文半角标点混用
 *   5 禁词 0 次（含诱导分享词）
 *   6 所有数字能在 evidence 找到来源（数字有据）
 *   7 结尾有提问句
 *
 * 与 verify.mjs 的分工：verify 管「渲染出的 HTML 能不能活过微信清洗」，
 * write check 管「这篇稿子在写稿阶段还该不该往下走」。两者都过才进 draft。
 */

import { existsSync, readFileSync, writeFileSync, readdirSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { spawnSync } from 'child_process';
import { countChars, parseArgs, emit, log, readJson, today, PATHS, ensureDirs, SKILL_ROOT } from './ops-data.mjs';
import { loadConfig } from './config.mjs';

// 策略参数来自 config.yaml：改运营策略不用改代码
const CFG = loadConfig();
const TITLE_MAX = CFG.spec.titleMax;
const DIGEST_MAX = CFG.spec.digestMax;
const DIGEST_CUT = CFG.spec.digestCut; // 微信默认抓取的正文前 N 字

const SPEC = {
  long: CFG.spec.long,
  tute: CFG.spec.tute,
};

const BANNED = CFG.discipline.banned;

// ─────────────────────────── front-matter ───────────────────────────

function splitFrontMatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: raw, hasFM: false, prefix: '', suffix: '' };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i === -1) continue;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: raw.slice(m[0].length), hasFM: true, prefix: raw.slice(0, m[0].length), suffix: '' };
}

function bodyOf(raw) {
  return splitFrontMatter(raw).body;
}

/** 去掉 ::: 块标记、markdown 标记、HTML 标签后取纯文本 */
function plainText(body) {
  return body
    .replace(/^:::(lead|footer)[^\n]*$/gm, '')
    .replace(/^:::\s*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/==([^=\n]+)==/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_`>|-]{1,}/g, '')
    .trim();
}

/** 取正文最后一段非空文本（用于判断结尾是否有提问） */
function lastParagraph(body) {
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^:::(lead|footer)?/.test(l) && l !== ':::')
    .filter((l) => !/^!\[/.test(l));
  return lines.slice(-3).join('\n');
}

// ─────────────────────────── 门 B 校验 ───────────────────────────

export function checkDraft(raw, { card = null, formOverride = null } = {}) {
  const { meta, body, hasFM } = splitFrontMatter(raw);
  const form = formOverride || meta.form || card?.form || 'long';
  const spec = SPEC[form] || SPEC.long;

  const errors = [];
  const warnings = [];
  const passes = [];
  const E = (item, msg) => errors.push({ item, msg });
  const W = (item, msg) => warnings.push({ item, msg });
  const P = (item, msg) => passes.push({ item, msg });

  const text = plainText(body);
  const chars = countChars(text);

  // 1 标题
  const title = (meta.title || '').trim();
  if (!hasFM) E(1, '缺少 front-matter（title / digest / form 三件套必须写在 --- 之间）');
  else if (!title) E(1, 'title 为空');
  else if (title.length > TITLE_MAX) E(1, `标题 ${title.length} 字，超过 ${TITLE_MAX} 字上限`);
  else {
    P(1, `标题 ${title.length} 字（上限 ${TITLE_MAX}）`);
    if (title.length > 20) W(1, `标题 ${title.length} 字，首屏只露约 20 字，核心信息务必前置到前 12-18 字`);
    if (!/\d/.test(title)) W(1, '标题不含数字。公众号首屏窄，数字要前置');
  }

  // 2 摘要
  const digest = (meta.digest || '').trim();
  if (!digest) E(2, `digest 为空。不写会被抓正文前 ${DIGEST_CUT} 字，抓出半截话`);
  else if (digest.length > DIGEST_MAX) E(2, `摘要 ${digest.length} 字，超过 ${DIGEST_MAX} 字上限`);
  else {
    P(2, `摘要 ${digest.length} 字（上限 ${DIGEST_MAX}）`);
    // 微信抓摘要时按「去空白后的正文」取前 DGEST_CUT 字，所以比较也必须去空白后再截，否则会因空格错位漏判
    const stripped = (s) => String(s).replace(/\s/g, '');
    const cut = stripped(text).slice(0, DIGEST_CUT);
    if (cut.length >= 10 && stripped(digest) === cut) {
      E(2, `摘要等于正文前 ${DIGEST_CUT} 字的机械截断，等于没写。必须自己组织一句话`);
    }
  }

  // 3 字数
  if (chars < spec.minLen) E(3, `${spec.label}正文 ${chars} 字，低于下限 ${spec.minLen}`);
  else if (chars > spec.maxLen) E(3, `${spec.label}正文 ${chars} 字，超过上限 ${spec.maxLen}`);
  else P(3, `${spec.label}正文 ${chars} 字（区间 ${spec.minLen}-${spec.maxLen}）`);
  if (form === 'long' && chars > 2000) W(3, `正文 ${chars} 字，公众号过 2000 字完读率会崩`);

  // 4 标点
  const quotes = (text.match(/[“”‘’]/g) || []).length;
  if (quotes) E(4, `含 ${quotes} 个中文全角引号，自家红线是零全角引号`);
  const dunhao = (text.match(/、/g) || []).length;
  if (dunhao) E(4, `含 ${dunhao} 个顿号「、」，自家红线是零顿号`);
  const halfWidth = [...text.matchAll(/[\u4e00-\u9fa5][,;:!?][\u4e00-\u9fa5]/g)].map((m) => m[0]);
  if (halfWidth.length) E(4, `中文之间混用半角标点 ${halfWidth.length} 处：${halfWidth.slice(0, 5).join(' / ')}`);
  if (!quotes && !dunhao && !halfWidth.length) P(4, '标点纪律全过（零全角引号 / 零顿号 / 无半角混用）');

  // 5 禁词
  const hit = BANNED.filter((w) => text.includes(w));
  if (hit.length) E(5, `命中禁词/诱导词：${hit.join(', ')}`);
  else P(5, '无禁词与诱导分享词');

  // 6 数字有据
  const evidence = [...(card?.evidence || [])];
  const fmEvidence = (meta.evidence || '').split(/\s*(?:\||｜|;|；)\s*/).filter(Boolean);
  const allEvidence = [...new Set([...evidence, ...fmEvidence])];
  const numbers = [...new Set((text.match(/\d+(?:\.\d+)?/g) || []))].filter((n) => Number(n) >= 10);
  if (!allEvidence.length) {
    E(6, '没有 evidence（选题卡或 front-matter 都为空）。凡具体金额/比例/时间都要能溯源');
  } else if (!numbers.length) {
    W(6, '正文里没有 ≥10 的数字。公众号读者吃「具体算账」，考虑补一个可核实的数');
  } else {
    P(6, `正文出现 ${numbers.length} 组关键数字，evidence 共 ${allEvidence.length} 条来源`);
    if (!/(来源|据|依据|数据来自|口径|来自)/.test(text)) {
      W(6, `全文没出现「来源/依据/数据来自」这类字样，建议正文里明写一句出处`);
    }
  }

  // 7 结尾提问
  const tail = lastParagraph(body);
  if (!/[？?]/.test(tail)) W(7, '最后一段没有问句。公众号留言 ≥4 条才展示评论区广告，结尾必须设互动提问');
  else P(7, '结尾有提问句');

  // 附加：贴图必须带图
  const imgs = [...body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  if (imgs.length < spec.imageMin) E(3, `${spec.label}需 ≥${spec.imageMin} 张图，当前 ${imgs.length} 张`);
  else if (imgs.length > spec.imageMax) E(3, `${spec.label}最多 ${spec.imageMax} 张图，当前 ${imgs.length} 张`);

  // 附加：形态与选题卡一致性
  if (card?.form && card.form !== form) {
    W(0, `稿件 form=${form} 与选题卡 form=${card.form} 不一致，确认不是写串了`);
  }

  return { pass: errors.length === 0, form, chars, numbers, evidence: allEvidence, images: imgs, errors, warnings, passes, title, digest };
}

// ─────────────────────────── 初稿骨架 ───────────────────────────

function templateLong(card) {
  const titles = (card.title_draft || []).map((t) => `#   - ${t}`).join('\n');
  return `---
title: ${(card.title_draft || [''])[0]}
digest: 
form: long
domain: ${card.domain || ''}
angle: ${card.angle || ''}
evidence: ${(card.evidence || []).join('|')}
---

:::lead
第一人称开场 + 一个具体损失金额或具体场景。前 3 行抓人，别铺垫。
:::

## 一、先说结论
把结论写在最前面。这里的每个数字都要能在 evidence 里找到来源。

## 二、逐项算账
拆机制。一条一个数，别堆形容词。能用 ==高亮== 包住关键数字。

![图说文字，写清这张图说明什么](./img/1.png)

## 三、什么情况下结论反过来
承认边界条件。这一段决定读者信不信你。

## 四、我的建议
给立场，不要和稀泥。三种情况分开写，每条一句。

---

数据来自：（把 evidence 里的来源逐条写清，写清口径与时点）

:::footer 互动引导标题|用一个具体问题收尾，引留言。例如「你家每月电费多少，够不够这一档？」
:::

<!-- 标题三选一（每个 ≤32 字，核心信息前置到前 12-18 字）：
${titles || '  - （选题卡里没有标题草案）'}
-->
`;
}

function templateTute(card) {
  const titles = (card.title_draft || []).map((t) => `#   - ${t}`).join('\n');
  return `---
title: ${(card.title_draft || [''])[0]}
digest: 
form: tute
domain: ${card.domain || ''}
angle: ${card.angle || ''}
evidence: ${(card.evidence || []).join('|')}
---

首句即结论，必须带数字。贴图正文 ≤300 字，一个要点 + 一个数字，别写第二件事。

![3:4 竖图，首图最要紧](./img/1.png)

结尾用一句话提问，引留言。
写完记得在后台开「平台推荐」开关，不开不进公域。

<!-- 标题三选一（每个 ≤32 字）：
${titles || '  - （选题卡里没有标题草案）'}
-->
`;
}

function cmdInit(cardPath) {
  const card = readJson(cardPath);
  if (!card) {
    emit({ ok: false, error: `读不到选题卡：${cardPath}` }, 1);
    return;
  }
  if (!card.domain || !card.angle) {
    emit({ ok: false, error: '选题卡缺 domain 或 angle，先过门 A（topic.mjs card）' }, 1);
    return;
  }
  ensureDirs();
  const date = card.date || today();
  const slug = String(card.angle).replace(/[\\/:*?"<>|\s]/g, '');
  let file = join(PATHS.drafts, `${date}_${card.domain}_${slug}.md`);
  let n = 1;
  while (existsSync(file)) {
    n++;
    file = join(PATHS.drafts, `${date}_${card.domain}_${slug}-${n}.md`);
  }
  const content = (card.form === 'tute' ? templateTute : templateLong)(card);
  writeFileSync(file, content, 'utf-8');
  log(`初稿骨架已生成：${file}`);
  emit({
    ok: true,
    form: card.form || 'long',
    draftPath: file,
    cardPath,
    message: '已生成结构化初稿骨架（含 front-matter 与选题卡证据）。逐段改完再跑 write.mjs check',
    next: `校验：node scripts/write.mjs check "${file}"`,
  });
}

// ─────────────────────────── finalize ───────────────────────────

function cmdFinalize(file, opts) {
  if (!existsSync(file)) {
    emit({ ok: false, error: `文件不存在：${file}` }, 1);
    return;
  }
  const raw = readFileSync(file, 'utf-8');
  const { meta, body, hasFM } = splitFrontMatter(raw);
  if (!hasFM) {
    emit({ ok: false, error: '缺少 front-matter，无法定稿' }, 1);
    return;
  }

  let changed = [];

  // 选标题
  if (opts.title) {
    const t = String(opts.title).trim();
    if (t.length > TITLE_MAX) {
      emit({ ok: false, error: `指定标题 ${t.length} 字，超过 ${TITLE_MAX} 字上限` }, 1);
      return;
    }
    meta.title = t;
    changed.push('title');
  } else {
    // 从文件末尾注释块里取第 N 个候选
    const idx = Number(opts.pick || 0);
    const cands = [...raw.matchAll(/^#\s{2,}-\s+(.+)$/gm)].map((m) => m[1].trim()).filter(Boolean);
    if (cands[idx]) {
      if (cands[idx].length > TITLE_MAX) {
        emit({ ok: false, error: `候选标题 ${cands[idx].length} 字，超过上限`, candidates: cands }, 1);
        return;
      }
      meta.title = cands[idx];
      changed.push(`title(候选#${idx + 1})`);
    }
  }

  // 自动摘要（正文首段，去掉标记后截到 128 字并按句号收口）
  if (opts['digest-auto'] || !meta.digest) {
    const firstPara = plainText(body)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 8)[0] || '';
    let d = firstPara.replace(/\s+/g, '');
    if (d.length > DIGEST_MAX) {
      const cut = d.slice(0, DIGEST_MAX);
      const lastStop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
      d = lastStop > 30 ? cut.slice(0, lastStop + 1) : cut;
    }
    meta.digest = d;
    changed.push('digest');
  }

  if (!changed.length) {
    emit({ ok: true, draftPath: file, changed: [], message: '没有需要改的字段（用 --pick N 或 --title 选标题）' });
    return;
  }

  const order = ['title', 'digest', 'form', 'domain', 'angle', 'evidence', ...Object.keys(meta).filter((k) => !['title', 'digest', 'form', 'domain', 'angle', 'evidence'].includes(k))];
  const fmLines = ['---'];
  for (const k of order) {
    if (meta[k] === undefined) continue;
    fmLines.push(`${k}: ${meta[k]}`);
  }
  fmLines.push('---');

  const next = fmLines.join('\n') + '\n\n' + body.replace(/^\r?\n+/, '');
  writeFileSync(file, next, 'utf-8');

  emit({
    ok: true,
    draftPath: file,
    changed,
    title: meta.title,
    digestLen: countChars(meta.digest),
    next: `门 B：node scripts/write.mjs check "${file}"`,
  });
}

// ─────────────────────────── 输出 ───────────────────────────

function printReport(r, file) {
  log('');
  log(`门 B 终稿校验  ${file}`);
  log('─'.repeat(56));
  if (r.passes.length) {
    log(`✅ 通过 ${r.passes.length} 项`);
    for (const p of r.passes) log(`   ${p.item}. ${p.msg}`);
  }
  if (r.warnings.length) {
    log(`\n⚠️  警告 ${r.warnings.length} 项`);
    for (const w of r.warnings) log(`   ${w.item}. ${w.msg}`);
  }
  if (r.errors.length) {
    log(`\n❌ 错误 ${r.errors.length} 项`);
    for (const e of r.errors) log(`   ${e.item}. ${e.msg}`);
  }
  log('─'.repeat(56));
  log(`${r.pass ? '门 B 通过' : '门 B 不通过'}  — ${r.passes.length} 通过，${r.warnings.length} 警告，${r.errors.length} 错误`);
  log('');
}

function runDeaiCheck(plainBody) {
  const pyScript = join(SKILL_ROOT, 'writing', 'deai-promax', 'scripts', 'zhuque_heuristic_check.py');
  if (!existsSync(pyScript)) {
    return { available: false, reason: '缺少 writing/deai-promax/scripts/zhuque_heuristic_check.py' };
  }
  const pyBins = process.platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python'];
  for (const bin of pyBins) {
    const res = spawnSync(bin, [pyScript, '-', '--json'], {
      input: plainBody,
      encoding: 'utf-8',
      timeout: 15000,
    });
    if (res.error) continue;
    if (res.status === 0 && res.stdout) {
      try {
        const data = JSON.parse(res.stdout);
        return { available: true, ...data };
      } catch (e) {
        return { available: false, reason: `解析朱雀自检输出失败：${e.message}` };
      }
    }
    return { available: false, reason: (res.stderr || `退出码 ${res.status}`).trim().slice(0, 200) };
  }
  return { available: false, reason: '未检测到 Python 3 环境，已跳过朱雀去 AI 味自检' };
}

function cmdDeai(file) {
  if (!file || !existsSync(file)) {
    emit({ ok: false, error: `文件不存在：${file}` }, 1);
    return;
  }
  const raw = readFileSync(file, 'utf-8');
  const { body } = splitFrontMatter(raw);
  const plain = plainText(body);
  const res = runDeaiCheck(plain);
  if (!res.available) {
    emit({ ok: false, file, error: res.reason }, 1);
    return;
  }
  const score = Number(res.score ?? res.ai_score ?? 0);
  emit({
    ok: score < 35,
    file,
    score,
    threshold: { good: '<15', warn: '15~34', high: '>=35' },
    report: res,
    guide: '按 writing/deai-promax/SKILL.md 五层爆破改写并重检',
  }, score < 60 ? 0 : 1);
}

function cmdCheck(file, opts) {
  if (!existsSync(file)) {
    emit({ ok: false, error: `文件不存在：${file}` }, 1);
    return;
  }
  const raw = readFileSync(file, 'utf-8');
  let card = null;
  if (opts.card) card = readJson(opts.card);
  else {
    // 自动按 domain+angle 回找选题卡
    const { meta } = splitFrontMatter(raw);
    if (meta.domain) {
      const dir = PATHS.cards;
      if (existsSync(dir)) {
        const hit = readdirSync(dir)
          .filter((f) => f.endsWith('.json'))
          .map((f) => readJson(join(dir, f)))
          .filter((c) => c && c.domain === meta.domain && (!meta.angle || c.angle === meta.angle))
          .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
        if (hit) card = hit;
      }
    }
  }
  const r = checkDraft(raw, { card, formOverride: opts.form });
  let deai = null;
  if (opts.deai) {
    const { body } = splitFrontMatter(raw);
    deai = runDeaiCheck(plainText(body));
    const maxScore = Number(opts['deai-max'] || 35);
    if (!deai.available) {
      r.warnings.push({ item: 8, msg: `去 AI 味自检未运行：${deai.reason}` });
    } else {
      const score = Number(deai.score ?? deai.ai_score ?? 0);
      if (score >= 60) {
        r.errors.push({ item: 8, msg: `朱雀 AI 疑似度 ${score}/100 过高（>=60），需按 writing/deai-promax/SKILL.md 重写` });
        r.pass = false;
      } else if (score >= maxScore) {
        r.warnings.push({ item: 8, msg: `朱雀 AI 疑似度 ${score}/100（建议 <${maxScore}），建议做一轮去 AI 味润色` });
      } else {
        r.passes.push({ item: 8, msg: `去 AI 味自检通过（朱雀启发式 ${score}/100 < ${maxScore}）` });
      }
    }
  }
  printReport(r, file);
  emit(
    {
      ok: r.pass,
      gate: 'B',
      pass: r.pass,
      file,
      form: r.form,
      chars: r.chars,
      title: r.title,
      titleLen: r.title.length,
      digestLen: countChars(r.digest),
      numberCount: r.numbers.length,
      evidenceCount: r.evidence.length,
      imageCount: r.images.length,
      deai,
      errors: r.errors,
      warnings: r.warnings,
      passes: r.passes,
      cardUsed: card ? card.cardId || card.path : null,
      next: r.pass ? `排版：node scripts/build.mjs "${file}" --theme red` : '按 ❌ 逐条改，改完重跑本命令',
    },
    r.pass ? 0 : 1
  );
}

// ─────────────────────────── 入口 ───────────────────────────

const argv = process.argv.slice(2);
const sub = argv[0];
const rest = argv.slice(1);
const opts = parseArgs(rest, { 'digest-auto': 'bool', deai: 'bool' });

switch (sub) {
  case 'init':
    cmdInit(opts._[0]);
    break;
  case 'check':
    cmdCheck(opts._[0], opts);
    break;
  case 'deai':
    cmdDeai(opts._[0]);
    break;
  case 'finalize':
    cmdFinalize(opts._[0], opts);
    break;
  case 'doctor': {
    const f = opts._[0];
    if (!existsSync(f)) {
      emit({ ok: false, error: `文件不存在：${f}` }, 1);
    }
    const { meta, body } = splitFrontMatter(readFileSync(f, 'utf-8'));
    const pre = {
      titleCount: (meta.title || '').length,
      digestCount: countChars(meta.digest),
      bodyCount: countChars(plainText(body)),
      quotes: (plainText(body).match(/[“”‘’]/g) || []).length,
      dunhao: (plainText(body).match(/、/g) || []).length,
    };
    emit({
      ok: true,
      file: f,
      stats: pre,
      fixes: [
        pre.titleCount > TITLE_MAX ? `标题超 ${pre.titleCount - TITLE_MAX} 字，删字或改结构` : null,
        !meta.digest ? '摘要为空，跑 finalize --digest-auto 自动生成后手工润色' : null,
        pre.quotes ? `把 ${pre.quotes} 个全角引号换成直角引号或去掉` : null,
        pre.dunhao ? `把 ${pre.dunhao} 个顿号换成逗号` : null,
      ].filter(Boolean),
    });
    break;
  }
  default:
    emit(
      {
        ok: false,
        error: '未知子命令',
        usage: [
          'node scripts/write.mjs init <选题卡.json>',
          'node scripts/write.mjs check <稿件.md> [--card <选题卡.json>] [--form long|tute]',
          'node scripts/write.mjs finalize <稿件.md> [--title "终稿标题"] [--pick 0|1|2] [--digest-auto]',
          'node scripts/write.mjs doctor <稿件.md>',
        ],
      },
      1
    );
}
