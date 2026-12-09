<div align="center">

# WeChat OA Ops

**面向 AI Agent 的微信公众号半自动运营工具集**

覆盖热点选题、域级排重、Markdown 抗清洗排版、图片压缩与双封面裁切、自动上传图回填草稿箱、留言处理与数据日报。

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Python](https://img.shields.io/badge/Python-3.x%20Stdlib-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Playwright](https://img.shields.io/badge/Playwright-Automation-2EAD33?logo=playwright&logoColor=white)](https://playwright.dev/)
[![Tests](https://img.shields.io/badge/Tests-34%2F34%20Passed-16A34A)](#测试与体检)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

[解决的问题](#解决什么问题) · [工作流](#工作流) · [快速上手](#快速上手) · [命令速查](#命令速查) · [目录结构](#目录结构) · [测试与体检](#测试与体检)

</div>

---

## 解决什么问题

微信公众号后台对外部排版非常不友好，实际用下来有四个绕不开的坑：

1. **剥离样式表**：`<style>`、`class`、`id` 贴进去就会丢，所有样式必须写成行内 `style`。
2. **服务端二次清洗**：比如 `white-space: nowrap` 会被服务端 100% 删掉，列表里写 `<strong>前缀：</strong>` 会把整行后面的字都带粗。
3. **封闭图床**：正文图片只认 `mmbiz.qpic.cn`，本地图、外链图和 Base64 贴进去都是空白框。
4. **个人订阅号无官方 API**：拿不到群发、数据和留言接口权限，只能复用浏览器登录态；而且微信会话过期时照样返回 HTTP 200（JSON 里带 `ret: 200003`），不专门拦截就会静默返回空列表。

> [!IMPORTANT]
> **安全边界**：`draft.mjs` 和 `multi-draft.mjs` 只点「保存为草稿」，**永远不会自动点「发表 / 群发」**；`comments.mjs` 的精选和回复默认走 `dry-run` 预览，必须显式加 `--confirm` 才会提交。

---

## 工作流

```mermaid
flowchart LR
    A["热点与排重<br/>cli hot / topic card (门A)"] --> B["写稿与标题评估<br/>write init / title-lab"]
    B --> C["去AI味与门B检查<br/>write check --deai"]
    C --> D["发前总检与视觉预览<br/>preflight --preview --online"]
    D --> E["上传图片并存草稿<br/>draft / multi submit"]
    E --> F["人工补封面并发表<br/>群发必须人工确认"]
    F --> G["留言处理与数据日报<br/>comments / analytics (门C)"]
```

### 三道门分工

| 阶段 | 脚本 | 负责拦截什么 |
| :--- | :--- | :--- |
| **门 A（动笔前）** | `topic.mjs` + `hotspot.mjs` | 抓头条/百度/微博热榜匹配赛道；检查域冷却天数、落点轮换、证据来源是否齐备 |
| **门 B（排版前）** | `write.mjs` + `title-lab.mjs` | 标题 ≤32 字与前 18 字首屏截断、摘要 ≤128 字、字数区间、禁顿号/全角引号、禁词、数字有据、结尾提问，可选联动朱雀去 AI 味自检 |
| **门 C（发后 2-7 天）** | `analytics.mjs` + `comments.mjs` | 拉取阅读/完读/分享/收藏/在看/涨粉/留言七项数据，严格按「同域 ≥6 篇才归因」输出日报与高完读/高转发样本观察 |

---

## 快速上手

### 环境要求

- Node.js >= 20
- Python 3（仅 `fetch_material.py` 抓图与 `zhuque_heuristic_check.py` 自检用，零第三方依赖）
- Windows / macOS / Linux

### 安装与初始化

```bash
# 1. 安装依赖与 Chromium
npm install && npx playwright install chromium

# 2. 复制配置文件（策略参数与路径统一放这里，config.yaml 已在 .gitignore 中排除）
cp config.example.yaml config.yaml

# 3. 体检并初始化数据目录
node scripts/cli.mjs doctor
node scripts/cli.mjs topic init
```

### 扫码登录（支持 `--account` 多号隔离）

```bash
# 登录默认账号（或指定第二个公众号）
node scripts/cli.mjs login
node scripts/cli.mjs login --account biz

# 发真实心跳查后台会话是否过期（拦截 ret=200003）
node scripts/cli.mjs doctor --online
```

### 完整命令行示例

```bash
# 1. 看热榜里哪些话题命中了当前可写的赛道
node scripts/cli.mjs hot --limit 20

# 2. 过门 A 建选题卡 → 生成结构化初稿
node scripts/cli.mjs topic card --domain 家电能效 --angle 待机功耗 --form long \
  --title "标题1|标题2|标题3" --audience "普通家庭" --evidence "阶梯电价|实测功率" --reason "冬季电费高峰"
node scripts/cli.mjs write init "<选题卡.json>"

# 3. 发前总检（标题评分 + 门B + 去AI味 + 渲染 + 微信清洗模拟 + 手机首屏/双封面预览图）
node scripts/cli.mjs preflight "<稿件.md>" --preview

# 4. 先 dry-run 核对，再正式上传图片并存草稿
node scripts/cli.mjs draft "<稿件.md>" --dry-run
node scripts/cli.mjs draft "<稿件.md>"

# 5. 查未回复留言 & 拉数据日报
node scripts/cli.mjs comments list --unreplied
node scripts/cli.mjs analytics report --limit 20
```

---

## 命令速查

统一入口为 `node scripts/cli.mjs <子命令>`（也支持 `npm run ops -- <子命令>`，所有旧的 `node scripts/<脚本>.mjs` 直调方式保持兼容）：

| 子命令 | 对应文件 | 用途 |
| :--- | :--- | :--- |
| `doctor` | `scripts/doctor.mjs` | 七项只读体检（加 `--online` 测后台实时心跳，支持 `--account`） |
| `login` | `scripts/login.mjs` | 扫码登录公众号后台（支持 `--account` 多号隔离） |
| `topic` | `scripts/topic.mjs` | 域级排重、冷却检查、`topic hot` 热点匹配、门 A 选题卡 |
| `hot` | `scripts/hotspot.mjs` | 拉取头条/百度/微博公开热榜并对照域定义表排序 |
| `write` | `scripts/write.mjs` | 初稿骨架、门 B 校验（`--deai` 联动朱雀自检）、定稿 |
| `title` | `scripts/title-lab.mjs` | 标题/摘要多方案打分与订阅号前 18 字首屏截断模拟 |
| `fetch` | `scripts/fetch_material.py` | 提取新闻正文与按图注就近下载配图（零依赖） |
| `box` | `scripts/material-box.mjs` | 把候选图拼成九宫格一次筛查，按题材改名归档 |
| `build` | `scripts/build.mjs` | Markdown 转抗清洗 HTML、图片压缩、双尺寸封面裁切与自检 |
| `preview` | `scripts/preview-card.mjs` | 合成「390px 手机首屏 + 900×383 列表大图 + 383×383 转发方图」PNG |
| `preflight` | `scripts/preflight.mjs` | 串联全部发前检查，输出一份红绿灯报告 |
| `draft` | `scripts/draft.mjs` | 走编辑器工具栏上传图片、回填 CDN 链接并存草稿（不群发） |
| `multi` | `scripts/multi-draft.mjs` | 头条 + 次条（最多 8 篇）多图文组合校验与批量存草稿 |
| `comments` | `scripts/comments.mjs` | 拉取留言、精选与回复（写操作默认 dry-run，需加 `--confirm`） |
| `analytics` | `scripts/analytics.mjs` | 拉取阅读/完读/分享等七项数据并出归因日报 |
| `test` | `scripts/test.mjs` | 运行全部离线自动化测试 |

---

## 目录结构

```text
wechat-oa-ops/
├── SKILL.md                   # Agent 入口说明、工作流与后台实测参数
├── config.example.yaml        # 策略与路径配置模板（本地复制为 config.yaml，不入库）
├── package.json
├── scripts/
│   ├── cli.mjs                # 统一命令入口
│   ├── lib/
│   │   └── mp-session.mjs     # 公共会话层：页内 fetch、ret=200003 拦截与在线探活
│   ├── deps.mjs               # 跨平台 Chromium 解析、Profile 并发锁、多账号路径隔离
│   ├── config.mjs / ops-data.mjs / registration.mjs
│   ├── topic.mjs / hotspot.mjs / write.mjs / title-lab.mjs
│   ├── md2wx.mjs / theme.mjs / verify.mjs / wx-wash.mjs / image-pipeline.mjs / build.mjs
│   ├── preview-card.mjs / preflight.mjs / draft.mjs / multi-draft.mjs
│   ├── comments.mjs / analytics.mjs / material-box.mjs / fetch_material.py
│   ├── login.mjs / doctor.mjs / test.mjs
├── writing/deai-promax/       # 去 AI 味文档与朱雀五维启发式自检脚本
├── references/                # 专题参考（发文硬规格 / 扩展语法 / 上传与登录 / 运营链路 / 排错）
└── examples/                  # 长图文与贴图样张
```

---

## 测试与体检

```bash
# 运行 34 个离线测试用例（156 项断言，不联网、不碰真实公众号后台）
npm test

# 环境体检（加 --online 验证后台登录态）
npm run doctor
node scripts/cli.mjs doctor --online
```

---

> [!CAUTION]
> **免责声明**：本工具通过浏览器自动化辅助操作公众号后台，请遵守微信公众平台运营规范与当地法律法规，使用风险自负。工具严禁自动群发，仓库内不含任何真实账号信息、Cookie、Token 或业务数据。

## License

基于 [MIT License](./LICENSE) 开源。
