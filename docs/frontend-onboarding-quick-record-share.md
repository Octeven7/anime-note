# 首次登录、快速记一集和分享卡片前端交接

目标是让用户登录后容易开始追番，能从常用页面快速记下一话，并把自己的追番记录导出成图。以下是产品意图和接口条件。页面布局、入口、交互、文案和卡片视觉由 Claude 决定。

## 首次登录引导

可以在空书架上邀请用户「从 Bangumi 导入」或「从本季新番挑几部」。让用户能跳过，选中一部就可以开始。Bangumi 模块已在数据页，支持公开导入，已绑定的账号还可导入本人私有收藏和逐集进度。

空书架可用 `GET /api/me/collections?limit=1` 判断。先等账号和数据加载完成，以 `total === 0` 判断全书架为空，避免把筛选无结果或请求失败当成首次使用。从本季新番添加作品可复用放送表和 `PUT /api/me/subjects/:subjectId/collection`，请求体为 `{ "status": "doing" }`。是否按账号记住跳过、是否改用其他入口，由 Claude 决定。

## 快速记一集

优先考虑放送表和书架。书架可复用 `nextEpisode`。放送表的 `latestEpisode` 指最新收录的播出话，可能和用户实际要看的下一话不同，可以查作品进度或让用户确认目标集。无法确定章节时，可以跳转详情。

`POST /api/me/subjects/:subjectId/episodes/:episodeId/quick-record` 接受 `{ feeling, body?, idempotencyKey }`。观感沿用 `awful`、`weak`、`fair`、`good`、`masterpiece`。后端在同一事务里保存私密手记并标记这一集已看。收藏状态沿用原值。首次成功返回 201，重放返回 200。前端为每次提交生成 UUID，重试沿用原值。返回 `note`、`progress`、`replayed` 和可选的 `bangumiSync`。另一笔提交已标记同一集时返回 `EPISODE_ALREADY_WATCHED`，可刷新并引导编辑。已开启 Bangumi 同步的用户应看到同步结果，远端失败时本地已保存。

## 分享卡片

优先考虑单集手记和作品观感曲线。年度神回榜数据也已提供，可按工期决定是否一起接入。可以从详情、笔记卡片或数据页提供导出。竖图尺寸、字体、海报、文案取舍、手机保存方式由 Claude 决定。建议先展示最终预览，再由用户主动保存图片。每种响应都带 `siteName` 和 `siteUrl`，可用于署名。

三个请求均使用 `POST /api/me/share-card`。

- 作品观感曲线用 `{ "kind": "curve", "subjectId": "..." }`。返回 `subject` 和正篇 `points`，每点包含 `episodeId`、`episodeNumber` 和 `feeling`。没有观感时 `feeling` 为 `null`。
- 单集手记用 `{ "kind": "episode", "noteId": "..." }`。默认返回作品、话数、话标题、观感和正文提示。用户选中正文后传 `includeText: true`。如果 `spoiler` 或 `spoilerUnknown` 为真，还要让用户确认再传 `includePotentialSpoilers: true`。响应在满足条件时返回 `title` 和 `body`。有已保存版本时使用该版本，只有草稿时使用草稿。
- 年度神回榜用 `{ "kind": "year", "year": 2026 }`。返回与数据页一致的 `year`、`total`、`distribution` 和 `masterpieceRanking`。

作品对象含 `title`、`id` 和同源 `posterPath`。海报加载失败时可以使用纯文字卡片。接口只返回当前账号自己的资料。图片由前端生成，分享操作不建立公开链接，也不公开笔记。

现有个人接口调用可沿用 `api(..., { accountId })` 和 `usePersonalScope()`。切换账号时清空预览和选项。邀请码管理页已实现，管理员可以从数据页进入。
