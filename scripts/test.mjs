/**
 * test.mjs — 全链路自动化测试
 *
 * 覆盖：渲染正确性 / 四主题 / 扩展语法 / 规格边界 / 内容纪律 /
 *       图片管线 / 上传回填（mock）/ 微信清洗抗性 / 安全性 / 幂等性
 *
 * 用法：
 *   node src/test.mjs            # 跑全部
 *   node src/test.mjs --verbose  # 打印每项检查明细
 */

import { spawnSync, spawn } from 'child_process';
import {
  readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, statSync,
} from 'fs';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadPlaywright, SKILL_ROOT as ROOT } from './deps.mjs';

const SRC = dirname(fileURLToPath(import.meta.url));
const TMP = join(ROOT, '.test-tmp');
const EX = join(ROOT, 'examples');
const LONG = join(EX, 'long.md');
const NODE = process.execPath;
const VERBOSE = process.argv.includes('--verbose');

// 需要 playwright 的用例：没有就标 skip 而不是 fail
const pw = loadPlaywright({ required: false });
const HAS_PW = Boolean(pw);

// ────────────────────────── 基础设施 ──────────────────────────

const cases = [];
let BIG_MD = null;
/** @param {object} opts { needPW: 需要 playwright } */
const T = (id, name, fn, opts = {}) => cases.push({ id, name, fn, ...opts });

/** 现场造一张 3000×2000 大图 + 配套 md，作为图片管线的测试素材 */
async function makeBigFixture() {
  const { chromium } = pw;
  const b = await chromium.launch({ headless: true });
  const p = await b.newPage();
  const dataUrl = await p.evaluate(() => {
    const W = 3000, H = 2000;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#8fb8de'); g.addColorStop(0.5, '#e8d5b7'); g.addColorStop(1, '#4a6b8a');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const im = ctx.getImageData(0, 0, W, H);
    const d = im.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - 0.5) * 55;
      d[i] += n; d[i + 1] += n; d[i + 2] += n;
    }
    ctx.putImageData(im, 0, 0);
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.font = 'bold 120px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('测试大图 3000x2000', W / 2, H / 2);
    return cv.toDataURL('image/jpeg', 0.95);
  });
  writeFileSync(join(TMP, 'big-photo.jpg'), Buffer.from(dataUrl.split(',')[1], 'base64'));
  await b.close();

  BIG_MD = fixture(
    'big.md',
    `---\ntitle: 图片管线测试\ndigest: 用于验证大图缩放压缩与封面裁切的测试稿，不用于真实发布。\nform: tute\n---\n\n![测试图说：3000x2000 模拟照片](./big-photo.jpg)\n\n原图约 3MB 超过公众号单图上限，管线应等比缩到 1080 宽并压到 2MB 内，同时裁出两套封面。\n`
  );
}

function run(script, args, opts = {}) {
  const r = spawnSync(NODE, [join(SRC, script), ...args], {
    encoding: 'utf-8',
    timeout: 120000,
    ...opts,
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

function fixture(name, content) {
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, 'utf-8');
  return p;
}

const readOut = (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : '');

// ────────────────────────── 渲染与语法 ──────────────────────────

T('T01', '基础渲染：样张产出三件套且结构合法', (ck) => {
  const r = run('md2wx.mjs', [LONG, '--out', join(TMP, 't01')]);
  ck('渲染进程成功', r.code === 0, r.err.slice(0, 200));
  const html = readOut(join(TMP, 't01.wx.html'));
  ck('wx.html 非空', html.length > 500);
  ck('preview.html 生成', existsSync(join(TMP, 't01.preview.html')));
  ck('meta.json 生成', existsSync(join(TMP, 't01.meta.json')));
  ck('无 <style> 标签', !/<style/i.test(html));
  ck('无 class 属性', !/\sclass="/.test(html));
  ck('无 id 属性', !/\sid="/.test(html));
  ck('无 % 单位', !/[:\s][\d.]+%/.test(html));
});

T('T02', '四主题全部通过自检（除图片项）', (ck) => {
  for (const th of ['red', 'blue', 'warm', 'minimal']) {
    const r = run('md2wx.mjs', [LONG, '--out', join(TMP, `t02-${th}`), '--theme', th]);
    ck(`${th} 渲染成功`, r.code === 0, r.err.slice(0, 120));
    const v = run('verify.mjs', [join(TMP, `t02-${th}.wx.html`), join(TMP, `t02-${th}.meta.json`)]);
    const errs = (v.out.match(/❌ 错误 (\d+) 项/) || [, '0'])[1];
    ck(`${th} 仅图片一项错误`, errs === '1', `实际错误数 ${errs}`);
  }
});

T('T03', '扩展语法：导语卡/引导卡/高亮/图说全部解析', (ck) => {
  const html = readOut(join(TMP, 't01.wx.html'));
  ck('导语卡渲染', /background-color:#fdf2f0/.test(html));
  ck('引导卡渲染', /border-radius:4px/.test(html));
  ck('高亮渲染', /background-color:#fff3cd/.test(html));
  ck('高亮禁用被服务端剥离的 white-space', !/white-space/.test(html));
  ck('高亮内用 nbsp 防折行', /&nbsp;/.test(html) || !/ /.test((html.match(/background-color:#fff3cd[^>]*>([^<]*)</) || [, ''])[1]));
  ck('图说渲染', /color:#8c8c8c;text-align:center/.test(html));
  ck('无 :: 标记残留', !html.includes(':::'));
  ck('无内部占位符', !html.includes('\u0000'));
});

T('T04', '列表符号显式声明（微信会重置 list-style）', (ck) => {
  const md = fixture('t04.md', `---\ntitle: 列表测试标题\n---\n\n- 第一项\n- 第二项\n\n1. 甲\n2. 乙\n`);
  run('md2wx.mjs', [md, '--out', join(TMP, 't04')]);
  const html = readOut(join(TMP, 't04.wx.html'));
  ck('ul 有 list-style-type', /<ul[^>]*list-style-type:disc/.test(html));
  ck('ol 有 list-style-type', /<ol[^>]*list-style-type:decimal/.test(html));
});

T('T05', '链接降级为纯文本并进脚注（个人号正文不可点）', (ck) => {
  const md = fixture('t05.md', `---\ntitle: 链接测试标题\n---\n\n参考[某报道](https://example.com/a)的说法。\n`);
  run('md2wx.mjs', [md, '--out', join(TMP, 't05')]);
  const html = readOut(join(TMP, 't05.wx.html'));
  ck('无 <a> 标签', !/<a\s/i.test(html));
  ck('正文出现纯文本', html.includes('某报道'));
  ck('脚注含链接', html.includes('https://example.com/a'));
});

T('T06', '表格与代码块保留结构', (ck) => {
  const md = fixture('t06.md', `---\ntitle: 表格代码测试\n---\n\n| 项 | 值 |\n|---|---|\n| 差价 | 1200 |\n\n\`\`\`\nconst a = 1;\n\`\`\`\n`);
  run('md2wx.mjs', [md, '--out', join(TMP, 't06')]);
  const html = readOut(join(TMP, 't06.wx.html'));
  ck('table 有固定宽度', /<table[^>]*width:677px/.test(html));
  ck('pre 保留', /<pre[^>]*background-color:#2b2b2b/.test(html));
  ck('pre 内 code 未被二次污染', !/<pre[^>]*><code[^>]*padding:2px 6px/.test(html));
});

// ────────────────────────── 规格边界（应当拒绝） ──────────────────────────

T('T07', '标题超 32 字应被拒', (ck) => {
  const long = '一'.repeat(33);
  const md = fixture('t07.md', `---\ntitle: ${long}\ndigest: 摘要\nform: long\n---\n\n${'正'.repeat(1200)}\n`);
  run('md2wx.mjs', [md, '--out', join(TMP, 't07')]);
  const v = run('verify.mjs', [join(TMP, 't07.wx.html'), join(TMP, 't07.meta.json')]);
  ck('判定不通过', v.code === 1);
  ck('报出标题超限', /超过 32 字上限/.test(v.out), v.out.slice(0, 200));
});

T('T08', '摘要超 128 字应被拒', (ck) => {
  const md = fixture('t08.md', `---\ntitle: 摘要测试\ndigest: ${'字'.repeat(129)}\nform: long\n---\n\n${'正'.repeat(1200)}\n`);
  run('md2wx.mjs', [md, '--out', join(TMP, 't08')]);
  const v = run('verify.mjs', [join(TMP, 't08.wx.html'), join(TMP, 't08.meta.json')]);
  ck('判定不通过', v.code === 1);
  ck('报出摘要超限', /超过 128 字上限/.test(v.out));
});

T('T09', '长图文字数不足 1000 应被拒', (ck) => {
  const md = fixture('t09.md', `---\ntitle: 字数测试\ndigest: 摘要够长的一段话\nform: long\n---\n\n就一句话。\n`);
  run('md2wx.mjs', [md, '--out', join(TMP, 't09')]);
  const v = run('verify.mjs', [join(TMP, 't09.wx.html'), join(TMP, 't09.meta.json')]);
  ck('判定不通过', v.code === 1);
  ck('报出字数不足', /低于下限 1000/.test(v.out));
});

T('T10', '贴图超 300 字应被拒', (ck) => {
  const md = fixture('t10.md', `---\ntitle: 贴图字数\ndigest: 摘要\nform: tute\n---\n\n${'正'.repeat(320)}\n`);
  run('md2wx.mjs', [md, '--out', join(TMP, 't10')]);
  const v = run('verify.mjs', [join(TMP, 't10.wx.html'), join(TMP, 't10.meta.json')]);
  ck('判定不通过', v.code === 1);
  ck('报出贴图超限', /超过上限 300/.test(v.out));
});

// ────────────────────────── 内容纪律 ──────────────────────────

T('T11', '全角引号/顿号/半角混用/禁词全部拦下', (ck) => {
  const md = fixture(
    't11.md',
    `---\ntitle: 标点测试\ndigest: 摘要内容\nform: long\n---\n\n他说“这个省电”，还有甲、乙两种，差价省下来,够交几年，震惊所有人。\n${'正'.repeat(1100)}\n`
  );
  run('md2wx.mjs', [md, '--out', join(TMP, 't11')]);
  const v = run('verify.mjs', [join(TMP, 't11.wx.html'), join(TMP, 't11.meta.json')]);
  ck('拦下全角引号', /中文全角引号/.test(v.out));
  ck('拦下顿号', /顿号/.test(v.out));
  ck('拦下半角标点混用', /半角标点/.test(v.out));
  ck('拦下禁词', /命中禁词/.test(v.out));
});

// ────────────────────────── 安全性 ──────────────────────────

T('T12', '内联 HTML 注入应被净化（script/iframe/on* 事件）', (ck) => {
  const md = fixture(
    'T12.md',
    `---\ntitle: 注入测试\ndigest: 摘要\nform: long\n---\n\n<script>alert(1)</script>\n\n<iframe src="http://evil.com"></iframe>\n\n<img src=x onerror="alert(2)">\n\n${'正'.repeat(1100)}\n`
  );
  run('md2wx.mjs', [md, '--out', join(TMP, 't12')]);
  const html = readOut(join(TMP, 't12.wx.html'));
  ck('无 <script>', !/<script/i.test(html), html.match(/<script[^>]*>/i)?.[0] || '');
  ck('无 <iframe>', !/<iframe/i.test(html));
  ck('无 on* 事件属性', !/\son\w+\s*=/i.test(html), html.match(/\son\w+\s*=[^ >]*/i)?.[0] || '');
});

// ────────────────────────── 图片管线 ──────────────────────────

T('T13', '大图缩放 + 压到 2MB 内 + 双尺寸封面', (ck) => {
  const r = run('image-pipeline.mjs', [BIG_MD, '--out', join(TMP, 't13'), '--cover-auto']);
  ck('管线成功', r.code === 0, r.err.slice(0, 200));
  const j = JSON.parse(readOut(join(TMP, 't13.json')) || '{}');
  const it = (j.items || [])[0] || {};
  ck('宽度缩到 1080', it.output?.w === 1080, `实际 ${it.output?.w}`);
  ck('体积进 2MB 内', (it.output?.bytes || 0) <= 2 * 1024 * 1024);
  ck('原图确实更大', (it.original?.bytes || 0) > 1024 * 1024);
  const main = join(TMP, 'cover-900x383.jpg');
  const sq = join(TMP, 'cover-383x383.jpg');
  ck('封面主图生成', existsSync(main));
  ck('封面方图生成', existsSync(sq));
}, { needPW: true });

T('T14', '图片缺失应报 warning 而不是崩', (ck) => {
  const md = fixture('t14.md', `---\ntitle: 缺图测试\ndigest: 摘要\n---\n\n![不存在](./img/nope.png)\n`);
  const r = run('image-pipeline.mjs', [md, '--out', join(TMP, 't14')]);
  ck('进程未崩溃', r.code === 0, r.err.slice(0, 200));
  const j = JSON.parse(readOut(join(TMP, 't14.json')) || '{}');
  ck('标记为 missing', j.items?.[0]?.action === 'missing', JSON.stringify(j.items?.[0]));
  ck('有 warning', (j.warnings || []).length > 0);
});

// ────────────────────────── 微信清洗抗性 ──────────────────────────

T('T15', '微信三层清洗后样式零丢失', (ck) => {
  const r = run('wx-wash.mjs', [join(TMP, 't01.wx.html')]);
  ck('清洗进程成功', r.code === 0, r.err.slice(0, 200));
  ck('无丢弃声明', /"droppedDecls":\s*\[\s*\]/.test(r.out), r.out.slice(0, 300));
  ck('class 全清', /"removedClass":\s*0/.test(r.out));
  const m = r.out.match(/"styleDecls":\s*"(\d+)\/(\d+) 保留"/);
  ck('声明数与元素数相等', m && m[1] === m[2], m ? m[0] : '未匹配');
});

// ────────────────────────── 上传链路（mock） ──────────────────────────

T('T16', 'mock 上传 → 拿 url → 回填 → 复检全通过', async (ck) => {
  // 起本地假后台
  const srv = spawn(NODE, [join(SRC, 'mock-mp-server.mjs'), '8899'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 900));

  try {
    // 准备清单与待回填 HTML
    run('md2wx.mjs', [BIG_MD, '--out', join(TMP, 't16')]);
    run('image-pipeline.mjs', [BIG_MD, '--out', join(TMP, 't16.images'), '--cover-auto']);

    const up = run('upload-wechat.mjs', [
      '--mock',
      '--images', join(TMP, 't16.images.json'),
      '--inject', join(TMP, 't16.wx.html'),
    ]);
    ck('上传成功', /"ok":\s*true/.test(up.out), up.out.slice(0, 300));
    ck('拿到 mmbiz 链接', /mmbiz\.qpic\.cn/.test(up.out));

    const injected = join(TMP, 't16.wx.uploaded.html');
    ck('回填文件生成', existsSync(injected));
    const html = readOut(injected);
    ck('img src 已换成 mmbiz', /<img[^>]*src="https:\/\/mmbiz\.qpic\.cn/.test(html));
    ck('原本地路径已消失', !html.includes('./img/big-photo.jpg'));

    const v = run('verify.mjs', [injected, join(TMP, 't16.meta.json')]);
    // 判定标准是「零错误」，警告（如缺问句）属于可发状态
    ck('复检零错误', /0 错误/.test(v.out), v.out.slice(-260));
    ck('图片项已转为通过', /全部为微信 CDN 链接/.test(v.out), '');
  } finally {
    srv.kill();
  }
}, { needPW: true });

// ────────────────────────── 幂等性 ──────────────────────────

T('T17', '同一篇连续渲染两次结果完全一致', (ck) => {
  run('md2wx.mjs', [LONG, '--out', join(TMP, 't17a')]);
  run('md2wx.mjs', [LONG, '--out', join(TMP, 't17b')]);
  const a = readOut(join(TMP, 't17a.wx.html'));
  const b = readOut(join(TMP, 't17b.wx.html'));
  ck('两次渲染字节一致', a === b, `${a.length} vs ${b.length}`);
});

// ────────────────────────── 运营链路：选题 / 撰稿 / 数据 ──────────────────────────

/** 给 topic/write/analytics 用的隔离数据根，避免污染真实运营数据 */
const OPS_ROOT = join(TMP, 'ops-data');
/** 运行运营类脚本：注入 WECHAT_OPS_DATA，stdout 一律是 JSON */
function runOps(script, args, extraEnv = {}) {
  return run(script, args, { env: { ...process.env, WECHAT_OPS_DATA: OPS_ROOT, ...extraEnv } });
}
const jsonOf = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

T('T18', '选题排重：域冷却 + 落点轮换 + 证据强制', (ck) => {
  const init = runOps('topic.mjs', ['init']);
  ck('init 成功', init.code === 0, init.err.slice(0, 200));

  const ok = runOps('topic.mjs', [
    'card', '--domain', '家电能效', '--angle', '差价回本周期', '--form', 'long',
    '--title', '一级能效空调多花1200元几年才省回来|空调一级和三级差1200元值不值|花1200买一级能效算完后悔了',
    '--audience', '准备换空调的老小区住户',
    '--evidence', '卖场参数牌|本省居民阶梯电价第一档',
    '--reason', '空调换季前两周装机量上来',
  ]);
  ck('首张卡门 A 通过', ok.code === 0, ok.err.slice(0, 200));
  const cardPath = jsonOf(ok.out)?.cardPath;
  ck('选题卡落盘', Boolean(cardPath) && existsSync(cardPath));

  // 无证据必须打回
  const noEv = runOps('topic.mjs', [
    'card', '--domain', '家电能效', '--angle', '待机功耗', '--form', 'long',
    '--title', 'a1|b2|c3', '--audience', '住户', '--reason', '',
  ]);
  ck('无证据打回', noEv.code === 1);
  ck('明确报 evidence 为空', /evidence 为空/.test(jsonOf(noEv.out)?.errors?.join('') || ''));

  // 登记后同域同日再提同落点应被拒
  const rec = runOps('topic.mjs', ['record', cardPath, '--title', '一级能效空调多花1200元几年才省回来']);
  ck('历史登记成功', rec.code === 0, rec.err.slice(0, 200));

  const dup = runOps('topic.mjs', [
    'card', '--domain', '家电能效', '--angle', '差价回本周期', '--form', 'long',
    '--title', 'x1|x2|x3', '--audience', '准备换空调的住户', '--evidence', '卖场参数牌', '--reason', '换季装机高峰',
  ]);
  const dupErr = (jsonOf(dup.out)?.errors || []).join(' ');
  ck('同域冷却未到被拒', dup.code === 1);
  ck('报冷却天数', /冷却要求/.test(dupErr), dupErr.slice(0, 120));
  ck('报落点重复', /落点重复/.test(dupErr), dupErr.slice(0, 120));

  // 换落点 + urgency 才放行
  const esc = runOps('topic.mjs', [
    'card', '--domain', '家电能效', '--angle', '待机功耗', '--form', 'tute',
    '--title', '机顶盒待机一年白扔85元|待机功耗一年吃掉85块|关掉这个开关一年省85',
    '--audience', '老小区自采暖住户', '--evidence', '家用电器待机功耗国标|本省电价第一档',
    '--reason', '采暖季前提醒', '--urgency',
  ]);
  ck('换落点 + urgency 放行', esc.code === 0, esc.err.slice(0, 200));

  const list = runOps('topic.mjs', ['list']);
  const d = jsonOf(list.out)?.domains?.find((x) => x.domain === '家电能效');
  ck('list 反映冷却状态', d?.ready === false && d?.remainingCooldown === 2, JSON.stringify({ ready: d?.ready, left: d?.remainingCooldown }));
});

T('T19', '门 B 终稿校验：七项硬指标各拦各的', (ck) => {
  const base = (over = {}) => {
    const meta = {
      title: '一级能效空调多花1200元几年才省回来',
      digest: '同样1.5匹，一级和三级差价1200元。按每天开8小时算，一年只省132元，我把回本周期算给你看。',
      form: 'long',
      evidence: '卖场参数牌|本省居民阶梯电价第一档',
      ...over,
    };
    const body = readFileSync(LONG, 'utf-8').replace(/^---[\s\S]*?\n---\n/, '');
    return `---\n${Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}`;
  };

  const good = runOps('write.mjs', ['check', fixture('t19-good.md', base())]);
  ck('合格稿门 B 通过', good.code === 0, good.err.slice(-300));
  const gj = jsonOf(good.out);
  ck('七项无错误', gj?.errors?.length === 0, JSON.stringify(gj?.errors));
  ck('字数在区间内', gj?.chars >= 1000 && gj?.chars <= 1500, String(gj?.chars));

  // 标题超长
  const longTitle = '一'.repeat(33);
  const t1 = runOps('write.mjs', ['check', fixture('t19-t1.md', base({ title: longTitle }))]);
  ck('标题超 32 字被拦', t1.code === 1 && /超过 32 字/.test(JSON.stringify(jsonOf(t1.out)?.errors)));

  // 摘要机械截断：必须从「纯文本正文的头 54 字」截，而不是某个段落
  const body = readFileSync(LONG, 'utf-8').replace(/^---[\s\S]*?\n---\n/, '');
  const plain = body
    .replace(/^:::(lead|footer)[^\n]*$/gm, '')
    .replace(/^:::\s*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/==([^=\n]+)==/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_`>|-]{1,}/g, '')
    .replace(/\s/g, '')
    .slice(0, 54);
  const t2 = runOps('write.mjs', ['check', fixture('t19-t2.md', base({ digest: plain }))]);
  ck('摘要等于正文前 54 字被拦', t2.code === 1 && /机械截断/.test(JSON.stringify(jsonOf(t2.out)?.errors)));

  // 全角引号 + 顿号
  const dirty = base().replace('空调的设计寿命', '“行业惯例”、空调的设计寿命');
  const t3 = runOps('write.mjs', ['check', fixture('t19-t3.md', dirty)]);
  const e3 = JSON.stringify(jsonOf(t3.out)?.errors);
  ck('全角引号被拦', /全角引号/.test(e3), e3.slice(0, 160));
  ck('顿号被拦', /顿号/.test(e3), e3.slice(0, 160));

  // 禁词
  const t4 = runOps('write.mjs', ['check', fixture('t19-t4.md', base().replace('空调的设计寿命', '震惊，空调的设计寿命'))]);
  ck('禁词被拦', t4.code === 1 && /禁词/.test(JSON.stringify(jsonOf(t4.out)?.errors)));

  // 无证据
  const t5 = runOps('write.mjs', ['check', fixture('t19-t5.md', base({ evidence: '' }))]);
  ck('无 evidence 被拦', t5.code === 1 && /evidence/.test(JSON.stringify(jsonOf(t5.out)?.errors)));
});

T('T20', '数据日报：同域满 6 篇才归因，未满明确不许下结论', (ck) => {
  const rows = [];
  for (let i = 1; i <= 6; i++) {
    rows.push({
      appmsgid: `2000000${i}`, title: `家电能效第${i}篇`, domain: '家电能效',
      create_time: Math.floor(new Date(`2026-10-2${i}`).getTime() / 1000),
      read_num: 1000 + i * 137, finish_rate: 0.41 + i * 0.01,
      share_num: 30 + i, like_num: 12 + i,
    });
  }
  rows.push({
    appmsgid: '200000099', title: '水电燃气唯一一篇', domain: '水电燃气',
    create_time: Math.floor(new Date('2026-10-30').getTime() / 1000),
    read_num: 880, finish_rate: 0.39, share_num: 21, like_num: 9,
  });
  const dataFile = fixture('t20-msgdata.json', JSON.stringify(rows));

  const r = runOps('analytics.mjs', ['attach', '--msgdata', dataFile, '--date', '2026-10-31']);
  ck('attach 成功', r.code === 0, r.err.slice(0, 300));
  const reportPath = jsonOf(r.out)?.report;
  ck('日报落盘', Boolean(reportPath) && existsSync(reportPath));

  const md = readOut(reportPath || '');
  ck('满 6 篇的域标可以归因', /家电能效 \| 6 \|.*\| 可以 \|/.test(md), md.split('\n').find((l) => l.includes('家电能效')) || '');
  ck('未满 6 篇的域标不行', /水电燃气 \| 1 \|.*\| 不行 \|/.test(md), md.split('\n').find((l) => l.includes('水电燃气')) || '');
  ck('明确写出还差几篇', /还差 5 篇才能归因/.test(md));
  ck('完读率按百分比渲染', /44\.50%/.test(md), md.split('\n').find((l) => l.includes('家电能效')) || '');

  // 完读率 0-100 与 0-1 两种口径都要归一
  const alt = fixture('t20-alt.json', JSON.stringify([
    { appmsgid: '1', title: 'x', domain: '车险用车', read_num: 500, finish_rate: 43.5 },
  ]));
  const r2 = runOps('analytics.mjs', ['attach', '--msgdata', alt, '--date', '2026-10-31']);
  const md2 = readOut(jsonOf(r2.out)?.report || '');
  ck('百分比口径归一成小数', /43\.50%/.test(md2), md2.split('\n').find((l) => l.includes('车险用车')) || '');
});

T('T21', '列表加粗前缀后必须断开字重，否则整行变粗', (ck) => {
  const md = fixture('t21-list.md', [
    '---',
    'title: 列表断字重测试稿',
    'digest: 这一篇专门用来验证列表里加粗前缀后面的说明文字会不会跟着变粗。',
    '---',
    '',
    ':::lead',
    '列表里写加粗前缀是常事，但微信会把字重串到后面的说明上，整行都变粗。',
    ':::',
    '',
    '## 三种情况',
    '',
    '1. **只夏天制冷，冬天有暖气**：买三级能效够用，差价省下来够交好几年电费。',
    '2. **冬天也靠空调取暖**：一级能效值得买，回本周期能压到三年左右。',
    '3. **每天开机不超过两小时**：什么能效等级都无所谓，该看的是噪音和售后。',
    '',
    ':::footer',
    '你家的开机时长|真正决定该不该多掏这笔钱的，是这台机器一年开多少小时。你家长时间开吗？',
    ':::',
  ].join('\n'));

  const outBase = join(TMP, 't21');
  const r = spawnSync(NODE, [join(SRC, 'md2wx.mjs'), md, '--out', outBase], { encoding: 'utf-8' });
  ck('渲染成功', r.status === 0, r.stderr?.slice(0, 300));
  const html = readFileSync(`${outBase}.wx.html`, 'utf-8');

  const strongCloses = [...html.matchAll(/<\/strong>/g)];
  ck('稿件里确实有加粗前缀', strongCloses.length >= 3, `实际 ${strongCloses.length} 处`);

  let leaked = 0;
  for (const m of strongCloses) {
    const after = html.slice(m.index + m[0].length);
    if (/^\s*$/.test(after)) continue;
    if (/^<span style="font-weight:normal;">/.test(after)) continue;
    if (/^<\/(p|li|td)>/.test(after)) continue;
    leaked += 1;
  }
  ck('所有加粗前缀后都断开了字重', leaked === 0, `${leaked} 处未断开`);

  // verify 也要能拦下退化的片段
  const broken = html.replace(/font-weight:normal;/g, '');
  const badFile = join(TMP, 't21-broken.wx.html');
  writeFileSync(badFile, broken, 'utf-8');
  const metaFile = `${outBase}.meta.json`;
  const v = spawnSync(NODE, [join(SRC, 'verify.mjs'), badFile, metaFile], { encoding: 'utf-8' });
  ck('verify 能拦下没有断字重的片段', /A-列表/.test(v.stdout) && /没有断开字重/.test(v.stdout), v.stdout.slice(-400));
});

T('T22', '策略参数读 config.yaml，改配置立刻生效', async (ck) => {
  const { parseSimpleYaml, DEFAULTS } = await import('./config.mjs');
  const parsed = parseSimpleYaml([
    'spec:',
    '  titleMax: 28',
    '  long:',
    '    minLen: 800',
    'attribution:',
    '  minSamples: 4',
    'discipline:',
    '  banned:',
    '    - 绝对',
    '    - 一定',
  ].join('\n'));

  ck('解析出顶层节', parsed.spec && parsed.discipline);
  ck('数字解析成数字', parsed.spec.titleMax === 28, String(parsed.spec.titleMax));
  ck('二级嵌套保留', parsed.spec.long?.minLen === 800, JSON.stringify(parsed.spec.long));
  ck('数组按块读取', Array.isArray(parsed.discipline.banned) && parsed.discipline.banned.length === 2,
    JSON.stringify(parsed.discipline.banned));

  // 用自定义 config 跑一次 write check：标题上限改成 10 字，20 字标题就该被拦
  const cfgFile = join(TMP, 't22-config.yaml');
  writeFileSync(cfgFile, [
    'spec:',
    '  titleMax: 10',
    '  digestMax: 128',
    '  digestCut: 54',
    '  long:',
    '    label: 长图文',
    '    minLen: 1000',
    '    maxLen: 1500',
    '    imageMin: 1',
    '    imageMax: 9',
    '  tute:',
    '    label: 贴图',
    '    minLen: 0',
    '    maxLen: 300',
    '    imageMin: 1',
    '    imageMax: 9',
  ].join('\n'));

  const r = runOps('write.mjs', ['check', LONG], { WECHAT_OPS_CONFIG: cfgFile });
  const j = jsonOf(r.out);
  ck('放宽/收紧后校验按新配置走', j && j.pass === false, JSON.stringify(j?.errors || []).slice(0, 300));
  ck('报错里体现新的上限 10', JSON.stringify(j?.errors || []).includes('10'), JSON.stringify(j?.errors || []).slice(0, 200));

  // 没有配置时用默认值
  ck('默认值兜底完整', DEFAULTS.spec.titleMax === 32 && DEFAULTS.attribution.minSamples === 6);
});

T('T23', 'doctor 体检：报告每个环节可用性并给出退出码', (ck) => {
  // 用全新的空目录，确认「没初始化」能被查出来（OPS_ROOT 已被 T18 初始化过，不能复用）
  const emptyRoot = join(TMP, 't23-empty-data');
  rmSync(emptyRoot, { recursive: true, force: true });

  const r = spawnSync(NODE, [join(SRC, 'doctor.mjs'), '--json'], {
    encoding: 'utf-8',
    env: { ...process.env, WECHAT_OPS_DATA: emptyRoot },
  });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* 下面会报 */ }
  ck('输出合法 JSON', Boolean(j), r.stdout.slice(0, 200));
  if (!j) return;

  ck('有 summary 统计', typeof j.summary?.ok === 'number' && typeof j.summary?.fail === 'number');
  ck('列出立即可用环节', Array.isArray(j.usable));
  ck('列出不可用环节', Array.isArray(j.broken));
  ck('每个环节都有 readiness 与原因',
    j.readiness && Object.values(j.readiness).every((v) => typeof v.usable === 'boolean' && typeof v.reason === 'string'));

  // 浏览器环节应当可用（本机 D:/msPlaywright 已就位）
  ck('浏览器环节判定可用', j.readiness['浏览器']?.usable === true, JSON.stringify(j.readiness['浏览器']));
  // 空数据根必须判为不可用，且不能被 doctor 顺手创建出来
  ck('空数据根被识别为不可用', j.readiness['数据根']?.usable === false, JSON.stringify(j.readiness['数据根']));
  ck('doctor 不会自动创建数据根', !existsSync(emptyRoot), '目录被意外创建了');

  // 人读模式能跑通
  const human = spawnSync(NODE, [join(SRC, 'doctor.mjs')], {
    encoding: 'utf-8',
    env: { ...process.env, WECHAT_OPS_DATA: join(TMP, 'ops-data') },
  });
  ck('人读模式有汇总行', /体检完毕/.test(human.stdout), human.stdout.slice(-300));
  ck('人读模式给出下一步', /下一步|立即可用/.test(human.stdout));
});

// ────────────────────────── 运行 ──────────────────────────

T('T24', 'analytics 的页内 fetch 必须传函数而不是字符串', async (ck) => {
  const src = readFileSync(join(SRC, 'analytics.mjs'), 'utf-8');

  // Playwright 的 evaluate 收到字符串时返回 undefined，整条数据通路会静默失败。
  // 这里做源码级守卫：FETCH_SCRIPT 必须是箭头函数字面量，不能是模板字符串。
  ck('FETCH_SCRIPT 是函数而非字符串',
    /const FETCH_SCRIPT = async \(\{/.test(src),
    'FETCH_SCRIPT 不是 async 箭头函数，evaluate 会返回 undefined');

  ck('没有 evaluate 传字符串的写法',
    !/evaluate\(\s*FETCH_SCRIPT\s*,\s*\{\s*url\s*\}\s*\)/.test(src) || /const FETCH_SCRIPT = async/.test(src),
    'evaluate(FETCH_SCRIPT) 的 FETCH_SCRIPT 必须是函数');

  // 真机行为对照，确认这个坑是真的（不依赖登录态）
  const { chromium } = pw;
  if (!chromium) { ck('playwright 可用', false, '未加载 playwright'); return; }
  const b = await chromium.launch({ headless: true });
  try {
    const p = await b.newPage();
    const asString = await p.evaluate('async () => ({ status: 200 })');
    const asFunc = await p.evaluate(async () => ({ status: 200 }));
    ck('字符串形式确实返回 undefined', asString === undefined, JSON.stringify(asString));
    ck('函数形式正常返回对象', asFunc?.status === 200, JSON.stringify(asFunc));
  } finally {
    await b.close();
  }
});

T('T25', '注册检查：只认 ~/.dsh/skills 与新字段名', async (ck) => {
  const { judgeRegistration } = await import('./registration.mjs');
  const dsh = join(TMP, 't25-dsh');
  rmSync(dsh, { recursive: true, force: true });
  mkdirSync(dsh, { recursive: true });

  // ① 没装进 dsh/skills —— 模型看不到
  const r1 = judgeRegistration({
    frontmatter: { name: 'wechat-ops' }, skillName: 'wechat-ops',
    dshSkillsDir: dsh, skillRoot: 'C:/somewhere/wechat-ops',
  });
  ck('没装在 dsh/skills 里判为不可用', r1.status === 'fail', JSON.stringify(r1));
  ck('给出 mklink 命令', r1.lines.some((l) => /mklink \/J/.test(l.msg)), JSON.stringify(r1.lines));

  // ② 装上但 front-matter 用了旧字段名 —— DSH 会整个忽略
  mkdirSync(join(dsh, 'wechat-ops'), { recursive: true });
  writeFileSync(join(dsh, 'wechat-ops', 'SKILL.md'), '---\nname: wechat-ops\n---\n', 'utf-8');
  const r2 = judgeRegistration({
    frontmatter: { name: 'wechat-ops', disableModelInvocation: 'false' },
    skillName: 'wechat-ops', dshSkillsDir: dsh,
  });
  ck('旧字段名 disableModelInvocation 判为不可用', r2.status === 'fail', JSON.stringify(r2));
  ck('说明会被整个忽略', r2.lines.some((l) => /整个忽略/.test(l.msg)), JSON.stringify(r2.lines));

  // ③ 新字段名写 true —— 只有人工能敲
  const r3 = judgeRegistration({
    frontmatter: { name: 'wechat-ops', 'disable-model-invocation': 'true' },
    skillName: 'wechat-ops', dshSkillsDir: dsh,
  });
  ck('disable-model-invocation:true 判为不可用', r3.status === 'fail', JSON.stringify(r3));

  // ④ 正常 front-matter
  const r4 = judgeRegistration({
    frontmatter: { name: 'wechat-ops', description: 'x' },
    skillName: 'wechat-ops', dshSkillsDir: dsh,
  });
  ck('正常 front-matter 判为可用', r4.status === 'ok', JSON.stringify(r4));

  // ⑤ user-invocable: false 只是提醒，模型仍然能调
  const r5 = judgeRegistration({
    frontmatter: { name: 'wechat-ops', 'user-invocable': 'false' },
    skillName: 'wechat-ops', dshSkillsDir: dsh,
  });
  ck('user-invocable:false 只给提醒不算失败', r5.status === 'warn', JSON.stringify(r5));

  // ⑥ 布尔写法也要认（front-matter 解析出来可能是 true 而不是 'true'）
  const r6 = judgeRegistration({
    frontmatter: { name: 'wechat-ops', 'disable-model-invocation': true },
    skillName: 'wechat-ops', dshSkillsDir: dsh,
  });
  ck('布尔 true 同样拦住', r6.status === 'fail', JSON.stringify(r6));
});

T('T26', 'Profile 并发锁与多账号路径隔离', async (ck) => {
  const { acquireProfileLock, releaseProfileLock, resolveAccountPaths } = await import('./deps.mjs');
  const lockDir = join(TMP, 't26-profile');
  const lock1 = await acquireProfileLock(lockDir, { waitTimeoutMs: 800 });
  ck('首次获取 Profile 锁成功', existsSync(lock1));

  let blocked = false;
  try {
    await acquireProfileLock(lockDir, { waitTimeoutMs: 600 });
  } catch (e) {
    blocked = /正被另一进程占用/.test(e.message);
  }
  ck('同 Profile 并发加锁被拦截', blocked);

  releaseProfileLock(lock1);
  ck('释放锁后锁文件已删除', !existsSync(lock1));

  const lock2 = await acquireProfileLock(lockDir, { waitTimeoutMs: 500 });
  releaseProfileLock(lock2);
  ck('释放后可再次获取锁', true);

  const pDef = resolveAccountPaths('default');
  const pBiz = resolveAccountPaths('biz_01');
  ck('默认账号向后兼容本地 .wechat-profile', pDef.profileDir.endsWith('.wechat-profile'), pDef.profileDir);
  ck('多账号隔离到独立 accounts/<name> 目录', pBiz.profileDir.includes('biz_01') && pBiz.profileDir !== pDef.profileDir, pBiz.profileDir);

  let rejected = false;
  try { resolveAccountPaths('../evil'); } catch { rejected = true; }
  ck('非法账号名防路径穿越', rejected);
});

T('T27', '标题实验室：多方案评分、首屏截断与禁词拦截', async (ck) => {
  const { scoreTitle, evaluateDigest } = await import('./title-lab.mjs');
  const good = scoreTitle('电费多交300元才发现，老冰箱待机比开空调还费电');
  const bad = scoreTitle('震惊全网！不转不是中国人，这件事太可怕了');
  ck('数字+反差标题高分且通过', good.pass && good.score >= 80, JSON.stringify(good));
  ck('首屏 18 字截断预览包含分隔符', good.foldPreview.includes('│'), good.foldPreview);
  ck('禁词标题不通过且扣分', !bad.pass && bad.score < good.score, JSON.stringify(bad));
  const dig = evaluateDigest('实测三台不同年份冰箱待机功耗，算出一年电费差价与换机回本周期。');
  ck('摘要校验通过', dig.ok && dig.len > 0);
});

T('T28', '门 B 去 AI 味联动：write.mjs deai 调用朱雀启发式自检', async (ck) => {
  const sample = join(dirname(SRC), 'examples', 'long.md');
  const r = spawnSync(NODE, [join(SRC, 'write.mjs'), 'deai', sample], { encoding: 'utf-8' });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch {}
  ck('返回合法 JSON', Boolean(j), r.stdout.slice(0, 200));
  ck('产出朱雀启发式分数', typeof j?.score === 'number', JSON.stringify(j));
});

T('T29', '多图文编排：plan 校验组合数量与重复标题', async (ck) => {
  const longMd = join(dirname(SRC), 'examples', 'long.md');
  const tuteMd = join(dirname(SRC), 'examples', 'tute.md');
  const outDir = join(TMP, 't29-multi');

  const okRun = spawnSync(NODE, [join(SRC, 'multi-draft.mjs'), 'plan', longMd, tuteMd, '--out', outDir], { encoding: 'utf-8' });
  let j1 = null;
  try { j1 = JSON.parse(okRun.stdout); } catch {}
  ck('2篇不同稿件组合 plan 通过', okRun.status === 0 && j1?.ok === true && j1?.count === 2, okRun.stdout.slice(0, 250));
  ck('生成 multi-draft.manifest.json', existsSync(join(outDir, 'multi-draft.manifest.json')));

  const dupRun = spawnSync(NODE, [join(SRC, 'multi-draft.mjs'), 'plan', longMd, longMd, '--out', join(TMP, 't29-dup')], { encoding: 'utf-8' });
  ck('重复标题组合被拦截', dupRun.status !== 0 && /标题与前篇重复/.test(dupRun.stdout), dupRun.stdout.slice(0, 200));

  const overArgs = Array(9).fill(longMd);
  const overRun = spawnSync(NODE, [join(SRC, 'multi-draft.mjs'), 'plan', ...overArgs], { encoding: 'utf-8' });
  ck('超 8 篇组合被拦截', overRun.status !== 0 && /最多 8 篇/.test(overRun.stdout), overRun.stdout.slice(0, 200));
});

T('T30', '留言工具 dry-run 安全边界与统一 CLI 总入口', async (ck) => {
  const { normalizeCommentItem } = await import('./comments.mjs');
  const item = normalizeCommentItem({ comment_id: 99, content_id: 'c1', nick_name: '张三', content: '很实用', is_elected: 1 });
  ck('留言结构标准化正确', item.commentId === '99' && item.isElected === true && item.hasReply === false);

  const dryReply = spawnSync(NODE, [join(SRC, 'comments.mjs'), 'reply', '--content-id', 'c1', '--comment-id', '99', '--content', '感谢支持'], { encoding: 'utf-8' });
  let dj = null;
  try { dj = JSON.parse(dryReply.stdout); } catch {}
  ck('留言回复默认 dry-run 不真实发送', dryReply.status === 0 && dj?.dryRun === true, dryReply.stdout.slice(0, 200));

  const cliHelp = spawnSync(NODE, [join(SRC, 'cli.mjs'), '--help'], { encoding: 'utf-8' });
  ck('统一 CLI 帮助输出正常', cliHelp.status === 0 && /title/.test(cliHelp.stdout) && /comments/.test(cliHelp.stdout));
});

T('T31', 'mp-session 守卫：精准拦截微信 ret=200003 invalid session', async (ck) => {
  const { inspectMpResponse } = await import('./lib/mp-session.mjs');
  const expired = inspectMpResponse({
    status: 200,
    json: { base_resp: { ret: 200003, err_msg: 'invalid session' } },
    head: '{"base_resp":{"ret":200003,"err_msg":"invalid session"}}',
  });
  ck('ret=200003 判为失败且标记 sessionExpired', !expired.ok && expired.sessionExpired === true, JSON.stringify(expired));

  const healthy = inspectMpResponse({
    status: 200,
    json: { base_resp: { ret: 0, err_msg: 'ok' }, app_msg_list: [] },
    head: '{"base_resp":{"ret":0}}',
  });
  ck('ret=0 正常放行', healthy.ok && !healthy.sessionExpired, JSON.stringify(healthy));
});

T('T32', 'title-lab 回归：空 digest 字段不跨行吞掉下一行 form', async (ck) => {
  const md = join(TMP, 't32-empty-digest.md');
  writeFileSync(md, '---\ntitle: 一年白交280元电费，这3样老家电待机最费电\ndigest: \nform: long\n---\n正文内容', 'utf-8');
  const r = spawnSync(NODE, [join(SRC, 'title-lab.mjs'), md, '--json'], { encoding: 'utf-8' });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch {}
  ck('digest 为空时返回 null 且不吞掉 form: long', j?.digest === null, JSON.stringify(j));
});

T('T33', '热点雷达：多源去重、赛道匹配与冷却状态排序', async (ck) => {
  const { matchHotspotsToDomains } = await import('./hotspot.mjs');
  const domainTable = {
    domains: [
      { domain: '家电能效', minCooldownDays: 2, angles: ['待机功耗', '以旧换新'] },
      { domain: '社保医保', minCooldownDays: 3, angles: ['报销比例'] },
    ],
  };
  const history = [{ domain: '社保医保', date: '2026-12-08' }]; // 今天刚写，冷却中
  const rawItems = [
    { source: 'toutiao', rank: 3, title: '某明星演唱会官宣', hotValue: 9000 },
    { source: 'baidu', rank: 5, title: '多地发布家电以旧换新补贴新规', hotValue: 5000 },
    { source: 'toutiao', rank: 2, title: '多地发布家电以旧换新补贴新规', hotValue: 8000 },
    { source: 'weibo', rank: 1, title: '2026医保门诊报销比例新调整', hotValue: 9500 },
  ];
  const ranked = matchHotspotsToDomains(rawItems, domainTable, history, '2026-12-08');
  ck('多源重复热点正确合并去重（4->3条）', ranked.length === 3, JSON.stringify(ranked));
  ck('命中已就绪域的热点排第 1 且 recommended=true', ranked[0].title.includes('家电') && ranked[0].recommended === true, JSON.stringify(ranked[0]));
  ck('冷却中的域标记 ready=false 且排在就绪域之后', ranked[1].title.includes('医保') && ranked[1].matchedDomains[0].ready === false, JSON.stringify(ranked[1]));
});

T('T34', '一键发前总闸 preflight + 视觉预览拼图 preview-card', async (ck) => {
  const sample = join(dirname(SRC), 'examples', 'long.md');
  const outPrefix = join(TMP, 't34-preflight');
  const r = spawnSync(NODE, [join(SRC, 'preflight.mjs'), sample, '--out', outPrefix, '--preview', '--json'], {
    encoding: 'utf-8',
    timeout: 60000,
  });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch {}
  ck('preflight 返回结构化 JSON 且含 5 个阶段', Boolean(j) && Array.isArray(j.stages) && j.stages.length === 5, r.stdout.slice(0, 300));
  ck('生成手机首屏+双封面合成预览图 PNG', Boolean(j?.previewPng) && existsSync(j.previewPng), String(j?.previewPng));
}, { needPW: true });

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });

  if (HAS_PW) {
    await makeBigFixture();
  } else {
    console.log('⚠️  未找到 playwright：涉及截图/图片/上传的用例将标记为 SKIP');
  }

  console.log('\n' + '═'.repeat(64));
  console.log('公众号链路 自动化测试');
  console.log('═'.repeat(64));

  const results = [];
  for (const c of cases) {
    if (c.needPW && !HAS_PW) {
      results.push({ ...c, ok: true, skipped: true, checks: [], ms: 0 });
      console.log(`⏭️  ${c.id}  ${c.name}  (SKIP：缺 playwright)`);
      continue;
    }
    const checks = [];
    const ck = (label, cond, detail = '') => checks.push({ label, ok: Boolean(cond), detail });
    const t0 = Date.now();
    try {
      await c.fn(ck);
    } catch (e) {
      ck('执行未抛异常', false, String(e && e.message));
    }
    const ok = checks.length > 0 && checks.every((x) => x.ok);
    results.push({ ...c, ok, checks, ms: Date.now() - t0 });
    console.log(`${ok ? '✅' : '❌'} ${c.id}  ${c.name}  (${Date.now() - t0}ms)`);
    if (!ok || VERBOSE) {
      for (const x of checks) {
        if (!x.ok || VERBOSE) console.log(`      ${x.ok ? '·' : '✗'} ${x.label}${x.detail ? '  → ' + x.detail : ''}`);
      }
    }
  }

  const pass = results.filter((r) => r.ok).length;
  const skipped = results.filter((r) => r.skipped).length;
  const totalChecks = results.reduce((s, r) => s + r.checks.length, 0);
  const passChecks = results.reduce((s, r) => s + r.checks.filter((x) => x.ok).length, 0);

  console.log('─'.repeat(64));
  console.log(
    `用例 ${pass}/${results.length} 通过${skipped ? `（含 ${skipped} 个 SKIP）` : ''}   断言 ${passChecks}/${totalChecks} 通过`
  );
  if (pass < results.length) {
    console.log('失败用例：' + results.filter((r) => !r.ok).map((r) => r.id).join(' '));
    console.log(`临时文件保留在 ${TMP}，便于排查`);
    process.exitCode = 1;
  } else {
    rmSync(TMP, { recursive: true, force: true });
    console.log('全部通过，临时文件已清理');
  }
  console.log('');
}

main();
