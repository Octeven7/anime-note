# 纸间放映

纸间放映是一款个人追番手账。用它查找番剧、管理观看进度、记录单集感想和撰写总评。番剧资料来自 [Bangumi](https://bgm.tv/)，个人记录保存在 SQLite 数据库；默认本机单用户，也支持邀请制多账号部署。

- **找番**支持按番名、别名和标签文字搜索，按年份、季度、类型、评分和标签筛选。
- **作品详情**提供观感曲线、分集记录、评分分布和个人评分历史，可按栏目刷新简介、评分、章节、角色与声优或制作人员。
- **记录抽屉**支持 Markdown、草稿自动保存、剧透遮罩和带时间戳的名场面。在桌面端从侧边打开，在手机端从底部打开。
- **追番与放送表**集中展示番剧书架、观看进度、笔记和总评，支持按星期查看放送并标记已看。
- **数据页**提供观看统计、年度观感、神回榜、个人备份和回收站。本机模式可在网页预检和恢复备份，邀请模式由维护者向指定账号导入。

## 本次更新

- 重做找番、详情、记录抽屉、追番、放送表和数据页，支持桌面端、手机端和深色模式。
- 邀请制站点支持邀请码注册、登录和退出。访客可以浏览公开目录和详情，个人记录和草稿跟随账号。
- 优化默认首页刷新。浏览器可先显示最近五分钟内保存的公开番剧卡片，随后更新目录。海报逐张加载。

## 安装与启动

需要 Node.js 24 LTS、pnpm。使用归档导入时还需要系统的 tar 命令。将 .env.example 复制为 .env，按注释填入自己的 Bangumi 请求标识。令牌可选。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

访问 [本机页面](http://127.0.0.1:5173/)。Windows 用户安装依赖并准备好资料后，可双击 `start.cmd`。服务就绪后，启动器会打开浏览器并退出，服务继续在后台运行。再次双击会打开已有服务。要关闭后台服务，双击 `stop.cmd`。启动错误可查看 `.local/service.log`。默认 API 端口为 3001。

使用 `pnpm dev` 时，服务在前台终端运行，按 Ctrl+C 停止。

首次启动会创建空资料库。已有数据库会在启动时迁移到 v14，升级前可先备份数据库。

## 可选下载 · 批量导入番剧资料

想开箱浏览番剧，建议先从 [Bangumi 官方 GitHub Releases](https://github.com/bangumi/Archive/releases/latest) 下载一份完整 Wiki 归档。导入后可以在本地搜索和查看作品、章节、角色、声优及制作资料。已有归档文件时，整个导入过程可离线完成，省去逐部访问 Bangumi API。

1. 在官方发布页下载归档 ZIP。最新文件名和下载地址可在 [最新快照清单](https://raw.githubusercontent.com/bangumi/Archive/master/aux/latest.json) 的 `browser_download_url` 找到。
2. 保留 ZIP 原样，将它放到 `data/archive/bangumi.zip`，然后在项目根目录运行 `pnpm import:archive-full`。也可将本机 ZIP 的完整路径作为参数传入。
3. 导入完成后启动网站。单部作品后续可在详情页按栏目刷新。

也可运行 `node scripts/download-archive.mjs`，由脚本从 GitHub 下载、校验并导入。网站已运行且有个人记录时，导入会补齐或更新作品资料，保留原有作品与个人记录的关联。

官方归档提供文本和关联资料。海报网址仍取决于本地已导入的字段或后续地址补齐，图片文件由网站浏览时缓存。已有自己下载的海报缓存时，可以把 `posters/` 复制到新环境数据库旁复用。若所在网络无法访问 Bangumi，仍可通过 GitHub 下载归档并使用本地资料。刷新资料、实时放送和未缓存海报需要各自的上游服务可用。

Windows 用户可以通过系统代理访问 Bangumi，也可以在 `.env` 中设置 `HTTPS_PROXY`。

本项目提供官方下载入口。本机抓取的完整数据库和海报缓存涉及再分发，相关使用范围见 [Bangumi 版权声明与开发者平台协议](https://bgm.tv/about/copyright)。

## 本机数据

Windows 用户可按需补齐海报网址，或把评分人数达到 1,000 的公开动画海报下载到本地缓存。[海报维护说明](POSTER-ADDRESSES.md)

默认数据库位于 `data/anime-note.sqlite`，海报缓存位于数据库旁的 `posters/`。两者会随使用和导入生成。仓库提供源码、迁移、测试和配置模板。本机数据库、个人备份、Bangumi 归档、海报缓存和 .env 由各安装环境独立维护。

## 邀请制部署

生产部署需要一台运行 Node.js 的服务器、一个域名和 HTTPS。安装依赖后运行 `pnpm build`，在 `.env` 中设置 `NODE_ENV=production`、`APP_MODE=invite` 和正式站点的 `APP_ORIGIN`。由进程管理器运行 `node --env-file-if-exists=.env server/index.mjs`，由 Caddy 提供 `dist/` 中的前端文件，并把同域的 `/api/*` 转发到只监听回环地址的 API。把数据库和海报缓存放在独立于发布目录的持久路径。完整配置见 [后端部署示例](server/README.md#启动与验证)。

管理员和邀请码由维护者在服务器终端创建。用户可点击页面右上角的「登录」，使用已有账号登录或用邀请码注册。旧的本机记录可通过备份和维护 CLI 导入指定账号。[账号与维护 CLI](server/README.md#邀请制账号与维护-cli) · [登录与会话契约](server/INVITE_AUTH_CONTRACT.md)

社区能力由 `APP_COMMUNITY_ENABLED` 控制。本版页面已接入部分公开互动。回复串、通知、公开主页、社区设置和账号删除的完整页面交互仍在后续范围。

## 自动备份个人记录（本机模式）

在另一块硬盘、外接盘或 NAS 上创建目录，把绝对路径填入 `.env` 的 `PERSONAL_BACKUP_DIR`，然后重启服务。服务启动时检查备份，运行期间每 15 分钟检查一次。距上次成功备份满 24 小时才更新，同一目录只保留一份 `paper-screen-personal.json`。新文件通过恢复预检后才替换旧文件。可在数据管理页查看位置、上次成功时间和错误，也可以手动导出。邀请模式会停用该自动备份任务和网页恢复，只保留当前账号的导出。

## 开发

前端使用 React、TypeScript、Vite 与 Tailwind CSS，后端使用 Node.js 和内置 SQLite。

```sh
pnpm test
pnpm build
```

详见 [后端说明](server/README.md) 和 [个人记录 API](server/PERSONAL_API.md)。
