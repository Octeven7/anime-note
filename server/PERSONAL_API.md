# 个人数据接口

本机模式继续由服务端固定使用 `local-user`，客户端不能指定 userId。邀请模式由服务端会话决定真实用户，客户端必须附带 `X-Expected-User-Id: <会话用户 id>`；该头只用于发现界面账号切换，不能选择身份。邀请接口、Cookie 和状态码见 [邀请制登录契约](INVITE_AUTH_CONTRACT.md)。

已有用户外键为多用户隔离使用。同一私人资源 ID 对其他账号和不存在资源返回同样的 404；幂等键、版本冲突、私密发布与撤回语义保持。作品与章节必须使用真实资料库内部 ID；不存在的引用不会自动猜测或关联。

邀请制任务 1 中，普通笔记的私密发布和撤回仍可用；公开发布与公开感想接口返回 `403 FEATURE_DISABLED`。放送表访客只得到公共内容，带账号头时补当前账号的收藏、已看和单集观感，`following=true` 始终要求有效会话。

## 笔记

| 方法   | 路径                                  | 用途                                                                   |
| ------ | ------------------------------------- | ---------------------------------------------------------------------- |
| POST   | `/api/me/notes`                       | 新建草稿，允许空白和同集多条记录                                       |
| GET    | `/api/me/notes`                       | 查询自己的未删除笔记；支持 subjectId、episodeId、scope、q、page、limit |
| GET    | `/api/me/notes/:id`                   | 返回元信息、最新草稿和当前发布版本                                     |
| PUT    | `/api/me/notes/:id/draft`             | 自动保存草稿，使用 expectedVersion 防止覆盖                            |
| POST   | `/api/me/notes/:id/publish`           | 显式保存/发布记录，新增不可变历史版本                                  |
| GET    | `/api/me/notes/:id/history`           | 查看发布历史，仅笔记所有者                                             |
| POST   | `/api/me/notes/:id/unpublish`         | 立即撤回公开展示，草稿转为私密                                         |
| DELETE | `/api/me/notes/:id`                   | 软删除，撤回展示，保留记录                                             |
| GET    | `/api/me/trash`                       | 回收站元信息，包括恢复所需的当前 version                               |
| POST   | `/api/me/notes/:id/restore`           | 恢复删除笔记；默认私密，不重新公开                                     |
| GET    | `/api/catalog/:subjectId/impressions` | 本机模式作品公开感想；邀请模式返回 `403 FEATURE_DISABLED`              |

创建：

```json
{
  "subjectId": "subject_实际ID",
  "episodeId": "bgm-episode-实际章节ID",
  "scope": "episode",
  "body": "这集的演出……",
  "feeling": "good",
  "scenes": [{ "time": "12:35", "text": "长镜头的留白" }],
  "isPublic": false,
  "idempotencyKey": "客户端生成的请求UUID"
}
```

`scope` 可为 episode / overall；overall 不绑定 episodeId，不使用单集观感或名场面。观感可为 null 或 awful / weak / fair / good / masterpiece，分别对应烂透了 / 不太行 / 一般 / 好看 / 神回。字段默认私密。正文最多100000字，名场面最多50条、每条1000字；编辑草稿允许名场面描述暂时为空，发布时必须完整。

创建支持幂等键：相同键、相同内容重复提交返回同一笔记；键复用为不同内容返回409。自动保存示例：

```json
{ "expectedVersion": 1, "body": "修改的正文", "isPublic": true }
```

保存返回新的 version，前端下一次写入必须采用该值。过期版本返回409，应提示用户重新加载并处理差异，不能静默覆盖。草稿不接受 spoiler 字段，响应中始终为 null；公开发布示例：

```json
{ "expectedVersion": 2, "spoiler": true }
```

私密发布不要求剧透声明，公开发布每次都必须传明确布尔值。发布后仍保留草稿，不会自动创建另一条笔记。删除、恢复、撤回也需要 `{ "expectedVersion": 当前版本 }`。

新界面的两个打分入口均调用独立 ratings 接口，点击立即保存，不创建总评。发布文字时可传 `ratingSnapshot: 1..10` 保存本次主动打分的快照，它不会写入评分历史；未传时沿用旧总评的快照，新总评使用当前评分。兼容旧客户端的 `score: 1..10` 仍原子写入一次评分，新前端不使用该参数。

草稿与历史版本支持 `title`，最多200字。`q` 同时检索标题、正文和名场面；`view=index` 仅返回标题及元信息，不返回全文和名场面，全文通过单条笔记接口获取。名场面时间可为空，支持中文/全角冒号、紧凑数字、`MM:SS` 与 `H:MM:SS`，服务端规范化保存。保存有内容的单集感受会在同一事务内将本集及同类型此前尚无进度的章节标记为已看。手动标记的「未看」会保留，收藏状态独立。

JSON备份格式现为版本2，保存标题及评分快照；版本1旧备份仍可恢复。

笔记列表支持 `view=subjects`，按作品分组分页。组内记录可按 `scope=episode` 或 `scope=overall` 及关键词过滤，返回作品信息、`noteCount` 和 `latestNoteAt`。选择作品后，可按 `subjectId` 查询记录，再展开全文。

公开列表默认 `hidden:true` 且完全省略含剧透记录的 body/feeling/scenes，避免只在 CSS 中隐藏。用户主动展开时请求 `?includeSpoilers=true`。不会返回草稿、私密记录或旧的已撤回发布版本。分页默认20，最多100。

## 追番与评分

| 方法 | 路径                                       | 正文/结果                             |
| ---- | ------------------------------------------ | ------------------------------------- |
| GET  | `/api/me/subjects/:id/progress`            | 收藏状态、逐集状态、最近100条观看事件 |
| PUT  | `/api/me/subjects/:id/collection`          | `{ "status": "doing" }`               |
| PUT  | `/api/me/subjects/:id/episodes/:episodeId` | `{ "watched": true }`                 |
| GET  | `/api/me/subjects/:id/ratings`             | current 与完整评分历史                |
| POST | `/api/me/subjects/:id/ratings`             | `{ "score": 9 }`，整数1–10            |

收藏状态 wish / doing / done / hold / dropped；null 取消收藏，不删除笔记或进度。单集由未看变已看时新增观看事件；重复发送已看不会重复记录，改回未看后再次手动标为已看，可形成重看事件。手动标记只覆盖指定集的显式状态，补齐此前集数时会保留手动标记的「未看」。进度、收藏和评分彼此独立，不自动联动完结状态。

整体评分与整体文字感想是独立资源：文字仍走 scope=overall 的笔记接口；不评分的感想不会清除既有评分。整体评分目前只追加，不提供历史评分编辑/删除接口。

放送表快捷标记使用 `{ "watched": true, "addToWatching": true }`。同一事务保存观看进度，并在当前账号尚未收藏该作品时以 `doing` 加入书架。已有收藏状态保留。标为未看时仅更新单集进度。响应与进度接口相同，包含最新 `collection` 和 `episodes`。

`GET /api/me/collections` 的 `watched` 计算已看的正篇集数，`totalEpisodes` 优先使用资料声明的总集数，缺失时使用已收录的正篇集数。连续编号的续作按本作品的正篇条目计数。

## Bangumi 收藏同步

`GET /api/me/subjects/:id/progress` 可返回 `pausedExtras: true`，表示这部作品有暂停的非正篇已看任务，可在章节页主动补同步。旧端可忽略。手动 `POST /api/me/bangumi/episodes/:id` 在原正篇范围外，只带上当前账号、同作品、仍已看、有对应观看事件且重试已暂停的非正篇。正篇和这些非正篇分开领取和发送，正篇优先。任一批失败时 ok 为 false，message 分别说明结果，已确认成功的一批独立完成。恢复本身不外发。已开启已看同步时，恢复后的日常章节勾选仍按原规则提交本集和前面符合条件的同类已看章节。曲线单话快记保持原有单集范围。

v25 中，保存评分开启自动同步时返回 `bangumiSync`。发布总评时显式传 `syncReview: true` 会返回 `reviewSync`。任务和本地保存一起提交。手动同步评分或确认总评短评的 POST 接口返回 202。以上入队结果包含 `pending: true` 和 `requestId`，通过同账号的 `GET /api/me/bangumi/writes/:requestId` 查询 pending、success、failed 或 unknown。仅在远端内容一致后报告成功，完成结果保留两分钟。自动评分临时错误会退避重试，短评覆盖失败需要重新确认。

收藏入队时返回 `bangumiSync.requestId`。同一账号读取 `GET /api/me/subjects/:id/collection?requestId=…` 可得到 `state`，取值为 pending、success、failed 或 unknown。任务完成后当前服务进程保留结果两分钟。取消、被替代、过期或无法确认时返回 unknown。只有核实远端状态一致后才返回 success。

v24 将书架修改与收藏同步任务一起提交。返回的 `bangumiSync.pending: true` 表示本地已保存，后台将向 Bangumi 写入。重复设置合并为最后一次，移出书架、关闭同步或解绑会清除待办。未收藏时直接打分会在一次 POST 内创建私密收藏并提交评分，随后读回确认。

绑定设置新增布尔字段 `syncCollection`，默认关闭，重新授权后重置。开启后，显式设置书架状态会同步到 Bangumi，响应中的 `bangumiSync` 提供结果。移出书架仅在本站生效。状态对应想看 1、看过 2、在看 3、搁置 4、抛弃 5。

发送评分或总评时，若已开启收藏同步且远端查询返回 404，按本站书架状态创建私密收藏，缺少状态时使用在看。已有收藏的状态只随显式书架操作更新。总评预览的 `missing` 表示确认发送时需新建收藏，预览本身只读。评分开关和总评确认独立生效。

## 社区通知

邀请制开启 `APP_COMMUNITY_ENABLED` 后，登录账号可以读取和标记自己收到的点赞与回复通知。所有请求沿用个人 API 的账号绑定。被撤回、删除或已替换发布版本的感想，其旧通知不参与列表和计数。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/me/notifications?page=1` | 分页，每页 50 条，返回 `{ items, page, limit, total, unreadCount }`。未读数为当前账号全量可见通知的未读数。 |
| PUT | `/api/me/notifications/:id` | 正文 `{}`，标为已读，返回 `{ "read": true }`。不可见的通知返回 404。 |
| PUT | `/api/me/notifications/read-all` | 正文 `{}`，将请求执行时当前账号的可见未读通知标为已读，返回 `{ markedCount }`。重复执行时没有待处理通知则返回 0。 |

每条通知包含 `id`、`kind`（`like` 或 `reply`）、`actor`、`actorId`、`noteId`、`subjectId`、`replyId`、`createdAt` 与 `readAt`。未读时 `readAt` 为 `null`。

## 备份恢复

| 方法 | 路径                     | 用途                                                          |
| ---- | ------------------------ | ------------------------------------------------------------- |
| GET  | `/api/me/backup`         | 下载当前账号的个人 JSON 备份，包含私密内容和历史              |
| GET  | `/api/me/backup/status`  | 本机模式返回自动备份状态；邀请模式返回 `403 FEATURE_DISABLED` |
| POST | `/api/me/backup/restore` | 本机及登录账号预检、按选择恢复        |
| POST | `/api/me/backup/parts` | 分批暂存或取消个人备份截图，不写入手记 |

```sh
# 本机模式（默认 local-user）
node --env-file-if-exists=.env server/personal-cli.mjs export
node --env-file-if-exists=.env server/personal-cli.mjs restore data/backups/实际文件.json --dry-run
node --env-file-if-exists=.env server/personal-cli.mjs restore data/backups/实际文件.json

# 邀请模式或维护者指定目标账号：必须显式 --user
node --env-file-if-exists=.env server/personal-cli.mjs export --user <username|userId> data/backups/实际文件.json
node --env-file-if-exists=.env server/personal-cli.mjs restore data/backups/实际文件.json --dry-run --user <username|userId>
node --env-file-if-exists=.env server/personal-cli.mjs restore data/backups/实际文件.json --user <username|userId>
```

备份包括收藏、进度、观看事件、笔记草稿、发布历史、软删除记录、评分历史，以及恢复引用所需的作品/章节最小元数据。不会备份整套Bangumi资料、账号凭据、Cookie 或邀请码，也不是旧前端 localStorage 导出格式。

有团子陪看记录时，个人备份还保留截图附件、批次标识和原请求摘要。恢复会把标识绑定到目标账号下的原笔记，即使目录里的作品 ID 重新映射，重试同一批次也会返回原笔记。此前的备份可以继续恢复。有唯一可辨认的捕捉 `sceneId` 时，恢复可补回旧批次标识并在第一次匹配截图的重试时保存摘要。缺少可辨认标识的旧备份可以恢复笔记和截图，但无法重建那次同步的批次标识。

恢复规则：

- 按 Bangumi ID 映射作品和章节。本机或 CLI 可补最小资料。登录站点网页恢复仅使用站内已有的作品和章节。
- 恢复后的所有笔记均私密，不自动激活备份中的公开发布指针；保留历史剧透声明和历史文本。
- CLI 遇到冲突仍会回滚。网页先提交 `{backup,dryRun:true}`，再提交 `{backup,dryRun:false,token,choices}`。choices 按 conflicts 顺序编码，0 保留当前项，1 使用备份，无冲突传空字符串。文件、账号数据或绑定设置变更后需重新预检。相同内容保持原发布状态。
- 支持 dryRun，在事务中校验后回滚，确认引用、格式和冲突都可恢复。
- 网页可选最高 128 MiB 的个人 JSON 文件，最多 100000 条记录。16 MiB 以内走原流程。大文件将截图与其余数据分开发送，截图累计最多 100 MiB，去掉图片字符串后的清单最多 16 MiB。恢复后账号总附件仍受 100 MiB 限制。单个恢复请求体上限保持 17 MiB。超出网页范围请保留原件，具备本机管理权限时可用 CLI 预检。备份含私密明文，不要公开分享。
- 分批时按文件原序向 `/api/me/backup/parts` 发送 `{start:0,batches:[{note_id,images},…]}`，每次至多 1000 个批次、请求体至多 16 MiB。返回 `{upload,next}`。后续必须携带同一个 upload，start 取上次的 next。预检与确认仍走 restore，顶层增加 upload，backup.data.companionBatches 改为同序的 `[{note_id},…]`，其余字段不变。预检后不可追加，确认绑定同一次上传。确认仍在单个事务内执行，预检回滚，不做逐批恢复。
- 暂存仅限原账号和会话，单个服务实例在内存中最多暂存 16 份、合计预算 128 MiB（含每批 1 KiB 预留），繁忙返回 503。取消时发 `{upload,cancel:true}` 到 parts。取消、成功提交、闲置 15 分钟或进程重启即清除。上传中断、过期、数据变化或切换实例需重新预检。多实例部署需保证同一次恢复发往原实例。
- 个人备份仅恢复到团子手记。预检返回 `localOnly:true, sync:[], syncCount:0`，确认返回 `localOnly:true, pending:0`。未确认仅站内的旧服务须先更新。日常同步开关和主动操作不变。旧恢复记录保留且不再投递，GET `/api/me/backup/sync` 返回停用及空状态，原 POST 重试返回 410。自动备份状态仅本机可用。
- 同账号同作品有待发送的收藏、评分、总评、已看或重试任务时，变更收藏的冲突会标出 `dailyPending:true`，含未收藏的作品。若覆盖与待同步进度匹配的观看时间，观看时间冲突也标记 `dailyPending:true`，保留现有时间才能继续。已看重试暂停时还会标出 `dailyPaused:true`，需检查授权并主动补同步后重新预检。只能选 0 保留现状，或稍后重新预检。确认时在事务内复查，强行覆盖返回 409 `WL_DAILY_PENDING` 并整笔回滚。预检后冲突列表变化须重新预检。CLI 同样禁止借待发任务写入收藏。
- CLI 导出默认创建新文件并拒绝覆盖已有文件。自动备份仅在本机模式通过 `PERSONAL_BACKUP_DIR` 启用，使用同一种 JSON 格式。服务启动时检查，运行期间每 15 分钟检查一次。上次成功距今满 24 小时才更新单份备份，通过恢复预检并完成写入后才替换上一份。

## 团子陪看

- `GET /api/me/admin/search-terms`、`PUT /api/me/admin/search-terms`、`DELETE /api/me/admin/search-terms/:id` 供管理员维护关联搜索词。`PUT` 提交 `{id, revision, term, note, enabled, works:[{bgm, position}]}`，新建时 `id` 与 `revision` 为 null，整组覆盖。版本不符或词已存在返回 409。`GET …/preview?q=…&works=bgm:名次,bgm&limit=100` 按正式排序返回未保存的效果，不写入。
- `GET /api/catalog/companion?q=…` 用现有公开目录返回番剧候选。完整标题或别名没有结果时，长标题可按重合的字词片段匹配。候选由用户确认，之后才绑定对应章节。

扩展在用户授权的播放页记录，观看结束后打开绑定的团子手记页面。网页沿用现有会话、来源检查和当前账号头提交私密草稿。首次或不确定的分集交给用户确认。草稿和截图通过本次观看的批次 ID 幂等保存。

- `POST /api/me/companion` 接收 `id`、`subjectId`、`episodeId` 和 `rows`。每批 1 至 25 条，每条含播放秒数 `seconds`、文字 `text`、可选 JPEG 数据 URL `image`。单图含前缀上限 512000 字符，请求体最多 13 MiB，个人备份恢复使用同一单图校验。保留原有 100 MiB 账号附件保护。保存返回私密手记，观看进度通过独立操作更新。
- `GET /api/me/companion/:noteId/images` 按笔记归属读取截图、原始捕捉时间及对应的 `sceneId`。插件导入后从作品详情进入原编辑器，私密截图随名场面显示。保存草稿不改变观看进度，用户在编辑器主动完成保存时沿用已看与 Bangumi 回写。SQLite v17、个人 JSON 和整库备份保留附件。超过网页恢复上限的个人备份可使用现有 CLI 恢复。
- `GET /api/me/notes/:noteId/images` 供「追番 → 笔记」按需加载当前草稿名场面的截图，返回 `{ items: [{ sceneId, time, image }] }`。字段 `image` 是可直接预览的 JPEG data URL，`time` 是原截取时间。使用 `sceneId` 与同一笔记详情的 `draft.scenes` 关联，显示时间优先使用名场面上已编辑的时间。仅记时间、已从草稿移除或没有匹配场景的截图不会出现在返回值中，无图返回 `{ items: [] }`。匿名请求返回 401，其他账号或已删除笔记返回 404。接口沿用站内会话及账号头，响应不缓存，公开笔记的截图也只向本人提供。列表和笔记详情不内嵌截图。

## 验证

回归测试覆盖资料检索、迁移、放送缓存、笔记/评分隔离、标题与历史快照、公开版本隔离、冲突/幂等、软删除、个人权限及新旧备份恢复。

## 曲线快速记录

`POST /api/me/subjects/:subjectId/episodes/:episodeId/quick-record` 接受 feeling、idempotencyKey、可选 body 和可选布尔值 allowWatched。默认已看话返回 409 EPISODE_ALREADY_WATCHED。曲线入口传 true，服务端在事务内检查该话状态。未看时只标本话并按设置同步本话，已看时只新增私密笔记，不补标前序，不新建进度同步。相同内容重试沿用同一个键，返回原笔记，已有的本话同步待办仍可重试。普通笔记接口行为不变。

## 片单与个人备份 v3（隔离测试）

仅在明确配置的 v37 合成内存库测试写入。应用启动不迁移 v36，文件库不开放片单写入。v1 和 v2 恢复路径不处理片单。

- `GET /api/me/backup?split=1` 无片单返回原 v2，有片单返回 v3。超限时返回同一快照的两份文件及清单，客户端校验原始紧凑 JSON 字节后分别保存。片单导出被禁用时显式返回 partial，不能提示完整。需要分包或省略片单时，未声明支持的旧客户端请求失败。
- `POST /api/me/backup/restore` 提交 v3 必须明确 `scope` 为 `personal` 或 `all`，预检 `dryRun=true`。仅个人不查目标片单。全部恢复时两个预检共用令牌与 15 分钟截止时间。仅片单缺少作品时先显示清单，用户授权后提交全部缺失编号组成的升序 `skipMissing` 数组重新预检。个人依赖不可跳过。截图上传和撤销使用原 parts 接口并携带相同范围。
- 确认携带相同文件、范围、上传编号和跳过清单，另传 `dryRun=false`、`requestId`、`token`、`choices`。全部恢复必须提供 `watchlistChoices`，同名只能保留或改名另存。有日常任务的冲突可返回 `dailyPending` 和 `dailyPaused`，只能保留。个人、片单及回执在同一事务提交，恢复不投递站外任务。丢响应先凭原编号核对回执，不能自动换号重放。
- 仅恢复片单时从 v3 提取独立片单文件，走专属预检和确认。个人记录和截图不上传。只有片单的 v3 文件须使用此路径。本机工具按下节规则处理。

### 本机备份与应急兼容

- 旧 v36 启动不升级。网页服务、目录刷新、元数据、目录导入、账号管理和数据库检查可以打开结构完整的 v37。默认片单仅允许本人导出，片单页面和片单业务写入保持关闭。旧整库工具可能无法识别 v37，使用前应离线演练，禁止覆盖现库。
- 应急模式下的网页恢复支持 v3 的 personal 范围。canRestore=false 指片单不可恢复，all 与 watchlists 仍关闭。personal 沿用预检、本人会话绑定、冲突选择、同号回执和本地事务，片单与成员保持原样，不创建外发任务。封锁状态拒绝恢复。旧 v1/v2 路径不变。
- 应急个人确认在未指定独立策略时采用每分钟单账号 3 次、全局 12 次的候选限额。单次净增长最多 384 MiB，确认前检查库所在卷至少有 1 GiB 可用，若另有更低的在库上限则一并执行。回执重放不重复计费。该预算不启用片单编辑，正式切换前须按实际容量复验。
- 番名仅在导出副本中按旧版长度上限修整，空白标题优先用有效中文名，其次用作品编号。片单独有的受限作品仍隐藏标题。导入端不修补无效文件。
- 本机自动备份按原周期保存一份 `paper-screen-personal.json`。有片单时保存 v3，需要分包时原子保存包含两份文件及清单的 `paper-screen-split` 容器。使用下面的 unpack 命令拆开后分别恢复。容器不能直接导入。非完整导出、校验失败、锁竞争、旧库遇到新版片单备份时不替换已有文件。请保留问题文件和最后一份可用备份。若异常退出后出现 .lock 文件，先确认没有写入进程并保全现场再处理。
- `GET /api/me/backup/status` 保留 enabled、file、lastSuccess、error。includesWatchlists 为最近核验的文件是否包含片单，未知时为 null。split 为是否需要拆分。errorCode 成功为 null，失败可为 BACKUP_DIRECTORY_INVALID、BACKUP_PREVIOUS_INVALID、BACKUP_SCHEMA_MISMATCH、BACKUP_INCOMPLETE、BACKUP_VALIDATION_FAILED、BACKUP_NO_SPACE、BACKUP_IO_FAILED 或 BACKUP_CHANGED。仍仅本机可见。
- verify 和 unpack 离线核验，不打开业务库。解包目录必须不存在。v1/v2 的既有恢复和冲突保护不变。命令行 v3 必须指定范围，仅支持 --dry-run 预检，不执行确认写入。独立片单仅支持 watchlists 范围。实际恢复需要站内已有作品映射，离线文件核验成功不能替代目标库预检。

```sh
node server/personal-cli.mjs verify paper-screen-personal.json
node server/personal-cli.mjs unpack paper-screen-personal.json new-directory
node server/personal-cli.mjs restore personal-v3.json --dry-run --scope all
node server/personal-cli.mjs restore personal-v3.json --dry-run --scope personal
node server/personal-cli.mjs restore watchlists.json --dry-run --scope watchlists
```
