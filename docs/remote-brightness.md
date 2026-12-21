# 屏幕亮度：远程软件调光试验与回滚记录（2026-12-20）

> **当前状态：已回滚为原来的硬件亮度（WMI 内置屏 / DDC 外接屏），软件调光覆盖层已从构建中移除。**

## 之前为什么远程会提示无法调节

控制中心原始亮度链路只有硬件路径：

1. **WMI 内置屏亮度**：当前显示器被 `internalDisplay()` 识别为内置屏时读取/写入 `WmiSetBrightness`；
2. **DDC/CI 外接屏亮度**：其余显示器走 `MonitorFromWindow` + `GetNumberOfPhysicalMonitorsFromHMONITOR` + `GetMonitorBrightness/SetMonitorBrightness`。

远程主机使用虚拟显示器（本机为 GameViewer Virtual Display Adapter，激活时主显示器为 `\\.\DISPLAY9`）时，虚拟显示器不暴露 WMI/DDC 亮度接口，两条硬件路径都不可用，所以滑块被禁用并提示无法调节。这是硬件接口缺失，而不是控制中心本身故障。

## 2026-12-19 软件调光方案为何不理想

尝试过在远程/硬件不可用时自动切换为一个全屏点击穿透的半透明黑色分层窗口（`SetLayeredWindowAttributes` 调整 alpha），但实际使用反馈与代码行为表明它不适合作为默认亮度：

- **不省电**：软件调光只是把合成后的画面像素压暗，LCD 背光仍然全亮，功耗不会下降；
- **最大亮度不对应真实背光**：软件模式下界面显示 100% 只是隐藏覆盖层，并不会把物理屏 WMI/DDC 亮度设到最大。若此前真实硬件亮度低于最大（例如被旧设置保留在 85%/95%），界面显示 100% 时屏幕仍然偏暗，出现“拉到最大也没有之前亮”；
- 软件覆盖层把整个桌面（包括本程序控制中心自身）压暗，仅适合作为无硬件接口时的视觉权宜方案，不是真正的显示器亮度控制。

## 2026-12-20 回滚内容

- 删除 `native/software_brightness.inc` 及所有调用；`refreshQuick()` 亮度直接采用 `displayBrightness(monitorName)` 并写回 `quick["brightness"]`；
- `controlWrite("brightness", …)` 恢复给 C# 助手硬件通路（WMI/DDC），不再拦截为 UI 线程软件覆盖；
- 亮度滑块标签恢复为「亮度」；移除 `softwareBrightnessJustApplied` 的 `WM_ACTIVATE` 隐藏保护；
- `native/display_brightness.h` 移除 `remoteDisplaySession()` 进程探测与 `tlhelp32` 依赖；
- 移除主程序中的 `softwareDimWindow/softwareBrightnessActive/softwareBrightnessLevel/softwareBrightnessDisplay` 字段、启动时读取、退出销毁与状态转储；
- 从 `data/settings.json` 清理试验期间写入的 `softwareBrightness` 与 `softwareBrightnessMode` 键（不影响其他设置）。

## 回滚后的行为

- **本地内置屏 + WMI 可用**：滑块显示并读写真实硬件亮度；
- **外接屏 + DDC/CI 可用**：滑块显示并读写显示器硬件亮度；
- **当前显示器两条硬件接口都不可用**（例如远程虚拟显示器/部分虚拟显卡）：滑块禁用并提示无法调节，与之前版本一致；可在远程软件自身或系统显示设置中调整。
- 如果曾经在软件调光模式把滑块拉到最大，回滚后请以硬件模式重新拖动滑块到 100%，才会真正把物理屏背光设为最大。

## 验证

- 原生 `--self-test`：**116 项通过**。
- 最终正式版：`app/bin/DesktopVault.exe` SHA-256 `E95F45CD103F8139DD0B8F7C03E719ACA6324796232393E99AD15AAA805D9ECC`，PID 28976；重启后 `initialized=true, taskbarOnscreen=false, failures=0, gameMode=false`，`data/settings.json` 已无软件调光键，无残留覆盖层。
- 未提交 git。
