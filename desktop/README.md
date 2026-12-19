# 团子陪看 · PotPlayer 首版

在 Windows x64 解压整个目录，双击 Dango.exe。保留同目录的 DLL、site.js 和 ui。使用系统的 WebView2 运行时、.NET Framework 4.8 和 FFmpeg。FFmpeg 可放在程序目录或系统 PATH，本机已经实测可用。

1. 点「打开团子手记」，在独立窗口登录 dangonote.com 并核对当前账号。桌面端与 Chrome 各自保存登录状态和待同步记录。只在桌面端的主站窗口完成保存，才能直接收到回执。
2. 用同一权限级别的 PotPlayer 播放本地视频。顶栏圆点变绿后，点顶栏的作品胶囊，核对作品和集数（虚线框表示还没确认）。网页里选好的集会出现在胶囊浮层顶部，点「用这一集」。多开时优先使用最近检测到的前台播放器。同一个视频文件重开客户端后沿用上次确认的集。
3. 按 Alt+Shift+D 或点底栏「记下这一帧」。名场面按时间排成卡片，点卡片在右侧改时间、写随想、删除。设置里关掉「记下后直接继续看」时，截图后窗口会弹出并聚焦随想，保存后焦点回到 PotPlayer。顶栏左数第一个按钮收成迷你条（置顶的胶囊条），截图后在下面写一句随想，回车保存，或点「撤销」。
4. 每批最多 25 个名场面，最多 5 批待同步。底栏「看完了，同步」会封存这一集并打开主站，没确认集数时先弹出选集。「待同步」里每批一行，按状态给出「同步」「去保存」「选集」，删除只删本机这份。检测到片尾切集或停播时，已绑定的批次会尝试自动同步（可在设置里关掉），正在编辑时延后。直接退出播放器、跳播或暂停在片尾可能无法触发，可手动同步。
5. 上传后主站先保留草稿。待同步里会显示「去保存 ↗」，收到保存确认才清理。网络失败时保留原批次重试。若在其他浏览器完成保存，请从这里重新打开对应手记。删除待同步记录只删除本机副本。

## 数据与限制

- 本机资料保存在 Windows 用户目录下的 %LOCALAPPDATA%\DangoPotPlayer。电脑上共用同一个 Windows 用户的人也能看到本机待同步记录。清空此目录会丢失未同步记录。
- 仅支持盘符路径。FFmpeg 从原文件按时间解码，额外字幕、滤镜和播放器界面不入图。取帧失败会保留时间点。搜索会发送查询词，主站导入包含分集、时间、截图和随想，不传完整路径。
- 文件识别用于辅助选择。多季度、合辑和特殊篇请人工确认。浏览器的插件不会与本程序共享批次。

## 开发

在仓库根目录运行 `pwsh -File desktop/build.ps1`，输出到 artifacts/DangoPotPlayer。首次下载固定版本 WebView2 SDK 并校验 SHA-256。保留 SDK 许可及声明。未打包 FFmpeg。

界面预览：`node desktop/dev/preview.mjs` 生成 .local/desktop-preview，用任意静态服务打开，`desktop/dev/mock-host.js` 模拟宿主（`mockHost.hotkey()` 截图、`mockHost.stop()` 停播、`mockHost.ended()` 片尾）。

运行 `node --test desktop/filename.test.mjs server/companion.test.mjs` 和 `node scripts/companion-packages.mjs --check`。运行 `pwsh -File desktop/build.ps1 -Smoke` 后，在 PotPlayer 播放允许测试的本地视频，启动 .local/pot/test/Dango.exe。测试使用独立 WebView2 目录、真实只读目录查询、模拟快捷键消息及本地模拟主站，结果见同目录 smoke.log。测试目录含临时资料，不可分发。
