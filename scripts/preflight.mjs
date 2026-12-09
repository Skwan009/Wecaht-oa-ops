#!/usr/bin/env node
/**
 * preflight.mjs — 一键发前总闸（把 6 步发前检查收口为 1 条红绿灯报告）
 *
 * 自动串联：
 *   1. title-lab.mjs      标题评分、首屏截断与禁词检查
 *   2. write.mjs check    门 B 七项硬指标 + --deai 朱雀去 AI 味自检
 *   3. build.mjs          Markdown 渲染 + 图片压缩 + 双尺寸封面 + verify 自检
 *   4. wx-wash.mjs        微信三层清洗模拟
 *   5. preview-card.mjs   （加 --preview 时）合成手机首屏 + 双封面审稿图
 *   6. mp-session 探活     （加 --online 时）真连后台确认登录态未过期
 *
 * 用法：
 *   node scripts/preflight.mjs <稿件.md> [--theme red] [--out out/xxx] [--account default] [--preview] [--online] [--json]
 */

import { existsSync, mkdirSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { SKILL_ROOT } from './deps.mjs';
import { parseArgs, emit } from './ops-data.mjs';
import { checkSessionOnline } from './lib/mp-session.mjs';
import { generatePreviewCard } from './preview-card.mjs';

const SRC = dirname(fileURLToPath(import.meta.url));

function runJsonScript(scriptName, args) {
  const r = spawnSync(process.execPath, [join(SRC, scriptName), ...args], {
    encoding: 'utf-8',
    timeout: 60000,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout || '');
  } catch {}
  return { status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '', json };
}

const opts = parseArgs(process.argv.slice(2), {
  preview: 'bool',
  online: 'bool',
  json: 'bool',
  'no-deai': 'bool',
});

const fileArg = opts._[0];
if (!fileArg || !existsSync(resolve(fileArg))) {
  emit({
    ok: false,
    error: fileArg ? `文件不存在：${fileArg}` : '请提供待校验的稿件 .md 路径',
    usage: 'node scripts/preflight.mjs <稿件.md> [--theme red] [--out out/xxx] [--account default] [--preview] [--online] [--json]',
  }, 1);
}

const absFile = resolve(fileArg);
const theme = opts.theme || 'red';
const account = opts.account || 'default';
const prefix = resolve(opts.out || join(SKILL_ROOT, 'out', basename(absFile, '.md')));
mkdirSync(dirname(prefix), { recursive: true });

const stages = [];
const blockers = [];
const warnings = [];

// 1. 标题实验室
const tRes = runJsonScript('title-lab.mjs', [absFile, '--json']);
const tOk = Boolean(tRes.json?.ok);
stages.push({
  stage: 'title-lab',
  ok: tOk,
  score: tRes.json?.recommended?.score ?? null,
  recommended: tRes.json?.recommended?.title || null,
});
if (!tOk) blockers.push(`标题未通过评分红线：${(tRes.json?.recommended?.issues || [tRes.stderr || '未知']).join('；')}`);

// 2. 门 B + 去 AI 味
const wArgs = ['check', absFile];
if (!opts['no-deai']) wArgs.push('--deai');
const wRes = runJsonScript('write.mjs', wArgs);
const wOk = Boolean(wRes.json?.pass);
stages.push({
  stage: 'gate-B',
  ok: wOk,
  chars: wRes.json?.chars ?? null,
  deaiScore: wRes.json?.deai?.score ?? wRes.json?.deai?.ai_score ?? null,
  errorCount: wRes.json?.errors?.length ?? 0,
  warningCount: wRes.json?.warnings?.length ?? 0,
});
if (!wOk) {
  for (const e of wRes.json?.errors || []) blockers.push(`[门B] ${e.msg || e}`);
}
for (const w of wRes.json?.warnings || []) warnings.push(`[门B] ${w.msg || w}`);

// 3. 构建排版 + 双封面
const bRes = spawnSync(
  process.execPath,
  [join(SRC, 'build.mjs'), absFile, '--theme', theme, '--out', prefix, '--cover-auto'],
  { encoding: 'utf-8', timeout: 60000 }
);
const htmlFile = `${prefix}.wx.html`;
const metaFile = `${prefix}.meta.json`;
const buildArtifactsOk = existsSync(htmlFile) && existsSync(metaFile);
stages.push({
  stage: 'build',
  ok: buildArtifactsOk,
  htmlFile: buildArtifactsOk ? htmlFile : null,
  metaFile: buildArtifactsOk ? metaFile : null,
});
if (!buildArtifactsOk) {
  blockers.push(`本地构建失败：${(bRes.stderr || bRes.stdout || '').trim().slice(-200)}`);
}

// 4. 微信三层清洗模拟
if (buildArtifactsOk) {
  const washRes = spawnSync(process.execPath, [join(SRC, 'wx-wash.mjs'), htmlFile], {
    encoding: 'utf-8',
    timeout: 30000,
  });
  const washOk = washRes.status === 0;
  stages.push({ stage: 'wx-wash', ok: washOk });
  if (!washOk) blockers.push(`微信清洗模拟发现样式丢失：${(washRes.stdout || washRes.stderr || '').trim().slice(-200)}`);
}

// 5. 可选：视觉预览拼图
let previewPng = null;
if (opts.preview && buildArtifactsOk) {
  try {
    const pv = await generatePreviewCard(prefix);
    previewPng = pv.previewPng;
    stages.push({ stage: 'preview-card', ok: true, previewPng });
  } catch (e) {
    stages.push({ stage: 'preview-card', ok: false, error: e.message });
    warnings.push(`预览拼图生成失败：${e.message}`);
  }
}

// 6. 可选：在线会话探活
if (opts.online) {
  const live = await checkSessionOnline(account);
  stages.push({ stage: 'session-online', ok: live.ok, sessionExpired: live.sessionExpired, reason: live.reason });
  if (!live.ok) blockers.push(`后台会话不可用：${live.reason}`);
}

const readyToDraft = blockers.length === 0;
const report = {
  ok: readyToDraft,
  readyToDraft,
  file: absFile,
  prefix,
  theme,
  account,
  previewPng,
  stages,
  blockers,
  warnings,
  next: readyToDraft
    ? `绿灯通过！可送入草稿箱：node scripts/cli.mjs draft "${absFile}" --theme ${theme}${account !== 'default' ? ` --account ${account}` : ''}`
    : '红灯拦截：请先修复 blockers 中的问题后重跑 preflight',
};

if (opts.json) {
  emit(report, readyToDraft ? 0 : 1);
} else {
  console.log(`\n=== 公众号发前总闸 Preflight：${basename(absFile)} ===`);
  for (const s of stages) {
    console.log(`  ${s.ok ? '✅' : '❌'} ${s.stage}`);
  }
  if (previewPng) console.log(`\n🖼️  视觉预览图：${previewPng}`);
  if (blockers.length) {
    console.log('\n🔴 阻断项（必须修复）：');
    blockers.forEach((b) => console.log(`  - ${b}`));
  }
  if (warnings.length) {
    console.log('\n🟡 提醒项（建议复核）：');
    warnings.forEach((w) => console.log(`  - ${w}`));
  }
  console.log(`\n${readyToDraft ? '🟢 绿灯放行' : '🔴 红灯拦截'}：${report.next}\n`);
  process.exit(readyToDraft ? 0 : 1);
}
