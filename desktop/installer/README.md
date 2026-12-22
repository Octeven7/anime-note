# Windows x64 本地验收安装包

此构建只连接 http://127.0.0.1:5287/ 。与正式客户端分开安装，使用独立互斥量和 %LOCALAPPDATA%\DangoPotPlayerAccept5287，和之前的 5287 免安装验收版共用草稿。运行客户端前请退出旧的 5287 验收版。安装器只管理程序和快捷方式，卸载不清理草稿或微软共享运行库。安装器不含 PotPlayer。

## 构建

在仓库根使用 PowerShell 7。需要 .NET Framework 编译器、Inno Setup 6.7.4、Gyan FFmpeg 9.0.2 full 原版目录（含 LICENSE 和 bin/ffmpeg.exe）。编译器默认在 .local/pot/installer/inno6/ISCC.exe，可指定 -Compiler。FFmpeg 默认查找当前用户 WinGet 目录，可指定 -FFRoot。中文语言文件与 FFmpeg 校验 SHA-256，WebView2 和 .NET 引导程序须经微软签名验证，签名验证通过的文件摘要在编译时写入安装包。首次构建会下载缺少的 SDK、语言文件及引导程序，后续复用 .local/pot/installer 缓存。

```powershell
pwsh -NoProfile -File desktop/installer/build.ps1
python -X utf8 desktop/installer/test-prereqs.py
```

第二条使用默认编译器路径，生成单独的模拟测试程序。实际解包并检查微软引导文件哈希，但用模拟结果代替环境查询和执行。预期七个分支通过后主动中断测试安装，日志为退出码 7。

## 验收

1. 在此开发机用 node .local/accept5287.mjs 启动已配置的验收站（正在运行则跳过），确认 /api/health 正常。不依赖正式账号。
2. 打开 artifacts/Dango-Setup-0.3.7-local-x64.exe，查看中文就绪页。已有运行库应跳过，缺失时按需联网安装。首次缺 .NET 可能要求管理员批准，返回需要重启时应在重启后再次运行安装器。普通用户安装到本机用户目录。
3. 通过快捷方式打开客户端，播放本地 1080p 视频，确认选集、两档截图与草稿。测试升级时先退出客户端，覆盖安装后检查用户资料。卸载从 Windows 已安装的应用中进行。
4. 已实测正常环境、中文带空格目录、禁用 PATH 内 FFmpeg、两档截图、覆盖及卸载。发布前仍需在缺失运行时的 Windows 虚拟机实测联网补齐、断网、重启和取消后重试。

本包未做应用代码签名，只在本机验收。正式分发前准备 FFmpeg 9.0.2 full 的 GPLv3 对应完整源码、第三方依赖及构建说明，核查许可和签名，重建正式地址与升级路径，不能直接上传本包。参考 [FFmpeg 许可](https://ffmpeg.org/legal.html)、[微软 WebView2 分发说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)、[.NET Framework 检测方法](https://learn.microsoft.com/en-us/dotnet/framework/install/how-to-determine-which-versions-are-installed)。
