# Windows 异地备份

这套工具将服务器已校验的 daily SQLite 文件拉回自己的电脑。服务器端需要已信任的 SSH 主机、现有身份和可读取托管快照的权限。工具只读远端目录、时间、大小、摘要及最近一份日备。不会创建远程账号，也不会操作迁移快照。

## 初始化与日常操作

在 Windows 上用当前用户，确认 Node 24.4+、Windows PowerShell 5.1、OpenSSH 和本机 NTFS 可用。首次部署仅使用不存在的专用盘符根目录。以下变量由运维人员在本地填写，不要把主机名、身份文件或密钥放入 Git。

```powershell
.\scripts\Install-Offsite.ps1 -Root $root -Source $server -Identity $sshIdentity -Keep 2
powershell.exe -NoProfile -File "$root\scripts\Offsite.ps1" -Action pull
.\scripts\Register-Offsite.ps1 -Root $root
Get-ScheduledTaskInfo -TaskName DangoNote-Offsite
powershell.exe -NoProfile -File "$root\scripts\Offsite.ps1" -Action check
```

注册前至少成功拉取一次。任务使用交互登录令牌和当前用户权限。登录后两分钟及北京时间 04:30、10:30、16:30、22:30 尝试检查，错过后补跑。电脑关机或注销时无法执行或显示告警。失败在本机记录 last-failure.txt，通知窗口持续最多 60 秒，每 30 分钟重试，最多两次。以计划任务最近结果和 success.json 为准，旧失败记录保留。check 核对日备时间、文件和长度，首次新版 pull 后还核对具体日备名称。pull 会再次校验密文和来源，遇同一版本不重复下载。

失败记录只含时间、动作和分类。BUSY 表示有任务占用，CONNECTION 表示连接或读取远端信息失败，TRANSFER 表示传输中断，STALE 表示日备超过 26 小时，CLOCK 表示时间异常。MISSING 表示本地缺少对应文件，ARCHIVE 表示密文或密钥校验失败，CHECKSUM 表示下载内容与摘要不符。SPACE 是磁盘空间不足。不要因单次连接失败删除旧副本。

## 保留与故障处理

- source.json 的 keep 取 1–3。成功后删除超出数量的托管副本。下载期间为一份新副本预留空间。先校验已有文件、远端大小和 SHA-256，再逐块加密，回读核对认证标签和原始摘要后发布。失败不会提前清理旧副本。损坏或倒退时暂停轮换，先独立核查。
- vault 内的 .collect.guard 是常驻空文件，不要删除。拉取程序借助 SQLite 持有系统独占锁，进程退出自动释放。下次取得独占锁后清理未发布的专属临时文件。旧版 .collect.lock 仅在 Windows 启动脚本确认没有读写者且文件为空时回收。升级时确保旧任务已退出，再整组更新三个脚本。Windows PowerShell 5.1 的 Offsite.ps1 使用带 BOM 的 UTF-8。
- vault 中每个 .dnb 文件的原名参与认证，不要改名。私有目录只授权当前用户，key.dpapi 由 Windows 当前用户保护。仅复制密文或仅复制 key.dpapi 到另一台电脑都不足以恢复。换机或重装系统前在原账号完成恢复演练并在新机重新配置，验证成功再退役旧机。
- 该副本保护数据库。服务器上的 OAuth 加密密钥、站点配置与发布文件需按原有保护方式另行保管。不要复制真实凭据到测试目录。升级工具时先查任务空闲，只更新 scripts 及 server 中对应代码，保留整个 vault、key.dpapi 和 source.json。

## 隔离恢复

Windows 可选只读演练使用 Python 3.11+、pywin32、cryptography，需支持 sqlite3.deserialize。当前脚本仅处理小于 2 GiB 的单库，预留至少数倍可用内存。仅输出验证结果，未解密真实外部授权。

```powershell
python -I scripts/offsite-drill.py $root
```

实际恢复时先选取 vault 内完整文件名，在同一 Windows 用户下准备有访问控制的隔离目录。下方命令会产生明文数据库，只能写到全新目标，拒绝覆盖或带热日志的目标。预留两倍原库空间。另行核实授权密钥和回退方案，禁止直接覆盖在线库。

```powershell
powershell.exe -NoProfile -File "$root\scripts\Offsite.ps1" -Action recover -Archive $archiveName -Target $newAbsolutePath
```
