<div align="center">

# 🟢 公众号运营大师 · WeChat OA Ops Suite

**面向 AI Agent 的微信公众号全流程半自动运营套件**

从「多源热点雷达 → 域级排重(门A) → 去AI味与标题评分(门B) → 抗清洗排版与视觉预览 → 并发锁存草稿 → 留言运营与归因日报(门C)」的完整工程化闭环

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Python](https://img.shields.io/badge/Python-3.x%20(Stdlib%20Only)-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Playwright](https://img.shields.io/badge/Playwright-Browser%20Automation-2EAD33?logo=playwright&logoColor=white)](https://playwright.dev/)
[![Tests](https://img.shields.io/badge/Tests-34%2F34%20Passed-16A34A)](#️-自动化测试与体检)
[![Agent Skill](https://img.shields.io/badge/Agent%20Skill-Ready-6366F1)](./SKILL.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

[核心能力](#-核心能力与三道门) · [运营闭环](#-半自动运营闭环) · [快速开始](#-快速开始) · [统一命令速查](#-统一-cli-命令速查) · [仓库结构](#-仓库结构) · [自动化测试](#️-自动化测试与体检)

</div>

---

## ✨ 为什么做这个套件？

微信公众号后台本质上是一个**样式清洗器 + 封闭素材池**：
1. 剥离 `<style>`、`class`、`id` → 必须输出**全内联样式 HTML**；
2. 服务端二次清洗会剥掉 `white-space` 等属性、列表加粗前缀会导致整行变粗 → 本地必须模拟三层清洗并自动断字重；
3. 正文图片只认 `mmbiz.qpic.cn` → 必须复用已登录会话上传图片并回填 CDN 链接；
4. 群发一天仅一次、不可撤回 → **工程上必须严守「只存草稿、绝不自动点群发」的安全红线**。

> [!IMPORTANT]
> **零付费 API 依赖**：个人订阅号没有官方群发/数据/留言 API 权限。本套件通过 Playwright 持久化会话与页内 `fetch` 复用真实登录态，并内置 **进程级 Profile 并发锁** 与 **`ret=200003` 会话过期守卫**，彻底杜绝静默失败与并发撞锁。

---

## 🔄 半自动运营闭环

```mermaid
flowchart LR
    A["1. 热点雷达 & 排重<br/>cli hot / topic card (门A)"] --> B["2. 撰稿 & 标题实验室<br/>write init / title-lab"]
    B --> C["3. 去AI味 & 门B校验<br/>write check --deai"]
    C --> D["4. 一键发前总闸<br/>preflight --preview --online"]
    D --> E["5. 自动上传图 & 存草稿<br/>draft / multi submit"]
    E --> F["6. 人工确认封面 & 发表<br/>安全边界：绝不自动群发"]
    F --> G["7. 留言运营 & 归因日报<br/>comments / analytics (门C)"]
```

---

## 🧩 核心能力与三道门

| 模块 | 核心能力 | 关键亮点 |
| :--- | :--- | :--- |
| **门 A · 选题排重** | `topic` + `hotspot` | 并发拉取头条/百度/微博公开热榜，自动对照 `域定义表.json` 标注冷却状态与推荐赛道 |
| **门 B · 撰稿与质检** | `write` + `title-lab` + `deai-promax` | 7 项硬指标（标题≤32/摘要≤128/字数/标点/禁词/数字有据/结尾提问）+ 朱雀五维去 AI 味 + 微信前 18 字首屏截断模拟 |
| **素材与视觉** | `fetch_material.py` + `material-box` + `preview-card` | 零依赖新闻抓图 → 九宫格拼图批量筛图归档 → 一键合成「390px 手机首屏 + 900×383 列表大图 + 383×383 转发方图」审稿图 |
| **抗清洗排版与发前总闸** | `md2wx` + `verify` + `wx-wash` + `preflight` | 4 套主题（red/blue/warm/minimal）、4 种扩展语法、实测样式存活率 278/276；`preflight` 一条命令出红绿灯总报告 |
| **安全存草稿与多图文** | `draft` + `multi-draft` | 编辑器工具栏自动上传拿 `mmbiz.qpic.cn` 回填正文，支持 1~8 篇头条+次条组合编排；多公众号 `--account` 隔离 |
| **门 C · 留言与数据归因** | `comments` + `analytics` | 未回复留言拉取、精选与回复（写操作默认 `dry-run`，需 `--confirm`）；同域 ≥6 篇归因纪律 + 高完读/高转发 Top3 与下周选题建议 |

---

## 🚀 快速开始

### 1. 环境要求

- **Node.js** >= 20
- **Python 3**（仅去 AI 味自检与新闻抓图用，零第三方依赖）
- **操作系统**：Windows / macOS / Linux

### 2. 安装与初始化

```bash
# 1. 安装依赖与 Chromium
npm install && npx playwright install chromium

# 2. 复制统一配置模板（策略 + 路径全在这里，config.yaml 已 gitignore）
cp config.example.yaml config.yaml

# 3. 体检环境与初始化数据根
node scripts/cli.mjs doctor
node scripts/cli.mjs topic init
```

### 3. 扫码登录（支持多公众号 `--account` 隔离）

```bash
# 默认账号登录
node scripts/cli.mjs login

# 第二个公众号独立登录
node scripts/cli.mjs login --account biz

# 发真实心跳验证后台会话是否有效（精准拦截 ret=200003）
node scripts/cli.mjs doctor --online
```

### 4. 日常端到端流水线示例

```bash
# ① 看今天全网热点命中了哪些冷却就绪的赛道
node scripts/cli.mjs hot --limit 20

# ② 生成门 A 选题卡 → 生成结构化初稿骨架
node scripts/cli.mjs topic card --domain 家电能效 --angle 待机功耗 --form long \
  --title "标题1|标题2|标题3" --audience "普通家庭" --evidence "阶梯电价|实测功率" --reason "冬季电费高峰"
node scripts/cli.mjs write init "<选题卡.json>"

# ③ 一键发前总闸（标题评分 + 门B + 去AI味 + 排版 + 微信清洗 + 合成视觉预览图）
node scripts/cli.mjs preflight "<稿件.md>" --preview

# ④ 先 dry-run 验证，再正式送进后台草稿箱（只存草稿，绝不群发）
node scripts/cli.mjs draft "<稿件.md>" --dry-run
node scripts/cli.mjs draft "<稿件.md>"

# ⑤ 留言互动与发布后数据归因日报
node scripts/cli.mjs comments list --unreplied
node scripts/cli.mjs analytics report --limit 20
```

---

## 📋 统一 CLI 命令速查

所有功能已收口至 `node scripts/cli.mjs <子命令>`（也支持 `npm run ops -- <子命令>`，并完全兼容直接调用 `node scripts/<脚本>.mjs`）：

| 子命令 | 对应脚本 | 说明 |
| :--- | :--- | :--- |
| `doctor` | `scripts/doctor.mjs` | 七项只读体检（支持 `--online` 后台实时心跳与 `--account`） |
| `login` | `scripts/login.mjs` | 扫码登录公众号后台（支持 `--account` 多号隔离） |
| `topic` | `scripts/topic.mjs` | 域级排重、冷却检查、`topic hot` 热点匹配与门 A 选题卡 |
| `hot` | `scripts/hotspot.mjs` | 站外多源热点雷达（头条/百度/微博 + 自动匹配就绪赛道） |
| `write` | `scripts/write.mjs` | 初稿骨架、门 B 校验（`--deai` 联动朱雀自检）与定稿 |
| `title` | `scripts/title-lab.mjs` | 标题/摘要多方案评分与订阅号首屏 18 字截断模拟 |
| `fetch` | `scripts/fetch_material.py` | 零依赖新闻正文提取与图注就近抓图 |
| `box` | `scripts/material-box.mjs` | 素材箱九宫格拼图筛查与按题材归档 |
| `build` | `scripts/build.mjs` | Markdown 抗清洗排版、图片压缩、双封面裁切与自检 |
| `preview` | `scripts/preview-card.mjs` | 合成「手机首屏 + 900×383 大图 + 383×383 方图」审稿图 |
| `preflight` | `scripts/preflight.mjs` | 一键发前总闸（红绿灯总报告） |
| `draft` | `scripts/draft.mjs` | 自动上传图片回填 CDN 并保存草稿（绝不群发） |
| `multi` | `scripts/multi-draft.mjs` | 多图文（头条 + 次条，最多 8 篇）组合规划与批量存草稿 |
| `comments` | `scripts/comments.mjs` | 留言拉取、精选与半自动回复（写操作默认 dry-run，需 `--confirm`） |
| `analytics` | `scripts/analytics.mjs` | 门 C 数据日报、高完读/高转发观察与下周选题建议 |
| `test` | `scripts/test.mjs` | 运行 34 项全量离线自动化测试 |

---

## 📁 仓库结构

```text
wechat-oa-ops/
├── SKILL.md                   # AI Agent 技能总入口（元数据 + 完整工作流与实测参数）
├── config.example.yaml        # 统一策略与路径配置模板（本地复制为 config.yaml，已 gitignore）
├── package.json               # 依赖与统一命令入口（bin: wechat-oa-ops）
├── scripts/
│   ├── cli.mjs                # 统一命令行总入口（16 个子命令）
│   ├── lib/
│   │   └── mp-session.mjs     # 共享底层：会话复用、页内 fetch、ret=200003 拦截与在线探活
│   ├── deps.mjs               # 跨平台 Chromium 解析、进程级 Profile 并发锁、多账号路径隔离
│   ├── config.mjs / ops-data.mjs / registration.mjs
│   ├── topic.mjs / hotspot.mjs / write.mjs / title-lab.mjs
│   ├── md2wx.mjs / theme.mjs / verify.mjs / wx-wash.mjs / image-pipeline.mjs / build.mjs
│   ├── preview-card.mjs / preflight.mjs / draft.mjs / multi-draft.mjs
│   ├── comments.mjs / analytics.mjs / material-box.mjs / fetch_material.py
│   ├── login.mjs / doctor.mjs / test.mjs
├── writing/deai-promax/       # 内置去 AI 味写作规范与零依赖朱雀五维启发式自检脚本
├── references/                # 详细专题文档（发文硬规格 / 扩展语法 / 上传与登录 / 运营链路 / 排错）
└── examples/                  # 长图文与贴图样张及测试图片
```

---

## 🛡️ 自动化测试与体检

```bash
# 运行全部 34 个离线测试用例（156 项断言，不触碰真实公众号后台）
npm test

# 只读环境体检（加 --online 发真实心跳检测登录态）
npm run doctor
node scripts/cli.mjs doctor --online
```

---

> [!CAUTION]
> **免责声明**：本项目通过浏览器自动化辅助操作公众号后台，请严格遵守微信公众平台运营规范与当地法律法规，**使用风险自负**。本工具设计上严禁自动群发，且仓库内不包含任何真实账号标识、Cookie、Token 或业务数据。

## 📄 License

本项目基于 [MIT License](./LICENSE) 开源。
