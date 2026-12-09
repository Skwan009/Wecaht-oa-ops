---
name: wechat-oa-ops
description: 微信公众号运营工具链，覆盖选题排重、撰稿校验、Markdown 一键排版成抗微信清洗的全内联样式 HTML、自动压缩图片与裁双尺寸封面、扫码登录后自动上传图片拿 mmbiz.qpic.cn 链接回填正文、把整篇灌进公众号后台保存为草稿、以及发布后拉数据做归因日报。适用于公众号选题、公众号排重、公众号写稿校验、公众号排版、公众号发文、存草稿、贴图、图片上传微信、markdown 转微信格式、封面裁切、发文前自检、公众号数据日报、完读率归因等场景。用户提到公众号排版、公众号发文、发公众号、存草稿、贴图、图文消息、markdown 转微信、图片上传微信、公众号自检、公众号选题、公众号数据、完读率时使用。
---

# 公众号运营链路

## 这个 Skill 解决什么

公众号后台是**样式过滤器 + 封闭内容池**，有三层破坏：

1. 剥掉 `<style>`、`class`、`id` → **所有样式必须写成行内 `style`**
2. 服务端二次清洗（实测会丢 `white-space` 等属性）→ 本地预览好看不代表后台好看
3. 正文图片只认 `mmbiz.qpic.cn` → **外链图、本地图、Base64 全是空白框**

所以不能"写完粘进去看看效果"。本 Skill 在本地就保证抗清洗，把图先传上去拿到 CDN 链接再回填，最后直接送进后台草稿箱并回来核对。

在排版之外还管完整链路：**选题排重 → 撰稿校验 → 排版 → 存草稿 → 数据归因**。

## 链路与命令

```
① topic.mjs ─[门A]→ ② write.mjs ─[门B]→ build.mjs → draft.mjs → 你点发表 → ⑤ analytics.mjs
```

所有命令都在**本 Skill 目录**下执行（下文 `<SKILL>` 指本文件所在目录）。

**先体检，别猜。** 到手先跑这一条，它会告诉你哪些环节能用、卡在哪、下一步做什么：

```bash
node <SKILL>/scripts/doctor.mjs            # 人读报告
node <SKILL>/scripts/doctor.mjs --online   # 发真实心跳验证公众号后台登录态是否过期（拦截 ret=200003）
node <SKILL>/scripts/doctor.mjs --json     # 机器读（CI 用）
node <SKILL>/scripts/doctor.mjs --module 登录态   # 只看某个环节
```

只读，不会改任何东西。检查七项：浏览器、登录态、数据根、排版、发文、运营脚本、注册，
最后直接给「立即可用」清单。退出码：`0` 关键环节齐备 / `1` 有环节不可用。

其中「注册」这项查的是**本 Skill 能不能被模型自动调用**。两条硬规则：

1. **DSH 只扫 `~/.dsh/skills/`**。放在 `~/.workbuddy/skills/` 之类的别处不会被加载。
   要两边共用就建目录联接，代码只留一份：

   ```bat
   mklink /J "%USERPROFILE%\.dsh\skills\wechat-oa-ops" "%USERPROFILE%\.workbuddy\skills\wechat-oa-ops"
   ```

2. **调用策略写在 SKILL.md 的 front-matter 里**：`disable-model-invocation: true` 会让模型
   看不见它。另外别写旧字段名 `disableModelInvocation` / `modelInvocable` / `userInvocable`——
   DSH 会因此**整个忽略这个 skill**，只在日志里 warn 一句，表现就是「skill 明明在目录里，
   模型却说不知道」。


```bash
# 统一 CLI 总入口（推荐，所有子命令原样透传参数，亦完全兼容直接调用 scripts/*.mjs）
node <SKILL>/scripts/cli.mjs --help

# ① 选题（热点雷达 + 域级排重 + 门 A）
node <SKILL>/scripts/topic.mjs init
node <SKILL>/scripts/topic.mjs list
node <SKILL>/scripts/cli.mjs hot --limit 20                 # 站外多源热点雷达（头条/百度/微博 + 自动匹配就绪赛道）
node <SKILL>/scripts/topic.mjs card --domain 家电能效 --angle 待机功耗 --form long \
  --title "标题1|标题2|标题3" --audience "写给谁" --evidence "来源1|来源2" --reason "为什么现在写"
node <SKILL>/scripts/topic.mjs record <选题卡.json> --title "终稿标题" --appmsgid 123456

# ② 撰稿 + 标题实验室 + 去 AI 味（门 B）
node <SKILL>/scripts/write.mjs init <选题卡.json>
node <SKILL>/scripts/title-lab.mjs <稿件.md>                 # 标题多方案评分 + 首屏18字/摘要卡片截断模拟
node <SKILL>/scripts/write.mjs deai <稿件.md>                # 朱雀五维启发式 AI 疑似度自检
node <SKILL>/scripts/write.mjs check <稿件.md> --deai        # 门 B 七项硬指标 + 去 AI 味联动
node <SKILL>/scripts/write.mjs finalize <稿件.md> --pick 0 --digest-auto

# ③ 一键发前总闸 / 本地出稿与视觉预览（不需要账号，随时可跑）
node <SKILL>/scripts/cli.mjs preflight <文稿.md> --preview   # 一键跑完：标题+门B+去AI味+排版+清洗+双封面手机预览图
node <SKILL>/scripts/build.mjs <文稿.md> --theme red
node <SKILL>/scripts/preview-card.mjs out/<稿>               # 单独合成「手机首屏 + 900×383大图 + 383×383方图」审稿图
node <SKILL>/scripts/multi-draft.mjs plan <头条.md> <次条1.md>  # 多图文（最多8篇）组合校验与批量构建

# ④ 扫码登录（一次登录，长期复用；多公众号可加 --account <号名>）
node <SKILL>/scripts/login.mjs [--account <号名>]

# ⑤ 送进后台存草稿（含上传图片、回填 CDN、粘贴正文、存草稿、重开核对）
node <SKILL>/scripts/draft.mjs <文稿.md> [--account <号名>]
node <SKILL>/scripts/draft.mjs <文稿.md> --dry-run    # 只填不发，验证效果
node <SKILL>/scripts/draft.mjs <文稿.md> --headful    # 弹窗盯流程，排错用
node <SKILL>/scripts/multi-draft.mjs submit out/multi/multi-draft.manifest.json --dry-run

# ⑥ 留言运营与发布后数据（门 C）
node <SKILL>/scripts/comments.mjs list --unreplied [--account <号名>]
node <SKILL>/scripts/comments.mjs reply --content-id <cid> --comment-id <id> --content "回复" --confirm
node <SKILL>/scripts/analytics.mjs report --limit 20 [--account <号名>]   # 含高完读/高转发观察与下周选题建议
node <SKILL>/scripts/analytics.mjs probe               # 诊断后台返回了哪些字段

# 单步执行 / 诊断
node <SKILL>/scripts/md2wx.mjs <文稿.md> --out out/<稿> --theme blue
node <SKILL>/scripts/verify.mjs out/<稿>.wx.html out/<稿>.meta.json
node <SKILL>/scripts/wx-wash.mjs out/<稿>.wx.html      # 模拟微信清洗，看会丢什么
node <SKILL>/scripts/image-pipeline.mjs <文稿.md> --out out/<稿>.images --cover-auto
node <SKILL>/scripts/test.mjs                          # 24 个用例，无需账号
```

`draft.mjs` 是唯一会自动操作后台的写操作，它**只会点「保存为草稿」，永远不会点「发表/群发」**。

## 工作流

```
1. topic.mjs list           看哪个域能写，哪个还在冷却
2. topic.mjs card           过门 A，拿到选题卡（排重、冷却、落点、证据都在这关）
3. write.mjs init           生成结构化初稿骨架（已带 front-matter 与候选标题）
4. 逐段改稿
5. write.mjs check          过门 B：标题/摘要/字数/标点/禁词/数字有据/结尾提问
6. write.mjs finalize       选定标题，必要时自动生成摘要后手工润色
7. build.mjs                渲染 + 自检（图片未上传时报一条预期内的错误）
8. draft.mjs                自动进后台草稿箱，并回来核对标题/字数/图片
9. 后台手动补封面，预览一遍
10. 自己点「发表」/群发
11. topic.mjs record        登记历史，成为下次排重依据
12. analytics.mjs report    出数据日报
```

**第 9、10 步必须人工。** 群发一天只有一次、不可撤回、不能重发同一条，风险等级不适合自动化；封面裁切页点确认后不落库（实测），也不可靠。

## 三道门的分工

| 门 | 脚本 | 管什么 | 什么时候跑 |
|---|---|---|---|
| A | `topic.mjs card` | 域是否冷却、落点是否轮换、证据是否非空、标题草案够不够 | 动笔前 |
| B | `write.mjs check` | 标题≤32、摘要≤128且非机械截断、字数区间、零宽引号零顿号、禁词、数字有据、结尾提问 | 定稿后、排版前 |
| C | `analytics.mjs` | 七项指标 + 归因纪律（同域≥6篇才归因，窗口 7 天） | 发布后第 2-7 天 |

注意 `write.mjs check` 和 `verify.mjs` 不是一回事，两个都要过：前者管「稿子在写稿阶段该不该往下走」，后者管「渲染出的 HTML 能不能活过微信清洗」。

## front-matter

```markdown
---
title: 标题（≤32 字，核心信息放前 12-18 字）
digest: 摘要（≤128 字，必须自己写，不写会抓正文前 54 字抓出半截话）
form: long        # long = 长图文，tute = 贴图
domain: 家电能效   # 可选，选题排重用
angle: 差价回本周期 # 可选，本篇切入角度
evidence: 卖场参数牌|本省阶梯电价第一档   # 可选，门 B 的数字有据校验用
---
```

## 数据目录与统一路径配置

所有本机路径统一收敛在 `config.yaml` 的 `paths` 段（模板见 `config.example.yaml`），环境变量优先级高于 `config.yaml`：
- `paths.dataRoot`（环境变量 `WECHAT_OPS_DATA`，默认 `<SKILL>/data`）
- `paths.mediaRoot`（环境变量 `WECHAT_OPS_MEDIA`，默认 `<SKILL>/media`）
- `paths.playwrightDir`（环境变量 `PLAYWRIGHT_BROWSERS_PATH`）
- `paths.accountsDir`（环境变量 `WECHAT_OPS_HOME`；留空时默认账号自动兼容 Skill 目录下 `.wechat-profile`，传 `--account <名>` 时自动隔离到 `~/.wechat-ops/accounts/<名>/`）

底层浏览器启动已内置**进程级 Profile 并发锁**（`.browser.lock`），防止多脚本并行操作同一账号撞锁。`topic` / `write` / `analytics` 共用数据根：

```
├── 域定义表.json   域 → 落点池 → 冷却天数
├── 历史索引.json   已发布稿件，排重唯一依据
├── 选题卡/         门 A 产物
├── 稿件/           门 B 产物
├── 数据日报/       <日期>.md + .json
└── 兜底包/         假失败时的手工发布包
```

细节见 `references/运营链路.md`。

## 扩展语法（标准 Markdown 之外，四个）

```markdown
==1200元==                关键数字高亮（黄底+主题色+加粗，内部空格自动转 &nbsp; 防折行）
![这句话会成为图说](x.png)   alt 非空 -> 图下方居中灰字图说
:::lead
开篇导语，放在标题下第一段
:::
:::footer 引导标题|引导正文
:::
```

细节见 `references/扩展语法.md`。

### 列表里写加粗前缀：渲染器自动处理，但要知道原理

`<strong>结论：</strong>说明` 这种写法在微信编辑器里，字重会**串到后面的说明文字上，整行变粗**
（`<ol>` 尤其明显）。渲染器会自动在 `</strong>` 后插入 `<span style="font-weight:normal;">` 断开字重，
`verify.mjs` 的 `A-列表` 检查也会拦住没断开的片段。

所以 Markdown 里照常写即可，**不要手写这个 span**。如果发现某处列表整行变粗，
先看 `A-列表` 有没有报「加粗前缀后的文字都已断开字重」。

## 四套主题

`--theme`：`red`（暗红·生活观察，默认）｜`blue`（靛蓝·冷静拆解）｜`warm`（暖褐·烟火气）｜`minimal`（极简·灰阶）

对比效果：`node <SKILL>/scripts/shot.mjs out/<稿>.preview.html out/x.png .stage`

## 硬规格

**这些数字都在 `config.yaml` 里，改配置不用改代码。**（标题 32 字、摘要 128 字是微信公众号的硬限制，
改配置不会让平台放宽，只会让本地校验和平台不一致——除非平台改规则，否则别动。）

| 项 | 规格 | 配置键 |
|---|---|---|
| 标题 | ≤32 字（后台计数上限 64，首屏只露约 20 字） | `spec.titleMax` |
| 摘要 | ≤128 字 | `spec.digestMax` |
| 摘要自动截断判定 | 正文前 54 字 | `spec.digestCut` |
| 长图文正文 | 1000-1500 字 | `spec.long.minLen/maxLen` |
| 贴图正文 | ≤300 字，图 1-9 张 | `spec.tute.*` |
| 单图体积 | ≤2MB | — |
| 封面 | 900×383（消息列表）+ 383×383（转发卡片），管线自动裁 | — |
| 群发 | 1 次/天，一次最多 8 篇 | — |
| 归因门槛 | 同域 ≥6 篇才可下结论，窗口 7 天 | `attribution.minSamples/windowDays` |
| 域冷却兜底 | 2 天（域定义表里没写时用） | `topic.defaultCooldownDays` |

`config.yaml` 里的禁词表 `discipline.banned` 分三类：诱导分享、夸大承诺、平台明确打击的词。
**不要往里塞正常词汇**，否则稿子会被无谓拦下。

## 后台实测参数（2026-10-28 真实账号验证）

这些是**实测出来的、不是猜的**，改代码前先看这张表。

| 项 | 真实值 |
|---|---|
| 编辑器网址 | `cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10&token=<token>` |
| 标题输入 | `.ProseMirror` 第 0 个（有 `data-placeholder="请在这里输入标题"`） |
| 正文输入 | `.ProseMirror` 第 1 个（父级 `rich_media_content`） |
| 作者 / 摘要 | `#author` / `#js_description`（name=digest） |
| 正文插图上传 | 工具栏「图片 → 本地上传」，实际打 `POST cgi-bin/filetransfer?action=upload_material&f=json&scene=8&writetype=doublewrite&groupid=1&ticket_id=<gh_id>&ticket=<ticket>&token=<token>` |
| 上传响应 | `{"base_resp":{"ret":0},"type":"image","cdn_url":"https://mmbiz.qpic.cn/..."}` |
| 正文注入 | 向正文 `.ProseMirror` 派发 `ClipboardEvent('paste')` + `DataTransfer(text/html)`，**ProseMirror 会原样接受内联样式** |
| 保存草稿 | 按钮「保存为草稿」→ `POST cgi-bin/operate_appmsg?t=ajax-response&sub=create&type=77` → 返回 `appMsgId` |
| 样式存活率 | 实测 **278/276（服务端反而多加了 2 条）**：`white-space` 100% 被剥，`word-break:keep-all` 完整存活 |
| 核对方式 | **不能用草稿箱列表页**（headless 下渲染为空壳），要用 `appmsgid=<id>` 重开编辑页读标题/字数/图数 |

## 图片上传怎么走

个人订阅号**没有 API 权限**，所以借浏览器里已登录的会话。

**只有一条可靠通路：`draft.mjs` 走编辑器工具栏上传入口。** 编辑器页常驻一个隐藏的 `input[type=file]`（`accept="image/gif,image/jpeg,image/jpg,image/png,image/svg,image/webp"`），`draft.mjs` 用它上传图片，再从响应里读 `cdn_url` 回填正文。实测稳定。

`upload-wechat.mjs` 的**独立上传通路已经失效**，2026-10-31 实测：

```
通路 A  cgi-bin/uploadimg2cdn  →  {"base_resp":{"ret":0},"errcode":-1}
通路 B  素材库页 image_list    →  fileInputCount: 0（页面是前端渲染的空壳）
```

`ret=0` 说明请求格式与登录态都没问题，`errcode:-1` 是服务端拒绝——微信已不接受 `FormData` 直接 POST 这个接口。**不要试图修它**，编辑器页那条路本来就是通的。`build.mjs --upload` 因此会明确报错退出（退出码 2），不会假装成功。

登录态存在 `.wechat-profile/`（相对 Skill 目录），扫码一次可长期复用。详见 `references/上传与登录.md`。

## 素材箱：抓图 → 筛查 → 按题材归档

写稿要用新闻配图时，走这条链路。**核心是省看图成本**：N 张候选拼成一张九宫格，一次看完再决定留谁，而不是逐张看。

```bash
# ① 抓图（已内置零依赖 fetch_material.py，下到临时目录或 config.yaml 的 paths.mediaRoot）
python <SKILL>/scripts/fetch_material.py img "<新闻URL>" --download --out <临时目录>

# ② 拼九宫格：格内已标「编号 + 原文件名」，一次 ViewImage 就能全部判断
node <SKILL>/scripts/material-box.mjs contact --dir <临时目录>

# ③ 看完拼图后产出 map.json（写在临时目录里）：
#    { "topic": "家电能效", "dir": "<临时目录>",
#      "items": [ {"file":"img1.jpg","keep":true,"name":"家电能效1"},
#                 {"file":"img2.jpg","keep":false,"why":"推荐位污染"} ] }

# ④ 归档：按题材建目录、改名，废图按题材归进 _discard\<题材>\
node <SKILL>/scripts/material-box.mjs apply --map <临时目录>/map.json --dry-run   # 先看计划
node <SKILL>/scripts/material-box.mjs apply --map <临时目录>/map.json            # 真跑

# ⑤ 看素材箱现状
node <SKILL>/scripts/material-box.mjs list
```

**规则**
- 素材箱根：优先 `WECHAT_OPS_MEDIA` > `config.yaml` 中 `paths.mediaRoot` > `<SKILL>/media`（也可用 `--root` 覆盖），按题材建子目录，如 `<素材箱根>/家电能效/`
- 文件名 = `<题材><序号>.png`，纯连写、无日期（三铁律）；`map.json` 给的 `name` 里横线/空格/下划线会被自动去掉
- **绝不覆盖**：目标目录已有同名时自动顺延序号，不碰任何已有素材
- 废图按题材归进 `<根>\_discard\<题材>\`，命名 `<题材>弃<n>`（纯连写无日期），原文件名与丢弃理由写进同目录 `index.json`；不删原图，可回看
- 看图判断必须真看（拼图筛查 + 必要时单图高清复核），**不要靠文件名的 caption 猜**

## 依赖

| 依赖 | 是否自带 | 说明 |
|---|---|---|
| `marked` | ✅ 自带 `node_modules/marked` | Markdown 解析 |
| `playwright` | ✅ 自带 `node_modules/playwright`（17 MB，不含浏览器） | 截图 / 图片 canvas 处理 / 后台操作 |

playwright 按顺序自动找：`WECHAT_OPS_PLAYWRIGHT` → 本 Skill node_modules → 全局 npm root → 同级 skill node_modules。

本 Skill 目录下的 `playwright` + `playwright-core` 是**从 `toutiao-ops/cli/node_modules` 复制过来的**，为的是不再依赖同级 skill——那个依赖一旦被删或改名，浏览器相关功能会整体失效。`doctor.mjs` 的「浏览器」项会打印实际来源，来源不是本 Skill 目录就说明又退回了借用状态。

浏览器路径按 `CHROMIUM_EXECUTABLE_PATH` → `PLAYWRIGHT_BROWSERS_PATH` → `config.yaml` 中 `paths.playwrightDir` → Playwright 默认缓存自动解析（兼容 Windows / macOS / Linux），`deps.mjs` 的 `wrapChromiumWithMsPlaywright()` 会自动注入 `executablePath`、`--no-sandbox` 与进程级 Profile 并发锁。

启动子进程不带 `--no-sandbox` 会报 `[ERROR:sandbox\policy\win\sandbox_win.cc:804] Sandbox cannot access executable ... 拒绝访问。 (0x5)`。若 Playwright 走管道启动被沙箱拦成 `EPERM`，设 `WECHAT_OPS_CDP=1` 或让它自动回退到 `connectOverCDP`。

**找不到也不影响主体功能**：渲染、自检、清洗模拟、纯文件头图片检查照常跑；只有截图、图片压缩、后台操作三项降级。

```bash
cd <SKILL> && npm install playwright && npx playwright install chromium
```

## 排错

| 现象 | 原因与处理 |
|---|---|
| 自检报「图片不是微信 CDN 链接」 | 正常。跑 `draft.mjs` 后自动通过 |
| 粘贴后版式塌了 | 跑 `wx-wash.mjs` 看哪条被丢；真实丢弃以草稿保存响应里的 `filter_content_html` 为准 |
| 列表没圆点/序号 | 已内置：`ul/ol` 显式写 `list-style-type`，微信会重置 |
| 数字被拆两行 | 已内置 `word-break:keep-all` + `&nbsp;`。**别再写 `white-space:nowrap`，服务端会 100% 剥掉** |
| 上传报「没等到 filetransfer 响应」 | 后台改版，改 `draft.mjs` 里 `uploadOne` 的响应匹配，先跑 `probe-upload2.mjs` 重新抓 |
| `build.mjs --upload` 报「上传未完成」 | 预期行为，见「图片上传怎么走」。直接用 `draft.mjs`，它走编辑器入口 |
| `upload-wechat.mjs` 报 `errcode=-1` | 该接口已不接受 FormData 直接 POST。换 `draft.mjs`，别修这个脚本 |
| 草稿箱页面一片空白 | 正常，headless 下列表是空壳。按 `appMsgId` 重开编辑页核对 |
| 「下一步」按钮是灰的 | 图片库里**单击=切换选中，再点一次会取消**。改代码时先查 `selected` 类再决定点不点 |
| 粘贴进去字数只有一半 | 说明 `paste` 事件没被接受；`draft.mjs` 会自动降级到系统剪贴板通道 |
| 门 A 报「落点不在池内」 | 域定义表的 `angles` 里没有这个落点。要么换落点，要么先补进 `域定义表.json` |
| 门 A 报「冷却要求 ≥N 天」 | 同域写太密。换一个 ready=true 的域；确为强时效节点加 `--urgency` 并在 reason 写理由 |
| 门 B 报「摘要等于正文前 54 字」 | 摘要被机械截断了。`write.mjs finalize --digest-auto` 生成后手工改一句 |
| analytics 出日报但全是 `-` | 后台字段名变了。跑 `analytics.mjs probe` 看 `firstItemKeys`，把新字段名补进 `normalizeMetrics` |
| analytics 报「登录态已失效」 | 重跑 `login.mjs`。个人号无 API 权限，所有数据都靠浏览器会话 |
| analytics 报 `Cannot read properties of undefined (reading 'status')` | `page.evaluate` 收到字符串会返回 `undefined`。`FETCH_SCRIPT` 必须是箭头函数而不是模板字符串，T24 会拦 |
| 日报是空表、`app_msg_cnt: 0` | 账号还没发表过内容（草稿不算）。这是真实状态，等第一篇群发后自然有数 |

更多见 `references/排错.md`。

## 自测

```bash
node <SKILL>/scripts/test.mjs            # 25 用例 / 128 断言，不需要公众号账号
node <SKILL>/scripts/test.mjs --verbose
```

覆盖渲染正确性、四主题、扩展语法、规格边界、内容纪律、HTML 注入净化、图片管线、mock 上传回填、微信清洗抗性、幂等性，以及选题排重（T18）、门 B 七项（T19）、数据归因门槛（T20）、列表断字重（T21）、config 生效（T22）、doctor 体检（T23）、页内 fetch 传函数（T24）、注册检查（T25）。

## 明确不做

自动群发、评论自动回复、多账号矩阵、配图自动生成、封面自动裁切确认（裁切页确认后不落库，实测不可靠，交给人工点一次）。

选题环节也**不自动决定写什么**：`topic.mjs` 只做排重、冷却与合规校验，题材由人定。落点池用完了必须补新落点，不复用旧落点硬凑。
