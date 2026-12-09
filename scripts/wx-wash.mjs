/**
 * wx-wash.mjs — 模拟微信编辑器的三层过滤器
 *
 * 这是整个实验里最有价值的一个工具：不用等粘贴到后台才发现塌版，
 * 本地先跑一遍"微信会怎么洗你的 HTML"，把被丢掉的样式逐条列出来。
 *
 * 三层（据实测与社区共识）：
 *   L1 剥 <style> 标签、剥 class、剥 id
 *   L2 行内样式只留白名单属性，% 单位与 var() 丢弃
 *   L3 正文图片只认微信自家域名，外链图不显示
 *
 * 用法：node src/wx-wash.mjs out/long.wx.html
 * 产物：out/long.washed.html   out/long.compare.html
 */

import { readFileSync, writeFileSync } from 'fs';
import { resolve, dirname, basename } from 'path';
import { WX_SAFE_PROPS } from './theme.mjs';

function wash(html) {
  const log = {
    removedStyleTags: 0,
    removedClass: 0,
    removedId: 0,
    declTotal: 0,
    declKept: 0,
    droppedDecls: [],
    blockedImages: [],
  };

  let out = html;

  // ── L1 剥容器类样式 ──
  out = out.replace(/<style[\s\S]*?<\/style>/gi, () => {
    log.removedStyleTags++;
    return '';
  });
  out = out.replace(/\sclass="[^"]*"/gi, () => {
    log.removedClass++;
    return '';
  });
  out = out.replace(/\sid="[^"]*"/gi, () => {
    log.removedId++;
    return '';
  });

  // ── L2 行内样式白名单 ──
  out = out.replace(/style="([^"]*)"/gi, (_m, s) => {
    const kept = [];
    for (const raw of s.split(';')) {
      const d = raw.trim();
      if (!d) continue;
      log.declTotal++;
      const i = d.indexOf(':');
      const prop = d.slice(0, i).trim().toLowerCase();
      const val = d.slice(i + 1).trim();
      if (!WX_SAFE_PROPS.has(prop) || /%/.test(val) || /var\(/i.test(val)) {
        log.droppedDecls.push(d);
        continue;
      }
      kept.push(d);
      log.declKept++;
    }
    return kept.length ? `style="${kept.join(';')}"` : '';
  });

  // ── L3 图片域名 ──
  out = out.replace(/<img([^>]*)>/gi, (m) => {
    const src = (m.match(/src="([^"]*)"/i) || [, ''])[1];
    if (!/mmbiz\.qpic\.cn|mmbiz\.qlogo\.cn/.test(src)) {
      log.blockedImages.push(src);
      return '<p style="margin:24px 0;padding:16px;background-color:#f5f5f5;font-size:13px;color:#999999;text-align:center;border:1px dashed #dddddd;">［图片未显示：微信只认自家 CDN］</p>';
    }
    return m;
  });

  return { html: out, log };
}

function phoneBox(title, fragment, accent) {
  return `<div style="width:390px;background:#fff;box-shadow:0 2px 16px rgba(0,0,0,.12);">
  <div style="height:40px;display:flex;align-items:center;justify-content:center;background:${accent};font-size:13px;color:#fff;font-weight:bold;">${title}</div>
  <div style="padding:20px 16px 40px;">${fragment}</div>
</div>`;
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('用法: node src/wx-wash.mjs <wx.html>');
    process.exit(1);
  }
  const raw = readFileSync(file, 'utf-8');
  const { html: washed, log } = wash(raw);

  const base = file.replace(/\.wx\.html$/, '');
  const absBase = resolve(base);

  // 预览时把本地图换成绝对路径（仅预览用）
  const toAbs = (h) =>
    h.replace(/src="([^"]*)"/g, (m, src) => {
      if (/^(https?:|file:|data:|mmbiz)/i.test(src)) return m;
      return `src="file:///${resolve(dirname(resolve(file)), src.replace(/^\.\//, '')).replace(/\\/g, '/')}"`;
    });

  writeFileSync(`${absBase}.washed.html`,
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>wash</title></head>
<body style="margin:0;padding:20px;background:#e9e9e9;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;">
${phoneBox('微信清洗后', washed, '#888888')}</body></html>`, 'utf-8');

  writeFileSync(`${absBase}.compare.html`,
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>对比</title></head>
<body style="margin:0;padding:24px;background:#e9e9e9;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;">
<div id="cmp" style="display:flex;gap:24px;align-items:flex-start;">
${phoneBox('原始渲染', toAbs(raw), '#c0392b')}
${phoneBox('微信清洗后', washed, '#888888')}
</div></body></html>`, 'utf-8');

  console.log(JSON.stringify({
    ok: true,
    removedStyleTags: log.removedStyleTags,
    removedClass: log.removedClass,
    removedId: log.removedId,
    styleDecls: `${log.declKept}/${log.declTotal} 保留`,
    droppedDecls: [...new Set(log.droppedDecls)],
    blockedImages: log.blockedImages,
    out: [`${base}.washed.html`, `${base}.compare.html`],
  }, null, 2));
}

main();
