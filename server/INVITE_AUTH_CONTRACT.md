# 纸间放映邀请制登录与账号状态契约

任务 1 的待实现接口，供前端对接。所有路径都使用网站同源的相对 URL。邀请制内测保留访客查阅番剧的能力，个人记录需要登录。

## 登录接口

| 请求 | 请求体 | 成功响应 |
| --- | --- | --- |
| `GET /api/auth/session` | 无 | `200`，返回会话状态。访客的 `user` 为 `null` |
| `POST /api/auth/redeem` | `{ "inviteCode": "...", "username": "...", "displayName": "...", "password": "..." }` | `201`，创建账号、签发 Cookie、返回会话状态 |
| `POST /api/auth/login` | `{ "username": "...", "password": "..." }` | `200`，签发 Cookie、返回会话状态 |
| `POST /api/auth/logout` | `{}`。有会话时附带 `X-Expected-User-Id` | `200`，注销当前会话、清除 Cookie、返回 `user: null`。访客重复退出也成功 |

```ts
type User = { id: string; username: string | null; displayName: string; role: 'member' | 'admin' }
type Session = { mode: 'local' | 'invite'; user: User | null }
type ApiFailure = { error: string; code?: string }
```

用户名为 3–32 位 ASCII 字母、数字或下划线，服务端去除两端空白并转为小写。显示名去除两端空白后为 1–40 个 Unicode 码点。新密码至少 15 个 Unicode 码点且最多 512 个 UTF-8 字节，原样校验。邀请码由维护者签发，在页面中粘贴。

本机模式的会话返回 `mode: 'local'` 和本机档案 `user`，其中 `id` 为 `local-user`、`username` 为 `null`。本机模式隐藏登录、注册和退出入口。邀请制账号的 `username` 为字符串，`user.id` 是稳定的站内标识。Cookie 由浏览器管理，请求使用 `credentials: 'same-origin'`。会话接口和个人响应均为 `Cache-Control: no-store`。

## 个人请求与错误处理

邀请制的 `/api/me` 和 `/api/me/*` 请求都附带 `X-Expected-User-Id: <当前界面绑定的 user.id>`。写入请求在创建或入队时捕获这个值。服务端从 Cookie 得到真实用户，并用头部做一致性检查。认证、校验通过后，继续使用现有个人接口的正文、成功响应和版本检查。状态变更请求使用 JSON，浏览器负责发送同源 `Origin`。

| HTTP 状态 | `code` | 前端行为 |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` | 登录与兑换表单提示输入错误 |
| `400` | `INVALID_INVITE` | 邀请码无效、已过期或已使用时提示联系维护者 |
| `400` | `EXPECTED_USER_REQUIRED` | 请求未附带当前用户 ID，重新初始化账号状态 |
| `401` | `INVALID_CREDENTIALS` | 只在登录表单提示用户名或密码错误 |
| `401` | `AUTH_REQUIRED` | 当前账号请求失去会话时暂停保存、清除个人页面状态，并重新检查会话 |
| `403` | `ORIGIN_FORBIDDEN`、`FORBIDDEN`、`FEATURE_DISABLED` | 按原因提示，保留已登录状态 |
| `404` | `NOT_FOUND` | 个人资源不存在或不归当前用户所有时使用同一提示 |
| `409` | `USERNAME_TAKEN` | 兑换表单提示更换用户名 |
| `409` | `ACCOUNT_CHANGED` | 停止旧账号操作，重新检查会话。旧请求只可由用户重新发起 |
| `429` | `RATE_LIMITED` | 根据 `Retry-After` 暂停重试 |

已有的草稿版本和幂等冲突仍使用 `409`，前端继续按编辑冲突处理。错误优先用 `code` 分流，`error` 供用户阅读。

## 页面状态与编辑器

首次加载先读取会话，页面区分检查中、访客、已登录、本机模式和请求失败。会话查询失败时提供重试。登录成功后使个人查询重新取数，退出成功后立即清除个人页面数据。页面重新获得焦点时复查会话，以发现其他标签页登录、退出或切换账号。

以账号 ID 重置个人页面和编辑器。退出或切号时取消旧查询及定时器、清理内存状态和缓存，忽略上个账号迟到的响应。旧请求的 `401` 或 `409` 只影响它所属的账号状态。个人草稿恢复键包含稳定的用户 ID。多人账号只读取自己的恢复键，旧版本的无账号草稿仅进入本机档案的兼容流程。用户重新登录原账号后可以恢复自己未提交的本地草稿。

## 内测功能可用性

番剧搜索、详情和单张海报可匿名访问。普通放送表在请求未附带账号头时返回公共结果，`collection: null`、`watched: false`、`feeling: null`。附带账号头时按个人请求验证会话并补充当前账号的数据。`following=true` 始终要求有效会话和匹配的账号头。

邀请制允许导出自己的个人备份。网页恢复、服务器自动备份状态以及公开感想在任务 1 中关闭，命中关闭的接口返回 `403 FEATURE_DISABLED`。普通笔记的私密发布和撤回仍可用，公开发布请求返回 `403 FEATURE_DISABLED`。番剧导入、主动刷新和维护型海报接口仅向管理员开放。首批旧记录由维护者导入指定站内账号。
