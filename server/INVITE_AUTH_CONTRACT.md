# 纸间放映邀请制登录与账号状态契约

本契约供前端对接。所有路径都使用网站同源的相对 URL。邀请制内测保留访客查阅番剧的能力，个人记录需要登录。

## 登录接口

| 请求 | 请求体 | 成功响应 |
| --- | --- | --- |
| `GET /api/auth/session` | 无 | `200`，返回会话状态。访客的 `user` 为 `null` |
| `POST /api/auth/redeem` | `{ "inviteCode": "...", "username": "...", "displayName": "...", "password": "...", "confirmPassword": "..." }` | `201`，创建账号、签发 Cookie、返回会话状态 |
| `POST /api/auth/login` | `{ "username": "...", "password": "..." }` | `200`，签发 Cookie、返回会话状态 |
| `POST /api/auth/logout` | `{}`。有会话时附带 `X-Expected-User-Id` | `200`，注销当前会话、清除 Cookie、返回 `user: null`。访客重复退出也成功 |

```ts
type User = { id: string; username: string | null; displayName: string; role: 'member' | 'admin' }
type Session = { mode: 'local' | 'invite'; user: User | null }
type ApiFailure = { error: string; code?: string }
```

用户名为 3–32 位 ASCII 字母、数字或下划线，服务端去除两端空白并转为小写。显示名去除两端空白后为 1–40 个 Unicode 码点。注册和修改密码均要求新密码至少 8 个 Unicode 码点，最多 512 个 UTF-8 字节，保留前后空格并逐字比较确认值。邀请码由维护者签发，在页面中粘贴。

本机模式的会话返回 `mode: 'local'` 和本机档案 `user`，其中 `id` 为 `local-user`、`username` 为 `null`。本机模式隐藏登录、注册和退出入口。邀请制账号的 `username` 为字符串，`user.id` 是稳定的站内标识。Cookie 由浏览器管理，请求使用 `credentials: 'same-origin'`。会话接口和个人响应均为 `Cache-Control: no-store`。

## 个人请求与错误处理

邀请制的 `/api/me` 和 `/api/me/*` 请求都附带 `X-Expected-User-Id: <当前界面绑定的 user.id>`。写入请求在创建或入队时捕获这个值。服务端从 Cookie 得到真实用户，并用头部做一致性检查。认证、校验通过后，继续使用现有个人接口的正文、成功响应和版本检查。状态变更请求使用 JSON，浏览器负责发送同源 `Origin`。

| HTTP 状态 | `code` | 前端行为 |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` | 登录、注册或修改密码表单提示输入错误 |
| `400` | `PASSWORD_MISMATCH` | 注册或修改密码时，在确认密码栏提示两次输入不一致 |
| `400` | `INVALID_INVITE` | 邀请码无效、已过期或已使用时提示联系维护者 |
| `400` | `EXPECTED_USER_REQUIRED` | 请求未附带当前用户 ID，重新初始化账号状态 |
| `401` | `INVALID_CREDENTIALS` | 登录时提示用户名或密码错误，注销时提示确认密码错误，保留现有账号状态 |
| `401` | `INVALID_OLD_PASSWORD` | 修改密码时，在旧密码栏提示输入错误，保留当前登录状态 |
| `401` | `AUTH_REQUIRED` | 当前账号请求失去会话时暂停保存、清除个人页面状态，并重新检查会话 |
| `403` | `ORIGIN_FORBIDDEN`、`FORBIDDEN`、`FEATURE_DISABLED` | 按原因提示，保留已登录状态 |
| `404` | `NOT_FOUND` | 个人资源不存在或不归当前用户所有时使用同一提示 |
| `409` | `USERNAME_TAKEN` | 兑换表单提示更换用户名 |
| `409` | `ACCOUNT_CHANGED` | 停止旧账号操作，重新检查会话。旧请求只可由用户重新发起 |
| `429` | `RATE_LIMITED` | 根据 `Retry-After` 暂停重试 |

已有的草稿版本和幂等冲突仍使用 `409`，前端继续按编辑冲突处理。错误优先用 `code` 分流，`error` 供用户阅读。

## 注册与修改密码前端交接

- 在 `src/LoginPage.tsx` 的注册表单增加「确认密码」，把注册密码提示改为「至少 8 个字符」。在 `src/lib/api.ts` 的 `redeemInvite` 请求体中加入必填的 `confirmPassword`。登录表单仍发送 `username` 和 `password`。
- 在 `src/DataSettings.tsx` 的个人账号区为已登录的邀请制用户增加「修改密码」，填写「旧密码」「新密码」「确认新密码」。本机模式隐藏入口。用现有 `api` 助手发送同源 `POST /api/me/account/password`，传入当前账号的 `accountId` 以生成 `X-Expected-User-Id`。JSON 请求体如下。

```json
{
  "oldPassword": "旧密码示例",
  "newPassword": "example8",
  "confirmNewPassword": "example8"
}
```

- 新密码和确认密码使用 `autocomplete="new-password"`，旧密码使用 `autocomplete="current-password"`。前端可用 `[...password].length` 和 `new TextEncoder().encode(password).length` 对齐服务端校验。缺失确认值或新密码长度不符合要求返回 `400 VALIDATION_ERROR`，两次输入不同时返回 `400 PASSWORD_MISMATCH`。提交期间禁用按钮，收到 `429` 时按 `Retry-After` 提示。
- 修改成功返回 `200 { "changed": true }`。服务端吊销该账号的旧会话，响应中的 `Set-Cookie` 为当前浏览器续接登录。页面可直接清空三个密码输入框并提示「密码已修改」，在其他设备上需用新密码重新登录。错误分流使用 `code`，`INVALID_OLD_PASSWORD` 保持登录，`AUTH_REQUIRED` 或 `ACCOUNT_CHANGED` 沿用现有会话复查流程。

发布时同步更新前后端。新版后端要求注册请求带 `confirmPassword`，旧版注册页面提交会收到 `400 VALIDATION_ERROR`。此次修改无需数据库迁移，已有账号可以继续使用现有密码登录。

## 页面状态与编辑器

首次加载先读取会话，页面区分检查中、访客、已登录、本机模式和请求失败。会话查询失败时提供重试。登录成功后使个人查询重新取数，退出成功后立即清除个人页面数据。页面重新获得焦点时复查会话，以发现其他标签页登录、退出或切换账号。

以账号 ID 重置个人页面和编辑器。退出或切号时取消旧查询及定时器、清理内存状态和缓存，忽略上个账号迟到的响应。旧请求的 `401` 或 `409` 只影响它所属的账号状态。个人草稿恢复键包含稳定的用户 ID。多人账号只读取自己的恢复键，旧版本的无账号草稿仅进入本机档案的兼容流程。用户重新登录原账号后可以恢复自己未提交的本地草稿。

## 内测功能可用性

番剧搜索、详情和单张海报可匿名访问。普通放送表在请求未附带账号头时返回公共结果，`collection: null`、`watched: false`、`feeling: null`。附带账号头时按个人请求验证会话并补充当前账号的数据。`following=true` 始终要求有效会话和匹配的账号头。

登录账号可导出、上传和预检个人备份，确认冲突选择后仅写入当前账号。见[个人接口说明](PERSONAL_API.md)。服务器自动备份状态仍返回 `403 FEATURE_DISABLED`。番剧导入、主动刷新和维护型海报接口仅向管理员开放。强制刷新放送表使用 `POST /api/calendar/refresh`，正文为 `{}`。

## 书架与年度统计

`GET /api/me/collections` 返回 `counts`，固定包含 `wish`、`doing`、`done`、`hold`、`dropped` 五个状态。计数基于当前账号的全部书架，`total` 仍对应当前筛选。每项的 `totalEpisodes` 从作品明确标注的总话数取得，未知时为 `null`。`nextEpisode` 是在看作品第一个未看正篇，含 `id`、`sort`、`name`、`name_cn`。没有合适章节时为 `null`。

`GET /api/me/stats?year=2026` 返回 `{ year, total, distribution, masterpieceRanking }`。年份默认当前 UTC 年。每集取当年最近更新的、带观感的未删除记录。榜单按神回集数排序，每项含 `subjectId`、`title`、`count`。

## 公开注册与账号邮箱

数据库 v22 增加可选找回邮箱。自助注册只在邀请环境启用，与原邀请码入口并存。旧账号继续用用户名和密码登录，可在登录后绑定一个找回邮箱。邮箱仅向账号本人显示。已绑定的邮箱暂时没有自助更换入口。

| 接口 | 请求 | 成功结果 |
| --- | --- | --- |
| `GET /api/auth/email/status` | 无 | `{ emailEnabled, publicRegistrationEnabled }` |
| `POST /api/auth/register/request` | `{ email }` | `202 { accepted: true }` |
| `POST /api/auth/register/confirm` | `{ token, username, displayName?, password, confirmPassword }` | `201 { mode: "invite", user }`，签发登录 Cookie |
| `GET /api/me/account/email` | 会话和 `X-Expected-User-Id` | `{ email, emailEnabled }`，未绑定时邮箱为 `null` |
| `POST /api/me/account/email/request` | `{ email, password }`，使用当前账号密码 | `202 { accepted: true }` |
| `POST /api/me/account/email/confirm` | `{ token }`，使用发起绑定的同一账号 | `200 { email, emailEnabled }` |
| `POST /api/auth/password-reset/request` | `{ email }` | `202 { accepted: true }` |
| `POST /api/auth/password-reset/confirm` | `{ token, newPassword, confirmNewPassword }` | `200 { changed: true, username }`，该账号所有旧会话失效 |

- 邮件打开 `/#/auth/email?intent=register|bind|reset&token=…`。前端接收此 hash 路由，解析 `intent` 和 `token`。注册确认页面收集用户名、可选显示名、密码与确认密码，提交后更新会话及进入首登引导。邮箱验证放在设置用户名和密码之前，避免他人替用户填写邮箱并预设密码。
- 绑定确认页面要求先登录发起绑定的同一账号。短期在页面流程内保留确认地址，以便用户登录后返回。密码重置页面输入两次新密码，完成后前往登录，可用响应里的 `username` 预填。处理完成后清掉地址中的令牌。令牌经 POST 正文提交，打开链接本身不会消耗令牌。
- 发信入口的 `202` 表示请求已受理。对注册已使用的邮箱或找回未绑定的邮箱使用相同提示，告知可检查垃圾邮件或约一分钟后重试。遇到 `429` 按 `Retry-After` 提示。
- 注册和绑定链接有效期 30 分钟，重置链接有效期 15 分钟。遇到 `INVALID_EMAIL_TOKEN` 提供重新申请入口。有效绑定链接与当前账号不匹配时返回 `409 EMAIL_BIND_ACCOUNT_MISMATCH`，可切换账号继续使用。用户名冲突 `USERNAME_TAKEN` 可继续用当前有效链接修改。绑定时还可能返回 `EMAIL_ALREADY_BOUND` 或 `EMAIL_UNAVAILABLE`。
- 通过状态开关分别显示自助注册、邮箱绑定和找回入口。邮箱不会进入公开资料或会话响应。既有登录和邀请码兑换接口保持兼容。

## 社区接口

邀请环境通过 `APP_COMMUNITY_ENABLED=true` 开启社区接口。默认关闭，私密发布、年度统计和账号注销仍可用。所有个人路径继续遵循账号头、JSON 和同源约定。支持个性化的公共路径带账号头时也执行会话与账号匹配。

| 路径 | 方法和结果 |
| --- | --- |
| `/api/me/preferences` | GET、PUT。字段为 `defaultVisibility`、`allowFollowers`、`publicProfile`、`shareRatings`。PUT 支持部分更新 |
| `/api/me/following` | GET。返回当前账号关注的 `items` |
| `/api/me/following/:userId` | PUT 关注、DELETE 取消关注，正文均为 `{}` |
| `/api/users/:userId?year=2026` | GET。返回公开档案 `{ user, following, shelf, reviews, stats }`。主页由账号显式开启，统计仅使用公开发布内容 |
| `/api/catalog/:subjectId/community-rating` | GET。返回 `{ available, count, score, minimum }`，汇总主动分享者各自的最新评分。有效人数小于 5 时 `count` 和 `score` 均为 `null` |
| `/api/catalog/:subjectId/impressions` | GET。支持 `scope=overall\|episode`、`episodeId`、`following=true`。后者需要登录及账号头 |
| `/api/impressions/:noteId/replies` | GET。支持 `page`。剧透帖需显式带 `includeSpoilers=true` 才返回回复正文 |
| `/api/me/impressions/:noteId/like` | PUT 点赞、DELETE 取消，正文均为 `{}` |
| `/api/me/impressions/:noteId/replies` | POST，正文 `{ body }`。作者和笔记所有者可 DELETE `/api/me/impressions/:noteId/replies/:replyId` |
| `/api/me/notifications` | GET。返回当前账号最新 50 条点赞及回复通知 |
| `/api/me/notifications/:notificationId` | PUT 已读，正文为 `{}` |
| `/api/me/account/delete` | POST，正文 `{ password }`。重新验证当前账号密码，成功后返回 `{ deleted: true }` 并清除会话 |

草稿支持 `visibility: 'private' | 'followers' | 'public'`，兼容原有 `isPublic`。公开或向关注者发布时必须声明剧透。关注者范围仅包含已经关注作者的账号。禁止关注会阻止新关注，已有关注继续有效。主页和站内评分分享默认关闭。点赞和回复归属于当前发布版本。撤回或重新发布时旧版本的互动不再出现在公开接口。个人备份保持 v2，恢复内容按原约定设为私密。

## 公开内容举报与反馈审核（数据库 36）

- 登录用户在开通社区的联网版使用 `POST /api/me/feedback`。普通反馈保持原格式。举报传 `{kind:"report",body,target:{noteId,version,replyId?},idempotencyKey?}`，version 是读者看到的已发布版本号。沿用登录、来源、账号一致性与反馈频率限制。禁止附加截图、页面、应用版本等字段，服务端不为举报存 User-Agent。目标必须是仍公开的原版本和可见回复，否则返回 404。社区关闭时拒绝举报。
- idempotencyKey 为 16 至 64 位英文字母、数字、下划线或短横线。网页在当前弹窗中按账号、目标和去除首尾空白后的理由复用本次随机编号。相同请求重试返回原反馈 ID，不重复计入限额。同账号同编号改为其他可见目标或理由返回 409。重新打开弹窗或改动后另行提交使用新编号。旧请求省略该字段时保持原行为。
- `feedback_reports` 保存反馈标识、发布版本标识、可选回复标识和审核版本。反馈与关联原子写入，随反馈删除。撤回内容不会删除举报理由或复制原文。个人反馈列表仅返回自己的理由、状态和管理员回复，不返回审核对象。
- 管理员读取 `GET /api/me/admin/feedback` 时，举报返回 reviewVersion 和当前可审核的 target。撤回、改版、隐藏、删除或社区关闭时 target 为 null。管理员复核后可沿用后台 dashboard 接口单独转私密或隐藏评论。处理举报使用原反馈 PUT，须带 expectedReviewVersion，过期或缺失返回 409。回复仅供举报人和管理员查阅，不转发给发帖人。
- `GET /api/me/admin/dashboard` 新增 companionSources.web 和 companionSources.desktop，各含 batches 和 records。按北京时间当天的首次成功导入分别统计网页接收与设备直传。同一人跨端只计一个今日用户。历史漏记不补算。
- 先验证迁移前快照及恢复工具兼容性，再部署支持 036 的 API 和网页。旧服务只认到 035，不得直接指向 036 库回退。回退前须保护升级后新增的手记和反馈。
