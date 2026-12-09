#!/usr/bin/env node
/**
 * cli.mjs — wechat-oa-ops 统一命令行总入口
 *
 * 将全链路 13 个分散脚本收口到统一入口，原样透传参数与退出码，
 * 同时完全保留直接调用 node scripts/<xxx>.mjs 的向后兼容性。
 *
 * 用法：
 *   node scripts/cli.mjs <子命令> [参数...]
 *   node scripts/cli.mjs --help
 */

import { spawnSync } from 'child_process';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const SRC = dirname(fileURLToPath(import.meta.url));

const COMMANDS = {
  doctor:    { type: 'node', file: 'doctor.mjs',         desc: '七项只读体检（支持 --online 后台实时心跳与 --account）' },
  login:     { type: 'node', file: 'login.mjs',          desc: '扫码登录公众号后台（支持 --account 多号隔离）' },
  topic:     { type: 'node', file: 'topic.mjs',          desc: '环节① 域级选题排重、冷却检查、热点匹配（topic hot）与门 A 选题卡' },
  hot:       { type: 'node', file: 'hotspot.mjs',        desc: '站外多源热点选题雷达（头条/百度/微博 + 自动匹配冷却就绪赛道）' },
  write:     { type: 'node', file: 'write.mjs',          desc: '环节② 撰稿骨架、门 B 校验（--deai 联动朱雀去 AI 味）与定稿' },
  title:     { type: 'node', file: 'title-lab.mjs',      desc: '标题/摘要多方案评分与微信首屏截断模拟' },
  fetch:     { type: 'py',   file: 'fetch_material.py',  desc: '零依赖新闻正文提取与图注就近抓图' },
  box:       { type: 'node', file: 'material-box.mjs',   desc: '素材箱九宫格拼图筛查与按题材归档' },
  build:     { type: 'node', file: 'build.mjs',          desc: '环节③ Markdown 抗清洗排版、图片压缩与发文自检' },
  preview:   { type: 'node', file: 'preview-card.mjs',   desc: '合成「手机首屏 + 900×383大图 + 383×383方图」审稿总览图' },
  preflight: { type: 'node', file: 'preflight.mjs',      desc: '一键发前总闸（标题+门B+去AI味+排版+清洗+可选预览/在线探活）' },
  draft:     { type: 'node', file: 'draft.mjs',          desc: '环节④ 自动上传图片回填 CDN 并保存草稿（绝不群发）' },
  multi:     { type: 'node', file: 'multi-draft.mjs',    desc: '多图文（头条 + 次条，最多 8 篇）组合规划与批量存草稿' },
  comments:  { type: 'node', file: 'comments.mjs',       desc: '公众号留言拉取、精选与半自动回复（含 ret=200003 拦截与 --confirm）' },
  analytics: { type: 'node', file: 'analytics.mjs',      desc: '环节⑤ 数据日报、高完读/高转发特征拆解与门 C 归因' },
  test:      { type: 'node', file: 'test.mjs',           desc: '运行离线自动化测试套件' },
};

function printHelp() {
  console.log('\nwechat-oa-ops — 微信公众号半自动运营统一入口\n');
  console.log('用法：node scripts/cli.mjs <子命令> [参数...]\n');
  console.log('可用子命令：');
  for (const [name, meta] of Object.entries(COMMANDS)) {
    console.log(`  ${name.padEnd(11)} ${meta.desc}`);
  }
  console.log('\n示例：');
  console.log('  node scripts/cli.mjs doctor');
  console.log('  node scripts/cli.mjs title --titles "标题A|标题B"');
  console.log('  node scripts/cli.mjs write check draft.md --deai');
  console.log('  node scripts/cli.mjs draft draft.md --account default --dry-run');
  console.log('');
}

const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);

if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
  printHelp();
  process.exit(0);
}

const entry = COMMANDS[cmd];
if (!entry) {
  console.error(`未知子命令：${cmd}`);
  printHelp();
  process.exit(1);
}

const target = join(SRC, entry.file);

if (entry.type === 'py') {
  const pyBins = process.platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python'];
  for (const bin of pyBins) {
    const r = spawnSync(bin, [target, ...rest], { stdio: 'inherit' });
    if (r.error) continue;
    process.exit(r.status ?? 0);
  }
  console.error('未检测到 Python 3 环境，无法运行 fetch_material.py');
  process.exit(1);
}

const r = spawnSync(process.execPath, [target, ...rest], { stdio: 'inherit' });
if (r.error) {
  console.error('执行失败：', r.error.message);
  process.exit(1);
}
process.exit(r.status ?? 0);
