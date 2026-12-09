#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
图像素材抓取工具 v2.0 (image-material-fetch) — 零依赖（纯 Python 标准库）

给 Agent 用：一条命令拿到「已洗好的正文 / 图片直链 / 关键词片段」，
输出极简 JSON，不把整页 HTML 塞进对话上下文，省 token。

v2.0 吸收了开源项目的优点（零依赖实现）：
  · 元数据优先链：JSON-LD → og:meta → twitter → <title> 兜底   （学 Trafilatura / news-fetch）
  · 置信度 confidence + 来源 source，低置信度时 Agent 好判断要不要换招  （学 news-fetch）
  · 图源分表 + 代理还原原图（nimg→dingyue）                      （学 Smart Image Finder）
  · 下载时生成 manifest.json（原 URL ↔ 本地文件名）              （学 article-image-downloader）
  · text 模式支持 --md 输出 Markdown，保留标题/段落结构           （学 Crawl4AI）

三种模式：
  img   <url> [--keyword 词] [--download] [--out 目录] [--prefix 名字] [--limit N]
  text  <url> [--limit N] [--md]
  find  <url> <关键词> [--radius N]

图源规则来自《配图爬取图源清单_2026-11-08》：
  可靠：网易 dingyue.ws.126.net / 腾讯 inews.gtimg.com / 澎湃 / 武汉晚报 resfile / 院校 __local
  不可靠：人民网 / 搜狐 / 微信公众号 / 新浪 → 提示走纯文字

用法：
  python fetch_material.py img "https://www.163.com/dy/article/xxx.html"
  python fetch_material.py img "<url>" --keyword 塔台 --download --prefix n1翼云机场塔台
  python fetch_material.py text "<url>" --limit 2000 --md
  python fetch_material.py find "<url>" 充电棚 --radius 800
"""

import sys
import re
import os
import json
import gzip
import time
import urllib.request
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse, unquote

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")


def _resolve_default_out():
    """优先环境变量 WECHAT_OPS_MEDIA，其次读 config.yaml 的 paths.mediaRoot，回落 <SKILL_ROOT>/media。"""
    env_dir = os.environ.get("WECHAT_OPS_MEDIA", "").strip()
    if env_dir:
        return env_dir
    suite_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cfg_yaml = os.path.join(suite_root, "config.yaml")
    if os.path.isfile(cfg_yaml):
        try:
            in_paths = False
            with open(cfg_yaml, "r", encoding="utf-8-sig") as f:
                for raw in f:
                    line = re.sub(r"(^|\s)#.*$", "", raw).rstrip()
                    if not line.strip():
                        continue
                    if re.match(r"^paths:\s*$", line):
                        in_paths = True
                        continue
                    if in_paths:
                        if not re.match(r"^\s+", line):
                            in_paths = False
                            continue
                        m = re.match(r"^\s*mediaRoot:\s*(.*)$", line)
                        if m:
                            val = m.group(1).strip().strip('"').strip("'")
                            if val:
                                return val
        except Exception:
            pass
    return os.path.join(suite_root, "media")


DEFAULT_OUT = _resolve_default_out()
IMG_EXT = re.compile(r"\.(jpe?g|png|webp|gif)(\?|$)", re.I)

# 图源可信度：数值越高越可能是正文图
TRUST_HOSTS = [
    ("dingyue.ws.126.net", 100),   # 网易订阅号正文图（原始直链，最优先）
    ("inews.gtimg.com", 100),      # 腾讯新闻正文图
    ("imagepphcloud.thepaper.cn", 98),  # 澎湃正文图（新 CDN）
    ("imgpai.thepaper.cn", 95),    # 澎湃正文图（旧 CDN）
    ("resfile", 90),               # 武汉晚报等 resfile 路径
    ("__local", 90),               # 院校官网本地图
    ("nimg.ws.126.net", 50),       # 网易缩略代理：会还原成 dingyue 原图
    ("p.itc.cn", 70),              # 腾讯图片 CDN
    ("qpic.cn", 60),
    ("mat1.gtimg.com", 45),        # 腾讯通用图床（多 logo/装饰，降权）
]
# 明确不可靠的站点（正文图抓不到 / 反爬）
UNRELIABLE_SITES = [
    ("people.com.cn", "人民网正文图常被拦，多为 19KB 空壳"),
    ("sohu.com", "搜狐正文图抓不到，多为 19KB 空壳"),
    ("mp.weixin.qq.com", "微信公众号 2KB 验证页反爬"),
    ("sina.com.cn", "新浪财经图片懒加载，静态 HTML 无图"),
    ("sina.cn", "新浪图片懒加载"),
    ("iqilu.com", "齐鲁网正文图懒加载，静态页只有推荐位图"),
    ("zzrbw.com", "枣庄日报电子版正文图懒加载，静态页抓不到"),
]
# 推荐位/干扰图特征（命中则降权）
NOISE_WORDS = ["logo", "icon", "avatar", "qrcode", "erweima", "ewm",
               "loading", "placeholder", "default", "sprite", "banner-ad",
               "adv", "advert", "share", "wx", "weixin", "touxiang"]

# ---- caption（图注）提取 ----
CAPTION_MAX = 15          # 图注上限字符数（约 10 个汉字），直接用作文件名
# 命中这些词的"图注"是页面噪声，不是图的说明，直接丢弃
CAPTION_JUNK = [
    "扫码", "扫描", "关注", "分享", "朋友圈", "点击", "查看", "阅读全文", "展开",
    "原标题", "责任编辑", "编辑", "来源", "举报", "广告", "版权", "免责", "转载",
    "上一篇", "下一篇", "相关阅读", "推荐", "热门", "评论", "登录", "注册",
    "首页", "导航", "搜索", "返回", "下载客户端", "更多", "正文", "字体",
    "微信", "微博", "QQ空间", "复制链接", "长按", "识别", "二维码",
]
# 中文新闻图注的特征词：只有含这些词的前后文才当作图注，否则视为正文/推荐位噪声。
# 实测（齐鲁网/网易早报）：不设这层白名单会把页头、推荐文章标题当图注，
# 命出「n1齐鲁网闪电新闻11月17日.jpg」这种比序号更糟的名字。
CAPTION_HINTS = [
    "图为", "摄于", "摄/", "摄）", "资料图", "示意图", "现场", "画面",
    "位于", "视觉中国", "新华社", "中新社", "俯瞰", "航拍", "实景",
    "效果图", "规划图", "摄 记者",
]


def fetch_html(url):
    """抓页面，自动处理 gzip 与编码，返回 str。"""
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Accept-Encoding": "gzip, deflate",
        "Referer": urlparse(url).scheme + "://" + (urlparse(url).netloc or ""),
    })
    with urllib.request.urlopen(req, timeout=25) as resp:
        raw = resp.read()
        if resp.headers.get("Content-Encoding", "").lower() == "gzip":
            raw = gzip.decompress(raw)
        ctype = resp.headers.get("Content-Type", "")
    charset = None
    m = re.search(r"charset=([\w-]+)", ctype, re.I)
    if m:
        charset = m.group(1)
    if not charset:
        head = raw[:4096].decode("ascii", "ignore")
        m = re.search(r'charset=["\']?([\w-]+)', head, re.I)
        if m:
            charset = m.group(1)
    text = None
    for enc in ([charset] if charset else []) + ["utf-8", "gbk", "gb18030"]:
        if not enc:
            continue
        try:
            text = raw.decode(enc)
            break
        except (UnicodeDecodeError, LookupError):
            continue
    return text if text is not None else raw.decode("utf-8", "ignore")


def _meta(html, key):
    """读 <meta property|name=key> 的 content，兼容属性顺序。"""
    k = re.escape(key)
    m = re.search(r'<meta[^>]+(?:property|name)=["\']' + k + r'["\'][^>]*?content=["\']([^"\']*)', html, re.I)
    if not m:
        m = re.search(r'<meta[^>]+content=["\']([^"\']*)["\'][^>]*?(?:property|name)=["\']' + k + r'["\']', html, re.I)
    return m.group(1).strip() if m else None


def _ldjson(html):
    """解析页面内嵌 JSON-LD，返回 Article 类对象列表。"""
    blocks = re.findall(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', html, re.S | re.I)
    out = []
    for b in blocks:
        try:
            data = json.loads(b.strip())
        except Exception:
            continue
        items = data if isinstance(data, list) else [data]
        # 处理 @graph 嵌套
        flat = []
        for it in items:
            if isinstance(it, dict) and "@graph" in it and isinstance(it["@graph"], list):
                flat.extend(it["@graph"])
            else:
                flat.append(it)
        for it in flat:
            if not isinstance(it, dict):
                continue
            t = it.get("@type", "")
            types = t if isinstance(t, list) else [t]
            if any(x in ("Article", "NewsArticle", "BlogPosting", "WebPage") for x in types):
                out.append(it)
    return out


def _pick_image(v):
    """JSON-LD image 字段可能是 str / list / dict。"""
    if isinstance(v, str):
        return v
    if isinstance(v, list) and v:
        return _pick_image(v[0])
    if isinstance(v, dict):
        return v.get("url") or v.get("contentUrl")
    return None


def extract_metadata(html, base_url):
    """元数据优先链：JSON-LD → og:meta → twitter → <title>。"""
    meta = {"title": None, "image": None, "published": None,
            "author": None, "site": None, "source": {}}

    # 1) JSON-LD
    for obj in _ldjson(html):
        if not meta["title"]:
            t = obj.get("headline") or obj.get("name")
            if t:
                meta["title"], meta["source"]["title"] = str(t).strip(), "json-ld"
        if not meta["image"]:
            img = _pick_image(obj.get("image"))
            if img:
                meta["image"], meta["source"]["image"] = img, "json-ld"
        if not meta["published"]:
            d = obj.get("datePublished") or obj.get("dateModified")
            if d:
                meta["published"], meta["source"]["published"] = str(d), "json-ld"
        if not meta["author"]:
            a = obj.get("author")
            if isinstance(a, dict):
                a = a.get("name")
            elif isinstance(a, list) and a:
                a = a[0].get("name") if isinstance(a[0], dict) else a[0]
            if a:
                meta["author"], meta["source"]["author"] = str(a), "json-ld"

    # 2) og: meta
    if not meta["title"]:
        v = _meta(html, "og:title")
        if v:
            meta["title"], meta["source"]["title"] = v, "og:title"
    if not meta["image"]:
        v = _meta(html, "og:image") or _meta(html, "og:image:url")
        if v:
            meta["image"], meta["source"]["image"] = v, "og:image"
    if not meta["published"]:
        v = _meta(html, "article:published_time") or _meta(html, "og:release_date")
        if v:
            meta["published"], meta["source"]["published"] = v, "og:meta"
    if not meta["site"]:
        meta["site"] = _meta(html, "og:site_name")

    # 3) twitter:image
    if not meta["image"]:
        v = _meta(html, "twitter:image")
        if v:
            meta["image"], meta["source"]["image"] = v, "twitter:image"

    # 4) <title> 兜底
    if not meta["title"]:
        m = re.search(r"<title[^>]*>(.*?)</title>", html, re.S | re.I)
        if m:
            meta["title"] = re.sub(r"\s+", " ", m.group(1)).strip()
            meta["source"]["title"] = "title-tag"

    # 图片转绝对地址
    if meta["image"]:
        meta["image"] = _abs_url(meta["image"], base_url)
    return meta


class _TextExtractor(HTMLParser):
    """抓 <p> 段落文本（新闻正文几乎都在 p 里），滤掉导航/推荐位。"""
    SKIP = {"script", "style", "noscript", "svg", "nav", "footer", "header", "form"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.paras = []
        self.fallback = []
        self._skip = 0
        self._p_depth = 0
        self._p_buf = []

    def handle_starttag(self, tag, attrs):
        if self._skip:
            if tag in self.SKIP:
                self._skip += 1
            return
        if tag in self.SKIP:
            self._skip += 1
        elif tag == "p":
            self._p_depth += 1
            self._p_buf = []
        elif tag == "br" and self._p_depth:
            self._p_buf.append(" ")

    def handle_endtag(self, tag):
        if self._skip:
            if tag in self.SKIP:
                self._skip -= 1
            return
        elif tag == "p" and self._p_depth:
            s = re.sub(r"\s+", " ", "".join(self._p_buf)).strip()
            self._p_depth -= 1
            if self._p_depth == 0 and len(s) >= 2:
                self.paras.append(s)

    def handle_data(self, data):
        if self._skip:
            return
        if self._p_depth:
            self._p_buf.append(data)
        if data.strip():
            self.fallback.append(data.strip())


def extract_body(html, meta):
    """
    正文提取 + 置信度。
    策略优先级：JSON-LD articleBody（若够长）> <p> 段落密度 > 通用文本兜底。
    返回 (text, paragraphs, confidence, source)。
    """
    # 1) JSON-LD articleBody
    for obj in _ldjson(html):
        body = obj.get("articleBody")
        if isinstance(body, str) and len(body.strip()) >= 200:
            txt = re.sub(r"\s+", " ", body).strip()
            return txt, [txt], 0.95, "json-ld.articleBody"

    # 2) <p> 段落
    ex = _TextExtractor()
    ex.feed(html)
    paras = [re.sub(r"\s+", " ", p).strip() for p in ex.paras]
    paras = [p for p in paras if len(p) >= 4]
    para_text = "\n".join(paras)
    n = len(para_text)
    if n >= 200:
        return para_text, paras, 0.90, "dom.paragraph"
    if n >= 120:
        return para_text, paras, 0.70, "dom.paragraph(short)"

    # 3) 通用兜底
    fb = re.sub(r"\s+", " ", " ".join(ex.fallback)).strip()
    return fb, [fb] if fb else [], 0.40, "dom.fallback"


def _abs_url(u, base):
    if u.startswith("//"):
        return "https:" + u
    return urljoin(base, u)


def _restore_original(u):
    """把缩略/代理图还原成原始直链（网易 nimg → dingyue）。"""
    if "nimg.ws.126.net" in u and "url=" in u:
        m = re.search(r"[?&]url=([^&]+)", u)
        if m:
            real = unquote(m.group(1)).replace("\\/", "/")
            if real.startswith("http") and IMG_EXT.search(real):
                return real
    return u


def _strip_tags(s):
    """剥 HTML 标签、解常见实体、压缩空白。"""
    s = re.sub(r"<[^>]+>", " ", s)
    s = (s.replace("&nbsp;", " ").replace("&amp;", "&").replace("&quot;", '"')
          .replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">"))
    return re.sub(r"\s+", " ", s).strip()


def _clean_caption(s, maxlen=CAPTION_MAX, tail=False, need_hint=False):
    """清洗候选图注：剥标签→逐句扫描跳过噪声→截断。无效返回 ''。
    tail=True 从后往前扫（前文取末句）。
    need_hint=True 时要求含图注特征词（用于前后文兜底，挡掉正文段落/推荐位标题）。"""
    s = _strip_tags(s)
    if not s:
        return ""
    parts = [p.strip() for p in re.split(r"[。！？!?\n]", s) if p.strip()]
    if not parts:
        return ""
    if tail:
        parts = parts[::-1]
    for p in parts[:6]:          # 最多看 6 句，避免一路跑到无关段落
        c = p.strip(" ，,、；;：:.·—-·|＞>《》<>\"'“”‘’()（）[]【】")
        if len(c) < 4:
            continue
        if any(j in c for j in CAPTION_JUNK):   # 扫码关注/责任编辑/分享…
            continue
        # 过滤 URL / 标签残片 / JSON 碎片 / 查询参数（腾讯正文图在 JSON 里，前后全是这些）
        if re.search(r'https?|src\s*=|\.(jpe?g|png|webp|gif)\b|[{}"\\/=]|&\w+=', c, re.I):
            continue
        if not re.search(r"[\u4e00-\u9fa5A-Za-z]", c):
            continue                            # 纯符号/纯数字
        # 栏目标签常用 · | 丨 分隔（如「应用与新赛道 · 国内」），不是图注
        if re.search(r"[·|｜丨]", c):
            continue
        # 署名行（«闪电新闻记者 李永文»）不是图注；«记者 X 摄» 才是
        if "记者" in c and "摄" not in c:
            continue
        if need_hint and not any(h in c for h in CAPTION_HINTS):
            continue                            # 前后文兜底：必须像图注
        c = c[:maxlen]
        # 含中文时收到 10 字（用户要求：够认出是什么图就行，别占太长文件名）
        if re.search(r"[\u4e00-\u9fa5]", c):
            c = c[:10]
        return c
    return ""


def extract_caption(html, pos, maxlen=CAPTION_MAX):
    """取某张图（在 html 中的位置 pos）的图注。
    优先级：同标签 alt > 最近 figcaption > 前文末句 > 后文首句。取不到返回 ''。"""
    # 1) 该图所在 <img> 标签的 alt
    lt = html.rfind("<img", max(0, pos - 900), pos)
    if lt != -1:
        gt = html.find(">", lt)
        if gt != -1:
            m = re.search(r'\balt\s*=\s*["\']([^"\']{2,})["\']', html[lt:gt], re.I)
            if m:
                c = _clean_caption(m.group(1), maxlen)
                if c:
                    return c

    # 2) figcaption：先看前面最近的，再看后面最近的
    for start in (html.rfind("<figcaption", max(0, pos - 1500), pos),
                  html.find("<figcaption", pos, pos + 1500)):
        if start != -1:
            end = html.find("</figcaption>", start)
            if end != -1:
                c = _clean_caption(html[start:end], maxlen)
                if c:
                    return c

    # 3) 前文末句（需含图注特征词，否则多是正文段落）
    #    切片可能截断在标签中间，先砍掉未闭合的 "<... " 碎片，否则会抽出 URL
    before = html[max(0, pos - 600):pos]
    lt2, gt2 = before.rfind("<"), before.rfind(">")
    if lt2 > gt2:
        before = before[:lt2]
    c = _clean_caption(before, maxlen, tail=True, need_hint=True)
    if c:
        return c

    # 4) 后文首句：跳过当前标签剩余部分 <img src=...>，从标签结束后开始
    gt3 = html.find(">", pos)
    after = html[gt3 + 1:gt3 + 1 + 400] if gt3 != -1 else html[pos:pos + 400]
    return _clean_caption(after, maxlen, need_hint=True)


def extract_images(html, base_url, keyword=None, radius=1500):
    """抓图片直链，还原原图、按可信度排序去重。keyword 给定时只抓关键词附近。"""
    html = html.replace("\\/", "/")  # 腾讯正文图 JSON 转义还原

    scope = html
    seg_info = None
    if keyword:
        idx = html.find(keyword)
        if idx == -1:
            seg_info = "关键词未在页面找到，已回退全文抓图"
        else:
            scope = html[max(0, idx - radius):min(len(html), idx + radius)]
            seg_info = f"已定位关键词，抓取其前后 {radius} 字符片段"

    scope = scope.replace("&amp;", "&")
    url_re = re.compile(
        r'(?:https?:)?//[^\s"\'<>\\)]+?\.(?:jpe?g|png|webp|gif)(?:\?[^\s"\'<>\\)]*)?',
        re.I)

    seen, imgs = set(), []
    for m in url_re.finditer(scope):
        u = _restore_original(_abs_url(m.group(0), base_url))
        if u in seen:
            continue
        seen.add(u)
        host = urlparse(u).netloc.lower()
        full = (host + urlparse(u).path.lower()).lower()
        score = 0
        for marker, sc in TRUST_HOSTS:
            if marker in full:
                score = sc
                break
        if score == 0:
            score = 40
        if any(w in full for w in NOISE_WORDS):
            score -= 60
        # _pos 记下位置，排完序只给靠前的取图注（省时间，99 张不必全取）
        imgs.append({"url": u, "host": host, "score": score, "_pos": m.start()})

    imgs.sort(key=lambda x: -x["score"])

    # 只给前 30 条取图注（够 --show / --limit 用；--all 尾巴上的留空）
    for it in imgs[:30]:
        it["caption"] = extract_caption(scope, it["_pos"], CAPTION_MAX)
    for it in imgs:
        it.pop("_pos", None)
    return imgs, seg_info


def check_source(url):
    low = url.lower()
    for site, reason in UNRELIABLE_SITES:
        if site in low:
            return reason
    return None


def download_images(imgs, out_dir, prefix, limit, base_url):
    """
    下载图片：先按序号落盘（{prefix}图{序号}），命名铁律=纯连写、不加日期、不留副本。
    真正的素材名由 Agent 核图后 mv 决定（caption 获取率低，自动命名会产出误导名）。
    同时写 manifest.json，内含每张图的 caption，核图时对照用。
    imgs 需已按 score 排序（调用方传入合并了元数据主图的最终列表）。
    跳过 <2KB 的小图（多为 logo/装饰/占位）。
    """
    os.makedirs(out_dir, exist_ok=True)
    saved, used = [], set()
    picked = [x for x in imgs if x["score"] > 0][:limit]
    for i, item in enumerate(picked, 1):
        u = item["url"]
        m = IMG_EXT.search(u)
        ext = "." + (m.group(1).lower() if m else "jpg")
        if ext == ".jpeg":
            ext = ".jpg"
        base = f"{prefix}图{i}"          # 临时序号名，核图后由 Agent mv 改成素材名
        name = base + ext
        n = 2
        while name in used or os.path.exists(os.path.join(out_dir, name)):
            name = f"{base}_{n}{ext}"
            n += 1
        used.add(name)
        path = os.path.join(out_dir, name)
        try:
            req = urllib.request.Request(u, headers={"User-Agent": UA, "Referer": u})
            with urllib.request.urlopen(req, timeout=25) as r:
                data = r.read()
            if len(data) < 2048:      # 太小：logo/装饰/占位，跳过
                saved.append({"file": None, "source_url": u,
                              "skip": f"too small {len(data)}B"})
                continue
            with open(path, "wb") as f:
                f.write(data)
            saved.append({"file": name, "path": path, "source_url": u,
                          "bytes": len(data), "caption": item.get("caption") or ""})
        except Exception as e:
            saved.append({"file": None, "source_url": u, "error": str(e)[:120]})

    # manifest.json：原 URL ↔ 本地文件名，方便后续文案引用
    if saved:
        manifest = {
            "article_url": base_url,
            "prefix": prefix,
            "downloaded_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "items": [s for s in saved if s.get("file")],
        }
        try:
            with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
                json.dump(manifest, f, ensure_ascii=False, indent=2)
        except Exception:
            pass

    # 回给 Agent 的极简化：文件已落地，完整 URL 没意义（manifest 里有）
    brief = []
    for s, src in zip(saved, picked):
        if s.get("file"):
            brief.append({"file": s["file"], "kb": round(s["bytes"] / 1024), "score": src["score"]})
        else:
            reason = "too small" if s.get("skip") else "error"
            brief.append({"file": None, "score": src["score"], "why": reason})
    return brief


def to_markdown(title, paragraphs):
    """把段落拼成 Markdown，保留标题层级与段落结构。"""
    parts = []
    if title:
        parts.append(f"# {title}")
    for p in paragraphs:
        p = p.strip()
        if p:
            parts.append(p)
    return "\n\n".join(parts)


def slim_images(imgs, n):
    """只回前 n 条且只留必要字段，省 token。
    url 里已含 host，故 host 字段砍掉；from 简写为 meta。
    caption 为空则不写该字段（不浪费 token）。
    返回 (瘦身后的列表, 被截断的条数)。"""
    picked = []
    for x in imgs[:n]:
        d = {"url": x["url"], "score": x["score"]}
        if x.get("caption"):
            d["caption"] = x["caption"]
        if x.get("from"):
            d["from"] = "meta" if x["from"] == "metadata" else x["from"]
        picked.append(d)
    return picked, max(0, len(imgs) - n)


def drop_empty(obj):
    """砍掉值为 None/空字符串的字段，省 token。"""
    return {k: v for k, v in obj.items() if v not in (None, "", [])}


def out(obj):
    print(json.dumps(obj, ensure_ascii=False))


def main():
    if len(sys.argv) < 3:
        out({"ok": False, "error": "用法: fetch_material.py <img|text|find> <url> [选项]"})
        sys.exit(1)

    mode, url = sys.argv[1], sys.argv[2]
    args = sys.argv[3:]

    def get_opt(name, default=None):
        if name in args:
            i = args.index(name)
            return args[i + 1] if i + 1 < len(args) else default
        return default

    has = lambda n: n in args

    if mode not in ("img", "text", "find"):
        out({"ok": False, "error": f"未知模式: {mode}，仅支持 img/text/find"})
        sys.exit(1)

    try:
        html = fetch_html(url)
    except Exception as e:
        out({"ok": False, "error": f"抓取失败: {str(e)[:200]}", "url": url})
        sys.exit(1)

    meta = extract_metadata(html, url)
    text, paras, body_conf, body_src = extract_body(html, meta)
    title = meta["title"] or ""

    # 统一元数据块（各模式都带）。顶层 url 不回（Agent 自己给的，冗余）；
    # 空字段（author/site 常为 null）直接砍掉，省 token。
    base = drop_empty({
        "ok": True, "title": title,
        "published": meta["published"], "author": meta["author"],
        "site": meta["site"],
        "confidence": body_conf, "source": body_src,
    })
    if meta["source"]:
        base["meta_source"] = meta["source"]

    # ---- text 模式 ----
    if mode == "text":
        limit = int(get_opt("--limit", "1500"))   # 候选稿 800 字，1500 足够判素材
        text_out = to_markdown(title, paras) if has("--md") else text
        base.update({"mode": "text", "chars": len(text), "text": text_out[:limit * 2] if has("--md") else text_out[:limit]})
        out(base)
        return

    # ---- find 模式 ----
    if mode == "find":
        if not args:
            out({"ok": False, "error": "find 模式需给关键词: find <url> <关键词>"})
            sys.exit(1)
        keyword = args[0]
        radius = int(get_opt("--radius", "800"))
        pos = text.find(keyword)
        if pos == -1:
            base.update({"mode": "find", "keyword": keyword, "found": False,
                         "hint": "正文中未找到该关键词"})
            out(base)
            return
        snippet = text[max(0, pos - radius // 2):min(len(text), pos + radius)]
        imgs, _ = extract_images(html, url, keyword=keyword, radius=radius * 2)
        picked, cut = slim_images(imgs, 5)
        base.update({"mode": "find", "keyword": keyword, "found": True,
                     "snippet": snippet, "images": picked})
        if cut:
            base["more"] = f"另有{cut}张未显示(--all)"
        out(base)
        return

    # ---- img 模式 ----
    keyword = get_opt("--keyword")
    img_radius = int(get_opt("--radius", "1500"))
    imgs, seg_info = extract_images(html, url, keyword=keyword, radius=img_radius)
    warn = check_source(url)
    # 图片置信度：最高分归一化（None 表示没抓到图）
    img_conf = round(imgs[0]["score"] / 100, 2) if imgs else 0.0

    # 元数据里的主图放最前（若没在候选里）
    full_imgs = list(imgs)
    if meta["image"] and meta["image"] not in [x["url"] for x in imgs]:
        full_imgs.insert(0, {"url": meta["image"], "host": urlparse(meta["image"]).netloc,
                             "score": 99, "from": "metadata"})

    base.update({"mode": "img", "image_count": len(full_imgs),
                 "image_confidence": img_conf})

    if has("--download"):
        # 下载：用完整列表（含元数据主图），不回 images（文件已落地，manifest 里有 URL）
        prefix = get_opt("--prefix", "material")
        out_dir = get_opt("--out", DEFAULT_OUT)
        limit = int(get_opt("--limit", "5"))
        final_imgs = sorted(full_imgs, key=lambda x: -x["score"])
        # 下载模式重建极简输出：元数据/候选图在同 URL 的上一次 img 调用里已给过，
        # 再回吐一遍等于每次下载白烧上百 token（且这段会被后续请求反复重发）
        dl = {"ok": True, "mode": "img_download", "dir": out_dir,
              "downloaded": download_images(final_imgs, out_dir, prefix, limit, url)}
        if warn:
            dl["warning"] = warn + " → 建议直接走纯文字，别耗时间"
        out(dl)
        return
    else:
        # 只看不下载：默认只回前 5 条，--all 全给，--show N 自定义
        n = len(full_imgs) if has("--all") else int(get_opt("--show", "5"))
        picked, cut = slim_images(full_imgs, n)
        base["images"] = picked
        if cut:
            base["more"] = f"另有{cut}张未显示(--all)"

    if seg_info:
        base["segment"] = seg_info
    if warn:
        base["warning"] = warn + " → 建议直接走纯文字，别耗时间"
    out(base)


if __name__ == "__main__":
    main()
