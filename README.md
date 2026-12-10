<div align="center">

<img src="public/favicon.svg" width="88" alt="团子手记 Logo" />

# 团子手记 · DangoNote

**把看过的故事，留在纸上。**

一本连着番剧资料库的追番手账：边看边用浏览器插件记下名场面，看完在对应那一集写手记、打分、写总评。

[![Website](https://img.shields.io/website?url=https%3A%2F%2Fdangonote.com&label=dangonote.com&up_message=%E5%86%85%E6%B5%8B%E4%B8%AD&down_message=%E7%BB%B4%E6%8A%A4%E4%B8%AD)](https://dangonote.com)
[![Verify release](https://github.com/Octeven7/anime-note/actions/workflows/verify.yml/badge.svg)](https://github.com/Octeven7/anime-note/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
<br />
![Node.js](https://img.shields.io/badge/Node.js-24_LTS-5FA04E?logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-FTS5-003B57?logo=sqlite&logoColor=white)
![Chrome MV3](https://img.shields.io/badge/Chrome_Extension-MV3-4285F4?logo=googlechrome&logoColor=white)

[在线体验](#demo) · [核心特性](#features) · [模糊搜索](#search) · [陪看插件](#companion) · [技术架构](#architecture) · [快速部署](#getting-started)

</div>

<!-- 主界面截图：放好 docs/images/preview.png 后，把下方图片地址换成它 -->

[![团子手记找番页：搜索框、筛选条件与动画海报墙](docs/screenshots/catalog.jpg)](https://dangonote.com/)

<!-- 陪看插件演示 GIF 占位：录制完成后放到 docs/images/companion-demo.gif，再取消下一行注释
<p align="center"><img src="docs/images/companion-demo.gif" width="720" alt="团子陪看：在 B 站播放页按快捷键记录名场面并同步为单集手记" /></p>
-->

<a id="demo"></a>

> [!TIP]
> **在线体验：[dangonote.com](https://dangonote.com/)**　找番、作品详情和放送表无需登录即可浏览。网页版为邀请制内测，有邀请码即可在右上角「登录 → 用邀请码注册」。

## 为什么做团子手记

评分站记录的是「看没看过、打几分」，纯文本笔记又和番剧资料脱节，写完很难按作品和集数找回。
团子手记把**每一条笔记挂在具体的作品和那一话上**，资料、进度、观感和截图在同一处，还能和 Bangumi 收藏双向打通。

<a id="features"></a>

## 核心特性

| 模块                | 你能做什么                                                                       |
| ------------------- | -------------------------------------------------------------------------------- |
| 🔍 **找番**         | 番名、译名、别名、简繁体和社区简称都能搜，叠加标签、年份、季度、类型、评分筛选   |
| 🎬 **团子陪看**     | 在播放页按 `Alt+Shift+D` 记下时间点、当前画面和随想，看完一键导入成本集手记      |
| 📝 **单集手记**     | 每一话写观感和名场面，Markdown 排版、`\|\|剧透\|\|` 遮罩、草稿自动保存、发布历史 |
| ⭐ **评分与总评**   | 整部打分写总评，观感曲线把每一话串起来，数据页看统计与神回榜                     |
| 🔄 **Bangumi 联动** | 预览后导入收藏、进度、评分和短评；绑定后可回写已看与评分，总评按需发送           |
| 📅 **放送表**       | 按星期看本季新番，可切换时区，一键加入「在追」                                   |
| 🔐 **账号与数据**   | 邀请制多账号、数据按账号隔离、个人 JSON 备份、整库在线快照                       |

<a id="search"></a>

### 🔍 番名只记得几个字，也能搜到

搜索不依赖精确标题。**简繁体、全半角、大小写、标点、罗马数字和中文数字**在索引和查询两端用同一套规则归一，原名、中文名和资料源别名各自建索引键。

| 输入                  | 命中（实测本地 31,315 部目录）       | 依靠的规则                       |
| --------------------- | ------------------------------------ | -------------------------------- |
| `推子`                | 【我推的孩子】及其续作               | 跳字：按顺序匹配「推」「子」     |
| `超炮`                | 某科学的超电磁炮、S、T               | 跳字                             |
| `魔圆`                | 魔法少女小圆                         | 跳字                             |
| `冰墙`                | 冰之城墙、第二季                     | 跳字                             |
| `白2`                 | 白色相簿2                            | 跳字 + 结尾数字对齐续作编号      |
| `進擊的巨人`          | 进击的巨人系列                       | OpenCC 繁转简                    |
| `CLANNAD AFTER STORY` | CLANNAD 〜AFTER STORY〜 排在杏篇之前 | 去除装饰符后的完整标题优先       |
| `骨王`、`京紫`        | OVERLORD、紫罗兰永恒花园             | 人工维护的 `custom_aliases.json` |

**有关键词时默认按相关性排序**，同档再按评分人数排；显式选择评分、评分人数、首播日期或名称排序时以用户选择为准。浏览与搜索默认只显示 **≥ 100 人评分**的作品，「评分人数」可改为不限。

> [!NOTE]
> 常见短查询在本机经 Vite 代理端到端约 **3–45 ms**；单个拉丁字母这类极宽查询会召回数千条，耗时上升到数百毫秒。结果页按数据库 `data_version` 失效的内存缓存复用。

<details>
<summary><b>召回与排序机制（server/catalog-title-search.mjs）</b></summary>

<br />

**1. 标题归一 `normalizeTitle`**

- `Ⅰ–Ⅻ` 转阿拉伯数字，NFKC 归一、转小写，再用 `opencc-js`（`t2cn`）繁转简。
- 独立的罗马数字 `i–xii` 转为数字；英文代词 `I` 只在 `season` / `part` / `第` 之后或 `季期篇部卷` 之前才视为续作编号。
- 中文数字（含「十」「两」「〇」）转阿拉伯数字，最后去掉所有非字母、非数字字符，`～`、`〜`、空格和括号因此不影响匹配。

**2. 索引 `subject_title_keys`（数据库 v20）**

- 每部作品的每个名字存一条归一键，`origin` 区分来源：`0` 原名 / 中文名，`1` 资料源别名，`2` [`server/custom_aliases.json`](server/custom_aliases.json) 的人工别名（按 Bangumi ID 绑定、附收录说明）。
- 每条键拆成**去重字符集**写入 FTS5（`unicode61`、`detail=none`），查询时要求所有字符同时出现，作为廉价的必要条件预筛。

**3. 单标题打分 `catalog_title_score`**

预筛出的候选逐条在**同一个标题**内校验顺序和字符重复次数，不会把两个别名的碎片拼成一次命中。分数越小越靠前：

| 档位 | 条件                   | 档内细分                                                                                                  |
| ---- | ---------------------- | --------------------------------------------------------------------------------------------------------- |
| 0    | 与标题完全相同         | 原名优先于别名                                                                                            |
| 1    | 标题以查询开头         | 同上                                                                                                      |
| 2    | 标题中间连续包含       | 出现位置越靠前越好                                                                                        |
| 3    | 字符按顺序出现（跳字） | 最短覆盖窗口的间隔 ×24、起点 ×4、标题多余长度；查询以数字结尾时，标题结尾编号不同或带「季期篇部卷」会加罚 |
| 4    | 兜底：旧全文索引       | 3 字以上用 FTS5 trigram 短语匹配，1–2 字用子串匹配，覆盖标签等文本                                        |

**4. 结果排序**

每部作品取各标题中的最佳分数，按 `分数 → 评分人数 → Bangumi ID` 排序；筛选条件在同一 SQL 中生效，总数与分页基于同一候选集，跨页不重复。

</details>

<a id="companion"></a>

### 🎬 团子陪看：边看边记的浏览器插件

基于 Chrome Manifest V3 的扩展，位于 [`companion/`](companion/)，当前版本 **0.3.7**。网页顶栏可直接下载安装包，完整图文教程见站内「团子陪看教程」页。

```mermaid
flowchart LR
  A[B 站播放页] -->|识别标题 / 季 / 集| B[选番选集]
  B -->|Alt+Shift+D| C[时间点 + 当前帧 + 随想]
  C --> D[待同步批次<br/>存于扩展本地]
  D -->|结束并同步| E[dangonote.com<br/>导入为私密草稿]
  E --> F[本集手记继续编辑]
```

- **支持的站点**：B 站视频页与番剧播放页默认可用；其他视频网站在插件里点「在此站自动待命」，授权后动态注册内容脚本。
- **剧集识别**：`parser.js` 从播放页标题解析番名、季数、集数，并识别预告 / PV 等非正片；识别结果可在插件里改为手动搜索选番、在集数网格中选集。
- **记录**：快捷键记下当前播放时间，页面允许时用 canvas 截取当前帧（JPEG）；随后弹出「刚记下」可改时间、写想法。「专注」模式只记录不弹窗。
- **浮窗**：「播放页浮窗」把面板贴在播放器旁，可拖动、收起；播放器容器全屏时跟进全屏层。
- **同步闭环**：最多保留 5 个待同步批次、每批 25 条。点「结束并同步」打开网页，经 `bridge.js` 与页面握手后写入 `POST /api/me/companion`，请求带幂等键，重复提交不会生成重复笔记；保存成功后插件清除该批次。
- **网页 → 插件**：在网页编辑器的「陪看」入口预先选定作品和集数，插件下次记录直接归到这一集。

> [!NOTE]
> 截图只保存在本人私密笔记的附件里，服务端按账号统计附件容量。部分受保护的播放器无法截图，此时仍会保留时间点和文字。

### 📝 手记、评分与 Bangumi 联动

- **单集手记**：同一集可写多条；草稿用 `expectedVersion` 自动保存防覆盖，显式发布生成不可变历史版本；删除进回收站，可恢复。
- **排版与剧透**：GFM Markdown 经 `rehype-sanitize` 过滤，`||文字||` 渲染为点击才显示的剧透遮罩，含剧透的历史版本默认折叠。
- **观感与总评**：给每一话标观感，作品页的**观感曲线**串起全部单集；整部看完打分、写总评。数据页提供观看统计与神回榜。
- **资料来源**：番剧条目、章节、角色、声优和制作人员来自 [Bangumi Archive](https://github.com/bangumi/Archive) 全量导入与 Bangumi API 补全，周期任务按到期时间滚动刷新已入库作品，海报按需拉取并磁盘缓存。

| 方向               | 做法                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| Bangumi → 团子手记 | 在数据页填 Bangumi 用户名或 UID 预览，选择后导入收藏状态、观看进度、评分和短评；绑定 OAuth 后可导入私有收藏 |
| 团子手记 → Bangumi | 绑定后分别开关「已看」「评分」回写；失败进入持久化退避重试并读回核对。总评需在笔记里单独勾选发送            |

### 🔐 多用户与数据安全

- **两种运行模式**：`APP_MODE=local` 为本机单用户（默认）；`APP_MODE=invite` 为部署用的邀请制多账号，个人请求全部按账号作用域读写。
- **账号安全**：密码使用 scrypt（N=2¹⁷），会话与邀请码只存 SHA-256 摘要；生产 Cookie 为 `__Host-` 前缀、`Secure; HttpOnly; SameSite=Lax`，写请求校验精确 `Origin`。
- **管理员**：管理员只能在服务器终端通过 CLI 创建；可签发 / 撤销邀请码、吊销会话、按分区（基本资料、评分、章节、角色、制作人员）刷新单部作品和放送表。
- **备份**：每个账号可下载包含私密正文、草稿和发布历史的 JSON 备份；维护者用 `node:sqlite` 在线备份接口做整库快照，避免直接复制运行中的 WAL 数据库。本机模式还可定时备份到独立磁盘。

<a id="architecture"></a>

## 技术架构

| 层         | 选型                              | 说明                                                                                                  |
| ---------- | --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 前端       | React 19、TypeScript 5.7、Vite 6  | Hash 路由单页应用，Tailwind CSS 3 + Radix UI，`react-markdown` + `remark-gfm` 渲染笔记                |
| 后端       | Node.js 24 LTS（`node:http`）     | 无 Web 框架，路由集中在 [`server/app.mjs`](server/app.mjs)，同源提供 `/api/*`                         |
| 数据库     | SQLite（Node 内置 `node:sqlite`） | 21 个顺序迁移自动执行，WAL 模式，单文件 `data/anime-note.sqlite`                                      |
| 检索       | SQLite FTS5 + 自定义 SQL 函数     | 字符集预筛 + 单标题顺序打分，旧 trigram 索引兜底；`opencc-js` 繁转简                                  |
| 浏览器插件 | Chrome / Edge Manifest V3         | Service Worker + 内容脚本，`chrome.storage` 暂存待同步批次                                            |
| 部署       | Caddy + systemd                   | Caddy 终止 TLS、托管 `dist/` 并反代 `/api/*` 到 `127.0.0.1`；GitHub Actions 产出带 SHA-256 的发布归档 |

```text
.
├── src/                     # 前端 React 应用
│   ├── components/          # 笔记卡片、观感曲线、Bangumi 导入与绑定、首登引导等
│   ├── lib/                 # API 客户端、日历与时区、版本号
│   ├── Catalog.tsx          # 找番：搜索、筛选、排序、分页
│   ├── Detail.tsx           # 作品详情、章节与单集记录入口
│   ├── Recorder.tsx         # 单集手记编辑器
│   └── CompanionGuide.tsx   # 团子陪看教程页
├── server/                  # Node.js API 与维护 CLI
│   ├── migrations/          # 001–021 SQL 迁移
│   ├── catalog.mjs          # 目录查询、筛选与排序
│   ├── catalog-title-search.mjs  # 标题归一、索引键与模糊打分
│   ├── custom_aliases.json  # 人工维护的社区简称
│   ├── personal.mjs         # 笔记、进度、评分、备份
│   ├── companion.mjs        # 陪看批次导入与附件
│   ├── auth.mjs             # 邀请制账号、会话
│   └── *-cli.mjs            # 导入、同步、备份、账号管理命令
├── companion/               # 团子陪看扩展源码（manifest.json、parser、worker、popup）
├── scripts/                 # 开发启动、扩展打包与校验、海报预热
├── public/                  # 静态资源与各版本扩展 ZIP
├── docs/screenshots/        # README 截图
└── .github/workflows/       # 测试、对比度、扩展包校验与构建
```

<a id="getting-started"></a>

## 快速开始

### 环境要求

- **Node.js 24 LTS**（使用内置 `node:sqlite`；Windows 读取系统代理需 24.14+）
- **pnpm 11**（CI 使用 11.29.0）
- 导入完整资料库需要约 432 MiB 下载量和数 GiB 磁盘空间

### 本地开发（本机单用户模式）

```sh
git clone https://github.com/Octeven7/anime-note.git
cd anime-note
pnpm install
cp .env.example .env          # 把 BANGUMI_USER_AGENT 改成自己的 Bangumi 用户名

# 下载 Bangumi 官方归档（校验 SHA-256），再离线导入动画资料
node scripts/download-archive.mjs
pnpm import:archive-full

pnpm dev                      # 前端 http://127.0.0.1:5173，API 127.0.0.1:3001
```

> [!TIP]
> 只想试几部作品时，可跳过全量导入：`node --env-file-if-exists=.env server/import.mjs subject 400602 328609` 按 Bangumi ID 导入指定条目。

常用命令：

| 命令                                      | 作用                                               |
| ----------------------------------------- | -------------------------------------------------- |
| `pnpm test`                               | 前端 Vitest + 后端 `node --test`                   |
| `pnpm build`                              | 类型检查并构建到 `dist/`                           |
| `pnpm verify:db`                          | 对实际数据库做完整性、外键、FTS 关联和样例查询检查 |
| `pnpm check:companion`                    | 校验扩展 ZIP 与 `companion/` 源码逐文件一致        |
| `pnpm backup:personal` / `pnpm backup:db` | 导出个人 JSON / 生成整库在线快照                   |

### 环境变量

| 变量                                                      | 默认                       | 说明                                                                     |
| --------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------ |
| `API_PORT` / `WEB_PORT`                                   | `3001` / `5173`            | 端口冲突时直接报错，不会自动换端口                                       |
| `DATABASE_PATH`                                           | `./data/anime-note.sqlite` | 生产环境放在发布目录之外的持久路径                                       |
| `BANGUMI_USER_AGENT`                                      | —                          | **必填**，形如 `你的用户名/DangoNote`                                    |
| `BANGUMI_TOKEN`                                           | 空                         | 可选，只在服务端使用，不会返回浏览器                                     |
| `BANGUMI_OAUTH_CLIENT_ID` / `_SECRET` / `_ENCRYPTION_KEY` | —                          | 可选，启用账号绑定与回写；加密密钥为 64 位十六进制，与数据库备份分开保管 |
| `APP_MODE`                                                | `local`                    | 部署时设为 `invite`                                                      |
| `NODE_ENV` / `APP_ORIGIN`                                 | —                          | 邀请制部署必须为 `production` 和 HTTPS 正式域名                          |
| `AUTH_ALLOW_INSECURE_LOOPBACK`                            | —                          | 仅本地联调邀请模式时使用，生产禁止开启                                   |
| `PERSONAL_BACKUP_DIR`                                     | —                          | 仅本机模式：自动备份到的绝对路径                                         |
| `APP_COMMUNITY_ENABLED`                                   | `false`                    | 邀请模式下的社区功能开关                                                 |
| `APP_SHARE_CARDS_ENABLED` / `VITE_SHARE_CARDS_ENABLED`    | 生产 `false`               | 分享卡片开关（待开放）                                                   |
| `HTTPS_PROXY` / `NO_PROXY`                                | —                          | 访问 Bangumi 的代理                                                      |
| `POSTER_CONCURRENCY`                                      | `6`                        | 海报下载全局并发，范围 1–16                                              |

### 生产部署（邀请制）

```env
NODE_ENV=production
APP_MODE=invite
APP_ORIGIN=https://notes.example.com
API_PORT=3001
DATABASE_PATH=/var/lib/dangonote/anime-note.sqlite
```

```caddyfile
notes.example.com {
  encode zstd gzip
  handle /api/* {
    reverse_proxy 127.0.0.1:3001
  }
  handle {
    root * /srv/dangonote/dist
    try_files {path} /index.html
    file_server
  }
}
```

```sh
pnpm install --frozen-lockfile && pnpm build
node --env-file-if-exists=.env server/index.mjs          # 由 systemd 等进程管理器托管
pnpm auth:admin --username owner --display-name "维护者"  # 首次部署创建管理员
pnpm auth:invite issue --days 7                           # 签发邀请码，明文只显示一次
```

> [!NOTE]
> API 只监听 `127.0.0.1`，只接受与 `APP_ORIGIN` 一致的 Host。发布归档核验、v21 升级与回滚、整库恢复演练、周期刷新的 systemd 配置见 [server/README.md](server/README.md)，接口说明见 [个人数据 API](server/PERSONAL_API.md) 与 [邀请制登录契约](server/INVITE_AUTH_CONTRACT.md)。

## 路线图

**已完成**

- [x] 本地番剧资料库：Bangumi 官方归档全量导入、API 补全、周期滚动刷新
- [x] 单集手记、发布历史、回收站、剧透遮罩、观感曲线、评分与总评
- [x] 放送表与时区切换、追番书架与下一话
- [x] 邀请制多账号、会话安全、个人 JSON 备份与整库快照
- [x] Bangumi 导入，已看与评分回写（带持久化重试），总评按需发送
- [x] 跳字模糊搜索与相关性排序（数据库 v20）
- [x] 团子陪看 0.3.7：B 站识别、快捷键截图记录、播放页浮窗、待同步管理
- [x] 首登引导与站内陪看教程

**规划中**

- [ ] 分享卡片对外开放（代码已就绪，待移动端验收）
- [ ] 「继续追」入口：聚合最近更新与今日更新
- [ ] 「我的笔记」展示陪看截图，名场面按秒跳转
- [ ] 陪看续作集数匹配（续作按累计集数编号时给出候选）
- [ ] 错拼容错搜索（基于真实错拼样本定阈值）
- [ ] 追番更新提醒与 iCal 订阅、年度回顾、单集讨论页
- [ ] 全局快捷搜索（`/` 或 ⌘K）、移动端 PWA 与离线草稿

## 许可与致谢

代码以 [MIT License](LICENSE) 开源。许可只覆盖本仓库代码，不包括来自 Bangumi 的番剧资料和图片。

番剧资料、章节与放送信息来自 [Bangumi 番组计划](https://bgm.tv/) 的 [API](https://bangumi.github.io/api/) 与 [官方归档](https://github.com/bangumi/Archive)，图片版权归原权利人所有。简繁转换使用 [opencc-js](https://github.com/nk2028/opencc-js)。

项目进度与协作记录见 [项目状态](project-docs/STATUS.md) 与 [Agent 交接](project-docs/handoffs/README.md)。
