/**
 * build.mjs — 一条命令跑完「渲染 → 图片 → 校验 →（可选）上传回填」
 *
 * 用法：
 *   node src/build.mjs samples/long.md                    # 只出本地稿
 *   node src/build.mjs samples/long.md --theme blue
 *   node src/build.mjs samples/long.md --cover ./img/c.png
 *   node src/build.mjs samples/long.md --upload           # 需先 --login
 *
 * 产物（都在 out/<名字>.*）：
 *   .wx.html          可粘贴片段（图片还没换 mmbiz 链接）
 *   .preview.html     双宽预览页
 *   .meta.json        标题/摘要/字数/图片清单
 *   .images.json      图片处理清单
 *   .wx.uploaded.html 已回填 mmbiz 链接的片段（上传后才生成）
 */

import { spawnSync } from 'child_process';
import { existsSync } from 'fs';
import { resolve, basename, join } from 'path';

const NODE = process.execPath;
const SRC = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function parseArgs(argv) {
  const a = { file: null, out: null, theme: 'red', cover: null, upload: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--out') { a.out = argv[++i]; continue; }
    if (k === '--theme') { a.theme = argv[++i]; continue; }
    if (k === '--cover') { a.cover = argv[++i]; continue; }
    if (k === '--upload') { a.upload = true; continue; }
    if (!k.startsWith('--') && !a.file) a.file = k;
  }
  return a;
}

function run(label, script, args, { allowFail = false } = {}) {
  console.log(`\n▶ ${label}`);
  const r = spawnSync(NODE, [join(SRC, script), ...args], { stdio: 'inherit', encoding: 'utf-8' });
  if (r.status !== 0 && !allowFail) {
    console.log(`\n✗ ${label} 失败（退出码 ${r.status}），后续步骤中止`);
    process.exit(r.status || 1);
  }
  return r.status;
}

const a = parseArgs(process.argv.slice(2));
if (!a.file) {
  console.error('用法: node src/build.mjs <markdown> [--theme red|blue|minimal|warm] [--cover <图>] [--upload] [--out <前缀>]');
  process.exit(1);
}

const name = basename(a.file, '.md');
const outBase = a.out || join('out', name);
const imagesBase = `${outBase}.images`;

// 1. 渲染
run('① 渲染 Markdown -> 微信内联 HTML', 'md2wx.mjs', [a.file, '--out', outBase, '--theme', a.theme]);

// 2. 图片预处理
const coverArgs = a.cover ? ['--cover', a.cover] : ['--cover-auto'];
run('② 图片预处理（缩放/压缩/封面裁切）', 'image-pipeline.mjs', [a.file, '--out', imagesBase, ...coverArgs], { allowFail: true });

// 3. 校验（图片未上传时必然报一条 A-图片 错误，这是预期的）
run('③ 发文前自检', 'verify.mjs', [`${outBase}.wx.html`, `${outBase}.meta.json`], { allowFail: true });

// 4. 上传回填
let uploaded = null;
if (a.upload) {
  // 上传失败绝不能静默：upload-wechat.mjs 用退出码表达结果（0=全成功 2=有失败项 1=异常），
  // 这里必须把非 0 透出去，否则产物看起来"生成成功"但图仍是本地路径。
  const upStatus = run('④ 上传图片到公众号并回填链接', 'upload-wechat.mjs',
    ['--images', `${imagesBase}.json`, '--inject', `${outBase}.wx.html`], { allowFail: true });

  const candidate = `${outBase}.wx.uploaded.html`;
  const hasUploaded = existsSync(resolve(candidate)) && upStatus === 0;

  if (!hasUploaded) {
    console.log('\n' + '!'.repeat(60));
    console.log('✗ 上传未完成，产物图片仍是本地路径');
    console.log('!'.repeat(60));
    console.log(`  退出码：${upStatus}（0=全部成功 2=有失败项 1=异常）`);
    if (existsSync(resolve(candidate))) {
      console.log(`  ${candidate} 已生成但内容不完整，不要使用`);
    }
    console.log('\n  可用的替代做法（实测可靠）：');
    console.log(`    node ${join(SRC, 'draft.mjs')} ${a.file}`);
    console.log('  draft.mjs 走编辑器工具栏上传入口，会自行完成图片上传与 CDN 回填。');
    console.log('');
    process.exit(upStatus || 1);
  }

  uploaded = candidate;
  run('⑤ 回填后复检（此时图片应全部为微信 CDN）', 'verify.mjs', [candidate, `${outBase}.meta.json`], { allowFail: true });
} else {
  console.log('\n▶ ④ 跳过上传（未加 --upload）。当前产物的图片仍是本地路径，粘贴到公众号会显示空白框。');
  console.log('   直接跑 draft.mjs 即可，它会自动上传图片并回填 CDN 链接。');
}

console.log('\n' + '═'.repeat(60));
console.log('产物清单');
console.log('═'.repeat(60));
for (const [label, p] of [
  ['可粘贴片段', `${outBase}.wx.html`],
  ['双宽预览页', `${outBase}.preview.html`],
  ['文稿元数据', `${outBase}.meta.json`],
  ['图片处理清单', `${imagesBase}.json`],
  ['已回填片段', uploaded || '（未上传）'],
]) {
  const okp = label === '已回填片段' ? Boolean(uploaded) : existsSync(resolve(p));
  console.log(`${okp ? '✓' : '·'} ${label.padEnd(12, ' ')} ${p}`);
}
console.log('');
