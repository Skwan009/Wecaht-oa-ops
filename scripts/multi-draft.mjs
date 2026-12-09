#!/usr/bin/env node
/**
 * multi-draft.mjs — 多图文组合编排器（头条 + 次条，最多 8 篇）
 *
 * 解决什么：
 *   微信公众号单次群发最多支持 8 篇（1 头条 + 7 次条）。
 *   本脚本支持一次性校验多篇稿件的组合合规性（篇数 ≤8、标题无重复、逐篇 build 产物齐全），
 *   产出组合清单 manifest，并可按序批量送入草稿箱（严格只存草稿，绝不点群发）。
 *
 * 用法：
 *   node scripts/multi-draft.mjs plan <头条.md> <次条1.md> [次条2.md ...] [--theme red] [--out out/multi]
 *   node scripts/multi-draft.mjs submit <manifest.json> [--account default] [--dry-run] [--headful]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { parseArgs, emit, log } from './ops-data.mjs';
import { SKILL_ROOT } from './deps.mjs';

const SRC = dirname(fileURLToPath(import.meta.url));
const MAX_ITEMS = 8;

function runNode(scriptName, args) {
  return spawnSync(process.execPath, [join(SRC, scriptName), ...args], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function cmdPlan(files, opts) {
  if (!files.length) {
    emit({ ok: false, error: '至少需要 1 篇稿件（推荐 2~8 篇：第 1 篇为头条，其余为次条）' }, 1);
    return;
  }
  if (files.length > MAX_ITEMS) {
    emit({ ok: false, error: `单次群发最多 ${MAX_ITEMS} 篇，当前传入 ${files.length} 篇` }, 1);
    return;
  }

  const theme = opts.theme || 'red';
  const outDir = resolve(opts.out || join(SKILL_ROOT, 'out', 'multi'));
  mkdirSync(outDir, { recursive: true });

  const items = [];
  const seenTitles = new Set();
  const errors = [];

  for (let i = 0; i < files.length; i++) {
    const abs = resolve(files[i]);
    const slot = i === 0 ? '头条' : `次条${i}`;
    if (!existsSync(abs)) {
      errors.push(`[${slot}] 文件不存在：${abs}`);
      continue;
    }

    const prefix = join(outDir, `${String(i + 1).padStart(2, '0')}_${basename(abs, '.md')}`);
    log(`构建 [${slot}] ${basename(abs)} ...`);
    const r = runNode('build.mjs', [abs, '--theme', theme, '--out', prefix, '--cover-auto']);
    const metaPath = `${prefix}.meta.json`;
    const htmlPath = `${prefix}.wx.html`;
    if (!existsSync(metaPath) || !existsSync(htmlPath)) {
      errors.push(`[${slot}] 构建失败：${(r.stderr || r.stdout || '').slice(0, 200)}`);
      continue;
    }

    const meta = JSON.parse(readFileSync(metaPath, 'utf-8').replace(/^\uFEFF/, ''));
    const title = String(meta.title || '').trim();
    if (!title) errors.push(`[${slot}] 缺少标题`);
    if (title && seenTitles.has(title)) {
      errors.push(`[${slot}] 标题与前篇重复：「${title}」`);
    }
    if (title) seenTitles.add(title);

    items.push({
      index: i + 1,
      slot,
      source: abs,
      prefix,
      title,
      digest: meta.digest || '',
      form: meta.form || 'long',
      htmlFile: htmlPath,
      metaFile: metaPath,
      imagesFile: `${prefix}.images.json`,
      buildExitCode: r.status,
    });
  }

  const manifestPath = join(outDir, 'multi-draft.manifest.json');
  const manifest = {
    createdAt: new Date().toISOString(),
    theme,
    count: items.length,
    ok: errors.length === 0 && items.length === files.length,
    errors,
    items,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');

  emit({
    ...manifest,
    manifestPath,
    next: manifest.ok
      ? `批量入草稿箱（先 dry-run 验证）：node scripts/multi-draft.mjs submit "${manifestPath}" --dry-run`
      : '请先修复 errors 中列出的问题',
  }, manifest.ok ? 0 : 1);
}

function cmdSubmit(manifestPath, opts) {
  const abs = resolve(manifestPath || '');
  if (!manifestPath || !existsSync(abs)) {
    emit({ ok: false, error: `未找到多图文清单：${manifestPath}` }, 1);
    return;
  }
  const manifest = JSON.parse(readFileSync(abs, 'utf-8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(manifest.items) || !manifest.items.length) {
    emit({ ok: false, error: '清单内没有可提交的稿件' }, 1);
    return;
  }

  const results = [];
  for (const item of manifest.items) {
    log(`提交 [${item.slot}] 《${item.title}》 ...`);
    const args = [item.prefix, '--no-build'];
    if (opts.account) args.push('--account', opts.account);
    if (opts['dry-run']) args.push('--dry-run');
    if (opts.headful) args.push('--headful');

    const r = runNode('draft.mjs', args);
    results.push({
      slot: item.slot,
      title: item.title,
      ok: r.status === 0,
      exitCode: r.status,
      tail: (r.stdout || r.stderr || '').trim().slice(-300),
    });
    if (r.status !== 0) break; // 串行提交，遇错即停防连环异常
  }

  const allOk = results.length === manifest.items.length && results.every((x) => x.ok);
  emit({
    ok: allOk,
    dryRun: Boolean(opts['dry-run']),
    submitted: results.length,
    total: manifest.items.length,
    results,
    reminder: '全部仅保存为草稿（未群发）。请在公众号后台草稿箱确认封面与顺序后手动合并/发表。',
  }, allOk ? 0 : 1);
}

const argv = process.argv.slice(2);
const sub = argv[0];
const opts = parseArgs(argv.slice(1), { 'dry-run': 'bool', headful: 'bool' });

switch (sub) {
  case 'plan':
    cmdPlan(opts._, opts);
    break;
  case 'submit':
    cmdSubmit(opts._[0], opts);
    break;
  default:
    emit({
      ok: false,
      error: '未知子命令',
      usage: [
        'node scripts/multi-draft.mjs plan <头条.md> <次条1.md> [...] [--theme red] [--out out/multi]',
        'node scripts/multi-draft.mjs submit <manifest.json> [--account default] [--dry-run] [--headful]',
      ],
    }, 1);
}
