/**
 * md2wx.mjs — Markdown -> 微信内联样式 HTML
 *
 * 用法：
 *   node src/md2wx.mjs samples/long.md
 *   node src/md2wx.mjs samples/long.md --out out/long --theme blue
 *
 * 支持的扩展语法（在标准 Markdown 之外）：
 *   ==1920元==            行内高亮（关键数字，黄底强调色字）
 *   ![图说文字](x.png)      alt 非空时自动渲染为图说小字（居中灰色 13px）
 *   :::lead ... :::       开篇导语卡片（左侧色条 + 浅色底）
 *   :::footer 标题|正文::  文末引导卡片，一行写完
 *
 * 产物：
 *   out/<name>.wx.html       纯片段，可直接全选复制粘贴进公众号编辑器
 *   out/<name>.preview.html  双宽预览页（375 手机 / 677 编辑器），本地看效果
 *   out/<name>.meta.json     标题/摘要/字数/图片清单
 */

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, basename, resolve, join } from 'path';
import { Marked } from 'marked';
import { THEMES, buildStyles, buildFootnotes, CONTENT_WIDTH } from './theme.mjs';

const marked = new Marked({ gfm: true, breaks: true });

// ────────────────────────── 1. 解析 front-matter ──────────────────────────

function splitFrontMatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: raw };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i === -1) continue;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: raw.slice(m[0].length) };
}

// ────────────────────────── 2. 块级扩展语法 ──────────────────────────

/**
 * 把 ::: 块摘出来换成占位符，
 * 避免 marked 把里面的内容当普通段落处理、也避免被后续标签替换误伤。
 *
 * 两种写法都支持：
 *   :::lead⏎正文…⏎:::            （多行）
 *   :::footer 标题|正文⏎:::       （首行带参数，正文在首行）
 */
function extractBlocks(md, S) {
  const blocks = [];
  const re = /^:::(lead|footer)\b([^\n]*)\r?\n([\s\S]*?)^:::[ \t]*$/gm;
  md = md.replace(re, (_m, type, header, inner) => {
    blocks.push({ type, header: header.trim(), inner: inner.trim() });
    return `\u0000BLK${blocks.length - 1}\u0000`;
  });
  return { md, blocks };
}

/** 渲染一个块（内部仍走 markdown 行内解析，支持 **加粗** 和 ==高亮==） */
function renderBlock(b, blocks, S) {
  if (b.type === 'lead') {
    const inner = sanitizeHtml(marked.parse(b.inner)).replace(/<\/?p[^>]*>/g, '\n').trim();
    const html = applyInline(inner, S)
      .split('\n')
      .filter(Boolean)
      .map((line) => `<p style="${S.leadP}">${line.trim()}</p>`)
      .join('');
    return `<section style="${S.lead}">${html}</section>`;
  }
  if (b.type === 'footer') {
    // 首行是「标题|正文」，也可能整块都写在首行
    const raw = [b.header, b.inner].filter(Boolean).join('|');
    const [title, ...rest] = raw.split('|');
    const body = rest.join('|').trim();
    const t = applyInline(escapeHtml(title.trim()), S);
    const c = applyInline(escapeHtml(body), S);
    return `<section style="${S.footer}"><p style="${S.footerTitle}">${t}</p><p style="${S.footerText}">${c}</p></section>`;
  }
  return '';
}

// ────────────────────────── 3. 行内扩展 ──────────────────────────

/** ==高亮== -> <mark> 换成带样式的 span（mark 标签微信可能剥） */
function applyInline(html, S) {
  // 内部空格换成 &nbsp;，避免「1200 元」在数字与单位之间折行
  // （white-space:nowrap 会被公众号服务端剥离，只能用不换行空格）
  return html.replace(/==([^=\n]+?)==/g, (_m, txt) => `<span style="${S.mark}">${txt.replace(/ /g, '&nbsp;')}</span>`);
}

// ────────────────────────── 3.5 安全净化 ──────────────────────────

/**
 * Markdown 里直接写的 HTML 会被 marked 原样保留，粘贴进公众号编辑器后可能被执行。
 * 这里把危险标签和事件属性清掉 —— 公众号正文也不需要这些东西。
 */
const DANGEROUS_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'link', 'meta', 'base', 'svg'];

function sanitizeHtml(html) {
  let out = html;
  for (const tag of DANGEROUS_TAGS) {
    // 带内容的整块移除
    out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi'), '');
    // 自闭合或未闭合的残留
    out = out.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '');
    // 落单的闭合标签
    out = out.replace(new RegExp(`<\\/${tag}>`, 'gi'), '');
  }
  // on* 事件属性（含无引号写法）
  out = out.replace(/\son\w+\s*=\s*"[^"]*"/gi, '');
  out = out.replace(/\son\w+\s*=\s*'[^']*'/gi, '');
  out = out.replace(/\son\w+\s*=\s*[^\s>]+/gi, '');
  // javascript: / data:text/html 协议
  out = out.replace(/(href|src)\s*=\s*"\s*(javascript|vbscript|data:text\/html):[^"]*"/gi, '$1="#"');
  out = out.replace(/(href|src)\s*=\s*'\s*(javascript|vbscript|data:text\/html):[^']*'/gi, "$1='#'");
  return out;
}

// ────────────────────────── 4. 给标签加行内样式 ──────────────────────────

const SIMPLE_TAGS = ['p', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'ul', 'ol', 'li', 'hr', 'table', 'th', 'td', 'strong', 'em'];

function inlineStyles(html, S) {
  let out = html;

  // 4.1 先把 <pre> 整体摘出去，避免内部标签被误替换
  const preBlocks = [];
  out = out.replace(/<pre[\s\S]*?<\/pre>/g, (block) => {
    preBlocks.push(block);
    return `\u0000PRE${preBlocks.length - 1}\u0000`;
  });

  // 4.2 块级占位符脱离段落包裹（marked 会给独立行的占位符套 <p>，可能还带 <br>）
  out = out.replace(/<p[^>]*>\s*(\u0000BLK\d+\u0000)\s*(?:<br\s*\/?>)?\s*<\/p>/g, '$1');

  // 4.3 图片 + 图说：<p><img alt="图说"></p> -> <img> + <p caption>
  out = out.replace(/<p[^>]*>\s*(<img\b[^>]*>)\s*<\/p>/g, (_m, imgTag) => {
    const altRaw = (imgTag.match(/\balt="([^"]*)"/) || [, ''])[1].trim();
    const img = styleImg(imgTag, S);
    if (!altRaw) return img;
    return `${img}<p style="${S.caption}">${escapeHtml(altRaw)}</p>`;
  });

  // 4.4 链接降级：个人订阅号正文不可点 -> 纯文本 + 收集脚注
  const links = [];
  out = out.replace(/<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_m, href, text) => {
    const label = text.replace(/<[^>]+>/g, '');
    links.push({ text: label, href });
    return `<span style="${S.linkText}">${label}</span>`;
  });

  // 4.5 普通标签加 style（去掉 marked 可能带上的 class/id）
  for (const tag of SIMPLE_TAGS) {
    const re = new RegExp(`<${tag}(\\s[^>]*)?>`, 'g');
    out = out.replace(re, (_m, attrs = '') => {
      // 已在 4.3 注入过样式的 p（图说）不再叠加，否则两套样式会打架
      if (tag === 'p' && /style="/.test(attrs)) return `<p${attrs}>`;
      const cleaned = stripAttrs(attrs, ['class', 'id']);
      const selfClose = tag === 'hr' ? ' /' : '';
      return `<${tag}${mergeStyle(cleaned, S[tag])}${selfClose}>`;
    });
  }

  // 4.6 引用块内部的 p 用更紧凑的样式（否则会继承正文 20px 段距）
  out = out.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/g, (m) => {
    return m.replace(/<p style="[^"]*">/g, `<p style="${S.blockquoteP}">`);
  });

  // 4.6.5 列表里的加粗前缀要断字重
  // 微信编辑器（<ol> 尤其明显）里 `<strong>结论：</strong>说明` 会让「说明」跟着变粗，
  // 因为字重状态会串到后续文本节点。紧跟的文本必须显式恢复常规字重。
  out = out.replace(/<\/strong>([^<\s][^<]*)/g, (_m, tail) => `</strong><span style="${S.listNormal}">${tail}</span>`);

  // 4.7 剩余未处理的 img（不独立成段的）
  out = out.replace(/<img\b[^>]*>/g, (imgTag) => (/style="/.test(imgTag) ? imgTag : styleImg(imgTag, S)));

  // 4.8 还原 pre，并把内部 code 的魔法 class 去掉
  out = out.replace(/\u0000PRE(\d+)\u0000/g, (_m, i) => {
    let block = preBlocks[Number(i)];
    block = block.replace(/<pre(\s[^>]*)?>/, (_x, a = '') => `<pre${mergeStyle(stripAttrs(a, ['class', 'id']), S.pre)}>`);
    block = block.replace(/<code(\s[^>]*)?>/, (_x, a = '') => `<code${mergeStyle(stripAttrs(a, ['class', 'id']), S.preCode)}>`);
    return block;
  });

  // 4.9 段内 code 补样式
  out = out.replace(/<code([^>]*)>/g, (_m, a) => {
    if (/style="/.test(a)) return `<code${a}>`;
    return `<code${mergeStyle(stripAttrs(a, ['class', 'id']), S.code)}>`;
  });

  // 4.10 清掉空段落
  out = out.replace(/<p[^>]*>\s*<\/p>/g, '');

  // 4.11 收尾：合并多余空行
  out = out.replace(/\n{3,}/g, '\n\n');

  return { html: out.trim(), links };
}

/** 给单个 img 标签加样式（保留 src/alt，去掉尺寸避免冲突） */
function styleImg(imgTag, S) {
  const src = (imgTag.match(/\bsrc="([^"]*)"/) || [, ''])[1];
  const alt = (imgTag.match(/\balt="([^"]*)"/) || [, ''])[1];
  const title = (imgTag.match(/\btitle="([^"]*)"/) || [, ''])[1];
  let s = `<img src="${src}"`;
  if (alt) s += ` alt="${alt}"`;
  if (title) s += ` title="${title}"`;
  return `${s} style="${S.img}">`;
}

function stripAttrs(attrs, names) {
  if (!attrs) return '';
  let out = attrs;
  for (const n of names) {
    out = out.replace(new RegExp(`\\s${n}="[^"]*"`, 'g'), '');
  }
  return out;
}

function mergeStyle(attrs, style) {
  if (!style) return attrs;
  if (/style="/.test(attrs)) {
    return attrs.replace(/style="([^"]*)"/, (_m, s) => `style="${s}${style}"`);
  }
  return `${attrs} style="${style}"`;
}

// ────────────────────────── 5. 文末脚注区 ──────────────────────────

function buildFootnoteSection(links, F) {
  if (!links.length) return '';
  const items = links
    .map((l, i) => `<p style="${F.item}">[${i + 1}] ${escapeHtml(l.text)}：${escapeHtml(l.href)}</p>`)
    .join('');
  return `<section style="${F.wrap}"><p style="${F.title}">参考链接</p>${items}</section>`;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ────────────────────────── 6. 统计 ──────────────────────────

function countChars(md) {
  // 去掉块标记后再统计
  const clean = md
    .replace(/^:::lead[ \t]*$/gm, '')
    .replace(/^:::footer[ \t]+/gm, '')
    .replace(/^:::[ \t]*$/gm, '');
  const plain = clean.replace(/[#*>`\-\[\]()!_|]/g, '').replace(/==/g, '');
  const stripped = plain.replace(/\s/g, '');
  const hanzi = (plain.match(/[\u4e00-\u9fa5]/g) || []).length;
  return { strippedLen: stripped.length, hanziLen: hanzi };
}

// ────────────────────────── 7. 预览壳（双宽） ──────────────────────────

function wrapPreview(fragment, title, S) {
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title || '预览')}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:0;background:#dcdfe3;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;}
  .stage{display:flex;gap:28px;justify-content:center;align-items:flex-start;padding:24px 16px 60px;flex-wrap:wrap}
  .col{background:#fff;box-shadow:0 2px 18px rgba(0,0,0,.14);}
  .bar{display:flex;align-items:center;justify-content:space-between;padding:0 14px;height:40px;background:#f7f7f7;border-bottom:1px solid #e5e5e5;font-size:12px;color:#777;letter-spacing:.3px}
  .bar b{color:#333;font-weight:600}
  .content{padding:20px 16px 40px;}
  .phone{width:375px}
  .phone .content{width:375px}
  .editor{width:677px}
  .editor .content{width:677px;padding:22px 20px 44px}
</style></head>
<body>
<div class="stage">
  <div class="col phone">
    <div class="bar"><b>手机端 375px</b><span>读者看到的</span></div>
    <div class="content">${fragment}</div>
  </div>
  <div class="col editor">
    <div class="bar"><b>编辑器 677px</b><span>后台粘贴后的宽度</span></div>
    <div class="content">${fragment}</div>
  </div>
</div>
</body></html>`;
}

// ────────────────────────── 8. 主流程 ──────────────────────────

function main() {
  const args = process.argv.slice(2);

  // 严格按「值参数跳过」解析，避免把 --out 的值当成文件
  let file = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' || args[i] === '--theme') {
      i++;
      continue;
    }
    if (!args[i].startsWith('--')) {
      file = args[i];
      break;
    }
  }
  if (!file) {
    console.error('用法: node src/md2wx.mjs <markdown 文件> [--out <输出前缀>] [--theme red|blue|minimal|warm]');
    process.exit(1);
  }
  const outIdx = args.indexOf('--out');
  const outBase = outIdx !== -1 ? args[outIdx + 1] : join('out', basename(file, '.md'));
  const themeIdx = args.indexOf('--theme');
  const themeName = themeIdx !== -1 ? args[themeIdx + 1] : 'red';
  const theme = THEMES[themeName] || THEMES.red;
  const S = buildStyles(theme);
  const F = buildFootnotes(theme);

  const raw = readFileSync(file, 'utf-8');
  const { meta, body: rawBody } = splitFrontMatter(raw);

  // 8.1 摘出 ::: 块
  const { md, blocks } = extractBlocks(rawBody, S);

  // 8.2 markdown -> html
  let parsed = marked.parse(md);

  // 8.2b 净化：清掉 Markdown 里手写的危险 HTML
  parsed = sanitizeHtml(parsed);

  // 8.3 行内高亮
  parsed = applyInline(parsed, S);

  // 8.4 标签加行内样式
  const { html: styled, links } = inlineStyles(parsed, S);

  // 8.5 还原 ::: 块
  let fragment = styled.replace(/\u0000BLK(\d+)\u0000/g, (_m, i) => renderBlock(blocks[Number(i)], blocks, S));

  // 8.6 脚注
  const footnote = buildFootnoteSection(links, F);
  if (footnote) fragment += '\n' + footnote;

  const stats = countChars(rawBody);
  const images = [...fragment.matchAll(/<img[^>]*src="([^"]*)"/g)].map((m) => m[1]);

  // 预览页需要能真正加载本地图：相对路径 -> file:// 绝对路径
  const mdDir = dirname(resolve(file));
  const previewFragment = fragment.replace(/src="([^"]*)"/g, (m, src) => {
    if (/^(https?:|file:|data:)/i.test(src)) return m;
    const abs = resolve(mdDir, src.replace(/^\.\//, '')).replace(/\\/g, '/');
    return `src="file:///${abs}"`;
  });

  const outDir = dirname(resolve(outBase));
  mkdirSync(outDir, { recursive: true });

  writeFileSync(`${outBase}.wx.html`, fragment, 'utf-8');
  writeFileSync(`${outBase}.preview.html`, wrapPreview(previewFragment, meta.title, S), 'utf-8');
  writeFileSync(
    `${outBase}.meta.json`,
    JSON.stringify(
      {
        title: meta.title || '',
        titleLen: (meta.title || '').length,
        digest: meta.digest || '',
        digestLen: (meta.digest || '').length,
        form: meta.form || 'long',
        domain: meta.domain || '',
        angle: meta.angle || '',
        theme: theme.name,
        ...stats,
        imageCount: images.length,
        images,
        links,
      },
      null,
      2
    ),
    'utf-8'
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        theme: theme.name,
        out: { fragment: `${outBase}.wx.html`, preview: `${outBase}.preview.html`, meta: `${outBase}.meta.json` },
        titleLen: (meta.title || '').length,
        digestLen: (meta.digest || '').length,
        ...stats,
        imageCount: images.length,
        linkCount: links.length,
        blocks: blocks.length,
      },
      null,
      2
    )
  );
}

main();
