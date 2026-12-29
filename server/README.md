# 后端：资料库、邀请制账号与个人记录

## Windows 本地多人测试

双击根目录的 `start-multi.cmd`，打开 http://127.0.0.1:5183/ 。终端显示当次随机测试密码。普通窗口登录 `demo_admin`，隐私窗口登录 `demo1`。其余账号为 `demo2` 到 `demo5`。同时登录更多账号时使用不同浏览器配置文件，同一浏览器的多个隐私窗口通常共用登录状态。

在「数据 → 管理后台」查看账号活动和公开内容。站内评分需要五位普通用户对同一部作品评分并各自开启评分分享。运行 `start-multi.cmd --check` 可自动验证六个会话，完成后退出。

仅监听回环地址。测试库仅在内存中存在，从默认个人库只读选取最多 40 部作品和部分章节。关闭窗口或按 Ctrl+C 清空测试记录。测试模式禁用真实邮件和 Bangumi 授权。原 `start.cmd` 仍按本地配置启动。

个人笔记、发布、评分、观看进度及备份恢复接口见 [个人数据 API](PERSONAL_API.md)。邀请登录、Cookie、错误码和前端状态契约见 [邀请制登录契约](INVITE_AUTH_CONTRACT.md)。

数据库结构 v21 新增 Bangumi 已看和评分重试记录。v14 增加社区数据和账号隐私设置。v13 的邀请账号、凭据、会话和本机档案可原地升级。`GET /api/health` 可查询条目数。

Node.js 24 LTS + 内置 SQLite，使用 Markdown 解析库转换 Bangumi 短评。数据库：`data/anime-note.sqlite`，由迁移自动建立；资料搜索使用本地 FTS5 trigram，1–2 字中文词回退转义后的 LIKE。默认 `APP_MODE=local`，保留原有本机单用户行为；部署时必须显式进入 `invite` 模式。

## 启动与验证

```sh
# 本机模式：同时启动前端 5173 / API 3001
node scripts/dev.mjs
# 本机模式：独立运行 API
node --env-file-if-exists=.env server/index.mjs
# 后端测试
node --test server/*.test.mjs
# 对实际数据库执行完整性、外键、FTS关联与样例查询检查
node --env-file-if-exists=.env server/verify.mjs
```

邀请制部署示例（API 仍只监听 `127.0.0.1`，由 Caddy 终止 TLS 并保留原始 Host）：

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

Caddy 默认保留正式域名 Host；服务端只接受与 `APP_ORIGIN` 的 host 一致的 Host。邀请模式下所有 POST/PUT/PATCH/DELETE 必须带精确的 `Origin: <APP_ORIGIN>`，缺失、`null` 或不匹配都返回 403。仅在显式设置 `AUTH_ALLOW_INSECURE_LOOPBACK=true` 的本地开发/测试中，才接受 HTTP 回环 Origin 和 Vite 代理改写的回环 Host；生产配置禁止此开关。

在用户本机终端运行；网络隔离沙箱的监听端口可能无法被本机浏览器访问。端口冲突直接报错，均仅监听 127.0.0.1。前端开发服务将 `/api` 转发到后端。

生产机先安装锁定的依赖并运行 `pnpm build`，再由进程管理器运行 `node --env-file-if-exists=.env server/index.mjs`。域名解析到服务器公网 IP，Caddy 提供 HTTPS、静态页面和同域 API。数据库文件及海报缓存放在独立于发布目录的持久路径。先用测试数据核对 HTTPS、登录、退出和数据恢复，再迁入实际记录。登录与社区交互的前端控件按前端契约对接。

### 团子陪看安装包发布检查

1. 更新 `companion/manifest.json` 版本后，在工作区运行 `powershell -File scripts/package-companion.ps1`。以 `companion/` 为源生成站内版本 ZIP，并逐文件校验 ZIP 内路径和 SHA-256。复查已有包时加 `-Check`。
2. 构建网页，确认顶栏下载的是该版本，`dist/` 中的 ZIP 和已校验的 `public/` ZIP 一致。
3. 从该 ZIP 解压后在独立浏览器配置中加载。在合成 B 站播放页使用标题 `【官方预告】TV动画《冰之城墙》第8话「转回」WEB预告`，确认实际加载的解析器返回 `kind: trailer`。再走一遍截图、选集与待同步卡片，确认安装包内的脚本可以配合运行。

`.env` 已被 Git 忽略。用 `.env.example` 初始化其他环境；Bangumi 请求标识设置为实际开发者 ID，令牌可选且仅留在服务端，不返回浏览器。当前公开条目实测无需 token。

### 开发端口与旧版扩展

本机更换 `WEB_PORT` 后，运行 `node scripts/companion-packages.mjs --dev-port 5273`（换成实际端口），解压并加载生成的开发 ZIP。正式包固定使用 dangonote.com。开发包固定使用所指定的 127.0.0.1 端口。历史解压目录从仓库中的版本 ZIP 生成，开发服务和生产构建自动补齐；单独使用历史目录前可运行 `pnpm companion:restore-legacy`。

### v21 发布与恢复

CI 对同一提交运行测试、对比度与安装包校验，再将网页和 API 打成同一个归档。部署机核验 `sha256sum -c release.sha256`，将归档解到新的发布目录，用锁文件安装生产依赖并保留原环境设置。切换前暂停目录任务与 API，使用旧版本备份 CLI 留存最终快照，并记录旧网页、API、目录任务的发布路径。用新版本在隔离恢复副本上执行 `verify:db`（这会运行迁移）。新 API 的健康接口应返回 v21，验证目录搜索、0.3.7 下载和测试账号读写后再开放流量、恢复目录任务。验证期间保持业务停写。回滚时停新服务，在独立路径恢复最终快照，恢复旧 API、网页和目录任务的路径后再启动；重新开放写入后的回退需另行保全新增数据。

已看回写先保存本地进度，成功后分页读回 Bangumi 的章节状态。网络错误、限流及上游服务错误进入持久化退避，服务每 30 秒检查到期任务，遵守更长的 Retry-After。章节页支持手工补同步，授权及收藏问题需处理后重试。取消本集已看会移除对应待回写记录。评分自动重试前核对当前评分版本，关闭同步或解除绑定会清理待办。短评写回后重新读取并确认正文。

周期任务的 `freshHour` 统计近一小时至少成功一次的作品数，可与 `total / 24` 比较。记录滚动 24 小时的 `fresh24h / total` 和退避条目；实际生产覆盖需持续采样。发布回滚及离线恢复步骤见本页整库备份章节。

## 邀请制账号与维护 CLI

### v22 账号邮箱与公开注册

用 [Resend 域名验证](https://resend.com/docs/dashboard/domains/introduction) 配置发送子域，例如 `mail.dangonote.com`。按后台提供的记录配置 SPF 和 DKIM。关闭此发送域的点击跟踪，让验证链接直接打开站内页面。创建仅用于发信的 API 密钥，并在服务端受保护的环境文件设置 `AUTH_EMAIL_RESEND_API_KEY` 和 `AUTH_EMAIL_FROM`。发送验证邮件可使用自定义发件地址，无需购买收件邮箱。

网站确认路由上线并完成真实投递验收后，设置 `APP_PUBLIC_SIGNUP_ENABLED=true` 开放自助注册。关闭此开关可暂停注册，绑定和找回继续可用。库中只保存令牌摘要。每地址每小时最多尝试投递三封，间隔至少一分钟。全站每滚动 24 小时至多尝试投递 90 封，其中注册至多 50 封。发布前留存 v21 整库快照。v22 的邮箱和短期令牌账本随整库快照保留，按敏感数据保护。网页接入见 [账号接口契约](INVITE_AUTH_CONTRACT.md#公开注册与账号邮箱)。

邀请码只能创建 `member`；管理员不使用网页注册，由维护者在服务器终端显式创建。密码输入在终端不回显；自动化环境可用 `--password-stdin` 从标准输入第一行读取，不要把密码放进命令行参数或提交到仓库。

```sh
# 创建管理员（首次部署时执行）
node --env-file-if-exists=.env server/auth-cli.mjs create-admin \
  --username owner --display-name "维护者"

# 签发邀请码：明文只在这一次输出中显示，数据库只保存 SHA-256 摘要
node --env-file-if-exists=.env server/auth-cli.mjs invite issue --days 7

# 按邀请码（或 --id <inviteId>）撤销未使用的邀请码
node --env-file-if-exists=.env server/auth-cli.mjs invite revoke <inviteCode>

# 吊销某个账号的全部服务端会话
node --env-file-if-exists=.env server/auth-cli.mjs sessions revoke <username|userId>
```

登录密码使用异步 scrypt：`N=2^17, r=8, p=1`、每个账号独立随机盐、256 MiB `maxmem`，摘要用恒时比较。会话与邀请码都只保存 32 字节随机令牌的摘要；会话绝对有效期七天，Cookie 在生产为 `__Host-paper-screen-session`（`Secure; HttpOnly; SameSite=Lax; Path=/`，无 `Domain`）。登录和兑换都会吊销请求携带的旧会话；退出会吊销当前服务端会话并清 Cookie。过期会话、邀请码在启动和每小时清理。

服务应用层限流每分钟按来源（30 次）、来源加用户名（5 次）和用户名合计（60 次）计数，没有全站上限。来源只用于限流，不当作身份：请求来自回环代理时取 `X-Forwarded-For` 的最后一项，即 Caddy 写入的客户端地址，IPv6 按 /64 计。Caddy 前若再加 CDN，需先调整来源取法，否则所有人会算成同一来源。单次登录/兑换正文最多 16 KiB，同时最多两个 KDF，排队有界。登录失败（含未知用户名）统一返回 `401 INVALID_CREDENTIALS`；超限返回 `429 RATE_LIMITED` 和 `Retry-After`。

### 旧记录迁移

本阶段不在网页上恢复服务器备份。迁移顺序是：先把资料库导入新服务器，再使用维护者 CLI 将旧的个人备份导入**显式指定**的站内账号；`--dry-run` 只校验，不写任何记录：

```sh
node --env-file-if-exists=.env server/personal-cli.mjs export --user <username|userId> data/backups/old.json
node --env-file-if-exists=.env server/personal-cli.mjs restore data/backups/old.json --dry-run --user <username|userId>
node --env-file-if-exists=.env server/personal-cli.mjs restore data/backups/old.json --user <username|userId>
```

备份中的 `owner` 只用于检查文件内部一致性，不决定写入哪个账号；目标账号由 CLI 的 `--user` 指定。已有主键或关联与其他账号冲突时整笔回滚并返回冲突，不会覆盖、接管或关联其他账号的数据。`local-user` 在邀请制中不能登录，也不能被邀请码自动认领。

## 整库备份与离线恢复演练

面向服务器维护者的全库备份，覆盖账号凭据摘要、会话、邀请码、个人记录、社区数据和番剧资料。它和[个人 JSON 备份](PERSONAL_API.md#备份恢复)不同：个人备份只面向单个账号，整库快照必须由维护者在服务器终端执行。快照通过 Node 24 内置 `node:sqlite` 的在线备份接口生成；不要用 `cp`、复制粘贴或网盘同步来备份正在运行的 SQLite 文件，WAL 中的已提交数据可能因此丢失。

### 生成备份

```sh
# 源默认取 DATABASE_PATH；未配置时使用 data/anime-note.sqlite
node --env-file-if-exists=.env server/db-backup-cli.mjs backup \
  --out /var/lib/dangonote/backups/anime-note-2026-11-29.sqlite

# 显式指定其他源库（只读打开，不会执行迁移）
node --env-file-if-exists=.env server/db-backup-cli.mjs backup \
  --source /srv/dangonote/data/anime-note.sqlite \
  --out /var/lib/dangonote/backups/anime-note-2026-11-29.sqlite
```

也可以用 `pnpm backup:db -- --out <文件>`。命令行为：

- 输出文件必须尚不存在；与源库、源的 `-wal`/`-shm`/`-journal` 相同的路径会被拒绝。
- 在输出目录内先建临时文件，用 SQLite 在线备份接口写完整快照；源库有活跃 WAL 写入时也可执行。
- 快照切换为自包含日志模式后，执行 `PRAGMA integrity_check`、`PRAGMA foreign_key_check`，并检查应用表及 schema 版本。通过后才用同文件系统硬链接原子发布。目标目录须支持硬链接。
- 快照权限收紧为 0600。日志只输出源/输出路径、schema 版本、页数、大小和校验结果，不打印令牌、邀请码、凭据或笔记正文。
- 备份期间如果写入非常密集，SQLite 可能自动重试；建议在低峰执行，并用文件大小和退出码确认结果。

### 离线恢复演练

恢复命令只写入显式指定的、尚不存在的演练路径，绝不覆盖当前运行库：

```sh
node --env-file-if-exists=.env server/db-backup-cli.mjs restore \
  --snapshot /var/lib/dangonote/backups/anime-note-2026-11-29.sqlite \
  --target /var/lib/dangonote/drills/anime-note-drill-2026-11-29.sqlite
```

- `--target` 必须不存在，也不能等于 `DATABASE_PATH`；目标目录必须已存在且可写。
- 如果快照旁有非空的 `-wal` 或 `-journal`，工具会拒绝恢复，避免把仍在写的活动库当成离线快照。
- 快照先复制到目标目录内的临时文件，再校验完整性、外键和 schema；失败时退出，目标文件不会出现。
- 校验通过后用同样的无覆盖发布方式落到目标。目标库权限为 0600。
- 演练库必须隔离：使用独立文件名、独立端口和独立实例，只监听回环地址，不接入 Caddy、正式域名或公网。演练实例可以修改这份副本，但不要让它指向正式库。
- 演练至少核对：`GET /api/health`、两个测试账号的登录/退出、各自笔记与收藏/进度/评分、社区关注和通知、邀请码状态。跨账号 HTTP 验收由后端/部署负责人执行。

### 切换正式路径（停服、保留旧库）

CLI 刻意不把恢复目标设为正式库，切换是人工、可回滚的步骤：

1. 停止 API 进程并等待完全退出，确认没有其他进程连接数据库。
2. 把旧主库连同可能存在的 `-wal`、`-shm` 移到独立备份路径保留，不要删除，也不要覆盖旧库。
3. 把已验证的演练库复制到新的正式路径，确认属主和 0600 权限；恢复出的快照是自包含的，不需要一并复制 `-wal`/`-shm`。
4. 启动服务，先看启动日志和 `GET /api/health`，再用测试账号验证登录和数据；应用启动时会把库切回 WAL。
5. 如需回滚：再次停服，把保留的旧库（连同其附属文件）移回正式路径后启动。

正式恢复的默认策略是在恢复库重新开放前吊销全部会话，并撤销快照里仍有效且未使用的邀请码，按需重签。若事故涉及凭据泄露，或旧快照可能恢复已更换的管理员密码，先轮换受影响的密码再开放服务。维护者在隔离环境执行并核对结果，本工具保留快照中的原始状态。

### 退出码与验证

| 退出码 | 含义 |
| ------ | ---- |
| 0 | 成功 |
| 2 | 参数错误 |
| 3 | 源数据库或快照不存在 |
| 4 | 源数据库无效、损坏或版本不支持 |
| 5 | 输出文件已存在或路径冲突 |
| 6 | 权限不足 |
| 7 | 快照校验失败（完整性、外键、schema） |
| 8 | 写入或发布失败（含数据库占用、磁盘不足） |
| 9 | 恢复目标无效、已存在或指向运行库 |

```sh
node --test server/db-backup.test.mjs
```

测试使用临时目录和两套测试账号，覆盖活跃 WAL、双账号恢复及关联、损坏快照、同路径、已存在目标、热 WAL 和失败后重试。

### 敏感数据与限制

快照同时包含 scrypt 密码摘要、会话令牌摘要、邀请码摘要、私密笔记和社区数据。它是敏感文件：限制为 0600、加密存放、控制留存和异地副本，不要放进公开仓库或工单附件。

邀请制内测的部署基线是独立备份挂载点下的 `/var/backups/paper-screen`，目录权限 `0700`，属主使用实际运行备份且能读取数据库的服务账号。每日备份，保留最近 14 天，发布或迁移前额外保留一份。容量至少按保留份数乘以实测快照大小，再预留临时快照、恢复演练和增长空间。按约 1.22 GB 的现有数据库，内测备份卷先预留至少 30 GiB，导入完成后复测。快照放在加密卷，另外保留一份异地加密副本，密钥单独保管。灰度开放前，以非 root 的维护账号验证 `0600`、目录属主和权限，并对不可写演练目录确认 CLI 返回退出码 `6`。

当前工具支持 schema v14 到 v22 的整库备份及离线恢复演练。离线恢复工具保留快照原 schema，由新版服务首次启动时迁移。发布前保留可由旧服务打开的快照。`node:sqlite` 的备份接口要求 Node 24 LTS 或更新版本。

## Bangumi OAuth

在 [Bangumi 开发者平台](https://bgm.tv/dev/app) 注册应用，将回调设为正式站点下的 `/api/integrations/bangumi/oauth/callback`。邀请制部署通过服务端环境变量设置 `BANGUMI_OAUTH_CLIENT_ID`、`BANGUMI_OAUTH_CLIENT_SECRET` 和 `BANGUMI_OAUTH_ENCRYPTION_KEY`。加密密钥使用 32 字节随机值的十六进制编码，独立于数据库快照保管。

配置完成后，用户可在数据页绑定 Bangumi 账号，预览并导入本人私有收藏和精确逐集进度。用户可分别开启已看和评分回写。手动标记已看或首次保存单集观感会同步截至该集的站内已看进度，快捷记录只同步本次记录的一集。作品章节页可以补同步在团子手记记录的正篇进度。在整体感想编辑页勾选同步后，保存会以纯文本覆盖该用户的 Bangumi 收藏短评，展示范围由 Bangumi 收藏决定。笔记卡片也支持单独预览和同步。作品须已加入 Bangumi 收藏。公开收藏导入继续独立使用。更换加密密钥后，已有绑定需要重新授权。

从 Bangumi 私有收藏导入的书架状态和评分会排除在社区公开书架及聚合评分之外。该标记随新版个人备份保留。

## 数据导入

支持全局代理配置的 Node 版本（Windows 上使用 Node 24.14 或更新版本）可读取 `HTTP_PROXY`、`HTTPS_PROXY` 和 `NO_PROXY`。Windows 在没有显式代理时尝试读取系统对 Bangumi API 和图片域名的代理设置，本机回环地址始终直连。

```sh
# 指定真实条目，分页导入全部章节类型及角色/声优/制作人员关系
node --env-file-if-exists=.env server/import.mjs subject 400602 328609
# 下载官方归档，验证 SHA-256，导入动画及关联资料
node scripts/download-archive.mjs
# 从已下载的 ZIP 离线导入
pnpm import:archive-full
# 只导入已解压的作品目录（支持 gzip）
node --env-file-if-exists=.env server/import.mjs archive path/to/subject.jsonlines
```

官方归档下载器需要系统 `tar`（Windows 自带）；不会将书籍/音乐/游戏等作品导入动画库。下载内容与数据库均写入被忽略的 `data/` 目录。下载归档约 432 MiB，需为解压文件、索引和数据库预留数 GiB 磁盘空间。

两种导入均逐行读取。仅导入作品目录时每批 500 条，完整 ZIP 导入时按数据集每批 1,000 条。失败时保留已提交批次并记录错误。重跑会重新扫描快照，并按 Bangumi ID 更新或补齐资料。新快照中消失的条目会保留，以保护已有用户记录的关联。

完整导入保留动画及其关联的归档记录，并将章节、角色、声优、主要制作人员和可解析的 Wiki 字段写入详情使用的表。已有的 API 详情、章节 ID 和个人记录会保留。归档的标签和图片覆盖有限，可以手动更新作品或指定标签。

## API

### 海报加载与缓存

- 浏览时按需读取和填充磁盘缓存。另可手动运行[热门海报下载工具](../POSTER-ADDRESSES.md#下载热门海报)，它使用同一份磁盘缓存。前5张立即加载，其他由IntersectionObserver在视口附近300px触发。图片通过可取消fetch读取，先decode再展示，卸载取消请求与重试。
- 默认全局并发6（环境变量 `POSTER_CONCURRENCY`，范围1—16），后台最多2；前台可用满总并发，同级FIFO，后台等待上限8。保守地不允许后台借满全部位置，避免无法抢占的已启动后台任务堵住前台。保留兼容预取接口，但每次只接收最多4个实际任务，界面不再自动调用。
- 请求合并带需求方计数，最后一个需求方取消时移除等待任务或中止下载；不取消仍被其他请求使用的共享任务。排队预算15秒，排队及运行总预算25秒，单网络阶段10秒。旧缓存7天后可先返回并低优先级更新。缓存JSON格式不变，改用临时文件+rename原子替换。
- `poster_sources` 记录地址解析状态/时间及负缓存期限，解析出的URL写回subjects.image_url。旧地址403/404/410或类型不符只重新解析一次；no_icon_subject默认图识别为无图、404负缓存24小时。前台临时失败冷却5秒，后台失败冷却至少30秒，但前台可重试后台失败一次；上游429/503依Retry-After全局暂停新下载。
- 所有错误继续使用原本已有的no-store。临时错误返回502/503与Retry-After及X-Poster-Status，确认无图404；前端最多自动重试2次，尊重冷却、增加抖动，重试并发最多2。手动重试不再增加retry查询串。原地址403重解析后仍失败时不贸然判断永久无图。
- `Server-Timing` 提供poster_queue/resolve/ttfb/body/disk/cache（实际经过的阶段）；`GET /api/posters/diagnostics` 提供最近1000个任务的有界进程内诊断，不保存上游URL或个人笔记。前端记录totalMs/decodeMs/nextHopProtocol，成功图片容器data-poster-*可检查。decode完成不是精确屏幕绘制时间，缓存响应中的计时头可能是历史值。

| 方法与路径                                                   | 含义                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------ |
| `GET /api/health`                                            | 数据库版本、总条目数、可检索数、完整详情数、最近归档导入状态 |
| `GET /api/catalog`                                           | 搜索本地资料及已保存的标签索引                               |
| `GET /api/catalog/:internalId`                               | 读取本地作品、章节、人物关系及数据来源                       |
| `POST /api/integrations/bangumi/subjects/:bangumiId`         | 显式获取作品及关联资料，返回本地内部 ID 和详情               |
| `POST /api/integrations/bangumi/subjects/:bangumiId/refresh` | 按范围刷新本地已有的公开动画，逐项返回结果                   |

搜索参数：`q`、`year`、`quarter=1..4`、`minScore=0..10`、`maxScore=0..10`（闭区间，最多一位小数）、`minVotes`（浏览和关键词搜索默认 100，显式 0 不限人数，仅按声优搜索及陪看候选默认不限人数）、重复 `tag`（AND）、`category`（TV/OVA/剧场版/WEB等名称、代码或数字ID）、`sort=score/date/votes/name`、`page`、`limit=1..100`。季度按首播日期划分，不代表跨季在播集合。关键词搜索默认按相关性，同档按评分人数排序，最后按稳定的 ID 排序。未评分数值可为 null。默认排除 R18。

SQLite v20 为原名、译名和别名建立独立标题键。查询和标题使用相同的繁简、全半角、标点与续作数字归一。FTS5 先找出含全部查询字符的单条标题，随后按完整名、前缀、连续子串及有序跳字计分。同一作品取最佳标题；跳字时优先紧凑、靠前的匹配，对更长的标题扣分。相关性分数相同才比较评分人数。管理员在 `#/admin/search-terms` 维护关联搜索词，存于 `search_terms` 和 `search_term_works`（v35，原 `custom_aliases.json` 的两条已迁入），保存后立即同步到标题键。完整输入该词且未另选排序时，设了名次的作品固定在该位，超出总数则排最后；关联作品不受默认 100 人门槛限制，显式传入 `minVotes` 时仍受限。团子陪看能用这些词查找，但不使用手动名次。导入和改名时索引随资料一起更新。

详情和放送表的 `totalEpisodes` 取自资料中明确填写的总话数。详情页的已收录话数来自本地正篇章节条数。放送表从具有有效日期、且日期不晚于日本当地今天的已收录正篇章节中选择最近一话。

放送表的 `otherReleases` 按所选季度内的放送日期列出剧场版、集中上线、分批上线和分段复播。剧场版按条目首映日归类，集中上线和分批上线按正篇章节日期归类。电视动画在两段有周播日期记录的章节之间间隔至少四周时，会补充一条复播记录。分批上线可跨季度显示。

## 细分类与标签补全

### 社区评分缓存

`subject_ratings` 保存1至10分人数、人数总和、评分总和、来源、同步时间与错误状态；升级从现有归档/详情缓存回填。API分布必须完整、非负整数且与总人数一致，否则保留旧数据。归档重导入不会降级覆盖已有API评分分布。

`sort=score` 现按未四舍五入均分降序，再按人数和ID稳定排序；缺少分布的旧条目暂回退显示分数。显示与分数区间筛选仍使用一位小数社区分数，默认人数100。响应增加 `score_exact`、`rating_distribution`、`rating_updated_at`；该排序不声称复刻官方rank。

目录和详情使用已保存的评分。详情刷新接口接受 `{"section":"all"}`，也可选择 `metadata`、`ratings`、`episodes`、`characters` 或 `staff`。返回 `results`，每项含 `section`、`ok`，成功项另含 `source`。全量刷新允许部分成功，失败项保留已有资料。同作品同范围的并发请求合并。批量更新可使用 `pnpm sync:metadata`。

数据库版本7保留归档、详情API、标签查询各自的标签快照；归档更新不再清掉更丰富的API标签。数字分类按官方定义转换为规范名称，响应的 `category` 另含数字ID与稳定代码，前端暂不添加分类筛选控件。

```sh
# 从现有原始缓存修复细分类及可恢复的标签
pnpm catalog:repair
# 分页补全指定标签对应的全部公开非R18动画，原子替换该标签查询索引
pnpm sync:tags 党争
# 热门优先，逐条持久化检查点；重复运行跳过7天内成功的条目
pnpm sync:metadata --limit=50
# 逐条读取全库非R18作品的详情元数据（耗时长，不会自动执行）
pnpm sync:metadata --all
```

详情接口、精确标签筛选和标签建议使用同一份本地标签索引。索引合并官方归档、单部 API 返回的用户标签和公共标签，以及 `pnpm sync:tags <标签>` 从官方搜索补充的标签关联。所有取得的标签都可入库，详情页的展示上限不影响索引。重新同步一个标签时，只替换这次搜索来源的旧关联，作品仍可通过其他来源保有该标签。分页失败时保留旧索引，搜索摘要不会覆盖作品详情。多个所选标签取交集，并应用评分等其他筛选条件。

官方归档导出代码最多保留每部作品11个普通用户标签，公共标签另行保存；详情API可返回更多，但不等于所有用户打过的全部标签关系。当前机制补全的是API实际返回的数据与特定标签搜索的完整分页结果，不能据此承诺全站原始标签关系已全部导入。详情批量同步只读取作品元数据，不重复读取全部章节与人物关系。401/403/429时停止批次，其余失败记录后继续，可重跑。

例：

```text
/api/catalog?q=芙莉莲
/api/catalog?year=2023&quarter=4&minScore=8&minVotes=100&tag=奇幻&sort=score
/api/catalog?year=2024&quarter=1&quarter=3
/api/catalog?voice=种崎
/api/catalog/tags?q=奇幻&limit=10
```

多个 `quarter` 在同一个年份内取并集，共用排序与分页。`voice` 在已收录的声优关联中搜索，可与原有筛选叠加。标签接口返回 `{ items: [{ tag, count }] }`，汇总本地公开目录。省略 `q` 时返回热门标签。

导入 POST 使用 `Content-Type: application/json`，正文 `{}` 或 `{"refresh":true}`。24 小时内完整详情默认读缓存；强制刷新失败时返回已有完整缓存及 `stale:true`，没有缓存返回 502。所有上游请求串行限速、15 秒超时；这里 1.1 秒间隔是本项目的保守策略，不是声称官方固定配额。暂不自动重试 429，以免扩大流量；后续可依据 Retry-After 增加任务级退避。

### 服务器分批补齐完整详情

先导入 Bangumi 动画归档，再由运行数据库的服务账号执行下列命令。脚本只补公开目录中尚未成功导入完整 API 详情的作品，优先处理评分人数较多的作品。每部成功后立即保存，已完成的作品在下一批会自动跳过。

```sh
# 生产环境先设置 DATABASE_PATH 和合规的 BANGUMI_USER_AGENT
node server/catalog-detail-sync-cli.mjs --limit=60 --workers=4 --interval-ms=160
node server/catalog-detail-sync-cli.mjs --status
```

`--workers` 控制同时处理的作品数量，`--interval-ms` 控制所有作品共用的请求发出间隔。默认仍为单作品、间隔 2500 毫秒。收到限流、上游暂不可用或连续失败时，停止发出新请求。冷却从 1 分钟开始，持续失败时依次增至 2、4、8、15 分钟。上游给出的 `Retry-After` 更长时按上游时间等待，鉴权错误至少暂停 24 小时。重试时降低请求速度，每连续成功导入 20 部恢复一档，直至回到配置速率。数据库同目录的 `catalog-detail-sync.sqlite` 保存重试时间、冷却状态和当前恢复档位。

线上使用 `dangonote-catalog-sync.timer` 触发 `dangonote-catalog-sync.service`，同一时间运行一批，两批间隔 30 秒。线上已切换到下方的周期刷新模式。用 `sudo journalctl -u dangonote-catalog-sync.service -n 30 --no-pager` 查看进度，批次结束时会输出 `elapsedMs` 和剩余作品数。用 `sudo systemctl stop dangonote-catalog-sync.timer` 暂停后续批次。

### 周期刷新已入库番剧

生产配置为每 20 小时重新到期，每批最多 100 部，4 部并发，全局基础请求间隔 600 毫秒。上游失败时由任务自动退避降速。24 小时覆盖以生产库完整成功记录为准。

周期入口需要 SQLite v19 或更新版本。API、备份工具和目录写入任务部署同一版本后再启用。保留升级前的在线备份。沿用现有 systemd 的服务账号、工作目录和环境文件，先停旧定时器并等正在执行的批次结束，再把服务的 `ExecStart` 切换到带 `--refresh-hours` 的命令。该服务同一时间运行一批。人工试跑时也通过该服务启动，避免两批并发。

```sh
# 首批试跑的 ExecStart 参数。部署时使用机器上现有的 Node 路径。
node server/catalog-detail-sync-cli.mjs --refresh-hours=20 --limit=20 --workers=2 --interval-ms=1100
# 部署后的只读状态查询。使用与服务相同的 DATABASE_PATH 和刷新周期。
node server/catalog-detail-sync-cli.mjs --refresh-hours=20 --status
```

核对首次小批次的成功数、耗时、资料写入和前台延迟后，再调节批量、并发及间隔并开启定时器。间隔是发出任意两个后台请求的最短时间，章节分页也计入。建议按上游与前台的稳定吞吐分步调速。日常按服务日志观察 `fresh24h / total`、`neverRefreshed`、`oldestSuccessAt`、`waiting`、`unavailable`、`cooldown` 及批次成功数。时间戳为 Unix 毫秒。停止 timer 后让在途批次结束即可暂停，成功时间和退避状态都保存在主数据库。

## 模型与权限边界

### API 缓存与完整归档

v9 的 API 缓存和展示用资料采用精简结构：角色只保存图片地址，姓名/ID独立存储，CV通过关联表保留；人物只保存ID和姓名。制作岗位仅保留动画制作、制作、原作、导演、总导演、系列构成、脚本、人物设定、角色设计、音乐。章节保留结构化ID/集号/类型/标题/日期，payload不再重复保存正文。作品缓存保留展示与修复必需字段、结构化infobox；原始归档wiki字符串不再保留，别名与标签以现有索引保留。metadata同步表只记录同步状态，不再复制作品payload。评分分布独立保留。

v11 的完整归档导入另用 `archive_records` 保存相关原始归档行，用 `archive_infoboxes` 保存解析后的字段，并将章节、人物关系和别名写入对应业务表。展示字段的精简与原始归档行的保存分别管理。

- `subjects.id` 是内部 ID，`bangumi_id` 是唯一外部映射；上游刷新不会更改内部 ID。
- 资料、章节、标签、角色/人物与声优关系单独存储；原始详情和获取时间另外缓存。
- 用户表、收藏、观看事件、笔记、版本、评分历史已建表，并已接入前端。旧版 localStorage 通过数据页显式预检迁移；不会把演示ID直接当作真实作品/章节ID。
- 同一集允许多条笔记；章节与作品采用复合外键，禁止跨作品错误关联。
- 自动保存更新独立草稿；发布生成不可变版本，公开区只读取明确发布的当前版本。修改草稿不会更新公开正文；每次公开发布必须重新提交剧透声明。
- 整体评分单独追加保存、1–10 整数；API 取最新评分，单集观感不能自动生成整体评分。连续评分采用递增的服务端时间，避免同毫秒写入及备份恢复后次序颠倒。
- 本机模式保留 `local-user` 档案并继续检查回环 Host/Origin；它没有账号凭据，不能登录，邀请码也不会认领其数据。邀请模式从服务端会话得到可信 `userId`，只把 `X-Expected-User-Id` 当作界面绑定一致性检查。
- 邀请模式的 `/api/me/*`、放送表个人字段、导出和私密发布按会话用户隔离。跨账号私人资源统一返回 404。社区功能由 `APP_COMMUNITY_ENABLED` 控制。网页恢复和自动备份状态持续关闭。主动刷新、番剧导入、海报预取和诊断仅管理员可用。
- Caddy 终止 HTTPS 并保留正式 Host，API 始终只监听回环地址；应用层限流按来源和账号执行，来源只取 Caddy 写入的地址。SQLite 不是网页浏览器中的 localStorage。上游删除/合并迁移、下载任务调度尚未实现。

## 官方依据

- [Bangumi API 定义](https://github.com/bangumi/server/blob/master/openapi/v0.yaml)
- [官方归档字段和更新说明](https://github.com/bangumi/Archive)
- [User-Agent 建议](https://github.com/bangumi/api/blob/master/docs-raw/user%20agent.md)
- [版权与开发者平台协议](https://bgm.tv/about/copyright)

数据库内的资料需保留来源、获取时间，展示时链接原条目；用户原创笔记与外部资料分开管理。完整资料的使用、删除和后续公开服务仍须遵守上游协议。

## 片单数据库与开关

默认 `WATCHLIST_MODE=off`。v36 启动时不会自动迁移。先在隔离环境演练，在维护窗口暂停入口和自动重启，排空请求并停止 API、目录、备份及其他访问该库的任务。确认没有其他客户端，全程保持停写。使用服务账号运行一次以下命令，三个参数均为绝对路径。快照和目标必须是两个未使用的新文件，预留两份整库及日志空间。

```sh
node server/migrate-watchlists.mjs --offline /data/source.sqlite /safe/pre-v37.sqlite /data/new-v37.sqlite
```

命令对旧库加独占锁生成一致快照，验证恢复到新路径后仅升级新库。生成快照后不再持有源库锁。失败时不要启用目标库。核对属主、完整性、外键、原有记录和迁移号，再统一切换所有服务及备份工具，确认恢复工具支持 v37。

- `readOnly` 可查看和导出。用它核对新库，验证后再开放。
- `enabled` 要求完整 v37，并设置 `WATCHLIST_DB_MAX_MIB` 为正整数，按整个数据库的有效页计费。留足目录、手记、片单及恢复增长空间。片单写入还要求磁盘至少有 1 GiB 空闲。
- `off` 隐藏片单，v37 仍可导出。开放新写入后只能在同一份新库上关停或修复，禁止恢复旧快照覆盖新数据。未开放且确认无新写入时可退回停写时的原库和旧服务。
