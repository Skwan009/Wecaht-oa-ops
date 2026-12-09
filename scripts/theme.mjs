/**
 * 微信内联样式主题表（多主题版）
 *
 * 设计约束（来自微信编辑器三层过滤器）：
 *  1. 微信剥 <style>/class/id -> 所有样式必须写成行内 style
 *  2. 只认白名单属性 -> 见 WX_SAFE_PROPS
 *  3. 失效：position / @media / @keyframes / float / % 单位 / var()
 *
 * 原则：越素越稳。不用 %、不用 var()、不用伪元素、不用 flex。
 */

/** 微信确认可用的行内样式属性 */
export const WX_SAFE_PROPS = new Set([
  'font', 'font-size', 'font-weight', 'font-style', 'font-family',
  'color', 'background-color', 'margin', 'padding', 'line-height',
  'text-align', 'border', 'border-left', 'border-right',
  'border-top', 'border-bottom', 'border-color', 'border-width',
  'border-style', 'border-collapse', 'border-radius', 'display',
  'max-width', 'width', 'height', 'vertical-align',
  'list-style-type', 'list-style-position', 'text-decoration',
  'overflow', 'word-break', 'box-sizing',
]);

/** 已知会被微信静默剥离的写法 */
export const WX_FORBIDDEN = [
  // 实测：保存草稿后服务端返回的 filter_content_html 里，white-space 全部消失（6 处 → 0）
  { re: /(^|[;:\s])white-space\s*:/i, name: 'white-space（服务端实测剥离，别用它防折行，改用 &nbsp;）' },
  { re: /(^|[;:\s])position\s*:/i, name: 'position（定位失效）' },
  { re: /@media/i, name: '@media（媒体查询失效）' },
  { re: /@keyframes/i, name: '@keyframes（动画失效）' },
  { re: /(^|[;:\s])float\s*:/i, name: 'float（浮动失效）' },
  { re: /var\s*\(/i, name: 'var()（CSS 变量不解析，须展开为真实值）' },
  { re: /(^|[;:\s])\d+(\.\d+)?%/, name: '百分号单位（% 在多数属性下失效）' },
  { re: /::?(before|after|first-line|selection)/i, name: '伪元素（被剥离）' },
  { re: /(^|[;:\s])flex\s*:/i, name: 'flex 布局（不支持）' },
  { re: /(^|[;:\s])grid\s*:/i, name: 'grid 布局（不支持）' },
];

/**
 * 主题色板
 * accent  = 主强调色（标题竖线、高亮）
 * accentBg= 高亮底色
 * body    = 正文色
 * head    = 标题色
 * mute    = 次要文字
 * line    = 分割线
 * quoteBg = 引用底色
 */
export const THEMES = {
  // 生活观察调性：暗红，久读不刺眼
  red: {
    name: 'red',
    label: '暗红·生活观察',
    accent: '#c0392b',
    accentBg: '#fdf2f0',
    body: '#3f3f3f',
    head: '#1a1a1a',
    mute: '#8c8c8c',
    line: '#e5e5e5',
    quoteBg: '#f7f7f7',
    markBg: '#fff3cd',
  },
  // 冷静拆解调性
  blue: {
    name: 'blue',
    label: '靛蓝·冷静拆解',
    accent: '#2c5aa0',
    accentBg: '#eff4fb',
    body: '#3f3f3f',
    head: '#1a1a1a',
    mute: '#8c8c8c',
    line: '#e5e5e5',
    quoteBg: '#f5f7fa',
    markBg: '#fff3cd',
  },
  // 极简：无彩色强调，只有灰阶
  minimal: {
    name: 'minimal',
    label: '极简·灰阶',
    accent: '#1a1a1a',
    accentBg: '#f2f2f2',
    body: '#333333',
    head: '#111111',
    mute: '#999999',
    line: '#e8e8e8',
    quoteBg: '#f6f6f6',
    markBg: '#efefef',
  },
  // 暖色：生活方式 / 烟火气
  warm: {
    name: 'warm',
    label: '暖褐·烟火气',
    accent: '#8c5a2b',
    accentBg: '#faf4ec',
    body: '#403a33',
    head: '#241f19',
    mute: '#948a7d',
    line: '#e8e0d5',
    quoteBg: '#faf6f1',
    markBg: '#f7e6c8',
  },
};

/** 正文内容区宽度：公众号后台编辑器容器宽度 */
export const CONTENT_WIDTH = 677;

/**
 * 根据色板生成整套标签样式
 * @param {object} t 色板
 * @param {object} opt { baseFont: 正文字号, lineHeight: 行高 }
 */
export function buildStyles(t, opt = {}) {
  const baseFont = opt.baseFont || 16;
  const lh = opt.lineHeight || 1.75;

  return {
    p: `margin:0 0 20px 0;padding:0;font-size:${baseFont}px;line-height:${lh};color:${t.body};text-align:left;word-break:break-word;`,

    h1: `margin:36px 0 20px 0;padding:0 0 0 12px;font-size:21px;font-weight:bold;line-height:1.45;color:${t.head};border-left:4px solid ${t.accent};`,
    h2: `margin:32px 0 16px 0;padding:0 0 0 12px;font-size:19px;font-weight:bold;line-height:1.45;color:${t.head};border-left:4px solid ${t.accent};`,
    h3: `margin:28px 0 14px 0;padding:0;font-size:17px;font-weight:bold;line-height:1.5;color:${t.head};`,
    h4: `margin:24px 0 12px 0;padding:0;font-size:${baseFont}px;font-weight:bold;line-height:1.5;color:${t.head};`,

    strong: `font-weight:bold;color:${t.head};`,
    em: `font-style:italic;color:${t.body};`,

    // 关键数字高亮：==1920元== 语法，微信对 background-color 支持良好
    // 防折行实测结论（2026-10-28 真实账号）：
    //   white-space 会被服务端全部剥离 → 写了等于没写
    //   word-break:keep-all 完整存活 → 用它
    //   再配合 md2wx 把高亮内空格转 &nbsp; 双保险
    mark: `padding:1px 4px;background-color:${t.markBg};color:${t.accent};font-weight:bold;border-radius:2px;word-break:keep-all;`,

    blockquote:
      `margin:24px 0;padding:14px 16px;border-left:3px solid ${t.line};background-color:${t.quoteBg};font-size:15px;line-height:1.7;color:#666666;`,
    // 引用块内的 p 要继承窄一点的行距和字号
    blockquoteP: `margin:0;padding:0;font-size:15px;line-height:1.7;color:#666666;`,

    // ⚠️ 微信会重置 list-style，必须显式声明，否则列表没有圆点/序号
    ul: `margin:0 0 20px 0;padding-left:24px;list-style-type:disc;list-style-position:outside;`,
    ol: `margin:0 0 20px 0;padding-left:24px;list-style-type:decimal;list-style-position:outside;`,
    li: `margin:0 0 10px 0;font-size:${baseFont}px;line-height:${lh};color:${t.body};`,
    // 列表里 `<strong>前缀</strong>说明` 的「说明」会被字重串到，必须显式恢复常规字重
    listNormal: `font-weight:normal;`,

    hr: `margin:32px 0;border:none;border-top:1px solid ${t.line};height:1px;`,

    // 图片：block + 居中；宽度用固定 px 而非 %
    img: `display:block;margin:24px auto 8px auto;max-width:${CONTENT_WIDTH}px;width:auto;height:auto;`,
    // 图说：跟在图下方的居中小字
    caption: `margin:0 0 24px 0;padding:0;font-size:13px;line-height:1.6;color:${t.mute};text-align:center;`,

    table: `margin:0 0 20px 0;width:${CONTENT_WIDTH}px;max-width:${CONTENT_WIDTH}px;border-collapse:collapse;font-size:14px;`,
    th: `padding:8px 10px;border:1px solid ${t.line};background-color:${t.quoteBg};font-weight:bold;color:${t.head};text-align:left;`,
    td: `padding:8px 10px;border:1px solid ${t.line};color:${t.body};text-align:left;`,

    code: `padding:2px 6px;background-color:#f2f2f2;font-size:14px;color:${t.accent};border-radius:2px;`,
    pre: `margin:0 0 20px 0;padding:14px;background-color:#2b2b2b;color:#e6e6e6;font-size:13px;line-height:1.6;border-radius:4px;overflow:auto;`,
    preCode: `padding:0;background-color:#2b2b2b;color:#e6e6e6;font-size:13px;line-height:1.6;`,

    // 链接在个人订阅号正文里不可点，降级为纯文本样式
    linkText: `color:${t.body};`,

    // ── 组件 ──
    // 开篇导语卡片
    lead: `margin:0 0 28px 0;padding:14px 16px;background-color:${t.accentBg};border-left:4px solid ${t.accent};font-size:15px;line-height:1.75;color:${t.body};`,
    leadP: `margin:0;padding:0;font-size:15px;line-height:1.75;color:${t.body};`,

    // 文末引导卡片
    footer: `margin:36px 0 0 0;padding:18px 16px;background-color:${t.quoteBg};border:1px solid ${t.line};border-radius:4px;`,
    footerTitle: `margin:0 0 8px 0;padding:0;font-size:15px;font-weight:bold;line-height:1.6;color:${t.head};`,
    footerText: `margin:0;padding:0;font-size:14px;line-height:1.7;color:${t.mute};`,

    // 小节序号标记（用在 H2 前的圆角数字块）
    num: `display:inline-block;margin:0 8px 0 0;padding:1px 7px;background-color:${t.accent};color:#ffffff;font-size:14px;font-weight:bold;border-radius:3px;`,
  };
}

/** 文末脚注区（外链统一放这里，个人号正文不可点） */
export function buildFootnotes(t) {
  return {
    wrap: `margin:32px 0 0 0;padding:16px 0 0 0;border-top:1px solid ${t.line};`,
    title: `margin:0 0 10px 0;padding:0;font-size:13px;font-weight:bold;line-height:1.6;color:${t.mute};`,
    item: `margin:0 0 6px 0;padding:0;font-size:12px;line-height:1.6;color:${t.mute};word-break:break-all;`,
  };
}

/** 默认导出（red 主题），兼容旧调用方式 */
export const DEFAULT_THEME = THEMES.red;
export const STYLE = buildStyles(DEFAULT_THEME);
export const FOOTNOTE = buildFootnotes(DEFAULT_THEME);
