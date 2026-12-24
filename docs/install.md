# 安装与更新

从 [GitHub Release](https://github.com/ysppwn721/FreeDock-Desktop_Warehouse/releases/latest) 下载 `DesktopVault-v2.3.0-Setup-win-x64.exe`（尚未上传时，本地构建产物位于 `dist/`）。支持 Windows 11 x64；安装包无需管理员权限，默认安装到 `%LOCALAPPDATA%\Programs\DesktopVault`，创建开始菜单入口，可选创建桌面快捷方式。运行不需要 Electron、Node 或额外 VC 运行库，使用 Windows 自带 .NET Framework 助手。

程序未进行发布者代码签名。Release 同时提供 `DesktopVault-v2.3.0-SHA256SUMS.txt`，可用 `Get-FileHash <文件路径> -Algorithm SHA256` 核对安装包与便携 ZIP。

再次运行安装包可覆盖升级；安装程序只退出该安装目录中的桌面仓库及其助手，不按进程树结束从 Dock 打开的应用，不影响其它目录中的便携副本。文件替换前等待退出与系统恢复完成，失败时中止更新。

当前用户可在 Windows“已安装的应用”中卸载。卸载会在开始删除时正常退出本副本并恢复系统桌面，移除程序文件、快捷方式和本副本的开机启动项；保留 `data`、自定义图标和 `backups`，重装可继续使用。其它便携副本拥有的开机启动项不会由卸载程序删除。

## 从便携版迁移

安装版与便携版不自动合并配置。先从原便携版菜单退出，安装时取消完成页的“启动桌面仓库”，把原目录的整个 `data` 复制到安装目录；需要保留设置快照时同时复制 `backups`。随后从开始菜单启动安装版。原快捷方式指向的文件路径需仍然有效；只复制 settings.json 会丢失自定义图标图片。

免安装用户可继续使用 `DesktopVault-v2.3.0-native-win-x64.zip`，解压后双击 `启动.vbs`。切换目录前也先退出原副本，保留整个 `data`。便携包随附 `docs/themes.md`、`docs/plugins.md`、`docs/organize.md` 与 `tools/new-plugin.ps1`，可直接使用主题、插件与整理方案；主题文件、插件包、整理规则与撤销日志都在首次运行/使用时生成到安装或解压目录的 `data/` 下。

## 源码构建安装包

先按 README 编译正式的 `app/bin/DesktopVault.exe` 和 `DesktopIcons.exe`，安装 [Inno Setup](https://jrsoftware.org/isinfo.php) 6.5 或更新版本，运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/package-installer.ps1 -Compiler "C:\path\ISCC.exe"
```

脚本从 `app/package.json` 读取版本，以受限便携清单构建安装载荷，输出安装 EXE、便携 ZIP 和 SHA256SUMS 到 `dist`。可用 `DESKTOP_VAULT_ISCC` 环境变量指定编译器，不传参数时查找常见安装位置。编译器仅供开发，不随安装包分发。

`tools/installer-regression.ps1` 对安装包执行真实静默安装、运行中覆盖升级、卸载与重装测试，使用独立目录、安全实例和合成配置；检查 Windows 注册、快捷方式、原生文件校验、设置/图标/备份保留、启动项归属及禁止覆盖源码目录。测试临时占用本应用的安装登记项，检测到已有安装或同名开始菜单目录时会拒绝运行，不覆盖用户现有安装。
