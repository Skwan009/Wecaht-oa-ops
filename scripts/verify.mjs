/**
 * verify.mjs — 微信公众号发文前自检
 *
 * 用法：
 *   node src/verify.mjs out/long.wx.html out/long.meta.json
 *
 * 检查三组：
 *  A. 微信编辑器兼容（结构层）—— 硬错误，过不了必然塌版
 *  B. 发文硬规格（长图文/贴图）—— 硬错误，超了会被拒或截断
 *  C. 内容纪律（标点/禁词/证据）—— 硬错误，属于自家红线
 */

import { readFileSync } from 'fs';
import { WX_SAFE_PROPS } from './theme.mjs';

const BANNED_WORDS = ['震惊', '重磅', '全网', '血本无归', '速看', '最后机会', '速转', '不转不是'];

const SPEC = {
  long: { minLen: 1000, maxLen: 1500, imageMin: 1, imageMax: 9 },
  tute: { minLen: 0, maxLen: 300, imageMin: 1, imageMax: 9 },
};

const errors = [];
const warns = [];
const pass = [];

const fail = (group, msg) => errors.push(`[${group}] ${msg}`);
const warn = (group, msg) => warns.push(`[${group}] ${msg}`);
const ok = (group, msg) => pass.push(`[${group}] ${msg}`);

function main() {
  const [htmlPath, metaPath] = process.argv.slice(2);
  if (!htmlPath) {
    console.error('用法: node src/verify.mjs <wx.html> [meta.json]');
    process.exit(1);
  }
  const html = readFileSync(htmlPath, 'utf-8');
  const meta = metaPath ? JSON.parse(readFileSync(metaPath, 'utf-8')) : {};
  const form = meta.form || 'long';

  // ───────── A. 微信兼容：三层过滤器 ─────────

  if (/<style/i.test(html)) fail('A-样式', '含 <style> 标签，微信会整块剥离');
  else ok('A-样式', '无 <style> 标签');

  if (/\sclass="/.test(html)) {
    const n = (html.match(/\sclass="/g) || []).length;
    fail('A-样式', `含 ${n} 处 class 属性，微信会剥掉`);
  } else ok('A-样式', '无 class 属性');

  if (/\sid="/.test(html)) {
    const n = (html.match(/\sid="/g) || []).length;
    fail('A-样式', `含 ${n} 处 id 属性，微信会删掉`);
  } else ok('A-样式', '无 id 属性');

  // 行内样式里的失效写法
  const styles = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]);
  const allStyle = styles.join(';');

  const CSS_TRAPS = [
    [/position\s*:/i, 'position 定位'],
    [/@media/i, '@media 媒体查询'],
    [/@keyframes/i, '@keyframes 动画'],
    [/\bfloat\s*:/i, 'float 浮动'],
    [/var\s*\(/i, 'var() CSS 变量未展开'],
    [/[:\s][\d.]+%/, '百分号单位 %'],
  ];
  for (const [re, name] of CSS_TRAPS) {
    if (re.test(allStyle)) fail('A-样式', `样式里用了 ${name}，微信会静默丢弃`);
  }
  if (!CSS_TRAPS.some(([re]) => re.test(allStyle))) ok('A-样式', '无 position/@media/float/var()/% 单位');

  // 白名单核对
  const usedProps = new Set();
  for (const s of styles) {
    for (const decl of s.split(';')) {
      const p = decl.split(':')[0]?.trim().toLowerCase();
      if (p) usedProps.add(p);
    }
  }
  const unknown = [...usedProps].filter((p) => !WX_SAFE_PROPS.has(p));
  if (unknown.length) warn('A-白名单', `以下属性不在确认白名单内，可能被剥：${unknown.join(', ')}`);
  else ok('A-白名单', `全部 ${usedProps.size} 个属性都在白名单内`);

  // 图片源
  const imgs = [...html.matchAll(/<img[^>]*src="([^"]*)"/g)].map((m) => m[1]);
  const notWx = imgs.filter((s) => !/mmbiz\.qpic\.cn|mmbiz\.qlogo\.cn/.test(s));
  if (notWx.length) fail('A-图片', `${notWx.length}/${imgs.length} 张图不是微信 CDN 链接，粘贴后不显示，需先上传素材库`);
  else if (imgs.length) ok('A-图片', `${imgs.length} 张图全部为微信 CDN 链接`);

  // ── 结构完整性：扩展语法不能漏出来 ──
  const leftover = [];
  if (html.includes(':::')) leftover.push('::: 块标记');
  if (html.includes('\u0000')) leftover.push('内部占位符');
  if (/==[^=\n]+==/.test(html)) leftover.push('==高亮标记');
  if (leftover.length) fail('A-结构', `有未解析的标记残留：${leftover.join('、')}`);
  else ok('A-结构', '扩展语法全部解析，无残留标记');

  // <section> 被 <p> 包住是非法嵌套，微信可能直接吃掉整块
  const badNest = (html.match(/<p[^>]*>\s*<section/g) || []).length;
  if (badNest) fail('A-结构', `${badNest} 处 <section> 被 <p> 包裹，属非法嵌套`);
  else ok('A-结构', '无 <section> 非法嵌套');

  // 微信会重置列表符号，必须显式声明 list-style-type，否则列表没有圆点/序号
  const ulCount = (html.match(/<ul/g) || []).length;
  const olCount = (html.match(/<ol/g) || []).length;
  if (ulCount + olCount > 0) {
    const noStyle =
      (html.match(/<ul(?![^>]*list-style-type)/g) || []).length +
      (html.match(/<ol(?![^>]*list-style-type)/g) || []).length;
    if (noStyle) fail('A-列表', `${noStyle} 个列表没有显式 list-style-type，微信会重置成无符号`);
    else ok('A-列表', `${ulCount} 个无序 + ${olCount} 个有序列表都有显式符号`);
  }

  // 列表里 <strong>前缀</strong>紧跟的说明文字会被字重串到，整行变粗（<ol> 尤其明显）。
  // 必须插 <span style="font-weight:normal;"> 断开，否则前缀加粗就成了整行加粗。
  const strongCloses = [...html.matchAll(/<\/strong>/g)];
  let boldLeak = 0;
  for (const m of strongCloses) {
    const after = html.slice(m.index + m[0].length);
    // 允许的后续：行尾 / 另一个标签 / 正确的断字重 span
    // 但只有「span 之后紧跟文字」才算断开，span 里没有 font-weight:normal 就不算
    if (/^\s*$/.test(after)) continue;
    if (/^<span style="font-weight:normal;">/.test(after)) continue;
    if (/^<\/(p|li|td|div|section)>/.test(after) || /^<br\s*\/?>/.test(after)) continue;
    boldLeak += 1;
  }
  if (boldLeak) {
    fail('A-列表', `${boldLeak} 处 </strong> 后面的文字没有断开字重，会整段变粗（需 <span style="font-weight:normal;">）`);
  } else if (strongCloses.length) {
    ok('A-列表', '加粗前缀后的文字都已断开字重');
  }

  // 字数不足却硬拆列表不算，跳过；空 src 才是真错误
  const emptySrc = (html.match(/<img[^>]*src="\s*"/g) || []).length;
  if (emptySrc) fail('A-图片', `${emptySrc} 张图 src 为空`);

  // ── 安全性：正文里不该有任何可执行内容 ──
  const DANGER = [
    [/<script\b/i, '<script>'],
    [/<iframe\b/i, '<iframe>'],
    [/<object\b|<embed\b/i, '<object>/<embed>'],
    [/<form\b|<input\b/i, '<form>/<input>'],
    [/\son\w+\s*=/i, 'on* 事件属性'],
    [/(href|src)\s*=\s*["']?\s*javascript:/i, 'javascript: 协议'],
  ];
  const found = DANGER.filter(([re]) => re.test(html)).map(([, n]) => n);
  if (found.length) fail('A-安全', `正文含可执行内容：${found.join('、')}`);
  else ok('A-安全', '无 script/iframe/事件属性等可执行内容');

  // ── 组件统计（供人工确认，不判错）──
  const captions = (html.match(/font-size:13px;line-height:1\.6;color:#[0-9a-f]+;text-align:center/gi) || []).length;
  const marks = (html.match(/background-color:#(fff3cd|f7e6c8|efefef)/gi) || []).length;
  const leadCount = (html.match(/background-color:#(fdf2f0|eff4fb|faf4ec)/gi) || []).length;
  const footerCount = (html.match(/border:1px solid #[0-9a-f]+;border-radius:4px/gi) || []).length;
  ok('A-组件', `图说 ${captions} 条 / 高亮 ${marks} 处 / 导语卡 ${leadCount} 个 / 引导卡 ${footerCount} 个`);

  // ───────── B. 发文硬规格 ─────────

  const titleLen = meta.titleLen ?? (meta.title || '').length;
  if (!meta.title) fail('B-标题', '标题为空');
  else if (titleLen > 32) fail('B-标题', `标题 ${titleLen} 字，超过 32 字上限`);
  else ok('B-标题', `标题 ${titleLen} 字（上限 32）`);

  const digestLen = meta.digestLen ?? (meta.digest || '').length;
  if (!meta.digest) fail('B-摘要', '摘要为空（不填会抓正文前 54 字）');
  else if (digestLen > 128) fail('B-摘要', `摘要 ${digestLen} 字，超过 128 字上限`);
  else ok('B-摘要', `摘要 ${digestLen} 字`);

  const spec = SPEC[form] || SPEC.long;
  const len = meta.strippedLen ?? 0;
  if (len < spec.minLen) fail('B-字数', `${form} 正文 ${len} 字，低于下限 ${spec.minLen}`);
  else if (len > spec.maxLen) fail('B-字数', `${form} 正文 ${len} 字，超过上限 ${spec.maxLen}`);
  else ok('B-字数', `${form} 正文 ${len} 字（区间 ${spec.minLen}-${spec.maxLen}）`);

  if (imgs.length < spec.imageMin) fail('B-配图', `${form} 需 ≥${spec.imageMin} 张图，当前 ${imgs.length}`);
  if (imgs.length > spec.imageMax) fail('B-配图', `${form} 最多 ${spec.imageMax} 张图，当前 ${imgs.length}`);

  // ───────── C. 内容纪律 ─────────

  const text = html.replace(/<[^>]+>/g, '');
  const quotes = (text.match(/[“”‘’]/g) || []).length;
  if (quotes) fail('C-标点', `含 ${quotes} 个中文全角引号，自家红线是无全角引号`);
  else ok('C-标点', '无中文全角引号');

  const dunhao = (text.match(/、/g) || []).length;
  if (dunhao) fail('C-标点', `含 ${dunhao} 个顿号「、」，自家红线是无顿号`);
  else ok('C-标点', '无顿号');

  // 中文语境里混进半角逗号/句号/冒号，是排版事故的常见来源
  const halfWidth = [...text.matchAll(/[\u4e00-\u9fa5][,;:!?][\u4e00-\u9fa5]/g)].map((m) => m[0]);
  if (halfWidth.length) {
    fail('C-标点', `中文之间混用半角标点 ${halfWidth.length} 处：${halfWidth.slice(0, 5).join(' / ')}`);
  } else ok('C-标点', '无中文半角标点混用');

  const hitBanned = BANNED_WORDS.filter((w) => text.includes(w));
  if (hitBanned.length) fail('C-禁词', `命中禁词：${hitBanned.join(', ')}`);
  else ok('C-禁词', '无禁词');

  const hasQuestion = /[？?]/.test(text);
  if (!hasQuestion) warn('C-互动', '正文没有问句，公众号靠留言互动，建议结尾加一句提问');
  else ok('C-互动', '结尾有问句');

  // ───────── 输出 ─────────

  const total = errors.length + warns.length + pass.length;
  console.log(`\n自检报告  ${htmlPath}`);
  console.log('─'.repeat(56));
  if (pass.length) {
    console.log(`✅ 通过 ${pass.length} 项`);
    for (const p of pass) console.log(`   ${p}`);
  }
  if (warns.length) {
    console.log(`\n⚠️  警告 ${warns.length} 项`);
    for (const w of warns) console.log(`   ${w}`);
  }
  if (errors.length) {
    console.log(`\n❌ 错误 ${errors.length} 项`);
    for (const e of errors) console.log(`   ${e}`);
  }
  console.log('─'.repeat(56));
  const verdict = errors.length ? '不通过' : warns.length ? '可发（有警告）' : '全通过';
  console.log(`${verdict}  — ${pass.length}/${total} 通过，${warns.length} 警告，${errors.length} 错误\n`);

  process.exit(errors.length ? 1 : 0);
}

main();
