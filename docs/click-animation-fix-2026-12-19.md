# Dock 点击失效与神奇动画触发不稳定修复（2026-12-19）

## 现象

- 点击 Dock 图标有时打不开/不切到目标页面。
- 神奇效果（最小化/恢复 Genie 动画）有时不播放，或出现打开、最小化来回跳的不稳定表现。

## 根因（代码审计）

1. **CS_DBLCLKS 双击被重复派发为多次点击**
   - `WNDCLASSEXW.style` 含 `CS_DBLCLKS`，一次双击的鼠标消息序列为 `DOWN → UP → DBLCLK → UP`。
   - `WM_LBUTTONDBLCLK` 无条件调用 `a.click(...,true)`；而 `click()` 中 Dock（kind=0）、顶部栏（kind=1）、预览/通知/弹层分支都**没有区分 `dbl`**。
   - 因此双击 Dock 图标会执行 `openDock()` **2~3 次**：第一次恢复/前置窗口，第二次看到已在 `GetForegroundWindow()` 就最小化并触发动画，最终 `UP` 又再触发一次 → 表现为“点不开/动画来回跳/闪一下”。
   - 同类问题也会让顶部栏/通知卡片/弹层双击触发两次 toggle。

2. **前台激活只调用一次 `SetForegroundWindow`，没有输入线程附加/助手兜底**
   - 旧 `focus()` 仅 `SetWindowPos(...NOACTIVATE) + SetForegroundWindow(h)`。
   - Dock 是 `WS_EX_NOACTIVATE` 窗口，不保证拿到前台锁；恢复完成后若 `SetForegroundWindow` 被 Windows 拒绝，窗口状态已恢复但留在后台，用户看到的就是“点了没反应/打不开页面”。动画交接轮询 1.8 秒后才放弃，也表现为动画不稳定/延迟。

3. **恢复/动画交接的提前返回分支未兜底**
   - `restore()` 的异步截图回调若发现窗口已被其它路径恢复（`!IsIconic(h)`），原来直接 `return`，不会把窗口前置。
   - `animationTick` 发现在动画完成前窗口已经“显示但非前台”时，`finishAnimation(); return;` 同样不调用 `focus(h)`，留下已恢复但在后台的窗口。

## 修复

### 双击/多次快速点击保护（`native/main.cpp`）

- 新增 `ignoreDoubleRelease` 状态。
- `WM_LBUTTONDOWN` 清除该状态；`WM_LBUTTONUP` 若该状态为真则清除并直接返回。
- `WM_LBUTTONDBLCLK`：
  - `launchpad`：保留原 `appIgnoreRelease` 行为；
  - 需要双击语义的窗口（桌面仓库/文件夹堆栈 kind=2/4、托盘 kind=10）：保留原双击分发；
  - Dock(kind0)、顶部栏(kind1)、预览、通知、通知中心、剪贴板、控制中心、日历、总览、资源等：忽略 `WM_LBUTTONDBLCLK` 并设 `ignoreDoubleRelease=true`，吞掉与之配对的最后一个 `WM_LBUTTONUP`。
- 结果：一次双击 Dock 图标只按一次单击动作处理；快速连点不会先恢复再立刻最小化或重复触发动画；Dock 中键、右键、Shift+点击、拖动排序、启动台/仓库双击打开等原有语义不变。

### 可靠前台激活（`native/main.cpp::focus`）

- 恢复最小化后先 `ShowWindowAsync(SW_RESTORE)`；已在前台则直接返回。
- 获取当前前台线程与目标窗口线程，调用 `SetForegroundWindow` 前用 `AttachThreadInput(cur, foregroundThread, true)` 与目标线程附加（去重），调用后立即反向分离；同时 `SetWindowPos(HWND_TOP, NOACTIVATE)` 提升 Z 序。
- 若仍未成为前台：异步通过现有 worker 调用 C# 助手 `focus <hwnd>`（助手 `FocusWindow` 自身带 UIA 激活/线程附加兜底），同一 hwnd 400ms 内不重复排队，并调用 `refreshTasks()`。
- `animation.inc` 中恢复交接轮询与 1.8 秒兜底路径改为统一调用 `focus(h)`，不再手写裸 `SetForegroundWindow`。

### 动画交接提前返回补齐（`native/animation.inc`）

- `restore()` 的截图回调：若 `!IsIconic(h)`（窗口已被其它路径恢复）→ `focus(h); refreshTasks(); return;`，不再静默放弃。
- `animationTick`：动画期间目标窗口已显示但非前台/未等待 → `finishAnimation(); focus(h); refreshTasks(); return;`，确保隐藏飞行覆盖层后实际窗口进入前台。
- 保留捕获失败直接 `focus(h)`、屏幕外/捕获排除窗口直接恢复、挂起/远控/关闭等跳过动画的既有安全分支。

## 验证

- 最终构建：`app/bin/DesktopVault.exe` SHA-256 `9C80D89B7D738CD9438A9E4A55D242F612D74A112F694EAD02A4B0E0E382D602`，PID 40988；`initialized=true, taskbarOnscreen=false, failures=0, gameMode=false`。
- `--self-test`：**116 项通过**。
- `native-regression.ps1 -NativeExe app\bin\DesktopVault-next.exe -PreviewOnly`：单元自检 116 项 + **Preview 19 passed / 0 failed**（含预览保持、最小化源、预览关闭移交等）。
- `native-regression.ps1 -NativeExe app\bin\DesktopVault-next.exe -SequenceOnly`：单元自检 116 项 + **Sequence 31 passed / 0 failed**（含恢复不重绘、无帧直接恢复、Dock 正常退出等）。
- 本轮临时脚本已清理；未提交 git。

## 说明

- 本修复的重点是消除重复 `openDock` 派发与前台锁失败后的无兜底，不改变动画视觉风格和时长，也不绕过 Windows 对挂起窗口/受保护窗口的安全限制；若目标程序处于挂起、UAC 保护或拒绝激活状态，仍会按既有策略尽量提示或直接显示。
- 助手 `focus` 兜底与 `AttachThreadInput` 仅影响本应用已获点击请求的目标窗口，且分离线程输入、异步执行不阻塞 UI；对同一窗口 400ms 内的重复失败不重复入队。
