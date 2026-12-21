using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

// 桌面仓库 · 桌面图标显隐助手
// 用法一（DLL，推荐）：PowerShell 中 Add-Type -Path DesktopIcons.dll 后调用 [DesktopIcons]::Apply('hide')
// 用法二（exe）：DesktopIcons.exe hide|show|query|debug
// 输出：HIDDEN | SHOWN | NOTFOUND | BADMODE
public static partial class DesktopIcons
{
    private static bool trayPopupHidden;
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindowEx(IntPtr hParent, IntPtr hChildAfter, string lpClassName, string lpWindowName);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern uint ExtractIconEx(string file, int index, IntPtr[] large, IntPtr[] small, uint count);

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr tokenHandle, int tokenInformationClass, IntPtr tokenInformation, int tokenInformationLength, out int returnLength);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr stringSid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr handle);

    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint TOKEN_QUERY = 0x0008;
    private const int TokenIntegrityLevel = 25;

    private static string IntegrityOfProcess(IntPtr processHandle)
    {
        IntPtr token;
        if (!OpenProcessToken(processHandle, TOKEN_QUERY, out token))
        {
            return "tokenErr=" + Marshal.GetLastWin32Error();
        }
        try
        {
            int needed;
            GetTokenInformation(token, TokenIntegrityLevel, IntPtr.Zero, 0, out needed);
            if (needed <= 0) return "queryErr=" + Marshal.GetLastWin32Error();
            IntPtr buffer = Marshal.AllocHGlobal(needed);
            try
            {
                if (!GetTokenInformation(token, TokenIntegrityLevel, buffer, needed, out needed))
                {
                    return "getErr=" + Marshal.GetLastWin32Error();
                }
                IntPtr sid = Marshal.ReadIntPtr(buffer);
                IntPtr strSid;
                string sidText = "?";
                if (ConvertSidToStringSid(sid, out strSid))
                {
                    sidText = Marshal.PtrToStringUni(strSid);
                    LocalFree(strSid);
                }
                int rid = 0;
                if (sidText != "?")
                {
                    string[] parts = sidText.Split('-');
                    int.TryParse(parts[parts.Length - 1], out rid);
                }
                string level = rid == 0x1000 ? "Low" : rid == 0x2000 ? "Medium" : rid == 0x3000 ? "High" : rid == 0x4000 ? "System" : ("RID" + rid);
                return level + "(" + sidText + ")";
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
        finally
        {
            CloseHandle(token);
        }
    }

    private static IntPtr FindDesktopListView()
    {
        IntPtr def = IntPtr.Zero;
        IntPtr progman = FindWindow("Progman", null);
        if (progman != IntPtr.Zero)
        {
            def = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
        }
        if (def == IntPtr.Zero)
        {
            IntPtr worker = IntPtr.Zero;
            while (true)
            {
                worker = FindWindowEx(IntPtr.Zero, worker, "WorkerW", null);
                if (worker == IntPtr.Zero) break;
                IntPtr candidate = FindWindowEx(worker, IntPtr.Zero, "SHELLDLL_DefView", null);
                if (candidate != IntPtr.Zero) { def = candidate; break; }
            }
        }
        if (def == IntPtr.Zero) return IntPtr.Zero;
        return FindWindowEx(def, IntPtr.Zero, "SysListView32", null);
    }

    /// <summary>DLL 入口：PowerShell 调用，返回 HIDDEN / SHOWN / NOTFOUND / BADMODE</summary>
    public static string Apply(string mode)
    {
        string m = (mode ?? "query").ToLowerInvariant();
        IntPtr listView = FindDesktopListView();
        if (listView == IntPtr.Zero) return "NOTFOUND";

        if (m == "hide") ShowWindow(listView, 0);
        else if (m == "show") ShowWindow(listView, 5);
        else if (m != "query") return "BADMODE";

        bool after = IsWindowVisible(listView);
        if (m == "hide" && after) return "FAILED";
        if (m == "show" && !after) return "FAILED";
        return after ? "SHOWN" : "HIDDEN";
    }

    /// <summary>诊断：自身与目标窗口的完整性级别、ShowWindow 返回码</summary>
    public static string Diagnose()
    {
        IntPtr listView = FindDesktopListView();
        StringBuilder sb = new StringBuilder();
        sb.Append("ptrSize=").Append(IntPtr.Size).Append(" pid=").Append(Process.GetCurrentProcess().Id);
        sb.Append(" selfIL=").Append(IntegrityOfProcess(Process.GetCurrentProcess().Handle));
        if (listView == IntPtr.Zero) { sb.Append(" NOTFOUND"); return sb.ToString(); }
        uint pid;
        GetWindowThreadProcessId(listView, out pid);
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        sb.Append(" targetPid=").Append(pid).Append(" targetIL=").Append(h == IntPtr.Zero ? "openErr" : IntegrityOfProcess(h));
        if (h != IntPtr.Zero) CloseHandle(h);
        sb.Append(" hwnd=0x").Append(listView.ToInt64().ToString("X"));
        bool r = ShowWindow(listView, 0);
        int err = Marshal.GetLastWin32Error();
        sb.Append(" hideRet=").Append(r).Append(" err=").Append(err);
        System.Threading.Thread.Sleep(400);
        sb.Append(" visible=").Append(IsWindowVisible(listView));
        ShowWindow(listView, 5);
        return sb.ToString();
    }

    /// <summary>任务栏显隐（面板打开时隐藏，关闭/退出恢复）</summary>
    public static string ApplyTaskbar(string mode)
    {
        string m = (mode ?? "query").ToLowerInvariant();
        IntPtr tray = FindTrayWin();
        if (tray == IntPtr.Zero) return "NOTFOUND";
        bool pinVisible = m == "restore-visible";
        if (pinVisible) m = "show";

        if (m == "hide") {
            // Hiding Shell_TrayWnd alone leaves its AppBar reservation behind;
            // Explorer also restores that reservation after SPI_SETWORKAREA.
            // Preserve the user's state, then let Explorer release it itself.
            RememberWorkArea();
            SetTaskbarAutoHide(tray, true);
            ShowWindow(tray, 0);
        }
        else if (m == "show") {
            SetTaskbarAutoHide(tray, false, pinVisible);
            bool autoHide = !pinVisible && (GetAppBarState(tray) & 1u) != 0;
            var wait = Stopwatch.StartNew();
            do {
                ShowWindowAsync(tray, SwShowNa);
                Pause(60);
                if (IsWindowVisible(tray) && (autoHide || !TaskbarOffscreen(tray))) break;
            } while (wait.ElapsedMilliseconds < 1800);
            if (!IsWindowVisible(tray) || (!autoHide && TaskbarOffscreen(tray))) return "FAILED";
        }
        else if (m != "query") return "BADMODE";

        // 多显示器副任务栏（只处理 Explorer 自己的窗口）
        uint trayPid;
        GetWindowThreadProcessId(tray, out trayPid);
        EnumWindows((hwnd, state) => {
            uint ownerPid;
            GetWindowThreadProcessId(hwnd, out ownerPid);
            if (ownerPid != trayPid) return true;
            var name = new StringBuilder(128);
            GetClassName(hwnd, name, name.Capacity);
            if (name.ToString() == "Shell_SecondaryTrayWnd") {
                if (m == "hide") ShowWindowAsync(hwnd, SwHide);
                else if (m == "show") ShowWindowAsync(hwnd, SwShowNa);
            }
            return true;
        }, IntPtr.Zero);

        bool after = IsWindowVisible(tray);
        if (m == "hide") {
            if (IsWindowVisible(tray)) {
            // ShowWindow posts to Explorer's UI thread. Wait for the visibility
            // flip and re-send the hide until it lands, so HIDDEN is a truthful
            // reply to the native side instead of a short-lived false failure.
            var settle = Stopwatch.StartNew();
            int hiddenStreak = 0;
            do {
                if (IsWindowVisible(tray)) { hiddenStreak = 0; ShowWindowAsync(tray, SwHide); }
                else if (++hiddenStreak >= 4) break;
                Pause(20);
            } while (settle.ElapsedMilliseconds < 900);
            }
            after = IsWindowVisible(tray);
            if (after) return "FAILED";
        }
        if (m == "hide" && after) return "FAILED";
        if (m == "show" && !after) return "FAILED";

        // 自动隐藏（或只露 2px 的收回位）的任务栏 IsWindowVisible 仍然是 true —— 窗口只是
        // 被滑到了屏幕外面。只按可见性判断，上层每 10 秒的「任务栏被改回来就重新隐藏」自愈
        // 就会一直触发：每次都重设工作区 + 重新 ShowWindow(0)，桌面跟着抖，Dock 也跟着跳。
        // 所以 query 必须按几何位置判断真实状态。
        if (m == "query" && after && TaskbarOffscreen(tray)) return "HIDDEN";

        // 任务栏隐藏后把"工作区"扩到整屏，否则最大化窗口底部仍留一条
        if (m == "hide") ApplyWorkArea("full");
        else if (m == "show") {
            if (ApplyWorkArea(pinVisible ? "visible" : "normal") == "FAILED") return "FAILED";
            try { File.Delete(TaskbarStateFile()); } catch { }
        }

        return after ? "SHOWN" : "HIDDEN";
    }

    // 任务栏窗口整块滑到屏幕外（自动隐藏的收回位）时返回 true。
    // 注意 IsWindowVisible 对它仍然是 true —— 收起 ≠ 不可见，必须看几何位置。
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    private static bool TaskbarOffscreen(IntPtr tray)
    {
        NATIVE_RECT r;
        if (!GetWindowRect(tray, out r)) return false;
        var info = new SHELL_MONITORINFO { Size = Marshal.SizeOf(typeof(SHELL_MONITORINFO)) };
        if (!GetMonitorInfo(MonitorFromWindow(tray, 2), ref info)) return false;
        // Use the taskbar's own monitor, not the primary screen metrics: on a
        // secondary monitor (or vertical taskbar) the old GetSystemMetrics test
        // declared a fully visible taskbar "offscreen".
        NATIVE_RECT mon = info.Monitor;
        long left = Math.Max(r.Left, mon.Left), top = Math.Max(r.Top, mon.Top);
        long right = Math.Min(r.Right, mon.Right), bottom = Math.Min(r.Bottom, mon.Bottom);
        long visibleW = right - left, visibleH = bottom - top;
        if (visibleW <= 0 || visibleH <= 0) return true;
        // Auto-hide leaves a 2-DIP activation strip at the edge. At 250% DPI that
        // strip is 5 px thick; compare the short axis against a DPI-scaled margin.
        double scale = 1.0;
        uint dpi = GetDpiForWindow(tray);
        if (dpi >= 96) scale = dpi / 96.0;
        int minThickness = Math.Max(6, (int)Math.Round(8.0 * scale));
        bool horizontal = (r.Right - r.Left) >= (r.Bottom - r.Top);
        return (horizontal ? visibleH : visibleW) < minThickness;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct APPBARDATA {
        public uint cbSize;
        public IntPtr hWnd;
        public uint uCallbackMessage;
        public uint uEdge;
        public NATIVE_RECT rc;
        public IntPtr lParam;
    }
    [DllImport("shell32.dll")]
    private static extern UIntPtr SHAppBarMessage(uint message, ref APPBARDATA data);

    private static string TaskbarStateFile() {
        return Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "data", "tmp", "taskbar-appbar-state.txt"));
    }

    private static void SetTaskbarAutoHide(IntPtr tray, bool hide, bool pinVisible=false) {
        var data = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = tray };
        uint current = (uint)SHAppBarMessage(4, ref data).ToUInt64(); // ABM_GETSTATE
        string file = TaskbarStateFile();
        if (hide) {
            if (!File.Exists(file)) {
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                File.WriteAllText(file, current.ToString());
            }
            data.lParam = new IntPtr(current | 1); // ABS_AUTOHIDE, keep other flags
        } else {
            uint original = current;
            if (File.Exists(file)) { uint saved; if (uint.TryParse(File.ReadAllText(file), out saved)) original = saved; }
            data.lParam = new IntPtr(pinVisible ? original & ~1u : original);
        }
        // Reapplying the same AppBar state still makes Explorer recalculate
        // reservations and animate. Recovery must not restart that transition.
        if (data.lParam.ToInt64() != current) SHAppBarMessage(10, ref data); // ABM_SETSTATE
    }

    public static string WorkAreaState() {
        NATIVE_RECT rect = new NATIVE_RECT();
        if (!SystemParametersInfo(0x0030, 0, ref rect, 0)) return "ERROR";
        var data = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = FindTrayWin() };
        uint state = (uint)SHAppBarMessage(4, ref data).ToUInt64();
        return "{\"width\":" + GetSystemMetrics(0) + ",\"height\":" + GetSystemMetrics(1) +
            ",\"left\":" + rect.Left + ",\"top\":" + rect.Top + ",\"right\":" + rect.Right + ",\"bottom\":" + rect.Bottom +
            ",\"topbarInset\":" + TopbarInset() + ",\"autoHide\":" + ((state & 1) != 0 ? "true" : "false") + ",\"state\":" + state + "}";
    }

    // ---------------------------------------------------------------- 工作区

    [StructLayout(LayoutKind.Sequential)]
    private struct NATIVE_RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SystemParametersInfo(uint uiAction, uint uiParam, ref NATIVE_RECT pvParam, uint fWinIni);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out NATIVE_RECT lpRect);

    private const uint SPI_SETWORKAREA = 0x002F;
    private const uint SPIF_SENDCHANGE = 0x02;

    private static string WorkAreaStateFile()
    {
        return Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "data", "tmp", "taskbar-workarea.txt"));
    }

    // Save before changing AppBar state, without broadcasting a temporary full
    // work area first. That broadcast used to resize maximized apps twice.
    private static void RememberWorkArea()
    {
        string file = WorkAreaStateFile();
        if (File.Exists(file)) return;
        NATIVE_RECT original;
        if (!TryGetWorkArea(out original)) return;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            File.WriteAllText(file, string.Join(",", new int[] {
                GetSystemMetrics(0), GetSystemMetrics(1), original.Left, original.Top, original.Right, original.Bottom }));
        }
        catch { }
    }

    /// <summary>full = 整块屏幕（任务栏隐藏时）；normal = 屏幕减去任务栏高度</summary>
    public static string ApplyWorkArea(string mode)
    {
        int width = GetSystemMetrics(0);   // SM_CXSCREEN
        int height = GetSystemMetrics(1);  // SM_CYSCREEN
        if (width <= 0 || height <= 0) return "FAILED";

        NATIVE_RECT rect = new NATIVE_RECT { Left = 0, Top = 0, Right = width, Bottom = height };
        string savedFile = WorkAreaStateFile();
        if (mode == "full") RememberWorkArea();
        if (mode != "full")
        {
            bool restored = false;
            try {
                string[] parts = File.ReadAllText(savedFile).Split(',');
                if (parts.Length == 6 && int.Parse(parts[0]) == width && int.Parse(parts[1]) == height) {
                    rect = new NATIVE_RECT { Left = int.Parse(parts[2]), Top = int.Parse(parts[3]), Right = int.Parse(parts[4]), Bottom = int.Parse(parts[5]) };
                    restored = true;
                }
            } catch { }
            IntPtr tray = FindTrayWin();
            NATIVE_RECT trayRect;
            if ((!restored || mode == "visible") && tray != IntPtr.Zero && GetWindowRect(tray, out trayRect))
            {
                if (trayRect.Right - trayRect.Left >= trayRect.Bottom - trayRect.Top) {
                    if (trayRect.Top > height / 2) rect.Bottom = trayRect.Top;
                    else rect.Top = trayRect.Bottom;
                } else {
                    if (trayRect.Left > width / 2) rect.Right = trayRect.Left;
                    else rect.Left = trayRect.Right;
                }
            }
        }

        rect.Top = Math.Max(rect.Top, TopbarInset());
        NATIVE_RECT current;
        bool same = TryGetWorkArea(out current) && current.Left == rect.Left && current.Top == rect.Top
            && current.Right == rect.Right && current.Bottom == rect.Bottom;
        bool ok = same || SystemParametersInfo(SPI_SETWORKAREA, 0, ref rect, SPIF_SENDCHANGE);
        if (ok && mode != "full") { try { File.Delete(savedFile); } catch { } }
        return ok ? (mode == "full" ? "FULL" : "NORMAL") : "FAILED";
    }

    // The reservation belongs to the native topbar HWND. Explorer removes the
    // AppBar automatically if that window dies; the file only lets the other
    // helper processes preserve its inset during taskbar/notification work.
    private static string TopbarStateFile() {
        return Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "data", "tmp", "topbar-appbar.txt"));
    }
    private static string GenieTransitionStateFile(int parentId) {
        return Path.Combine(Path.GetDirectoryName(TopbarStateFile()), "genie-transition-" + parentId + ".txt");
    }
    private static void RestoreGenieTransition(int parentId) {
        string file = GenieTransitionStateFile(parentId);
        try {
            string[] parts = File.ReadAllText(file).Split(',');
            IntPtr hwnd = new IntPtr(long.Parse(parts[0]));
            uint pid; GetWindowThreadProcessId(hwnd, out pid);
            if (IsWindow(hwnd) && pid == uint.Parse(parts[1])) {
                int enabled = 0; DwmSetWindowAttribute(hwnd, 3, ref enabled, 4);
            }
        } catch { }
        try { File.Delete(file); } catch { }
    }
    private static int TopbarInset() {
        try {
            string[] p = File.ReadAllText(TopbarStateFile()).Split(',');
            IntPtr hwnd = new IntPtr(long.Parse(p[0]));
            uint pid; GetWindowThreadProcessId(hwnd, out pid);
            if (p.Length == 4 && IsWindow(hwnd) && pid == uint.Parse(p[1]) && int.Parse(p[3]) == GetSystemMetrics(0))
                return Math.Max(0, Math.Min(160, int.Parse(p[2])));
        } catch { }
        return 0;
    }
    private static string TopbarRegistryFile() { return Path.Combine(Path.GetDirectoryName(TopbarStateFile()), "topbar-appbars.txt"); }
    private static List<string> ReadTopbars() {
        var rows = new List<string>();
        try { rows.AddRange(File.ReadAllLines(TopbarRegistryFile())); } catch { }
        try { string primary = File.ReadAllText(TopbarStateFile()); string id = primary.Split(',')[0]; rows.RemoveAll(r => r.Split(',')[0] == id); rows.Add(primary); } catch { }
        return rows;
    }
    public static string TopbarReserve(string[] args) {
        if (args.Length != 3) return "BADARGS";
        long value; int height;
        if (!long.TryParse(args[1], out value) || !int.TryParse(args[2], out height) || height < 16 || height > 160) return "BADARGS";
        IntPtr hwnd = new IntPtr(value); if (!IsWindow(hwnd)) return "NOWINDOW";
        var monitor = new SHELL_MONITORINFO { Size = Marshal.SizeOf(typeof(SHELL_MONITORINFO)) };
        if (!GetMonitorInfo(MonitorFromWindow(hwnd, 2), ref monitor)) return "NOMONITOR";
        var rows = ReadTopbars(); uint ownerPid; GetWindowThreadProcessId(hwnd, out ownerPid);
        string old = rows.Find(r => r.StartsWith(value + ",")); bool registered = false;
        if (old != null) { var p = old.Split(','); registered = p.Length >= 4 && p[1] == ownerPid.ToString(); }
        var data = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = hwnd,
            uCallbackMessage = 0xB120, uEdge = 1, rc = monitor.Monitor };
        data.rc.Bottom = data.rc.Top + height;
        bool added = SHAppBarMessage(0, ref data) != UIntPtr.Zero;
        if (!registered && !added) return "DENIED";
        SHAppBarMessage(2, ref data); data.rc.Bottom = data.rc.Top + height;
        string next = value + "," + ownerPid + "," + data.rc.Bottom + "," + (monitor.Monitor.Right - monitor.Monitor.Left);
        if ((monitor.Flags & 1) == 0) next += "," + monitor.Monitor.Left + "," + monitor.Monitor.Top;
        rows.RemoveAll(r => r.StartsWith(value + ",")); rows.Add(next);
        Directory.CreateDirectory(Path.GetDirectoryName(TopbarStateFile())); File.WriteAllLines(TopbarRegistryFile(), rows.ToArray());
        if ((monitor.Flags & 1) != 0) File.WriteAllText(TopbarStateFile(), next);
        // Publish the inset before Explorer sends synchronous work-area callbacks.
        if (old != next || added) SHAppBarMessage(3, ref data);
        return "{\"ok\":true,\"left\":" + data.rc.Left + ",\"top\":" + data.rc.Top + ",\"right\":" + data.rc.Right + ",\"bottom\":" + data.rc.Bottom + "}";
    }
    public static string TopbarRelease() { return TopbarRelease(null); }
    public static string TopbarRelease(string target) {
        var keep = new List<string>();
        foreach (string row in ReadTopbars()) {
            try {
                string[] p = row.Split(','); if (p.Length < 4) continue;
                if (target != null && p[0] != target) { keep.Add(row); continue; }
                var data = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = new IntPtr(long.Parse(p[0])) };
                uint pid; GetWindowThreadProcessId(data.hWnd, out pid);
                if (IsWindow(data.hWnd) && pid == uint.Parse(p[1])) SHAppBarMessage(1, ref data);
            } catch { }
        }
        try {
            if (keep.Count == 0) File.Delete(TopbarRegistryFile()); else File.WriteAllLines(TopbarRegistryFile(), keep.ToArray());
            if (target == null || File.ReadAllText(TopbarStateFile()).StartsWith(target + ",")) File.Delete(TopbarStateFile());
        } catch { }
        return "OK";
    }

    /// <summary>模拟按一下 Win 键，打开/关闭开始菜单（任务栏被隐藏时仍可用）</summary>
    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    public static string ToggleStartMenu()
    {
        const byte VK_LWIN = 0x5B;
        const uint KEYUP = 0x0002;
        keybd_event(VK_LWIN, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(40);
        keybd_event(VK_LWIN, 0, KEYUP, UIntPtr.Zero);
        return "OK";
    }

    // ---------------------------------------------------------------- 激活已运行的应用

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();


    private const uint GW_OWNER = 4;
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TOOLWINDOW = 0x00000080;

    /// <summary>把该 exe 已运行的窗口带到前台；未运行/无窗口返回 NOTFOUND / NOWINDOW</summary>
    public static string Activate(string exePath)
    {
        if (string.IsNullOrWhiteSpace(exePath)) return "BADPATH";
        string full;
        try { full = Path.GetFullPath(exePath); } catch { return "BADPATH"; }
        if (!File.Exists(full)) return "BADPATH";

        var pids = new HashSet<uint>();
        string name = Path.GetFileNameWithoutExtension(full);
        foreach (var process in Process.GetProcessesByName(name))
        {
            try
            {
                string module = process.MainModule != null ? process.MainModule.FileName : null;
                if (module != null && string.Equals(Path.GetFullPath(module), full, StringComparison.OrdinalIgnoreCase))
                {
                    pids.Add((uint)process.Id);
                }
            }
            catch { /* 权限不足的进程跳过 */ }
            finally { process.Dispose(); }
        }
        if (pids.Count == 0) return "NOTFOUND";

        IntPtr best = IntPtr.Zero;
        int bestPriority = -1;
        EnumWindows((hWnd, lParam) =>
        {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (!pids.Contains(pid)) return true;
            if (GetWindow(hWnd, GW_OWNER) != IntPtr.Zero) return true;
            if ((GetWindowLong(hWnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0) return true;
            if (GetWindowTextLength(hWnd) == 0) return true;
            NATIVE_RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            long area = (long)(rect.Right - rect.Left) * (rect.Bottom - rect.Top);
            if (area <= 0) return true;
            bool visible = IsWindowVisible(hWnd);
            // Hidden windows belong to the app's tray/background lifecycle.
            // Forcing ShowWindow here bypasses Electron's internal visible state.
            if (!visible && !IsIconic(hWnd)) return true;
            // EnumWindows follows top-to-bottom Z order. Prefer the frontmost
            // usable window instead of the largest window, which often keeps
            // selecting the same QQ account in multi-login sessions.
            int priority = visible && !IsIconic(hWnd) ? 2 : (visible ? 1 : 0);
            if (best == IntPtr.Zero || priority > bestPriority)
            {
                best = hWnd;
                bestPriority = priority;
            }
            return priority < 2;
        }, IntPtr.Zero);

        if (best == IntPtr.Zero) return "NOWINDOW";
        string focused = FocusWindow(best.ToInt64().ToString());
        return focused == "OK" ? "ACTIVATED" : focused;
    }

    private static HashSet<uint> PidsForExe(string full)
    {
        var pids = new HashSet<uint>();
        string name = Path.GetFileNameWithoutExtension(full);
        foreach (var process in Process.GetProcessesByName(name))
        {
            try
            {
                string module = process.MainModule != null ? process.MainModule.FileName : null;
                if (module != null && string.Equals(Path.GetFullPath(module), full, StringComparison.OrdinalIgnoreCase))
                {
                    pids.Add((uint)process.Id);
                }
            }
            catch { /* 权限不足的进程跳过 */ }
            finally { process.Dispose(); }
        }
        return pids;
    }

    private static string JsonEscape(string value)
    {
        var sb = new StringBuilder(value.Length + 8);
        foreach (char c in value)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    // 非 ASCII 一律转 \uXXXX：调用方（node/PowerShell）读取时不会受控制台代码页影响
                    if (c < 0x20 || c > 0x7E) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }

    /// <summary>列出该 exe 的顶层窗口，JSON 数组：[{h,t,v,m}]</summary>
    public static string ListWindows(string exePath)
    {
        if (string.IsNullOrWhiteSpace(exePath)) return "[]";
        string full;
        try { full = Path.GetFullPath(exePath); } catch { return "[]"; }
        if (!File.Exists(full)) return "[]";
        var pids = PidsForExe(full);
        if (pids.Count == 0) return "[]";

        var rows = new List<string>();
        var seen = new HashSet<long>();
        var appIds = new Dictionary<uint, string>();
        EnumWindows((hWnd, lParam) =>
        {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (!pids.Contains(pid)) return true;
            if (GetWindow(hWnd, GW_OWNER) != IntPtr.Zero) return true;
            if ((GetWindowLong(hWnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0) return true;
            if (GetWindowTextLength(hWnd) == 0) return true;
            var text = new StringBuilder(512);
            GetWindowText(hWnd, text, text.Capacity);
            string title = text.ToString();
            if (title == "Default IME" || title == "MSCTFIME UI" || title == "Program Manager") return true;
            NATIVE_RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            if (rect.Right - rect.Left <= 0 || rect.Bottom - rect.Top <= 0) return true;
            long handle = hWnd.ToInt64();
            if (!seen.Add(handle)) return true;
            bool visible = IsWindowVisible(hWnd);
            bool minimized = IsIconic(hWnd);
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            bool zoomed = IsZoomed(hWnd);
            bool active = GetForegroundWindow() == hWnd;
            string appId;
            if (!appIds.TryGetValue(pid, out appId)) {
                IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
                try { appId = ProcessApplicationId(process); } finally { if (process != IntPtr.Zero) CloseHandle(process); }
                appIds[pid] = appId;
            }
            rows.Add("{\"h\":" + handle + ",\"t\":\"" + JsonEscape(title) + "\",\"appId\":\"" + JsonEscape(appId) + "\",\"v\":" + (visible ? "true" : "false") + ",\"m\":" + (minimized ? "true" : "false") + ",\"a\":" + (active ? "true" : "false") + ",\"z\":" + (zoomed ? "true" : "false") + ",\"w\":" + width + ",\"h2\":" + height + "}");
            return true;
        }, IntPtr.Zero);

        return "[" + string.Join(",", rows) + "]";
    }

    /// <summary>聚焦指定 hwnd</summary>
    public static string FocusWindow(string handleText)
    {
        long value;
        if (!long.TryParse(handleText, out value)) return "BADHANDLE";
        IntPtr hWnd = new IntPtr(value);
        if (!IsWindow(hWnd)) return "NOWINDOW";
        // Already visible windows only need foreground activation. Avoid a
        // redundant ShowWindow call altering Explorer's just-created window.
        if (IsIconic(hWnd)) ShowWindowAsync(hWnd, 9);
        else if (!IsWindowVisible(hWnd)) return "HIDDEN";
        if (GetForegroundWindow() != hWnd)
        {
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
            if (GetForegroundWindow() != hWnd)
            {
                uint targetPid;
                uint foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out targetPid);
                uint targetThread = GetWindowThreadProcessId(hWnd, out targetPid);
                uint helperThread = GetCurrentThreadId();
                if (foregroundThread != 0 && targetThread != 0)
                {
                    // The caller is this helper, not either application's UI thread.
                    // Linking only foreground <-> target leaves the caller outside
                    // both input queues and makes activation depend on recent focus.
                    bool foregroundAttached = foregroundThread != helperThread && AttachThreadInput(helperThread, foregroundThread, true);
                    bool targetAttached = targetThread != helperThread && targetThread != foregroundThread && AttachThreadInput(helperThread, targetThread, true);
                    try
                    {
                        BringWindowToTop(hWnd);
                        SetForegroundWindow(hWnd);
                    }
                    finally
                    {
                        if (targetAttached) AttachThreadInput(helperThread, targetThread, false);
                        if (foregroundAttached) AttachThreadInput(helperThread, foregroundThread, false);
                    }
                }
            }
        }
        for (int attempt = 0; attempt < 12 && GetForegroundWindow() != hWnd; attempt++)
            System.Threading.Thread.Sleep(20);
        return GetForegroundWindow() == hWnd ? "OK" : "DENIED";
    }

    /// <summary>向指定窗口发 WM_CLOSE</summary>
    public static string CloseWindow(string handleText)
    {
        long value;
        if (!long.TryParse(handleText, out value)) return "BADHANDLE";
        IntPtr hWnd = new IntPtr(value);
        if (!IsWindow(hWnd)) return "NOWINDOW";
        return PostMessage(hWnd, 0x0010, IntPtr.Zero, IntPtr.Zero) ? "OK" : "DENIED";
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetApplicationUserModelId(IntPtr process, ref uint length, StringBuilder appId);
    private static string ProcessApplicationId(IntPtr process) {
        if (process == IntPtr.Zero) return "";
        uint length = 512;
        var buffer = new StringBuilder((int)length);
        return GetApplicationUserModelId(process, ref length, buffer) == 0 ? buffer.ToString() : "";
    }
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    private static bool IsVaultWindow(IntPtr hwnd) {
        uint pid; GetWindowThreadProcessId(hwnd, out pid);
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (process == IntPtr.Zero) return false;
        try {
            var buffer = new StringBuilder(32768); int length = buffer.Capacity;
            return QueryFullProcessImageName(process, 0, buffer, ref length)
                && string.Equals(Path.GetFullPath(buffer.ToString()), Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "runtime", "electron", "electron.exe")), StringComparison.OrdinalIgnoreCase);
        } finally { CloseHandle(process); }
    }

    // Query all real task windows in a single process, instead of polling each shortcut.
    public static string TaskWindows()
    {
        var rows = new List<string>();
        var paths = new Dictionary<uint, string>();
        var appIds = new Dictionary<uint, string>();
        IntPtr foreground = GetForegroundWindow();
        EnumWindows((hwnd, state) => {
            if (!IsWindowVisible(hwnd) && !IsIconic(hwnd)) return true;
            int style = GetWindowLong(hwnd, GWL_EXSTYLE);
            if ((style & WS_EX_TOOLWINDOW) != 0 || (style & 0x08000000) != 0) return true;
            if (GetWindow(hwnd, GW_OWNER) != IntPtr.Zero && (style & 0x00040000) == 0) return true;
            int cloaked;
            if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
            var title = new StringBuilder(1024);
            GetWindowText(hwnd, title, title.Capacity);
            if (title.Length == 0 || title.ToString() == "Program Manager") return true;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            string exe;
            if (!paths.TryGetValue(pid, out exe)) {
                exe = "";
                string appId = "";
                IntPtr process = OpenProcess(0x1000, false, pid);
                if (process != IntPtr.Zero) {
                    try {
                        var buffer = new StringBuilder(32768);
                        int length = buffer.Capacity;
                        if (QueryFullProcessImageName(process, 0, buffer, ref length)) exe = buffer.ToString();
                        appId = ProcessApplicationId(process);
                    } finally { CloseHandle(process); }
                }
                paths[pid] = exe;
                appIds[pid] = appId;
            }
            if (exe.Length == 0 || string.Equals(Path.GetFileName(exe), "dwm.exe", StringComparison.OrdinalIgnoreCase)) return true;
            // Our panel must never become a task item, even when it is focused.
            if (string.Equals(exe, Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "runtime", "electron", "electron.exe"), StringComparison.OrdinalIgnoreCase)
                || string.Equals(Path.GetFullPath(exe), Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "runtime", "electron", "electron.exe")), StringComparison.OrdinalIgnoreCase)) return true;
            NATIVE_RECT rect;
            if (!GetWindowRect(hwnd, out rect)) return true;
            if (!IsIconic(hwnd) && (rect.Right - rect.Left < 80 || rect.Bottom - rect.Top < 60)) return true;
            rows.Add("{\"h\":" + hwnd.ToInt64() + ",\"t\":\"" + JsonEscape(title.ToString()) + "\",\"exe\":\"" + JsonEscape(exe) +
                "\",\"appId\":\"" + JsonEscape(appIds[pid]) + "\",\"v\":" + (IsWindowVisible(hwnd) ? "true" : "false") + ",\"m\":" + (IsIconic(hwnd) ? "true" : "false") + ",\"a\":" + (hwnd == foreground ? "true" : "false") + ",\"z\":" + (IsZoomed(hwnd) ? "true" : "false") +
                ",\"overlay\":" + ((style & (0x00000020 | 0x08000000)) != 0 ? "true" : "false") +
                ",\"x\":" + rect.Left + ",\"y\":" + rect.Top + ",\"width\":" + (rect.Right - rect.Left) + ",\"height\":" + (rect.Bottom - rect.Top) + "}");
            return true;
        }, IntPtr.Zero);
        return "[" + string.Join(",", rows) + "]";
    }

    // Store shortcuts contain an AppsFolder PIDL rather than an executable path.
    // Read only the link's identity; never resolve/launch its target or search by title.
    public static string ShortcutAppId(string file) {
        object shell = null, folder = null, item = null;
        try {
            if (!File.Exists(file) || !string.Equals(Path.GetExtension(file), ".lnk", StringComparison.OrdinalIgnoreCase)) return "{}";
            shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
            folder = shell.GetType().InvokeMember("NameSpace", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { Path.GetDirectoryName(Path.GetFullPath(file)) });
            item = folder.GetType().InvokeMember("ParseName", System.Reflection.BindingFlags.InvokeMethod, null, folder, new object[] { Path.GetFileName(file) });
            object appId = item.GetType().InvokeMember("ExtendedProperty", System.Reflection.BindingFlags.InvokeMethod, null, item, new object[] { "System.AppUserModel.ID" });
            object parsing = item.GetType().InvokeMember("ExtendedProperty", System.Reflection.BindingFlags.InvokeMethod, null, item, new object[] { "System.Link.TargetParsingPath" });
            return "{\"appId\":\"" + JsonEscape(Convert.ToString(appId)) + "\",\"parsing\":\"" + JsonEscape(Convert.ToString(parsing)) + "\"}";
        } finally {
            foreach (object value in new object[] { item, folder, shell }) if (value != null && Marshal.IsComObject(value)) Marshal.FinalReleaseComObject(value);
        }
    }

    public static string ToggleTaskWindow(string handleText)
    {
        long value;
        if (!long.TryParse(handleText, out value)) return "BADHANDLE";
        IntPtr hwnd = new IntPtr(value);
        if (!IsWindow(hwnd)) return "NOWINDOW";
        if (GetForegroundWindow() == hwnd && !IsIconic(hwnd)) {
            ShowWindowAsync(hwnd, 6);
            return "MINIMIZED";
        }
        return FocusWindow(handleText);
    }

    [StructLayout(LayoutKind.Sequential)] private struct SHELL_MONITORINFO {
        public int Size; public NATIVE_RECT Monitor; public NATIVE_RECT Work; public uint Flags;
    }
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref SHELL_MONITORINFO info);

    public static string ShellContext(string previousHandle) {
        IntPtr hwnd = GetForegroundWindow();
        NATIVE_RECT rect; GetWindowRect(hwnd, out rect);
        var info = new SHELL_MONITORINFO { Size = Marshal.SizeOf(typeof(SHELL_MONITORINFO)) };
        bool hasMonitor = GetMonitorInfo(MonitorFromWindow(hwnd, 2), ref info);
        var title = new StringBuilder(1024); GetWindowText(hwnd, title, title.Capacity);
        var cls = new StringBuilder(256); GetClassName(hwnd, cls, cls.Capacity);
        uint pid; GetWindowThreadProcessId(hwnd, out pid);
        string exe = "";
        IntPtr process = OpenProcess(0x1000, false, pid);
        if (process != IntPtr.Zero) {
            try { var buffer = new StringBuilder(32768); int length = buffer.Capacity;
                if (QueryFullProcessImageName(process, 0, buffer, ref length)) exe = buffer.ToString();
            } finally { CloseHandle(process); }
        }
        bool desktop = cls.ToString() == "Progman" || cls.ToString() == "WorkerW" || cls.ToString() == "Shell_TrayWnd";
        bool own = string.Equals(Path.GetFileName(exe), "electron.exe", StringComparison.OrdinalIgnoreCase)
            && string.Equals(Path.GetFullPath(exe), Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "runtime", "electron", "electron.exe")), StringComparison.OrdinalIgnoreCase);
        int extendedStyle = GetWindowLong(hwnd, GWL_EXSTYLE);
        bool overlay = (extendedStyle & (0x00080000 | 0x00000020 | WS_EX_TOOLWINDOW)) != 0;
        bool fullscreen = !desktop && !own && !overlay && hasMonitor && !IsIconic(hwnd) && !IsZoomed(hwnd)
            && rect.Left <= info.Monitor.Left && rect.Top <= info.Monitor.Top
            && rect.Right >= info.Monitor.Right && rect.Bottom >= info.Monitor.Bottom
            && (GetWindowLong(hwnd, -16) & 0x00C00000) == 0; // WS_CAPTION distinguishes maximized from fullscreen
        long previous;
        bool previousValid = long.TryParse(previousHandle, out previous) && IsWindow(new IntPtr(previous))
            && IsWindowVisible(new IntPtr(previous)) && !IsIconic(new IntPtr(previous));
        return "{\"h\":" + hwnd.ToInt64() + ",\"t\":\"" + JsonEscape(title.ToString()) + "\",\"exe\":\"" + JsonEscape(exe)
            + "\",\"own\":" + (own ? "true" : "false") + ",\"desktop\":" + (desktop ? "true" : "false")
            + ",\"overlay\":" + ((extendedStyle & (0x00000020 | 0x08000000 | WS_EX_TOOLWINDOW)) != 0 ? "true" : "false")
            + ",\"previousMinimized\":" + (previous != 0 && IsWindow(new IntPtr(previous)) && IsIconic(new IntPtr(previous)) ? "true" : "false")
            + ",\"previousValid\":" + (previousValid ? "true" : "false") + ",\"fullscreen\":" + (fullscreen ? "true" : "false") + ",\"m\":" + (IsIconic(hwnd) ? "true" : "false")
            + ",\"z\":" + (IsZoomed(hwnd) ? "true" : "false") + ",\"x\":" + rect.Left + ",\"y\":" + rect.Top
            + ",\"width\":" + (rect.Right - rect.Left) + ",\"height\":" + (rect.Bottom - rect.Top) + "}";
    }
    public static string MinimizeWindow(string handleText, bool immediate = false) {
        long value;
        if (!long.TryParse(handleText, out value) || !IsWindow(new IntPtr(value))) return "NOWINDOW";
        IntPtr hwnd = new IntPtr(value);
        int disabled = 1, enabled = 0;
        bool changed = immediate && DwmSetWindowAttribute(hwnd, 3, ref disabled, 4) == 0;
        try {
            if (!IsIconic(hwnd)) ShowWindowAsync(hwnd, 6);
            for (int n = 0; n < 30 && IsWindow(hwnd) && !IsIconic(hwnd); n++) System.Threading.Thread.Sleep(10);
            if (changed) Thread.Sleep(100);
            return IsIconic(hwnd) ? "MINIMIZED" : "DENIED";
        } finally { if (changed) DwmSetWindowAttribute(hwnd, 3, ref enabled, 4); }
    }
    private delegate void WindowEventCallback(IntPtr hook, uint eventId, IntPtr hwnd, int objectId, int childId, uint thread, uint time);
    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WindowEventCallback callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
    // Separate message loop: never queue latency-sensitive minimize events
    // behind the tray host, UIA queries, or persistent helper commands.
    public static void WatchWindowEvents(string parentText) {
        int parentId;
        if (!int.TryParse(parentText, out parentId)) return;
        long armedHandle = 0;
        int ended = 0;
        var minimizeRequests = new Queue<KeyValuePair<int, long>>();
        var restoreRequests = new Queue<KeyValuePair<int, long>>();
        var pendingMinimizes = new Dictionary<int, KeyValuePair<IntPtr, int>>();
        Action<int, string> replyMinimize = (id, result) => {
            Console.WriteLine("{\"event\":\"minimize-result\",\"id\":" + id + ",\"ok\":" + (result == "MINIMIZED" ? "true" : "false") + ",\"out\":\"" + result + "\"}");
            Console.Out.Flush();
        };
        var restore = new Dictionary<IntPtr, int>();
        IntPtr transitionWindow = IntPtr.Zero;
        var input = new Thread(() => {
            try { string line; while ((line = Console.ReadLine()) != null) {
                if (line.StartsWith("minimize ", StringComparison.Ordinal) || line.StartsWith("restore ", StringComparison.Ordinal)) {
                    string[] parts = line.Split(' '); int id; long hwnd;
                    if (parts.Length == 3 && int.TryParse(parts[1], out id) && long.TryParse(parts[2], out hwnd))
                        lock (minimizeRequests) {
                            var queue = parts[0] == "restore" ? restoreRequests : minimizeRequests;
                            queue.Enqueue(new KeyValuePair<int, long>(id, hwnd));
                        }
                    continue;
                }
                long value; if (long.TryParse(line, out value)) Interlocked.Exchange(ref armedHandle, value);
            } } catch { } finally { Interlocked.Exchange(ref ended, 1); }
        });
        input.IsBackground = true; input.Start();
        WindowEventCallback callback = (hook, eventId, hwnd, objectId, childId, thread, time) => {
            if (hwnd == IntPtr.Zero) return;
            // Suppress only the native transition for the frame the renderer
            // has prepared. Never change the system-wide animation preference.
            if (eventId == 0x0016 && transitionWindow == hwnd && Interlocked.Read(ref armedHandle) == hwnd.ToInt64()) {
                int disabled = 1;
                uint targetPid; GetWindowThreadProcessId(hwnd, out targetPid);
                if (DwmSetWindowAttribute(hwnd, 3, ref disabled, 4) == 0) {
                    try { File.WriteAllText(GenieTransitionStateFile(parentId), hwnd.ToInt64() + "," + targetPid); } catch { }
                    restore[hwnd] = unchecked(Environment.TickCount + 600);
                }
                Interlocked.Exchange(ref armedHandle, 0);
            }
            if (eventId == 0x0003 && transitionWindow != IntPtr.Zero && transitionWindow != hwnd
                && !IsIconic(transitionWindow) && !IsVaultWindow(hwnd)) {
                Interlocked.Exchange(ref armedHandle, 0);
                restore[transitionWindow] = Environment.TickCount;
            }
            string name = eventId == 0x0016 ? "minimize-start" : eventId == 0x0017 ? "minimize-end" : "foreground";
            long eventTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - unchecked((uint)Environment.TickCount - time);
            Console.WriteLine("{\"event\":\"" + name + "\",\"h\":" + hwnd.ToInt64() + ",\"time\":" + eventTime
                + (eventId == 0x0003 ? ",\"context\":" + ShellContext("") : "") + "}");
            Console.Out.Flush();
        };
        IntPtr minimize = SetWinEventHook(0x0016, 0x0017, IntPtr.Zero, callback, 0, 0, 2);
        IntPtr foreground = SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, callback, 0, 0, 2);
        if (minimize == IntPtr.Zero || foreground == IntPtr.Zero) {
            if (minimize != IntPtr.Zero) UnhookWinEvent(minimize);
            if (foreground != IntPtr.Zero) UnhookWinEvent(foreground);
            return;
        }
        Console.WriteLine("{\"event\":\"ready\",\"fastMinimize\":true,\"fastRestore\":true}"); Console.Out.Flush();
        try {
            while (Interlocked.CompareExchange(ref ended, 0, 0) == 0) {
                try { using (var parent = Process.GetProcessById(parentId)) if (parent.HasExited) break; } catch { break; }
                // A priority command shares this independent event loop, never
                // the tray/UIA server or the startup of a one-shot CLR process.
                while (true) {
                    KeyValuePair<int, long> command;
                    lock (minimizeRequests) {
                        if (minimizeRequests.Count == 0) break;
                        command = minimizeRequests.Dequeue();
                    }
                    IntPtr target = new IntPtr(command.Value);
                    if (!IsWindow(target)) { replyMinimize(command.Key, "NOWINDOW"); continue; }
                    if (IsIconic(target)) { replyMinimize(command.Key, "MINIMIZED"); continue; }
                    if (!IsWindowVisible(target)) { replyMinimize(command.Key, "HIDDEN"); continue; }
                    int disabled = 1;
                    if (DwmSetWindowAttribute(target, 3, ref disabled, 4) != 0) { replyMinimize(command.Key, "DENIED"); continue; }
                    uint targetPid; GetWindowThreadProcessId(target, out targetPid);
                    try { File.WriteAllText(GenieTransitionStateFile(parentId), target.ToInt64() + "," + targetPid); } catch { }
                    restore[target] = unchecked(Environment.TickCount + 600);
                    Interlocked.Exchange(ref armedHandle, 0);
                    ShowWindowAsync(target, 6);
                    pendingMinimizes[command.Key] = new KeyValuePair<IntPtr, int>(target, unchecked(Environment.TickCount + 180));
                }
                System.Windows.Forms.Application.DoEvents();
                while (true) {
                    KeyValuePair<int, long> command;
                    lock (minimizeRequests) {
                        if (restoreRequests.Count == 0) break;
                        command = restoreRequests.Dequeue();
                    }
                    IntPtr target = new IntPtr(command.Value);
                    string result = "NOWINDOW";
                    if (IsWindow(target)) {
                        int disabled = 1;
                        if (DwmSetWindowAttribute(target, 3, ref disabled, 4) == 0) {
                            uint targetPid; GetWindowThreadProcessId(target, out targetPid);
                            try { File.WriteAllText(GenieTransitionStateFile(parentId), target.ToInt64() + "," + targetPid); } catch { }
                            restore[target] = unchecked(Environment.TickCount + 600);
                        }
                        result = FocusWindow(command.Value.ToString());
                    }
                    Console.WriteLine("{\"event\":\"restore-result\",\"id\":" + command.Key + ",\"ok\":" + (result == "OK" ? "true" : "false") + ",\"out\":\"" + result + "\"}");
                    Console.Out.Flush();
                }
                if (pendingMinimizes.Count > 0) foreach (int id in new List<int>(pendingMinimizes.Keys)) {
                    var pending = pendingMinimizes[id];
                    string result = !IsWindow(pending.Key) ? "NOWINDOW" : IsIconic(pending.Key) ? "MINIMIZED" :
                        unchecked(Environment.TickCount - pending.Value) >= 0 ? "DENIED" : null;
                    if (result != null) { pendingMinimizes.Remove(id); replyMinimize(id, result); }
                }
                IntPtr desired = new IntPtr(Interlocked.Read(ref armedHandle));
                if (desired != IntPtr.Zero && desired != transitionWindow && IsWindow(desired)
                    && (GetForegroundWindow() == desired || IsVaultWindow(GetForegroundWindow()))) {
                    transitionWindow = desired;
                }
                if (desired == IntPtr.Zero && transitionWindow != IntPtr.Zero && !restore.ContainsKey(transitionWindow)) transitionWindow = IntPtr.Zero;
                foreach (IntPtr hwnd in new List<IntPtr>(restore.Keys)) if (unchecked(Environment.TickCount - restore[hwnd]) >= 0) {
                    RestoreGenieTransition(parentId); restore.Remove(hwnd);
                    if (transitionWindow == hwnd) transitionWindow = IntPtr.Zero;
                }
                Thread.Sleep(4);
            }
        } finally {
            UnhookWinEvent(minimize); UnhookWinEvent(foreground);
            RestoreGenieTransition(parentId);
            GC.KeepAlive(callback);
        }
    }
    public static string WindowSnapshot(string handleText, string file) {
        long value;
        if (!long.TryParse(handleText, out value)) return "BADHANDLE";
        IntPtr hwnd = new IntPtr(value); NATIVE_RECT r;
        if (!IsWindow(hwnd) || IsIconic(hwnd) || !GetWindowRect(hwnd, out r)) return "NOWINDOW";
        if (GetForegroundWindow() != hwnd && !IsVaultWindow(GetForegroundWindow())) return "NOTFOREGROUND";
        var desktop = System.Windows.Forms.SystemInformation.VirtualScreen;
        r.Left = Math.Max(r.Left, desktop.Left); r.Top = Math.Max(r.Top, desktop.Top);
        r.Right = Math.Min(r.Right, desktop.Right); r.Bottom = Math.Min(r.Bottom, desktop.Bottom);
        int width = r.Right - r.Left, height = r.Bottom - r.Top;
        if (width < 1 || height < 1 || width > 8000 || height > 5000) return "BADSIZE";
        // Copy visible pixels without sending WM_PRINT/PrintWindow to another
        // app. Chromium/Electron hidden surfaces may stall or lose input after
        // forced offscreen painting. Never ask background applications to draw.
        using (var bitmap = new System.Drawing.Bitmap(width, height, System.Drawing.Imaging.PixelFormat.Format24bppRgb)) {
            using (var graphics = System.Drawing.Graphics.FromImage(bitmap)) {
                try { graphics.CopyFromScreen(r.Left, r.Top, 0, 0, new System.Drawing.Size(width, height)); }
                catch { return "UNAVAILABLE"; }
            }
            if ((GetForegroundWindow() != hwnd && !IsVaultWindow(GetForegroundWindow())) || IsIconic(hwnd)) return "NOTFOREGROUND";
            double scale = Math.Min(1, Math.Min(1440.0 / width, 1000.0 / height));
            using (var small = new System.Drawing.Bitmap(bitmap, Math.Max(1, (int)(width * scale)), Math.Max(1, (int)(height * scale))))
                small.Save(file, System.Drawing.Imaging.ImageFormat.Png);
        }
        return "{\"ok\":true,\"x\":" + r.Left + ",\"y\":" + r.Top + ",\"width\":" + width + ",\"height\":" + height + "}";
    }
    public static string ShellWindowAction(string handleText, string action) {
        long value;
        if (!long.TryParse(handleText, out value) || !IsWindow(new IntPtr(value))) return "NOWINDOW";
        IntPtr hwnd = new IntPtr(value);
        if (action == "maximize" || action == "restore") {
            ShowWindowAsync(hwnd, action == "maximize" ? 3 : 9); return "OK";
        }
        if (action == "left" || action == "right") {
            var info = new SHELL_MONITORINFO { Size = Marshal.SizeOf(typeof(SHELL_MONITORINFO)) };
            if (!GetMonitorInfo(MonitorFromWindow(hwnd, 2), ref info)) return "DENIED";
            ShowWindowAsync(hwnd, 9);
            System.Threading.Thread.Sleep(30);
            int width = (info.Work.Right - info.Work.Left) / 2;
            return SetWindowPos(hwnd, IntPtr.Zero, action == "left" ? info.Work.Left : info.Work.Left + width,
                info.Work.Top, action == "left" ? width : info.Work.Right - info.Work.Left - width,
                info.Work.Bottom - info.Work.Top, 0x0004) ? "OK" : "DENIED";
        }
        var shortcuts = new Dictionary<string, byte> { { "new", 0x4E }, { "open", 0x4F }, { "save", 0x53 },
            { "undo", 0x5A }, { "redo", 0x59 }, { "cut", 0x58 }, { "copy", 0x43 }, { "paste", 0x56 }, { "select-all", 0x41 } };
        byte key;
        if (!shortcuts.TryGetValue(action, out key)) return "BADACTION";
        if (FocusWindow(handleText) != "OK") return "DENIED";
        System.Threading.Thread.Sleep(60);
        if (GetForegroundWindow() != hwnd) return "DENIED";
        keybd_event(0x11, 0, 0, UIntPtr.Zero);
        keybd_event(key, 0, 0, UIntPtr.Zero);
        keybd_event(key, 0, 2, UIntPtr.Zero);
        keybd_event(0x11, 0, 2, UIntPtr.Zero);
        return "OK";
    }

    public static string AnchorDock(string[] args)
    {
        if (args.Length != 6) return "BADARGS";
        long handle;
        int x, y, width, height;
        if (!long.TryParse(args[1], out handle) || !int.TryParse(args[2], out x) || !int.TryParse(args[3], out y)
            || !int.TryParse(args[4], out width) || !int.TryParse(args[5], out height)) return "BADARGS";
        IntPtr hwnd = new IntPtr(handle);
        if (!IsWindow(hwnd) || width < 1 || height < 1) return "BADHANDLE";
        // Bypass Chromium's work-area constraint; keep the bottom edge fixed in physical pixels.
        uint flags = 0x0010 | 0x0004 | 0x0200;
        if (args[0] == "anchor-topbar") flags |= 0x0400; // SWP_NOSENDCHANGING bypasses Chromium minimum track size
        return SetWindowPos(hwnd, IntPtr.Zero, x, y, width, height, flags) ? "OK" : "FAILED";
    }

    public static string SystemAction(string action)
    {
        byte key;
        if (action == "search") key = 0x53;
        else if (action == "task-view") key = 0x09;
        else if (action == "desktop") key = 0x44;
        else if (action == "notifications") key = 0x4E;
        else if (action == "quick-settings") key = 0x41;
        else if (action == "project") key = 0x50;
        else return "BADACTION";
        keybd_event(0x5B, 0, 0, UIntPtr.Zero);
        keybd_event(key, 0, 0, UIntPtr.Zero);
        keybd_event(key, 0, 2, UIntPtr.Zero);
        keybd_event(0x5B, 0, 2, UIntPtr.Zero);
        return "OK";
    }

    /// <summary>媒体控制：prev / play / next / stop（发给当前前台应用）</summary>
    public static string MediaKey(string action)
    {
        byte key;
        if (action == "prev") key = 0xB1;
        else if (action == "next") key = 0xB0;
        else if (action == "play") key = 0xB3;
        else if (action == "stop") key = 0xB2;
        else return "BADACTION";
        keybd_event(key, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(40);
        keybd_event(key, 0, 0x0002, UIntPtr.Zero);
        return "OK";
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("kernel32.dll")]
    private static extern IntPtr VirtualAllocEx(IntPtr hProcess, IntPtr lpAddress, UIntPtr dwSize, uint flAllocationType, uint flProtect);

    [DllImport("kernel32.dll")]
    private static extern bool VirtualFreeEx(IntPtr hProcess, IntPtr lpAddress, UIntPtr dwSize, uint dwFreeType);

    [DllImport("kernel32.dll")]
    private static extern bool ReadProcessMemory(IntPtr hProcess, IntPtr lpBaseAddress, byte[] lpBuffer, UIntPtr nSize, out UIntPtr lpNumberOfBytesRead);

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct TBBUTTON64
    {
        public int iBitmap;
        public int idCommand;
        public byte fsState;
        public byte fsStyle;
        public byte bRes0, bRes1, bRes2, bRes3, bRes4, bRes5;
        public IntPtr dwData;
        public IntPtr iString;
    }

    private static void DumpChildClasses(IntPtr parent, int depth, StringBuilder sb)
    {
        IntPtr child = IntPtr.Zero;
        while ((child = FindWindowEx(parent, child, null, null)) != IntPtr.Zero)
        {
            var cls = new StringBuilder(256);
            GetClassName(child, cls, cls.Capacity);
            var title = new StringBuilder(128);
            GetWindowText(child, title, title.Capacity);
            sb.AppendLine(new string(' ', depth * 2) + cls + " [" + title + "] hwnd=" + child.ToInt64());
            if (depth < 3) DumpChildClasses(child, depth + 1, sb);
        }
    }

    public static string TrayProbe()
    {
        var sb = new StringBuilder();
        IntPtr tray = FindTrayWin();
        sb.AppendLine("Shell_TrayWnd=" + tray.ToInt64());
        if (tray == IntPtr.Zero) return sb.ToString();

        IntPtr notify = FindWindowEx(tray, IntPtr.Zero, "TrayNotifyWnd", null);
        IntPtr pager = FindWindowEx(notify, IntPtr.Zero, "SysPager", null);
        IntPtr toolbar = FindWindowEx(pager, IntPtr.Zero, "ToolbarWindow32", null);
        if (toolbar == IntPtr.Zero) toolbar = FindWindowEx(notify, IntPtr.Zero, "ToolbarWindow32", null);
        if (toolbar == IntPtr.Zero) toolbar = FindWindowEx(tray, IntPtr.Zero, "ToolbarWindow32", null);
        sb.AppendLine("TrayNotifyWnd=" + notify.ToInt64() + " SysPager=" + pager.ToInt64() + " Toolbar=" + toolbar.ToInt64());

        if (toolbar != IntPtr.Zero)
        {
            int count = SendMessage(toolbar, 0x0418, IntPtr.Zero, IntPtr.Zero).ToInt32(); // TB_BUTTONCOUNT
            sb.AppendLine("buttonCount=" + count);
            uint pid;
            GetWindowThreadProcessId(toolbar, out pid);
            sb.AppendLine("toolbarPid=" + pid);
            IntPtr hProc = OpenProcess(0x0008 | 0x0010 | 0x0020 | 0x0400, false, pid);
            sb.AppendLine("hProc=" + hProc.ToInt64());
            if (hProc != IntPtr.Zero && count > 0)
            {
                IntPtr remote = VirtualAllocEx(hProc, IntPtr.Zero, (UIntPtr)512, 0x1000 | 0x2000, 0x04);
                if (remote != IntPtr.Zero)
                {
                    SendMessage(toolbar, 0x0417, IntPtr.Zero, remote); // TB_GETBUTTON index 0
                    byte[] btn = new byte[64];
                    UIntPtr read;
                    ReadProcessMemory(hProc, remote, btn, (UIntPtr)btn.Length, out read);
                    long dwData = BitConverter.ToInt64(btn, 16);
                    sb.AppendLine("dwData=" + dwData);
                    if (dwData != 0)
                    {
                        byte[] td = new byte[1024];
                        ReadProcessMemory(hProc, new IntPtr(dwData), td, (UIntPtr)td.Length, out read);
                        long hwnd = BitConverter.ToInt64(td, 0);
                        uint uid = BitConverter.ToUInt32(td, 8);
                        uint msg = BitConverter.ToUInt32(td, 12);
                        long icon = BitConverter.ToInt64(td, 24);
                        string tip = Encoding.Unicode.GetString(td, 32, 256).TrimEnd('\0');
                        sb.AppendLine("tray hwnd=" + hwnd + " uid=" + uid + " msg=" + msg + " hIcon=" + icon);
                        sb.AppendLine("tip=[" + tip + "]");
                    }
                    VirtualFreeEx(hProc, remote, UIntPtr.Zero, 0x8000);
                }
            }
            CloseHandle(hProc);
        }
        else
        {
            sb.AppendLine("--- children of Shell_TrayWnd ---");
            DumpChildClasses(tray, 1, sb);
        }
        return sb.ToString();
    }

    // ---------------------------------------------------------------- 系统托盘弹层

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);

    /// <summary>唤起 Win11 系统托盘弹层（保持系统默认位置，不挪动）；返回 OK,x,y,w,h</summary>
    public static string TrayPopup()
    {
        // 如果弹层已经开着，Win+B + Enter 会把它切回关闭，反而拿不到图标。
        // 先按 Esc 收掉旧的，保证每次都是"打开"语义。
        IntPtr stale = FindWindow("TopLevelWindowForOverflowXamlIsland", null);
        if (stale != IntPtr.Zero && IsWindowVisible(stale))
        {
            const byte VK_ESC_STALE = 0x1B;
            keybd_event(VK_ESC_STALE, 0, 0, UIntPtr.Zero);
            keybd_event(VK_ESC_STALE, 0, 0x0002, UIntPtr.Zero);
            System.Threading.Thread.Sleep(260);
        }
        IntPtr fly = FindWindow("TopLevelWindowForOverflowXamlIsland", null);
        if (fly == IntPtr.Zero || !IsWindowVisible(fly))
        {
            // Prefer the actual overflow button; Win+B can land on another icon.
            try {
                IntPtr tray = FindTrayWin();
                if (tray != IntPtr.Zero) {
                    var root = System.Windows.Automation.AutomationElement.FromHandle(tray);
                    var buttons = root.FindAll(System.Windows.Automation.TreeScope.Descendants,
                        new System.Windows.Automation.PropertyCondition(System.Windows.Automation.AutomationElement.ControlTypeProperty, System.Windows.Automation.ControlType.Button));
                    foreach (System.Windows.Automation.AutomationElement button in buttons) {
                        string name = button.Current.Name ?? "";
                        if (name.IndexOf("隐藏的图标", StringComparison.OrdinalIgnoreCase) < 0
                            && name.IndexOf("hidden icons", StringComparison.OrdinalIgnoreCase) < 0) continue;
                        object invoke;
                        if (button.TryGetCurrentPattern(System.Windows.Automation.InvokePattern.Pattern, out invoke)) {
                            ((System.Windows.Automation.InvokePattern)invoke).Invoke();
                            System.Threading.Thread.Sleep(180);
                            fly = FindWindow("TopLevelWindowForOverflowXamlIsland", null);
                            break;
                        }
                    }
                }
            } catch { }
            for (int attempt = 0; attempt < 2 && (fly == IntPtr.Zero || !IsWindowVisible(fly)); attempt++)
            {
                // Win+B 聚焦通知区域，Enter 打开"隐藏的图标"弹层（任务栏隐藏时也可用）
                const byte VK_LWIN = 0x5B;
                const byte VK_B = 0x42;
                const byte VK_RETURN = 0x0D;
                const uint KEYUP = 0x0002;
                keybd_event(VK_LWIN, 0, 0, UIntPtr.Zero);
                keybd_event(VK_B, 0, 0, UIntPtr.Zero);
                System.Threading.Thread.Sleep(70);
                keybd_event(VK_B, 0, KEYUP, UIntPtr.Zero);
                keybd_event(VK_LWIN, 0, KEYUP, UIntPtr.Zero);
                System.Threading.Thread.Sleep(550);
                keybd_event(VK_RETURN, 0, 0, UIntPtr.Zero);
                keybd_event(VK_RETURN, 0, KEYUP, UIntPtr.Zero);
                System.Threading.Thread.Sleep(900);
                fly = FindWindow("TopLevelWindowForOverflowXamlIsland", null);
            }
            if (fly == IntPtr.Zero || !IsWindowVisible(fly)) return "NOTFOUND";
        }

        NATIVE_RECT rect;
        if (!GetWindowRect(fly, out rect)) return "NORECT";
        int width = rect.Right - rect.Left;
        int height = rect.Bottom - rect.Top;
        if (width <= 0 || height <= 0) return "NORECT";
        if (trayPopupHidden)
            SetWindowPos(fly, IntPtr.Zero, -30000, -30000, 0, 0, 0x0001 | 0x0004 | 0x0010);
        else
            SetForegroundWindow(fly);
        return "OK," + rect.Left + "," + rect.Top + "," + width + "," + height;
    }

    // ================================================================ 系统托盘弹层 v2
    //
    // Win11 没有 Win32 托盘工具栏（SysPager=0 / Toolbar=0），TrayClickDirect 永远匹配不到，
    // 所以托盘操作只能走「隐藏的图标」溢出弹层：
    //   隐身显示任务栏 → UIA Invoke 溢出箭头 → 等弹层可见（≤800ms）
    //   →（要藏就挪出屏外）→ 枚举 / Invoke 按钮 → 关闭弹层 → 还原任务栏可见性
    // 实测要点：
    //   * 任务栏被 Dock 隐藏时 UIA 树里没有箭头，必须先 ShowWindow；用 4(SW_SHOWNOACTIVATE)
    //     而不是 5(SW_SHOW)，后者会把焦点从用户正在打字的窗口抢走。
    //   * 显示任务栏后立刻 DwmSetWindowAttribute(DWMWA_CLOAK=13) 隐身，用户看不到任务栏闪现；
    //     收尾先 SW_HIDE 再解 cloak，同样是为了不闪。
    //   * 弹层是独立顶层窗口（TopLevelWindowForOverflowXamlIsland），WinUI 打开后会自己摆回
    //     右下角，所以「挪出屏外」必须在它摆好之后做，并回读确认没被拉回去。
    //   * 挪到 -30000 之后 UIA InvokePattern 依然有效，PrintWindow(PW_RENDERFULLCONTENT=2) 也
    //     还能取到画面（但窗口被挪到别的显示器 DPI 时会按 100% 渲染，图标会小一圈）。
    //   * 关闭用 WM_CLOSE，必须轮询等 IsWindowVisible 变 false（实测有 .2s 级延迟），
    //     预算用完再补一刀 SW_HIDE（此时弹层已在屏外，用户无感）。

    private const string TrayFlyoutClass = "TopLevelWindowForOverflowXamlIsland";
    private const string TrayWindowClass = "Shell_TrayWnd";
    private const string TrayNotifyClass = "TrayNotifyWnd";
    private const string TrayIconAutomationId = "NotifyItemIcon";
    private const uint SwpNoSize = 0x0001;
    private const uint SwpNoMove = 0x0002;
    private const uint SwpNoZorder = 0x0004;
    private const uint SwpNoActivate = 0x0010;
    private const int DwmwaCloak = 13;
    private const int SwShowNoActivate = 4;
    private const int SwHide = 0;
    private const int TrayOffscreenCoord = -30000;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    // 默认定时器精度 15.6ms：Pause(8) 实际睡 15.6ms，短轮询会整体慢一倍以上。
    [DllImport("winmm.dll")]
    private static extern uint timeBeginPeriod(uint periodMs);

    [DllImport("winmm.dll")]
    private static extern uint timeEndPeriod(uint periodMs);

    private struct NATIVE_POINT
    {
        public int X;
        public int Y;
    }

    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr hwnd, ref NATIVE_POINT point);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out NATIVE_POINT point);

    private static void CloakWindow(IntPtr hwnd, bool on)
    {
        if (hwnd == IntPtr.Zero) return;
        try
        {
            int value = on ? 1 : 0;
            DwmSetWindowAttribute(hwnd, DwmwaCloak, ref value, sizeof(int));
        }
        catch { }
    }

    private static IntPtr FindTrayFlyout()
    {
        return FindWindow(TrayFlyoutClass, null);
    }

    private static bool IsFlyoutVisible(IntPtr flyout)
    {
        return flyout != IntPtr.Zero && IsWindowVisible(flyout);
    }

    private static void Pause(int ms)
    {
        System.Threading.Thread.Sleep(ms);
    }

    private static string TrayNameOf(System.Windows.Automation.AutomationElement element)
    {
        if (element == null) return "";
        try { return element.Current.Name ?? ""; } catch { return ""; }
    }

    /// <summary>
    /// 清洗 UIA name 成给用户看的名字：只取第一行、把连续空白（含全角空格）折成一个空格、去首尾。
    /// 契约允许返回 ""（托盘里有几个图标自己就没有 tooltip）。
    /// </summary>
    private static string TrayDisplayName(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return "";
        string first = raw;
        int cut = first.IndexOfAny(new char[] { '\r', '\n' });
        if (cut >= 0) first = first.Substring(0, cut);
        var sb = new StringBuilder(first.Length);
        bool pendingSpace = false;
        for (int i = 0; i < first.Length; i++)
        {
            char c = first[i];
            if (c == '\u00a0' || c == '\u3000' || char.IsWhiteSpace(c))
            {
                pendingSpace = sb.Length > 0;
                continue;
            }
            if (pendingSpace) { sb.Append(' '); pendingSpace = false; }
            sb.Append(c);
        }
        return sb.ToString();
    }

    /// <summary>托盘条目（飞层和注册表兜底共用同一形状）</summary>
    private sealed class TrayEntry
    {
        public int Index;
        public string Name = "";      // 清洗名 n
        public string Raw = "";       // 原始 UIA name t
        public int X;
        public int Y;
        public int W;
        public int H;
        public string Icon = "";
    }

    /// <summary>UIA Invoke；只认 InvokePattern（物理点击会劫持用户的鼠标，不做兜底）</summary>
    private static bool InvokeElement(System.Windows.Automation.AutomationElement element)
    {
        if (element == null) return false;
        try
        {
            object pattern;
            if (!element.TryGetCurrentPattern(System.Windows.Automation.InvokePattern.Pattern, out pattern)) return false;
            ((System.Windows.Automation.InvokePattern)pattern).Invoke();
            return true;
        }
        catch { return false; }
    }

    /// <summary>
    /// 拿不到 InvokePattern 时的兜底：在弹层**真实可见位置**上点按钮中心，点完把光标还原。
    /// 绝不能在 -30000 的隐藏位置上点（会落到 (0,0)），所以调用前必须先 MoveOnScreen()。
    /// </summary>
    private static bool ClickElementOnScreen(System.Windows.Automation.AutomationElement element)
    {
        System.Windows.Rect r = ElementRect(element);
        if (!IsUsableRect(r)) return false;
        NATIVE_POINT old;
        bool hadCursor = GetCursorPos(out old);
        try
        {
            SetCursorPos((int)Math.Round(r.Left + r.Width / 2), (int)Math.Round(r.Top + r.Height / 2));
            Pause(12);
            mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);   // LEFTDOWN
            mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);   // LEFTUP
            return true;
        }
        catch { return false; }
        finally
        {
            if (hadCursor) { try { SetCursorPos(old.X, old.Y); } catch { } }
        }
    }

    /// <summary>任务栏上的「显示隐藏的图标」溢出箭头</summary>
    private static System.Windows.Automation.AutomationElement FindOverflowButton(IntPtr tray)
    {
        if (tray == IntPtr.Zero) return null;
        try
        {
            System.Windows.Automation.AutomationElement root =
                System.Windows.Automation.AutomationElement.FromHandle(tray);
            if (root == null) return null;
            var buttons = root.FindAll(
                System.Windows.Automation.TreeScope.Descendants,
                new System.Windows.Automation.PropertyCondition(
                    System.Windows.Automation.AutomationElement.ControlTypeProperty,
                    System.Windows.Automation.ControlType.Button));
            System.Windows.Automation.AutomationElement loose = null;
            foreach (System.Windows.Automation.AutomationElement b in buttons)
            {
                string name = TrayNameOf(b);
                if (name.IndexOf("隐藏的图标", StringComparison.Ordinal) >= 0) return b;
                if (name.IndexOf("hidden icon", StringComparison.OrdinalIgnoreCase) >= 0) return b;
                if (loose == null
                    && name.IndexOf("图标", StringComparison.Ordinal) >= 0
                    && (name.IndexOf("显示", StringComparison.Ordinal) >= 0
                        || name.IndexOf("show", StringComparison.OrdinalIgnoreCase) >= 0)) loose = b;
            }
            return loose;
        }
        catch { return null; }
    }

    /// <summary>Win+B / Enter 键盘退路（UIA 拿不到箭头时用；只在这一步用键盘）</summary>
    private static void TrayKeyboardFallback()
    {
        try
        {
            keybd_event(0x5B, 0, 0, UIntPtr.Zero);
            keybd_event(0x42, 0, 0, UIntPtr.Zero);
            keybd_event(0x42, 0, 2, UIntPtr.Zero);
            keybd_event(0x5B, 0, 2, UIntPtr.Zero);
            Pause(70);
            keybd_event(0x0D, 0, 0, UIntPtr.Zero);
            keybd_event(0x0D, 0, 2, UIntPtr.Zero);
        }
        catch { }
    }

    /// <summary>
    /// 关闭弹层，按代价从低到高依次尝试：ESC → WM_CLOSE → 直接 SW_HIDE。
    /// 实测 WM_CLOSE 对这个 WinUI 弹层基本是空操作（等满预算也不可见），所以 ESC 放第一。
    /// 返回是否确认已不可见。
    /// </summary>
    private static bool CloseFlyoutNow(IntPtr flyout, int budgetMs)
    {
        if (flyout == IntPtr.Zero) return true;
        if (!IsWindowVisible(flyout)) return true;

        PostKeyToWindow(flyout, 0x1B);   // VK_ESCAPE
        if (WaitInvisible(flyout, 60)) return true;

        // 实测 WM_CLOSE / ESC 对这个 WinUI 弹层都没效果（等满预算仍可见），
        // 直接 SW_HIDE 最快；explorer 的「已打开」状态实测不影响下一次 Open。
        try { ShowWindowAsync(flyout, SwHide); } catch { }
        WaitInvisible(flyout, 60);
        return !IsWindowVisible(flyout);
    }

    private static bool WaitInvisible(IntPtr hwnd, int budgetMs)
    {
        int waited = 0;
        while (waited < budgetMs)
        {
            if (!IsWindowVisible(hwnd)) return true;
            Pause(4);
            waited += 4;
        }
        return !IsWindowVisible(hwnd);
    }

    private static void PostKeyToWindow(IntPtr hwnd, int vk)
    {
        try
        {
            PostMessage(hwnd, 0x0100, new IntPtr(vk), IntPtr.Zero);   // WM_KEYDOWN
            PostMessage(hwnd, 0x0101, new IntPtr(vk), IntPtr.Zero);   // WM_KEYUP
        }
        catch { }
    }

    /// <summary>
    /// 托盘弹层会话：负责「隐身显示任务栏 → 打开弹层」和「关闭弹层 → 还原任务栏可见性」。
    /// 必须用 using 包住：任何异常路径都会还原，绝不把用户任务栏留在可见状态。
    /// </summary>
    private sealed class TrayFlyoutSession : IDisposable
    {
        public IntPtr Handle = IntPtr.Zero;
        public string Error = "";
        public long OpenMs;
        public long CloseMs;      // 关闭弹层 + 还原任务栏的耗时（diag 用）
        public bool TrayWasHidden;
        private IntPtr tray;
        private bool cloaked;
        private bool finished;
        private NATIVE_RECT homePosition;   // 弹层在屏幕内的正常位置，收尾时摆回去
        private bool hasHome;
        private uint priorAppBarState;      // 调用前的 ABS_* 状态位（临时关掉自动隐藏用）
        private bool hasAppBarState;

        public bool Opened
        {
            get { return Handle != IntPtr.Zero && IsWindowVisible(Handle); }
        }

        public static TrayFlyoutSession Open(int timeoutMs)
        {
            var session = new TrayFlyoutSession();
            var sw = Stopwatch.StartNew();
            try { session.OpenCore(timeoutMs); }
            catch (Exception ex) { session.Error = "ERR:" + ex.GetType().Name; }
            session.OpenMs = sw.ElapsedMilliseconds;
            if (!session.Opened && session.Error.Length == 0) session.Error = "NO_FLYOUT";
            return session;
        }

        private void OpenCore(int timeoutMs)
        {
            // 上次调用被强杀/超时可能留下一个可见弹层：先收掉，否则箭头 Invoke 会变成「关」
            IntPtr stale = FindTrayFlyout();
            if (IsFlyoutVisible(stale))
            {
                CloseFlyoutNow(stale, 500);
                if (IsFlyoutVisible(FindTrayFlyout())) { Error = "STALE_FLYOUT"; return; }
            }

            tray = FindTrayWin();
            if (tray == IntPtr.Zero) { Error = "NOTRAY"; return; }

            if (!IsWindowVisible(tray))
            {
                TrayWasHidden = true;
                // 自动隐藏开着时，ShowWindow 之后任务栏可能停在「只露 2px」的收回位置，
                // 这时候 UIA 树里没有溢出箭头（native-tray 也踩过同一个坑）。
                priorAppBarState = GetAppBarState(tray);
                hasAppBarState = true;
                if ((priorAppBarState & 1u) != 0) SetAppBarState(tray, priorAppBarState & ~1u);
                ShowWindow(tray, SwShowNoActivate);
                CloakWindow(tray, true);
                IntPtr notify = FindWindowEx(tray, IntPtr.Zero, TrayNotifyClass, null);
                if (notify != IntPtr.Zero) CloakWindow(notify, true);
                cloaked = true;
                NATIVE_RECT dockedRect;
                WaitTrayDocked(tray, 1500, out dockedRect);
            }

            // 任务栏刚显示时 UIA 树要过几十毫秒才挂上按钮（滑动动画期间更久）
            System.Windows.Automation.AutomationElement arrow = null;
            int waited = 0;
            while (waited < 900)
            {
                arrow = FindOverflowButton(tray);
                if (arrow != null) break;
                Pause(40);
                waited += 40;
            }
            if (arrow == null) { Error = "NO_ARROW"; return; }

            // 关键：在弹层还隐藏时就把窗口拉高。WinUI 会按当前窗口尺寸一次性布局全部图标；
            // 等它按 291px（只够 3 行）显示完再拉高，第 4 行是「回收容器」，会残留上一次的旧图标
            // 或者干脆不重绘（截图里是空白），这就是图标时有时无/张冠李戴的根因。
            PreGrowFlyout();

            bool invoked = InvokeElement(arrow);
            if (!invoked)
            {
                TrayKeyboardFallback();
                Pause(80);
            }
            if (WaitVisible(invoked ? timeoutMs : 400))
            {
                Handle = FindTrayFlyout();
                SettleFlyout();
                EnsureOnScreen();
                return;
            }
            // 失败也带上现场信息：排「偶尔 NO_FLYOUT」时要能区分是箭头没点到还是弹层没出来
            Error = (invoked ? "NO_FLYOUT" : "NO_ARROW_INVOKE")
                + "(arrow=" + (arrow != null ? 1 : 0)
                + ",h=" + (FindTrayFlyout() != IntPtr.Zero ? 1 : 0)
                + ",vis=" + (IsFlyoutVisible(FindTrayFlyout()) ? 1 : 0)
                + ",trayvis=" + (IsWindowVisible(tray) ? 1 : 0) + ")";
        }

        /// <summary>弹层还隐藏时就把它拉高到能装下 4 行图标，让 WinUI 一次性按新尺寸布局（避免显示后再拉高出现回收容器残留）。</summary>
        private void PreGrowFlyout()
        {
            try
            {
                IntPtr flyout = FindTrayFlyout();
                if (flyout == IntPtr.Zero || IsWindowVisible(flyout)) return;
                NATIVE_RECT wr;
                if (!GetWindowRect(flyout, out wr)) return;
                int w = wr.Right - wr.Left;
                if (w < 200) w = 351;
                int h = 420;
                if (wr.Bottom - wr.Top >= h) return;
                SetWindowPos(flyout, IntPtr.Zero, 0, 0, w, h, SwpNoMove | SwpNoZorder | SwpNoActivate);
            }
            catch { }
        }

        private bool WaitVisible(int timeoutMs)
        {
            bool sawHidden = false;
            int waited = 0;
            while (waited < timeoutMs)
            {
                IntPtr flyout = FindTrayFlyout();
                if (IsFlyoutVisible(flyout)) return true;
                if (flyout != IntPtr.Zero) sawHidden = true;
                Pause(10);
                waited += 10;
            }
            // 句柄在但不可见 = explorer 以为弹层「已经打开」了，这次箭头其实把它关了：再点一次
            if (sawHidden)
            {
                System.Windows.Automation.AutomationElement again = FindOverflowButton(tray);
                if (again != null && InvokeElement(again))
                {
                    waited = 0;
                    while (waited < 600)
                    {
                        if (IsFlyoutVisible(FindTrayFlyout())) return true;
                        Pause(10);
                        waited += 10;
                    }
                }
            }
            return false;
        }

        /// <summary>
        /// 等 WinUI 的打开动画收敛：窗口矩形连续两次完全一致且宽度正常才算稳定。
        /// 不等的话枚举时按钮还在缩放，BoundingRectangle 会给 0/极小值，序号就会漏。
        /// </summary>
        private void SettleFlyout()
        {
            int waited = 0;
            NATIVE_RECT prev;
            bool hasPrev = GetWindowRect(Handle, out prev);
            while (waited < 240)
            {
                Pause(8);
                waited += 8;
                NATIVE_RECT now;
                if (!GetWindowRect(Handle, out now) || !IsWindowVisible(Handle)) continue;
                if (hasPrev
                    && now.Left == prev.Left && now.Top == prev.Top
                    && now.Right == prev.Right && now.Bottom == prev.Bottom
                    && (now.Right - now.Left) >= 300)
                    return;
                prev = now;
                hasPrev = true;
            }
        }

        /// <summary>
        /// 保证弹层落在屏幕内再枚举。上一次会话把它挪到 -30000 后，explorer/WinUI 有时会
        /// 直接复用那个位置重新显示，动画期间再慢慢挪回来——这段窗口里读到的按钮矩形是
        /// -29975 附近或 60x2 的残废值，枚举就会少项、截图也对不上。所以：
        /// 已经在屏内 → 记下原位（收尾时摆回去）；等不到 → 主动摆到工作区右下角。
        /// </summary>
        private void EnsureOnScreen()
        {
            NATIVE_RECT r = new NATIVE_RECT();
            int waited = 0;
            while (waited < 400)
            {
                if (GetWindowRect(Handle, out r) && r.Right > 0 && r.Left > -1000
                    && (r.Right - r.Left) >= 300 && (r.Bottom - r.Top) >= 200)
                {
                    homePosition = r;
                    hasHome = true;
                    return;
                }
                Pause(10);
                waited += 10;
            }
            if (!GetWindowRect(Handle, out r)) return;
            int w = Math.Max(300, r.Right - r.Left);
            int h = Math.Max(200, r.Bottom - r.Top);
            int screenW = GetSystemMetrics(0);
            int screenH = GetSystemMetrics(1);
            SetWindowPos(Handle, IntPtr.Zero,
                Math.Max(0, screenW - w - 16), Math.Max(0, screenH - h - 56), 0, 0,
                SwpNoSize | SwpNoZorder | SwpNoActivate);
            Pause(40);
            SettleFlyout();
            if (GetWindowRect(Handle, out r)) { homePosition = r; hasHome = true; }
        }

        /// <summary>把弹层摆回屏幕内的原位（点击兜底需要真实坐标时用）</summary>
        public bool MoveOnScreen()
        {
            if (!Opened || !hasHome) return false;
            SetWindowPos(Handle, IntPtr.Zero, homePosition.Left, homePosition.Top, 0, 0,
                SwpNoSize | SwpNoZorder | SwpNoActivate);
            Pause(30);
            NATIVE_RECT r;
            return GetWindowRect(Handle, out r) && r.Left > -1000;
        }

        /// <summary>
        /// 等按钮全部完成布局再返回：展开动画期间最后一行按钮的 BoundingRectangle 是
        /// Int32.MinValue（Rect.Empty）。**永远不丢按钮**——矩形拿不到的照样返回，
        /// 由调用方把坐标写 0，否则 tray-click 的序号会和 tray-list 错位。
        /// </summary>
        public List<System.Windows.Automation.AutomationElement> WaitButtons(int budgetMs, out int rawCount)
        {
            int waited = 0;
            while (true)
            {
                int raw = 0;
                var list = FlyoutButtonList(Handle, out raw);
                rawCount = raw;
                int usable = 0;
                foreach (var b in list)
                    if (IsUsableRect(ElementRect(b))) usable++;
                if (raw > 0 && usable >= raw) return list;
                if (waited >= budgetMs) return list;
                Pause(16);
                waited += 16;
            }
        }

        /// <summary>
        /// 按序号点击专用：UIA 里的按钮数是逐帧长出来的（WinUI 虚拟化），刚 Invoke 完箭头时
        /// 只能看到十几项，index 落在「还没生成」的位置会误报 NOTFOUND。这里必须等数量稳定
        /// （连续两次采样相同且 > 目标序号）再取；预算用完再补一次 150ms 的观察。
        /// </summary>
        public List<System.Windows.Automation.AutomationElement> WaitStableButtons(
            int needIndex, int budgetMs, out int rawCount)
        {
            rawCount = 0;
            List<System.Windows.Automation.AutomationElement> list = null;
            int prev = -1;
            int waited = 0;
            while (true)
            {
                int raw;
                list = FlyoutButtonList(Handle, out raw);
                rawCount = raw;
                bool enough = needIndex < 0 || list.Count > needIndex;
                if (list.Count > 0 && enough && list.Count == prev) return list;
                prev = list.Count;
                if (waited >= budgetMs) break;
                Pause(25);
                waited += 25;
            }
            Pause(150);
            int raw2;
            list = FlyoutButtonList(Handle, out raw2);
            rawCount = raw2;
            return list;
        }

        /// <summary>把弹层挪出屏幕，用户看不到。返回 true = 已确认在屏外</summary>
        public bool MoveOffscreen()
        {
            if (!Opened) return false;
            IntPtr flyout = Handle;
            // 先等 WinUI 把它摆到右下角（有屏内坐标才说明摆好了），再挪
            int waited = 0;
            NATIVE_RECT probe;
            while (waited < 200)
            {
                if (GetWindowRect(flyout, out probe) && probe.Right > 0) break;
                Pause(10);
                waited += 10;
            }
            for (int attempt = 0; attempt < 3; attempt++)
            {
                SetWindowPos(flyout, IntPtr.Zero, TrayOffscreenCoord, TrayOffscreenCoord, 0, 0,
                    SwpNoSize | SwpNoZorder | SwpNoActivate);
                Pause(attempt == 0 ? 24 : 16);
                NATIVE_RECT after;
                if (GetWindowRect(flyout, out after) && after.Right < 0) return true;
            }
            return false;
        }

        public void Dispose()
        {
            if (finished) return;
            finished = true;
            var sw = Stopwatch.StartNew();
            bool closed = false;
            try
            {
                IntPtr flyout = Handle != IntPtr.Zero ? Handle : FindTrayFlyout();
                if (IsFlyoutVisible(flyout)) closed = CloseFlyoutNow(flyout, 700);
                else closed = true;
            }
            catch { }
            long closeMs = sw.ElapsedMilliseconds;
            // 摆回原位再收尾：留在 -30000 的话，下次打开 WinUI 会从屏外慢慢挪回来，
            // 那段动画里读到的按钮矩形是 -29975/60x2 这种残废值（图标缺、序号少）。
            if (hasHome && Handle != IntPtr.Zero && !IsWindowVisible(Handle))
            {
                try
                {
                    SetWindowPos(Handle, IntPtr.Zero, homePosition.Left, homePosition.Top, 0, 0,
                        SwpNoSize | SwpNoZorder | SwpNoActivate);
                }
                catch { }
            }
            RestoreTray();
            if (trayDiag != null)
                trayDiag.Append("cf=").Append(closeMs).Append("ms")
                    .Append(closed ? "[closed]" : "[STILL]")
                    .Append(" restore=").Append(sw.ElapsedMilliseconds - closeMs).Append("ms ");
            CloseMs = sw.ElapsedMilliseconds;
        }

        private void RestoreTray()
        {
            IntPtr t = tray != IntPtr.Zero ? tray : FindTrayWin();
            if (t == IntPtr.Zero) return;
            // 先隐藏再解 cloak：反过来的话任务栏会闪现一帧
            if (TrayWasHidden && IsWindowVisible(t)) ShowWindow(t, SwHide);
            // 显示任务栏时临时关掉的自动隐藏要还原，别把用户设置改了
            if (hasAppBarState)
            {
                try { SetAppBarState(t, priorAppBarState); } catch { }
                hasAppBarState = false;
            }
            if (cloaked)
            {
                CloakWindow(t, false);
                IntPtr notify = FindWindowEx(t, IntPtr.Zero, TrayNotifyClass, null);
                if (notify != IntPtr.Zero) CloakWindow(notify, false);
                cloaked = false;
            }
        }
    }

    /// <summary>
    /// 点托盘图标。target 是序号（0 起、对应 tray-list 的 i）或名字；
    /// dry=true 只走到「匹配到第几个按钮」就返回，不真点（自测/排错用）。
    /// 输出 {"ok":..,"how":"INVOKED|NOTFOUND","ms":..}，dry 时附带 i/n/t。
    /// </summary>
    public static string TrayClick(string target, bool dry)
    {
        var sw = Stopwatch.StartNew();
        if (string.IsNullOrWhiteSpace(target))
            return TrayClickResult(false, "NOTFOUND", sw, "BADARGS", -1, "", "", dry);

        int wanted = -1;
        bool byIndex = int.TryParse(target.Trim(), out wanted) && wanted >= 0;
        string name = byIndex ? "" : NormalizeTrayName(target);
        string err = "";
        string how = "";
        bool hit = false;
        int hitIndex = -1;
        string hitName = "";
        string hitRaw = "";

        try
        {
            using (var session = TrayFlyoutSession.Open(800))
            {
                if (!session.Opened) err = session.Error;
                else
                {
                    // 枚举必须在屏内做（挪到屏外后 UIA 会把底行矩形裁成 2px、按钮直接消失）；
                    // 读完立刻把弹层挪出屏幕，后面的匹配和 Invoke 用户都看不到。
                    int rawButtons = 0;
                    var buttons = session.WaitStableButtons(byIndex ? wanted : -1, byIndex ? 900 : 300, out rawButtons);
                    session.MoveOffscreen();
                    if (trayDiag != null) trayDiag.Append("btn=").Append(buttons.Count).Append('/').Append(rawButtons).Append(' ');
                    if (buttons.Count == 0) err = "NO_BUTTONS";
                    else
                    {
                        int match = byIndex ? (wanted < buttons.Count ? wanted : -1)
                                            : FindTrayButtonIndex(buttons, name);
                        if (byIndex && match < 0) err = "OUT_OF_RANGE:" + buttons.Count;
                        else if (match < 0) err = "NOTFOUND";
                        else
                        {
                            hitIndex = match;
                            hitRaw = TrayNameOf(buttons[match]);
                            hitName = TrayDisplayName(hitRaw);
                            if (dry) hit = true;
                            else
                            {
                                // 优先 UIA InvokePattern（这时弹层已在屏外，不闪、不碰光标）
                                hit = InvokeElement(buttons[match]);
                                if (hit) how = "INVOKED";
                                else if (session.MoveOnScreen() && ClickElementOnScreen(buttons[match]))
                                {
                                    // 兜底坐标点击：必须先把弹层摆回屏幕内，否则点会落到 (0,0)
                                    hit = true;
                                    how = "CLICKED";
                                }
                                else err = "NO_INVOKE";
                                if (hit) Pause(30);
                            }
                        }
                    }
                }
            }
        }
        catch (Exception ex) { err = "ERR:" + ex.GetType().Name; }

        if (!hit) how = "NOTFOUND";
        else if (dry) how = "WOULD_INVOKE";
        else if (how.Length == 0) how = "INVOKED";
        return TrayClickResult(hit, how, sw, err, hitIndex, hitName, hitRaw, dry);
    }

    private static string TrayClickResult(bool ok, string how, Stopwatch sw, string err,
        int index, string name, string raw, bool dry)
    {
        var sb = new StringBuilder();
        sb.Append("{\"ok\":").Append(ok ? "true" : "false");
        sb.Append(",\"how\":\"").Append(how).Append('"');
        sb.Append(",\"ms\":").Append(sw.ElapsedMilliseconds);
        if (dry) sb.Append(",\"dry\":true");
        if (index >= 0)
        {
            sb.Append(",\"i\":").Append(index);
            if (dry)
            {
                sb.Append(",\"n\":\"").Append(JsonEscape(name)).Append('"');
                sb.Append(",\"t\":\"").Append(JsonEscape(raw)).Append('"');
            }
        }
        if (!string.IsNullOrEmpty(err)) sb.Append(",\"err\":\"").Append(JsonEscape(err)).Append('"');
        sb.Append('}');
        return sb.ToString();
    }

    /// <summary>两段式匹配：先强匹配（全等 / 首行全等 / 分隔符前缀 / 双语微信），再退旧宽松规则</summary>
    private static int FindTrayButtonIndex(
        List<System.Windows.Automation.AutomationElement> buttons, string target)
    {
        if (buttons.Count == 0 || string.IsNullOrEmpty(target)) return -1;
        for (int i = 0; i < buttons.Count; i++)
            if (TrayNameStrongMatch(TrayNameOf(buttons[i]), target)) return i;
        for (int i = 0; i < buttons.Count; i++)
            if (TrayNameMatches(TrayNameOf(buttons[i]), target)) return i;
        return -1;
    }

    private static bool TrayNameStrongMatch(string buttonName, string target)
    {
        string t = NormalizeTrayName(target);
        if (t.Length == 0) return false;
        // tooltip 首行就是干净名字（"火绒安全软件\r\n版本号：..." → "火绒安全软件"），
        // 这一条能把「火绒安全软件」和「火绒安全-弹窗拦截」分开，不会被旧的火绒特例带偏。
        if (string.Equals(NormalizeTrayName(TrayDisplayName(buttonName)), t, StringComparison.OrdinalIgnoreCase)) return true;
        string full = NormalizeTrayName(buttonName);
        if (string.Equals(full, t, StringComparison.OrdinalIgnoreCase)) return true;
        string stripped = full.TrimEnd('.', '。', '…');
        if (stripped.Length > 0 && string.Equals(stripped, t, StringComparison.OrdinalIgnoreCase)) return true;
        if (full.Length > t.Length && full.StartsWith(t, StringComparison.OrdinalIgnoreCase))
        {
            char next = full[t.Length];
            if (next == ':' || next == '：' || next == '(' || next == '（'
                || next == '·' || next == '-' || next == '—' || next == ' ') return true;
        }
        if (t == "Weixin" || t == "Wechat")
            return full.StartsWith("微信", StringComparison.Ordinal)
                || string.Equals(full, "WeChat", StringComparison.OrdinalIgnoreCase);
        return false;
    }

    /// <summary>注册表兜底清单：弹层打不开时用，坐标全 0（契约 src=registry 的形状）</summary>
    private static List<TrayEntry> TrayListRegistryEntries()
    {
        var list = new List<TrayEntry>();
        var running = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in Process.GetProcesses())
        {
            try
            {
                string module = p.MainModule == null ? "" : p.MainModule.FileName;
                if (!string.IsNullOrWhiteSpace(module))
                {
                    string key = Path.GetFileName(module);
                    if (!running.ContainsKey(key)) running[key] = module;
                }
            }
            catch { }
            finally { p.Dispose(); }
        }
        try
        {
            using (var key = Registry.CurrentUser.OpenSubKey(@"Control Panel\NotifyIconSettings"))
            {
                if (key == null) return list;
                foreach (var subName in key.GetSubKeyNames())
                {
                    using (var sub = key.OpenSubKey(subName))
                    {
                        if (sub == null) continue;
                        string exe = Convert.ToString(sub.GetValue("ExecutablePath")) ?? "";
                        if (exe.Length == 0) continue;
                        try { exe = Environment.ExpandEnvironmentVariables(exe); } catch { }
                        string resolvedExe = exe;
                        if (!File.Exists(resolvedExe))
                        {
                            string candidate;
                            if (!running.TryGetValue(Path.GetFileName(exe), out candidate)) continue;
                            resolvedExe = candidate;
                        }
                        if (!running.ContainsKey(Path.GetFileName(resolvedExe))) continue;
                        string tip = Convert.ToString(sub.GetValue("InitialTooltip")) ?? "";
                        string icon = IconDataUri(resolvedExe);
                        if (icon.Length == 0) icon = SnapshotDataUri(sub.GetValue("IconSnapshot") as byte[]);
                        var entry = new TrayEntry();
                        entry.Index = list.Count;
                        entry.Raw = tip;
                        entry.Name = TrayDisplayName(tip);
                        if (entry.Name.Length == 0) entry.Name = Path.GetFileNameWithoutExtension(resolvedExe);
                        entry.Icon = icon;
                        list.Add(entry);
                    }
                }
            }
        }
        catch { return list; }
        return list;
    }

    private static string IconDataUri(string exe)
    {
        try
        {
            IntPtr[] large = new IntPtr[1];
            IntPtr[] small = new IntPtr[1];
            if (ExtractIconEx(exe, 0, large, small, 1) == 0 || large[0] == IntPtr.Zero) return "";
            using (var sourceIcon = System.Drawing.Icon.FromHandle(large[0]))
            using (var source = sourceIcon.ToBitmap())
            using (var bmp = new System.Drawing.Bitmap(64, 64, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            using (var ms = new MemoryStream())
            {
                using (var g = System.Drawing.Graphics.FromImage(bmp))
                {
                    g.Clear(System.Drawing.Color.Transparent);
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
                    g.DrawImage(source, new System.Drawing.Rectangle(0, 0, 64, 64));
                }
                bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                DestroyIcon(large[0]);
                if (small[0] != IntPtr.Zero) DestroyIcon(small[0]);
                return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
            }
        }
        catch
        {
            try
            {
                using (var ico = System.Drawing.Icon.ExtractAssociatedIcon(exe))
                using (var bmp = ico == null ? null : ico.ToBitmap())
                using (var ms = new MemoryStream())
                {
                    if (bmp == null) return "";
                    bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                    return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
                }
            }
            catch { return ""; }
        }
    }

    private static string SnapshotDataUri(byte[] bytes)
    {
        if (bytes == null || bytes.Length < 8 || bytes[0] != 0x89 || bytes[1] != 0x50) return "";
        return "data:image/png;base64," + Convert.ToBase64String(bytes);
    }

    /// <summary>诊断用：非 null 时托盘函数把分阶段耗时追加进来（tray-list --diag 专用）</summary>
    private static StringBuilder trayDiag;

    /// <summary>把弹层临时拉高到装得下全部按钮；--nogrow 可以关掉（A/B 对比用）</summary>
    private static bool trayGrowFlyout = true;

    /// <summary>注册表清单缓存：每次枚举进程要 300~500ms，serve 常驻时必须缓存（30s 过期）</summary>
    private static List<TrayEntry> trayRegistryCache;
    private static int trayRegistryCacheAt;
    private static readonly object trayRegistryLock = new object();

    /// <summary>
    /// 进程内图标缓存：同一个托盘项（按名字，空名按序号）这一次裁图失败时，
    /// 直接复用本进程上一次成功抓到的图 —— 单次抓图受动画/裁切影响有随机性，
    /// 但绝不该在「同一台机器、同一个托盘」上给出时有时无的图标。
    /// </summary>
    private static readonly Dictionary<string, string> trayIconCache =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    private static readonly object trayIconCacheLock = new object();

    private static List<TrayEntry> TrayListRegistryEntriesCached()
    {
        lock (trayRegistryLock)
        {
            int now = Environment.TickCount;
            if (trayRegistryCache != null && unchecked(now - trayRegistryCacheAt) < 30000)
                return trayRegistryCache;
            trayRegistryCache = TrayListRegistryEntries();
            trayRegistryCacheAt = now;
            return trayRegistryCache;
        }
    }

    /// <summary>
    /// 弹层窗口高度被「任务栏上方可用空间」卡住了，图标超过 3 行时最后一排会被裁掉，
    /// 那一排的图标在截图里根本不存在。把窗口临时拉高（内容要多少给多少），WinUI 会重新
    /// 布局，抓完图之后窗口马上就被挪到屏外，用户看不到。
    /// </summary>
    private static bool GrowFlyoutToContent(IntPtr flyout, List<System.Windows.Automation.AutomationElement> buttons)
    {
        NATIVE_RECT wr;
        if (!GetWindowRect(flyout, out wr)) return false;
        int h = wr.Bottom - wr.Top;
        // 用「行首 y + 正常格高 60」算需要的高度：被裁掉的格子 UIA 只报 24px 高，
        // 按 Top+Height 算会误判成「装得下」，这正是底行图标抓不到的原因。
        int needBottom = 0;
        foreach (var b in buttons)
        {
            System.Windows.Rect r = ElementRect(b);
            if (!IsUsableRect(r)) continue;
            int top = (int)Math.Round(r.Top) - wr.Top;
            if (top + 60 > needBottom) needBottom = top + 60;
        }
        if (needBottom <= h + 2) return false;
        int newH = Math.Min(needBottom + 12, 1400);
        int w = wr.Right - wr.Left;
        SetWindowPos(flyout, IntPtr.Zero, 0, 0, w, newH, SwpNoMove | SwpNoZorder | SwpNoActivate);
        return true;
    }

    /// <summary>诊断用：非 null 时把弹层截图存到这个路径，方便肉眼核对抠图效果（tray-list --shot 专用）</summary>
    private static string trayShotSavePath;

    private static bool IsUsableRect(System.Windows.Rect r)
    {
        return !r.IsEmpty && r.Width > 0 && r.Height > 0
            && !double.IsNaN(r.Left) && !double.IsNaN(r.Top)
            && !double.IsInfinity(r.Left) && !double.IsInfinity(r.Top);
    }

    /// <summary>
    /// 列出托盘弹层里的图标（名称 + 真实图标）。全程把弹层藏到屏幕外，用户看不到。
    /// 输出 v2 契约的一行 JSON：{"ok":true,"ms":412,"src":"flyout","items":[{i,n,t,x,y,w,h,icon}]}
    /// 弹层打不开时退回注册表清单（src=registry，坐标全 0）。
    /// </summary>
    public static string TrayList()
    {
        var sw = Stopwatch.StartNew();
        var items = new List<TrayEntry>();
        string src = "flyout";
        string err = "";
        long openMs = 0;
        TrayFlyoutSession session = null;
        try
        {
            session = TrayFlyoutSession.Open(800);
            openMs = session.OpenMs;
            if (!session.Opened) err = session.Error;
            else items = ReadFlyoutEntries(session);
        }
        catch (Exception ex) { err = "ERR:" + ex.GetType().Name; }
        finally
        {
            if (session != null)
            {
                try { session.Dispose(); } catch { }
                if (trayDiag != null) trayDiag.Append("close=").Append(session.CloseMs).Append("ms ");
            }
        }

        if (items.Count == 0)
        {
            var fallback = TrayListRegistryEntries();
            if (fallback.Count > 0) { items = fallback; src = "registry"; }
        }
        if (trayDiag != null)
            trayDiag.Append("open=").Append(openMs).Append(' ');
        return TrayListJson(items.Count > 0, src, sw.ElapsedMilliseconds, items, err);
    }

    private static List<TrayEntry> ReadFlyoutEntries(TrayFlyoutSession session)
    {
        var entries = new List<TrayEntry>();
        IntPtr flyout = session.Handle;
        var sw = Stopwatch.StartNew();

        // 弹层还在展开动画时最后一行按钮的 BoundingRectangle 是空的（Rect.Empty），
        // 必须等布局完成再枚举，否则 18 个图标会少掉底行。
        int rawCount = 0;
        var buttons = session.WaitButtons(240, out rawCount);
        long waitMs = sw.ElapsedMilliseconds;
        sw.Restart();
        if (buttons.Count == 0) return entries;

        // 弹层高度只够 3 行多一点：第 4 行的按钮会被窗口底边裁掉（UIA 只给 60x24，
        // 截图里干脆没有）。先把窗口拉高到装得下全部按钮，让 WinUI 重新布局再抓图。
        long growMs = 0;
        if (trayGrowFlyout && GrowFlyoutToContent(flyout, buttons))
        {
            growMs = sw.ElapsedMilliseconds;
            Pause(220);
            sw.Restart();
        }

        NATIVE_RECT wr;
        if (!GetWindowRect(flyout, out wr)) return entries;
        int shotW = wr.Right - wr.Left;
        int shotH = wr.Bottom - wr.Top;
        // 抓图必须在弹层还在原位（按 150% 渲染）时做：挪到屏外后按 100% 渲染，图标会小一圈。
        // 并且要等它真的画完（两帧指纹一致），否则底行会抓成空白。
        System.Drawing.Bitmap shot = CaptureStable(flyout, ref wr);
        shotW = wr.Right - wr.Left;
        shotH = wr.Bottom - wr.Top;
        if (shot != null && trayShotSavePath != null)
        {
            try { shot.Save(trayShotSavePath, System.Drawing.Imaging.ImageFormat.Png); } catch { }
        }
        long shotMs = sw.ElapsedMilliseconds;
        sw.Restart();

        // 枚举也必须在屏内做：窗口挪到 -30000 后 UIA 会把超出屏幕的矩形裁成 2px 高。
        var rects = new List<System.Windows.Rect>();
        foreach (System.Windows.Automation.AutomationElement button in buttons)
            rects.Add(ElementRect(button));
        NATIVE_POINT origin = new NATIVE_POINT();
        ClientToScreen(flyout, ref origin);
        long enumMs = sw.ElapsedMilliseconds;
        sw.Restart();

        // 图和矩形都到手了，现在才把弹层挪出屏幕（之后只剩本地计算 + 关闭）
        bool offscreen = session.MoveOffscreen();
        long moveMs = sw.ElapsedMilliseconds;
        sw.Restart();

        try
        {
            ShotPixels pixels = shot == null ? null : LockShot(shot);
            for (int i = 0; i < buttons.Count; i++)
            {
                var entry = new TrayEntry();
                entry.Index = i;
                entry.Raw = TrayNameOf(buttons[i]);
                entry.Name = TrayDisplayName(entry.Raw);
                System.Windows.Rect r = rects[i];
                if (IsUsableRect(r))
                {
                    entry.X = (int)Math.Round(r.Left) - origin.X;
                    entry.Y = (int)Math.Round(r.Top) - origin.Y;
                    entry.W = (int)Math.Round(r.Width);
                    entry.H = (int)Math.Round(r.Height);
                    entry.Icon = pixels == null ? "" : IconFromPixels(pixels, wr, r);
                }
                // 拿不到矩形的条目照样输出，坐标给 0：序号不能和 tray-click 错位
                entries.Add(entry);
            }

            // 1) 裁剪失败先用本进程上一次成功的图（serve 常驻时最有效，且是纯确定性的）
            foreach (var e in entries) RecallTrayIcon(e);

            // 2) 再退回注册表图标（按名字匹配），保证尽量每个 icon 都非空
            int shotIconN = 0;
            foreach (var e in entries) if (!string.IsNullOrEmpty(e.Icon)) shotIconN++;
            if (shotIconN < entries.Count)
            {
                var registry = TrayListRegistryEntriesCached();
                if (registry.Count > 0)
                {
                    foreach (var e in entries)
                    {
                        if (!string.IsNullOrEmpty(e.Icon)) continue;
                        // 空名字的按钮（托盘里有几个自己没 tooltip）没法按名字回退，
                        // 强行跑一遍注册表只会白花 450ms。直接跳过。
                        string key = NormalizeTrayName(e.Name);
                        if (key.Length == 0) continue;
                        foreach (var reg in registry)
                        {
                            string regName = NormalizeTrayName(reg.Name);
                            if (regName.Length == 0 || string.IsNullOrEmpty(reg.Icon)) continue;
                            if (string.Equals(regName, key, StringComparison.OrdinalIgnoreCase)
                                || (key.Length > 0 && regName.StartsWith(key, StringComparison.OrdinalIgnoreCase)))
                            {
                                e.Icon = reg.Icon;
                                break;
                            }
                        }
                    }
                }
            }

            // 3) 这次成功的图记进进程内缓存，下一次同一项抓图失败时直接复用
            foreach (var e in entries) RememberTrayIcon(e);

            if (trayDiag != null)
            {
                trayDiag.Append("raw=").Append(rawCount).Append(' ')
                    .Append("wr=").Append(wr.Left).Append(',').Append(wr.Top).Append(',')
                    .Append(shotW).Append('x').Append(shotH).Append(' ')
                    .Append("wait=").Append(waitMs).Append("ms grow=").Append(growMs)
                    .Append("ms shot=").Append(shotMs)
                    .Append("ms enum=").Append(enumMs).Append("ms")
                    .Append(" move=").Append(moveMs).Append(offscreen ? "[off]" : "[ONSCREEN]")
                    .Append(" build=").Append(sw.ElapsedMilliseconds).Append("ms n=").Append(entries.Count)
                    .Append(" shotNull=").Append(shot == null ? 1 : 0)
                    .Append(" pixNull=").Append(pixels == null ? 1 : 0)
                    .Append(" shotIconN=").Append(shotIconN);
                int iconOk = 0;
                foreach (var e in entries) if (!string.IsNullOrEmpty(e.Icon)) iconOk++;
                trayDiag.Append(" iconN=").Append(iconOk).Append(' ');
            }
        }
        finally
        {
            if (shot != null) shot.Dispose();
        }
        return entries;
    }

    /// <summary>
    /// 弹层里的 18 个图标按钮，按行优先树序返回。
    /// tray-list 的 i 和 tray-click 的序号必须是同一份顺序，所以两边都只走这个函数。
    /// </summary>
    private static List<System.Windows.Automation.AutomationElement> FlyoutButtonList(IntPtr flyout)
    {
        int ignored = 0;
        return FlyoutButtonList(flyout, out ignored);
    }

    private static List<System.Windows.Automation.AutomationElement> FlyoutButtonList(IntPtr flyout, out int rawCount)
    {
        rawCount = 0;
        var list = new List<System.Windows.Automation.AutomationElement>();
        if (flyout == IntPtr.Zero) return list;
        try
        {
            System.Windows.Automation.AutomationElement root =
                System.Windows.Automation.AutomationElement.FromHandle(flyout);
            if (root == null) return list;
            var condition = new System.Windows.Automation.AndCondition(
                new System.Windows.Automation.PropertyCondition(
                    System.Windows.Automation.AutomationElement.ControlTypeProperty,
                    System.Windows.Automation.ControlType.Button),
                new System.Windows.Automation.PropertyCondition(
                    System.Windows.Automation.AutomationElement.AutomationIdProperty,
                    TrayIconAutomationId));
            var found = root.FindAll(System.Windows.Automation.TreeScope.Descendants, condition);
            rawCount = found.Count;
            // 不再按矩形大小过滤：矩形异常只是坐标拿不到，序号必须保留（否则 tray-click 会错位）
            foreach (System.Windows.Automation.AutomationElement button in found) list.Add(button);
        }
        catch { }
        return list;
    }

    /// <summary>读元素矩形；拿不到给 Rect.Empty</summary>
    private static System.Windows.Rect ElementRect(System.Windows.Automation.AutomationElement element)
    {
        if (element == null) return System.Windows.Rect.Empty;
        try { return element.Current.BoundingRectangle; }
        catch { return System.Windows.Rect.Empty; }
    }

    private static string TrayListJson(bool ok, string src, long ms, List<TrayEntry> items, string err)
    {
        var sb = new StringBuilder();
        sb.Append("{\"ok\":").Append(ok ? "true" : "false");
        sb.Append(",\"ms\":").Append(ms);
        sb.Append(",\"src\":\"").Append(JsonEscape(src)).Append('"');
        if (!string.IsNullOrEmpty(err)) sb.Append(",\"err\":\"").Append(JsonEscape(err)).Append('"');
        sb.Append(",\"items\":[");
        for (int i = 0; i < items.Count; i++)
        {
            TrayEntry it = items[i];
            if (i > 0) sb.Append(',');
            sb.Append("{\"i\":").Append(it.Index)
              .Append(",\"n\":\"").Append(JsonEscape(it.Name == null ? "" : it.Name))
              .Append("\",\"t\":\"").Append(JsonEscape(it.Raw == null ? "" : it.Raw))
              .Append("\",\"x\":").Append(it.X)
              .Append(",\"y\":").Append(it.Y)
              .Append(",\"w\":").Append(it.W)
              .Append(",\"h\":").Append(it.H)
              .Append(",\"icon\":\"").Append(JsonEscape(it.Icon == null ? "" : it.Icon))
              .Append("\"}");
        }
        sb.Append("]");
        // 诊断信息放进 JSON 字段：stdout 在哨兵之前必须是「一行纯 JSON」，main.js 直接 JSON.parse
        if (trayDiag != null && trayDiag.Length > 0)
            sb.Append(",\"diag\":\"").Append(JsonEscape(trayDiag.ToString().Trim())).Append('"');
        sb.Append('}');
        return sb.ToString();
    }

    private static System.Drawing.Bitmap PrintWindowBitmap(IntPtr hwnd, NATIVE_RECT wr)
    {
        int w = wr.Right - wr.Left;
        int h = wr.Bottom - wr.Top;
        if (w <= 0 || h <= 0) return null;
        try
        {
            var bmp = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
            using (var g = System.Drawing.Graphics.FromImage(bmp))
            {
                IntPtr hdc = g.GetHdc();
                bool ok;
                try { ok = PrintWindow(hwnd, hdc, 2); }   // PW_RENDERFULLCONTENT
                finally { g.ReleaseHdc(hdc); }
                if (!ok) { bmp.Dispose(); return null; }
            }
            return bmp;
        }
        catch { return null; }
    }

    /// <summary>
    /// 截图指纹：连抓两帧比对，用来确认 WinUI 已经把弹层画完（动画中途抓图会缺底行图标）。
    /// </summary>
    private static int ShotHash(System.Drawing.Bitmap shot)
    {
        ShotPixels px = LockShot(shot);
        if (px == null || px.Data == null) return 0;
        unchecked
        {
            int hash = (int)2166136261u;
            for (int i = 0; i < px.Data.Length; i += 7)
                hash = (hash ^ px.Data[i]) * 16777619;
            return hash;
        }
    }

    /// <summary>
    /// 抓一张「画完」的弹层截图：连续两帧指纹一致、且窗口尺寸没变才算稳定，最多试 3 轮。
    /// 这是图标时有时无的另一半成因 —— 抓图抢在 WinUI 重排之前，裁出来的格子是空的。
    /// </summary>
    private static System.Drawing.Bitmap CaptureStable(IntPtr flyout, ref NATIVE_RECT wr)
    {
        System.Drawing.Bitmap shot = null;
        for (int attempt = 0; attempt < 3; attempt++)
        {
            if (shot != null) shot.Dispose();
            shot = PrintWindowBitmap(flyout, wr);
            if (shot == null) return null;
            if (attempt == 2) break;
            int h1 = ShotHash(shot);
            Pause(24);
            NATIVE_RECT wr2;
            if (!GetWindowRect(flyout, out wr2)) break;
            var probe = PrintWindowBitmap(flyout, wr2);
            if (probe == null) break;
            int h2 = ShotHash(probe);
            bool sameSize = (wr2.Right - wr2.Left) == (wr.Right - wr.Left)
                && (wr2.Bottom - wr2.Top) == (wr.Bottom - wr.Top);
            probe.Dispose();
            if (h1 == h2 && sameSize) break;
            wr = wr2;   // 尺寸/内容变了：按新矩形重抓
        }
        return shot;
    }

    private sealed class ShotPixels
    {
        public int Width;
        public int Height;
        public int Stride;
        public byte[] Data;    // BGRA
    }

    /// <summary>整张弹层截图 LockBits 一次，后面 18 个图标都从这块内存里裁（旧实现逐像素 GetPixel 太慢）</summary>
    private static ShotPixels LockShot(System.Drawing.Bitmap shot)
    {
        if (shot == null) return null;
        System.Drawing.Imaging.BitmapData data = null;
        try
        {
            data = shot.LockBits(
                new System.Drawing.Rectangle(0, 0, shot.Width, shot.Height),
                System.Drawing.Imaging.ImageLockMode.ReadOnly,
                System.Drawing.Imaging.PixelFormat.Format32bppArgb);
            var pixels = new ShotPixels();
            pixels.Width = shot.Width;
            pixels.Height = shot.Height;
            pixels.Stride = data.Stride;
            pixels.Data = new byte[data.Stride * shot.Height];
            Marshal.Copy(data.Scan0, pixels.Data, 0, pixels.Data.Length);
            return pixels;
        }
        catch { return null; }
        finally
        {
            if (data != null) { try { shot.UnlockBits(data); } catch { } }
        }
    }

    /// <summary>图标缓存的键：优先用清洗后的名字（同名图标就是同一个程序），空名退回序号</summary>
    private static string TrayIconKey(TrayEntry entry)
    {
        string k = NormalizeTrayName(entry.Name);
        return k.Length == 0 ? "#" + entry.Index : k;
    }

    private static void RememberTrayIcon(TrayEntry entry)
    {
        if (string.IsNullOrEmpty(entry.Icon)) return;
        string k = TrayIconKey(entry);
        lock (trayIconCacheLock) trayIconCache[k] = entry.Icon;
    }

    private static bool RecallTrayIcon(TrayEntry entry)
    {
        if (!string.IsNullOrEmpty(entry.Icon)) return true;
        string k = TrayIconKey(entry);
        string icon;
        lock (trayIconCacheLock)
        {
            if (!trayIconCache.TryGetValue(k, out icon) || string.IsNullOrEmpty(icon)) return false;
        }
        entry.Icon = icon;
        return true;
    }

    /// <summary>
    /// 从一个按钮矩形的截图里抠出图标：四边泛洪抠掉弹层底色 + 去掉四周空白 + 缩放到 48~64px。
    /// 返回 PNG data URI；抠不出东西返回 ""。
    /// </summary>
    private static string IconFromPixels(ShotPixels shot, NATIVE_RECT shotRect, System.Windows.Rect r)
    {
        if (shot == null || shot.Data == null || !IsUsableRect(r)) return "";
        try
        {
            int bx = (int)Math.Round(r.Left) - shotRect.Left;
            int by = (int)Math.Round(r.Top) - shotRect.Top;
            int bw = (int)Math.Round(r.Width);
            int bh = (int)Math.Round(r.Height);
            if (bw < 16 || bh < 16) return "";

            // 往里收一圈：按钮四周有圆角和高亮描边
            int inset = Math.Max(4, (int)Math.Round(Math.Min(bw, bh) * 0.12));
            int sx = Math.Max(0, bx + inset);
            int sy = Math.Max(0, by + inset);
            int ex = Math.Min(shot.Width, bx + bw - inset);
            int ey = Math.Min(shot.Height, by + bh - inset);
            int w = ex - sx;
            int h = ey - sy;
            if (w < 8 || h < 8) return "";

            byte[] crop = new byte[w * h * 4];
            for (int y = 0; y < h; y++)
                Buffer.BlockCopy(shot.Data, (sy + y) * shot.Stride + sx * 4, crop, y * w * 4, w * 4);

            // 底色采样：左上角 + 上边中点（弹层是纯色卡片，两处采样足够）
            int midIndex = ((h > 1 ? 1 : 0) * w + w / 2) * 4;
            int[] bgA = new int[] { crop[0], crop[1], crop[2] };
            int[] bgB = new int[] { crop[midIndex], crop[midIndex + 1], crop[midIndex + 2] };

            bool[] isBackground = new bool[w * h];
            var queue = new Queue<int>();
            // 只从四条边泛洪：图标中间被前景包住的同色区域（字母 e 的孔）要保留，
            // 否则会在图标上打出透明的洞。
            for (int y = 0; y < h; y++)
            {
                for (int x = 0; x < w; x++)
                {
                    if (x != 0 && y != 0 && x != w - 1 && y != h - 1) continue;
                    int p = y * w + x;
                    int i = p * 4;
                    if (crop[i + 3] == 0 || IsTrayBackdrop(crop, i, bgA, bgB))
                    {
                        isBackground[p] = true;
                        queue.Enqueue(p);
                    }
                }
            }
            while (queue.Count > 0)
            {
                int p = queue.Dequeue();
                int px = p % w;
                int py = p / w;
                if (px > 0) VisitBackground(crop, isBackground, queue, p - 1, w, bgA, bgB);
                if (px < w - 1) VisitBackground(crop, isBackground, queue, p + 1, w, bgA, bgB);
                if (py > 0) VisitBackground(crop, isBackground, queue, p - w, w, bgA, bgB);
                if (py < h - 1) VisitBackground(crop, isBackground, queue, p + w, w, bgA, bgB);
            }

            int minX = w, minY = h, maxX = -1, maxY = -1;
            for (int y = 0; y < h; y++)
            {
                for (int x = 0; x < w; x++)
                {
                    if (isBackground[y * w + x]) continue;
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
            if (maxX < minX || maxY < minY) return "";
            int cw = maxX - minX + 1;
            int ch = maxY - minY + 1;

            // 契约要求 48~64px：太小的按比例放大
            float k = 1f;
            if (Math.Min(cw, ch) < 48)
            {
                k = 48f / Math.Min(cw, ch);
                if (Math.Max(cw, ch) * k > 64f) k = 64f / Math.Max(cw, ch);
                if (k < 1f) k = 1f;
            }
            int ow = Math.Max(1, (int)Math.Round(cw * k));
            int oh = Math.Max(1, (int)Math.Round(ch * k));

            using (var small = new System.Drawing.Bitmap(cw, ch, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            {
                System.Drawing.Imaging.BitmapData target = small.LockBits(
                    new System.Drawing.Rectangle(0, 0, cw, ch),
                    System.Drawing.Imaging.ImageLockMode.WriteOnly,
                    System.Drawing.Imaging.PixelFormat.Format32bppArgb);
                try
                {
                    byte[] outBuf = new byte[target.Stride * ch];
                    for (int y = 0; y < ch; y++)
                    {
                        for (int x = 0; x < cw; x++)
                        {
                            int src = (minY + y) * w + (minX + x);
                            int si = src * 4;
                            int di = y * target.Stride + x * 4;
                            outBuf[di] = crop[si];
                            outBuf[di + 1] = crop[si + 1];
                            outBuf[di + 2] = crop[si + 2];
                            outBuf[di + 3] = isBackground[src] ? (byte)0 : (byte)255;
                        }
                    }
                    Marshal.Copy(outBuf, 0, target.Scan0, outBuf.Length);
                }
                finally { small.UnlockBits(target); }

                using (var ms = new MemoryStream())
                {
                    if (ow == cw && oh == ch)
                    {
                        small.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                    }
                    else
                    {
                        using (var big = new System.Drawing.Bitmap(ow, oh, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
                        {
                            using (var g = System.Drawing.Graphics.FromImage(big))
                            {
                                g.Clear(System.Drawing.Color.Transparent);
                                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                                g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
                                g.DrawImage(small, new System.Drawing.Rectangle(0, 0, ow, oh));
                            }
                            big.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                        }
                    }
                    return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
                }
            }
        }
        catch { return ""; }
    }

    private static bool IsTrayBackdrop(byte[] crop, int index, int[] bgA, int[] bgB)
    {
        return ColorClose(crop, index, bgA, 45) || ColorClose(crop, index, bgB, 45);
    }

    private static bool ColorClose(byte[] crop, int index, int[] bg, int tolerance)
    {
        int db = Math.Abs(crop[index] - bg[0]);
        int dg = Math.Abs(crop[index + 1] - bg[1]);
        int dr = Math.Abs(crop[index + 2] - bg[2]);
        return db + dg + dr <= tolerance;
    }

    private static void VisitBackground(byte[] crop, bool[] isBackground, Queue<int> queue,
        int p, int w, int[] bgA, int[] bgB)
    {
        if (isBackground[p]) return;
        int i = p * 4;
        if (crop[i + 3] != 0 && !IsTrayBackdrop(crop, i, bgA, bgB)) return;
        isBackground[p] = true;
        queue.Enqueue(p);
    }

    // 测试：把托盘弹层移到屏幕外后用 PrintWindow 离屏渲染，验证能否不打扰用户地取图。
    public static string TrayShot(string path, string offscreenText)
    {
        IntPtr fly = IntPtr.Zero;
        try
        {
            TrayPopup();
            System.Threading.Thread.Sleep(900);
            fly = FindWindow("TopLevelWindowForOverflowXamlIsland", null);
            if (fly == IntPtr.Zero || !IsWindowVisible(fly)) return "NO_FLYOUT";
            if (offscreenText == "1")
            {
                SetWindowPos(fly, IntPtr.Zero, -20000, -20000, 0, 0, 0x0001 | 0x0004 | 0x0010);
                System.Threading.Thread.Sleep(260);
            }
            NATIVE_RECT r;
            if (!GetWindowRect(fly, out r)) return "NORECT";
            int w = r.Right - r.Left, h = r.Bottom - r.Top;
            if (w < 8 || h < 8) return "BADRECT," + w + "," + h;
            using (var bmp = new System.Drawing.Bitmap(w, h))
            {
                using (var g = System.Drawing.Graphics.FromImage(bmp))
                {
                    IntPtr hdc = g.GetHdc();
                    bool ok = PrintWindow(fly, hdc, 2);
                    g.ReleaseHdc(hdc);
                    if (!ok) return "PRINTFAIL";
                }
                bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
            }
            return "OK," + w + "," + h;
        }
        catch (Exception ex) { return "ERR," + ex.Message; }
        finally
        {
            const byte VK_ESCAPE = 0x1B;
            keybd_event(VK_ESCAPE, 0, 0, UIntPtr.Zero);
            keybd_event(VK_ESCAPE, 0, 0x0002, UIntPtr.Zero);
        }
    }

    // 托盘图标只存在于系统弹层里，只能趁弹层可见时截屏取出真实图标。
    // 弹层是亚克力/半透明材质：先等它动画结束，再把按钮底色抠成透明并裁到图标本身。
    private static string CaptureTrayIcon(System.Windows.Rect r)
    {
        try
        {
            int w = (int)Math.Round(r.Width), h = (int)Math.Round(r.Height);
            if (w < 12 || h < 12 || w > 200 || h > 200) return "";
            using (var src = new System.Drawing.Bitmap(w, h))
            {
                using (var g = System.Drawing.Graphics.FromImage(src))
                {
                    g.CopyFromScreen((int)r.Left, (int)r.Top, 0, 0, new System.Drawing.Size(w, h));
                }
                var c0 = src.GetPixel(0, 0);
                var c1 = src.GetPixel(w - 1, 0);
                var c2 = src.GetPixel(0, h - 1);
                var c3 = src.GetPixel(w - 1, h - 1);
                int spread = Math.Abs(c0.R - c1.R) + Math.Abs(c0.G - c1.G) + Math.Abs(c0.B - c1.B)
                           + Math.Abs(c0.R - c2.R) + Math.Abs(c0.G - c2.G) + Math.Abs(c0.B - c2.B)
                           + Math.Abs(c0.R - c3.R) + Math.Abs(c0.G - c3.G) + Math.Abs(c0.B - c3.B);
                bool uniform = spread <= 60;   // 四角同色：按钮透明底
                int minX = w, minY = h, maxX = -1, maxY = -1;
                using (var dst = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
                {
                    for (int y = 0; y < h; y++)
                    {
                        for (int x = 0; x < w; x++)
                        {
                            var c = src.GetPixel(x, y);
                            bool isBg = uniform && Math.Abs(c.R - c0.R) + Math.Abs(c.G - c0.G) + Math.Abs(c.B - c0.B) <= 24;
                            if (isBg) { dst.SetPixel(x, y, System.Drawing.Color.Transparent); continue; }
                            dst.SetPixel(x, y, System.Drawing.Color.FromArgb(255, c.R, c.G, c.B));
                            if (x < minX) minX = x;
                            if (y < minY) minY = y;
                            if (x > maxX) maxX = x;
                            if (y > maxY) maxY = y;
                        }
                    }
                    if (maxX < 0) return "";
                    int pad = 1;
                    int cx = Math.Max(0, minX - pad), cy = Math.Max(0, minY - pad);
                    int cw = Math.Min(w - 1, maxX + pad) - cx + 1;
                    int ch = Math.Min(h - 1, maxY + pad) - cy + 1;
                    using (var crop = dst.Clone(new System.Drawing.Rectangle(cx, cy, cw, ch), System.Drawing.Imaging.PixelFormat.Format32bppArgb))
                    using (var ms = new MemoryStream())
                    {
                        crop.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                        return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
                    }
                }
            }
        }
        catch { return ""; }
    }

    private static string NormalizeTrayName(string s)
    {
        var sb = new StringBuilder();
        foreach (char c in (s ?? "")) { if (!char.IsWhiteSpace(c)) sb.Append(c); }
        return sb.ToString();
    }

    /// <summary>托盘按钮名常带状态后缀（"QQ: 12345678\n声音: 开启…"、"微信（3）"、"火绒安全软件..."），按前缀匹配，避免误中 "QQ音乐"</summary>
    private static bool TrayNameMatches(string buttonName, string target)
    {
        if (string.IsNullOrEmpty(target)) return false;
        string n = NormalizeTrayName(buttonName);
        if (n.Length == 0) return false;
        // NotifyIconSettings keeps the executable's English product name,
        // while the Win11 XAML flyout exposes the localized display name.
        // Match the known bilingual clients before applying prefix rules.
        if (target.Equals("Weixin", StringComparison.OrdinalIgnoreCase) && n.StartsWith("微信", StringComparison.OrdinalIgnoreCase)) return true;
        if (target.Equals("Wechat", StringComparison.OrdinalIgnoreCase) && n.StartsWith("微信", StringComparison.OrdinalIgnoreCase)) return true;
        if (target.StartsWith("火绒", StringComparison.OrdinalIgnoreCase) && n.StartsWith("火绒", StringComparison.OrdinalIgnoreCase)) return true;
        if (string.Equals(n, target, StringComparison.OrdinalIgnoreCase)) return true;
        // 原生托盘按钮名经常用省略号收尾（"火绒安全软件..."），去掉后再比一次
        string trimmed = n.TrimEnd('.', '…', '⋯', '。');
        if (trimmed.Length > 0 && string.Equals(trimmed, target, StringComparison.OrdinalIgnoreCase)) return true;
        if (n.StartsWith(target + ":", StringComparison.OrdinalIgnoreCase)) return true;
        if (n.StartsWith(target + "：", StringComparison.OrdinalIgnoreCase)) return true;
        if (n.StartsWith(target + "(", StringComparison.OrdinalIgnoreCase)) return true;
        if (n.StartsWith(target + "（", StringComparison.OrdinalIgnoreCase)) return true;
        // 目标名是按钮名去掉省略号后的前缀（"火绒安全软件" vs "火绒安全软件（已启用）"）
        if (target.Length >= 3 && trimmed.Length > target.Length &&
            trimmed.StartsWith(target, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

    public static string MoveCursor(string xText, string yText)
    {
        int x, y;
        if (!int.TryParse(xText, out x) || !int.TryParse(yText, out y)) return "BADARGS";
        SetCursorPos(x, y);
        return "OK";
    }

    public static string ClickPoint(string xText, string yText)
    {
        int x, y;
        if (!int.TryParse(xText, out x) || !int.TryParse(yText, out y)) return "BADARGS";
        SetCursorPos(x, y);
        System.Threading.Thread.Sleep(120);
        mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); // LEFTDOWN
        mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero); // LEFTUP
        return "OK";
    }

    public static string TrayState()
    {
        IntPtr fly = FindWindow("TopLevelWindowForOverflowXamlIsland", null);
        if (fly == IntPtr.Zero) return "NONE";
        bool visible = IsWindowVisible(fly);
        NATIVE_RECT rect;
        GetWindowRect(fly, out rect);
        return (visible ? "VISIBLE" : "HIDDEN") + "," + rect.Left + "," + rect.Top + "," + (rect.Right - rect.Left) + "," + (rect.Bottom - rect.Top);
    }

    // ---------------------------------------------------------------- 音量 / 电池

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumeratorComObject { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        int Activate(ref Guid iid, int clsCtx, IntPtr activationParams,
            [MarshalAs(UnmanagedType.IUnknown)] out object interfacePointer);
    }

    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        int RegisterControlChangeNotify(IntPtr notify);
        int UnregisterControlChangeNotify(IntPtr notify);
        int GetChannelCount(out int count);
        int SetMasterVolumeLevel(float level, ref Guid eventContext);
        int SetMasterVolumeLevelScalar(float level, ref Guid eventContext);
        int GetMasterVolumeLevel(out float level);
        int GetMasterVolumeLevelScalar(out float level);
        int SetChannelVolumeLevel(uint channel, float level, ref Guid eventContext);
        int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid eventContext);
        int GetChannelVolumeLevel(uint channel, out float level);
        int GetChannelVolumeLevelScalar(uint channel, out float level);
        int SetMute(bool mute, ref Guid eventContext);
        int GetMute(out bool mute);
    }

    private static IAudioEndpointVolume GetEndpointVolume()
    {
        try
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            IMMDevice device;
            int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device); // eRender, eMultimedia
            if (hr != 0 || device == null) return null;
            Guid iid = typeof(IAudioEndpointVolume).GUID;
            object obj;
            hr = device.Activate(ref iid, 23 /*CLSCTX_ALL*/, IntPtr.Zero, out obj);
            if (hr != 0) return null;
            return obj as IAudioEndpointVolume;
        }
        catch { return null; }
    }

    public static string VolumeGet()
    {
        try
        {
            var vol = GetEndpointVolume();
            if (vol == null) return "NOAUDIO";
            float level;
            bool muted;
            vol.GetMasterVolumeLevelScalar(out level);
            vol.GetMute(out muted);
            return "OK," + (int)Math.Round(level * 100) + "," + (muted ? "1" : "0");
        }
        catch { return "ERROR"; }
    }

    public static string VolumeSet(string valueText)
    {
        int value;
        if (!int.TryParse(valueText, out value)) return "BADARGS";
        if (value < 0) value = 0;
        if (value > 100) value = 100;
        try
        {
            var vol = GetEndpointVolume();
            if (vol == null) return "NOAUDIO";
            Guid ctx = Guid.Empty;
            int hr = vol.SetMasterVolumeLevelScalar(value / 100f, ref ctx);
            return hr == 0 ? "OK" : "ERROR";
        }
        catch { return "ERROR"; }
    }

    public static string VolumeMute(string mode)
    {
        try
        {
            var vol = GetEndpointVolume();
            if (vol == null) return "NOAUDIO";
            bool muted;
            vol.GetMute(out muted);
            bool next = mode == "toggle" ? !muted : (mode == "1" || mode == "true");
            Guid ctx = Guid.Empty;
            vol.SetMute(next, ref ctx);
            return "OK," + (next ? "1" : "0");
        }
        catch { return "ERROR"; }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SYSTEM_POWER_STATUS
    {
        public byte ACLineStatus;
        public byte BatteryFlag;
        public byte BatteryLifePercent;
        public byte SystemStatusFlag;
        public int BatteryLifeTime;
        public int BatteryFullLifeTime;
    }

    [DllImport("kernel32.dll")]
    private static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS status);

    public static string Battery()
    {
        try
        {
            SYSTEM_POWER_STATUS status;
            if (!GetSystemPowerStatus(out status)) return "ERROR";
            bool present = status.BatteryFlag != 128 && status.BatteryFlag != 255;
            int percent = status.BatteryLifePercent == 255 ? -1 : status.BatteryLifePercent;
            bool charging = (status.BatteryFlag & 0x08) != 0;
            bool ac = status.ACLineStatus == 1;
            return "OK," + percent + "," + (ac ? "1" : "0") + "," + (charging ? "1" : "0") + "," + (present ? "1" : "0");
        }
        catch { return "ERROR"; }
    }

    public static string DockState()
    {
        IntPtr h = FindWindow(null, "桌面仓库 Dock");
        if (h == IntPtr.Zero) return "NONE";
        bool visible = IsWindowVisible(h);
        NATIVE_RECT rect;
        GetWindowRect(h, out rect);
        return (visible ? "VISIBLE" : "HIDDEN") + "," + rect.Left + "," + rect.Top + "," + (rect.Right - rect.Left) + "," + (rect.Bottom - rect.Top);
    }

    /// <summary>
    /// 看门狗：等目标进程退出后，如果没有新实例接手，就把任务栏和桌面图标恢复回来。
    /// 用来兜底“应用被强杀 / 崩溃”的情况——否则桌面会停在“任务栏隐藏 + 图标隐藏”的状态。
    /// </summary>
    public static string Watchdog(string pidText, string electronExePath)
    {
        int pid;
        if (!int.TryParse(pidText, out pid) || pid <= 0) return "BADPID";
        try
        {
            Process target = Process.GetProcessById(pid);
            target.WaitForExit();
        }
        catch { /* 目标早已退出 */ }

        // Also recover the one prepared window after a forced process-tree
        // termination, which cannot run the event watcher's finally block.
        RestoreGenieTransition(pid);

        // 给重启留一点时间：连续重启时旧看门狗不能把刚隐藏的图标又放出来
        System.Threading.Thread.Sleep(1800);

        if (!string.IsNullOrEmpty(electronExePath) && OtherInstanceRunning(electronExePath)) return "REPLACED";

        TopbarRelease();
        ApplyTaskbar("show");
        Apply("show");
        return "RESTORED";
    }

    private static bool OtherInstanceRunning(string exePath)
    {
        string full;
        try { full = Path.GetFullPath(exePath); }
        catch { return false; }

        Process[] list;
        try { list = Process.GetProcessesByName("electron"); }
        catch { return false; }

        foreach (Process p in list)
        {
            try
            {
                if (p.MainModule != null &&
                    string.Equals(Path.GetFullPath(p.MainModule.FileName), full, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            catch { /* 权限/已退出 */ }
            finally { p.Dispose(); }
        }
        return false;
    }

    /// <summary>常驻模式的帧分隔符：main.js 按这个哨兵切分每条子命令的输出</summary>
    private const string HelperEndMarker = "__DSH_END__";

    // ---------------------------------------------------------------- 原生托盘（dock 模式用）

    // SW_SHOWNA：显示但不激活。任务栏只是「显示」还不够，Win11 的托盘弹层要任务栏当前台窗口
    // 才会把内容合成到屏幕上（我们自己 cloak 或改透明度都不行，实测只有真前台 + 真鼠标点击有效）。
    private const int SwShowNa = 8;

    private static bool nativeTrayDiag;
    private static readonly StringBuilder nativeTrayPhases = new StringBuilder();

    private static void Phase(string name, Stopwatch sw)
    {
        if (!nativeTrayDiag && !attentionDiag) return;
        nativeTrayPhases.Append(name).Append('=').Append(sw.ElapsedMilliseconds).Append("ms ");
        sw.Restart();
    }

    private static string NativeTrayStatePath()
    {
        return Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "data", "tmp", "native-tray-state.txt"));
    }

    private static uint GetAppBarState(IntPtr tray)
    {
        var data = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = tray };
        return (uint)SHAppBarMessage(4, ref data).ToUInt64();   // ABM_GETSTATE
    }

    private static void SetAppBarState(IntPtr tray, uint state)
    {
        var data = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = tray, lParam = new IntPtr((long)state) };
        SHAppBarMessage(10, ref data);                          // ABM_SETSTATE
    }

    private static string Rect4(NATIVE_RECT r)
    {
        return r.Left + "," + r.Top + "," + (r.Right - r.Left) + "," + (r.Bottom - r.Top);
    }

    /// <summary>真实鼠标点击一个屏幕坐标（InvokePattern 在这里没用：shell 不认为「人点过」就不合成弹层）。</summary>
    private static bool ClickScreenPoint(int x, int y)
    {
        if (!SetCursorPos(x, y)) return false;
        Pause(40);
        mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);   // LEFTDOWN
        Pause(20);
        mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);   // LEFTUP
        // 注入的鼠标消息是异步投递的：立刻把光标挪回去的话，点击可能落到新位置而打空。
        Pause(70);
        return true;
    }

    /// <summary>工作区是否已经是整屏（只读，不广播）。</summary>
    private static bool WorkAreaIsFull()
    {
        int width = GetSystemMetrics(0);
        int height = GetSystemMetrics(1);
        if (width <= 0 || height <= 0) return false;
        NATIVE_RECT rect = new NATIVE_RECT();
        if (!SystemParametersInfo(0x0030, 0, ref rect, 0)) return false;
        return rect.Left == 0 && rect.Top == TopbarInset() && rect.Right == width && rect.Bottom == height;
    }

    /// <summary>
    /// 把工作区压回整屏；已经是整屏就什么都不做。
    /// 这里**不带 SPIF_SENDCHANGE**：带广播时 SystemParametersInfo 会同步给每个顶层窗口发
    /// WM_SETTINGCHANGE，任务栏显示期间实测要 1.8~2.2 秒；不广播只是不改各窗口的布局缓存，
    /// 正是我们要的（避免 Dock / 已最大化窗口跟着跳位）。
    /// </summary>
    private static string EnsureFullWorkArea()
    {
        if (WorkAreaIsFull()) return "SKIP";
        int width = GetSystemMetrics(0);
        int height = GetSystemMetrics(1);
        NATIVE_RECT rect = new NATIVE_RECT { Left = 0, Top = TopbarInset(), Right = width, Bottom = height };
        return SystemParametersInfo(SPI_SETWORKAREA, 0, ref rect, 0) ? "FULL" : "FAILED";
    }
    /// <summary>
    /// 把任务栏从 dock 模式的「自动隐藏 + 隐藏」恢复成常显，并把焦点还给原来的前台窗口。
    /// open 失败和 close 都走这里，保证任务栏不会卡在可见状态。
    /// </summary>
    /// <summary>读当前工作区（不触发广播）。</summary>
    private static bool TryGetWorkArea(out NATIVE_RECT rect)
    {
        rect = new NATIVE_RECT();
        return SystemParametersInfo(0x0030, 0, ref rect, 0);
    }

    /// <summary>把工作区静默恢复成指定矩形（不带 SPIF_SENDCHANGE，避免逐个窗口重排）。</summary>
    private static void SetWorkAreaQuiet(NATIVE_RECT target)
    {
        NATIVE_RECT cur;
        if (!TryGetWorkArea(out cur)) return;
        if (cur.Left == target.Left && cur.Top == target.Top && cur.Right == target.Right && cur.Bottom == target.Bottom) return;
        SystemParametersInfo(0x002F, 0, ref target, 0);
    }

    /// <summary>等窗口矩形稳定：连续两次采样（间隔 80ms）完全相同才算稳定，最多等 budgetMs。</summary>
    private static bool WaitTrayRectStable(IntPtr hwnd, int budgetMs, out NATIVE_RECT rect)
    {
        rect = new NATIVE_RECT();
        if (hwnd == IntPtr.Zero) return false;
        NATIVE_RECT prev;
        if (!GetWindowRect(hwnd, out prev)) return false;
        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < budgetMs)
        {
            Pause(80);
            NATIVE_RECT cur;
            if (!GetWindowRect(hwnd, out cur)) continue;
            if (cur.Left == prev.Left && cur.Top == prev.Top && cur.Right == prev.Right && cur.Bottom == prev.Bottom)
            {
                rect = cur;
                return true;
            }
            prev = cur;
        }
        rect = prev;
        return false;
    }

    /// <summary>
    /// 等任务栏真正"落到底"：既要矩形连续两次不变，又要底边贴住屏幕底边。
    /// 任务栏从隐藏滑入时中途会短暂停住（实测卡在 y=1598），只比两次矩形是否相同会误判成稳定，
    /// 于是按 1598 那排的旧箭头坐标去点必然落空。预算内没落定就再 Show 一次。
    /// </summary>
    private static bool WaitTrayDocked(IntPtr hwnd, int budgetMs, out NATIVE_RECT rect)
    {
        rect = new NATIVE_RECT();
        if (hwnd == IntPtr.Zero) return false;
        int screenH = GetSystemMetrics(1);
        var sw = Stopwatch.StartNew();
        NATIVE_RECT prev;
        bool havePrev = GetWindowRect(hwnd, out prev);
        int nextReshow = 400;
        while (sw.ElapsedMilliseconds < budgetMs)
        {
            Pause(60);
            NATIVE_RECT cur;
            if (!GetWindowRect(hwnd, out cur)) continue;
            int h = cur.Bottom - cur.Top;
            // 必须真正贴住屏幕底边：自动隐藏的任务栏"只露 2px"时 Bottom=1670、Top=1598，
            // 也满足 Bottom>=screenH，之前用宽松判断会把它当成已落定，点 y=1564 就落到桌面上。
            bool docked = h >= 30 && Math.Abs(cur.Bottom - screenH) <= 2;
            bool same = havePrev
                && cur.Left == prev.Left && cur.Top == prev.Top
                && cur.Right == prev.Right && cur.Bottom == prev.Bottom;
            if (docked && same)
            {
                rect = cur;
                return true;
            }
            // Preserve auto-hide: toggling it makes Explorer reserve work area again.
            if (!docked && sw.ElapsedMilliseconds >= nextReshow)
            {
                try
                {
                    ShowWindowAsync(hwnd, SwShowNa);
                    SetForegroundWindow(hwnd);
                }
                catch { }
                nextReshow += 500;
            }
            prev = cur;
            havePrev = true;
        }
        if (havePrev) rect = prev;
        return false;
    }
    /// <summary>
    /// native-tray open 失败时的收尾：把 autoHide 位、可见性、工作区、焦点都恢复成调用前的样子。
    /// 不走 FocusWindow 作用于任务栏（它会对不可见窗口补 ShowWindow，把任务栏重新拉出来）。
    /// </summary>
    private static void NativeTrayFailRestore(IntPtr tray, IntPtr fg, uint priorState, bool priorVisible, NATIVE_RECT priorWork, bool hadWork)
    {
        if (tray != IntPtr.Zero)
        {
            try { SetAppBarState(tray, priorState); } catch { }
            try { ShowWindowAsync(tray, priorVisible ? SwShowNa : SwHide); } catch { }
            if (!priorVisible) WaitInvisible(tray, 300);
        }
        if (hadWork) SetWorkAreaQuiet(priorWork); else EnsureFullWorkArea();
        IntPtr flyNow = FindTrayFlyout();
        if (fg != IntPtr.Zero && fg != tray && fg != flyNow && IsWindow(fg) && IsWindowVisible(fg))
        {
            try { FocusWindow(fg.ToInt64().ToString()); } catch { }
        }
    }
    private static void NativeTrayRestore(IntPtr tray, IntPtr fg)
    {
        if (tray != IntPtr.Zero)
        {
            try { ShowWindowAsync(tray, SwHide); } catch { }
        }
        EnsureFullWorkArea();
        // 只把焦点还给「本来是普通窗口、现在仍然可见」的目标。fg 是任务栏/弹层，或已不可见时一律跳过：
        // FocusWindow 内部会对不可见窗口补 ShowWindow，用在任务栏上就是把 close 刚藏好的任务栏重新拉出来。
        IntPtr flyNow = FindTrayFlyout();
        if (fg != IntPtr.Zero && fg != tray && fg != flyNow && IsWindow(fg) && IsWindowVisible(fg))
        {
            try { FocusWindow(fg.ToInt64().ToString()); } catch { }
        }
    }

    /// <summary>
    /// 任务栏的 UIA 只有在 shell 自己的浮层（搜索、开始菜单、右键菜单…）都收起来时才读得到。
    /// 实测前台停着「搜索」（class=Windows.UI.Core.CoreWindow, title=搜索）时，
    /// 任务栏哪怕可见，UIA 里也一个按钮都没有，native-tray open 会稳定报 NO_BUTTON。
    /// 所以开弹层和读未读之前，先把这类 shell 浮层用 ESC 收掉（它们本来也是点别处就消失的）。
    /// </summary>
    private static bool DismissShellOverlay()
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return false;
        var cls = new StringBuilder(256);
        GetClassName(fg, cls, cls.Capacity);
        string name = cls.ToString();
        if (name.IndexOf("Windows.UI.", StringComparison.OrdinalIgnoreCase) < 0
            && name.IndexOf("XamlExplorerHostIslandWindow", StringComparison.OrdinalIgnoreCase) < 0
            && name.IndexOf("TopLevelWindowForOverflowXamlIsland", StringComparison.OrdinalIgnoreCase) < 0)
        {
            return false;
        }
        // 弹层本身不归这里管（调用方有自己的 CloseFlyoutNow），别把它 ESC 掉。
        IntPtr fly = FindTrayFlyout();
        if (fly != IntPtr.Zero && fg == fly) return false;
        for (int i = 0; i < 2; i++)
        {
            keybd_event(0x1B, 0, 0, UIntPtr.Zero);       // VK_ESCAPE
            Pause(30);
            keybd_event(0x1B, 0, 0x0002, UIntPtr.Zero);
            Pause(150);
            if (GetForegroundWindow() != fg) return true;
        }
        return false;
    }

    /// <summary>native-tray open：让真任务栏显示并前台化，再真实鼠标点开「隐藏的图标」弹层。</summary>
    public static string NativeTray(string mode, bool keepTaskbar = false)
    {
        var sw = Stopwatch.StartNew();
        string m = (mode ?? "").Trim().ToLowerInvariant();
        if (m == "close") return NativeTrayClose(sw, keepTaskbar);
        if (m != "open") return "{\"ok\":false,\"error\":\"BADMODE\",\"ms\":" + sw.ElapsedMilliseconds + "}";

        IntPtr tray = FindTrayWin();
        if (tray == IntPtr.Zero)
            return "{\"ok\":false,\"error\":\"NO_TRAY\",\"ms\":" + sw.ElapsedMilliseconds + "}";

        var ph = Stopwatch.StartNew();
        IntPtr fg = GetForegroundWindow();
        // 前台可能就是任务栏/弹层自己（上一次调用遗留）。若把它存进状态文件，close 的「还焦点」
        // 会调 FocusWindow —— 它对不可见窗口会补 ShowWindow，等于把刚藏好的任务栏又显示出来。
        if (fg == tray || fg == FindTrayFlyout()) fg = IntPtr.Zero;
        NATIVE_POINT cursor = new NATIVE_POINT();
        bool hadCursor = GetCursorPos(out cursor);
        uint priorState = 0;
        bool priorVisible = IsWindowVisible(tray);
        NATIVE_RECT priorWork;
        bool hadWork = TryGetWorkArea(out priorWork);
        try
        {
            // 上一次调用如果异常退出，弹层可能还停在可见状态；不清掉的话这一下会把弹层点「关」
            IntPtr stale = FindTrayFlyout();
            if (IsFlyoutVisible(stale)) { CloseFlyoutNow(stale, 500); Phase("stale", ph); }
            // 搜索/开始菜单这类 shell 浮层开着时任务栏 UIA 是空的，先收掉再往下走。
            if (DismissShellOverlay()) Phase("dismiss", ph);
            priorState = GetAppBarState(tray);
            // Keep ABS_AUTOHIDE. Removing it reserves the bottom work area and
            // briefly resizes maximized windows even if SPI_SETWORKAREA follows.
            Phase("appbar", ph);
            if (!keepTaskbar) EnsureFullWorkArea(); // Dock 模式不让临时任务栏显示改变最大化窗口的位置
            Phase("wa1", ph);
            // 用异步版：同步 ShowWindow 在 explorer 重建托盘区时实测会阻塞近 1 秒
            ShowWindowAsync(tray, SwShowNa);
            Pause(60);
            Phase("show", ph);
            // SetForegroundWindow 对非前台进程常常直接返回 false：再补一次 AttachThreadInput，
            // 但绝不碰任务栏的显示状态（FocusWindow 会对不可见窗口补 ShowWindow，会打乱 explorer）
            bool fgSet = SetForegroundWindow(tray);
            if (GetForegroundWindow() != tray)
            {
                uint pidTmp;
                uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out pidTmp);
                uint trayThread = GetWindowThreadProcessId(tray, out pidTmp);
                if (fgThread != 0 && trayThread != 0 && fgThread != trayThread)
                {
                    bool attached = AttachThreadInput(fgThread, trayThread, true);
                    try { BringWindowToTop(tray); fgSet = SetForegroundWindow(tray); }
                    finally { if (attached) AttachThreadInput(fgThread, trayThread, false); }
                }
            }
            IntPtr fgNow = GetForegroundWindow();
            Phase("fg", ph);
            if ((priorState & 1u) != 0)
            {
                NATIVE_RECT edge;
                if (GetWindowRect(tray, out edge))
                    SetCursorPos((edge.Left + edge.Right) / 2, GetSystemMetrics(1) - 1);
            }
            if (!keepTaskbar) EnsureFullWorkArea(); // 共存模式保留 Windows 自己的工作区
            Phase("wa2", ph);

            // explorer 偶尔对第一次 SW_SHOWNA 不响应（弹层/开始菜单的动画还没结束），补几次
            int waited = 0;
            for (int attempt = 0; attempt < 4 && !IsWindowVisible(tray); attempt++)
            {
                while (waited < 1200 && !IsWindowVisible(tray)) { Pause(20); waited += 20; }
                if (IsWindowVisible(tray)) break;
                ShowWindowAsync(tray, SwShowNa);
                Pause(120);
                SetForegroundWindow(tray);
            }
            while (waited < 1200 && !IsWindowVisible(tray)) { Pause(20); waited += 20; }
            if (!IsWindowVisible(tray))
            {
                NativeTrayFailRestore(tray, fg, priorState, priorVisible, priorWork, hadWork);
                return "{\"ok\":false,\"opened\":false,\"error\":\"NO_TRAY\",\"trayShown\":false,\"ms\":" + sw.ElapsedMilliseconds + "}";
            }

            // 任务栏从底部滑入的动画期间 GetWindowRect / UIA 矩形都在变，按途中坐标点会落空。
            // 先等窗口矩形连续两次（间隔 80ms）完全相同，最多等 800ms，再读箭头的 BoundingRectangle。
            NATIVE_RECT trayRect;
            bool trayDocked = WaitTrayDocked(tray, 2200, out trayRect);
            Phase("stable", ph);
            if (!trayDocked)
            {
                NativeTrayFailRestore(tray, fg, priorState, priorVisible, priorWork, hadWork);
                return "{\"ok\":false,\"opened\":false,\"error\":\"NO_TRAY_DOCKED\",\"trayShown\":true"
                    + ",\"trayRect\":\"" + Rect4(trayRect) + "\",\"ms\":" + sw.ElapsedMilliseconds
                    + (nativeTrayDiag ? ",\"phases\":\"" + nativeTrayPhases + "\"" : "") + "}";
            }
            System.Windows.Automation.AutomationElement arrow = null;
            waited = 0;
            while (waited < 500)
            {
                arrow = FindOverflowButton(tray);
                if (arrow != null) break;
                Pause(40);
                waited += 40;
            }
            if (arrow == null)
            {
                NativeTrayFailRestore(tray, fg, priorState, priorVisible, priorWork, hadWork);
                return "{\"ok\":false,\"opened\":false,\"error\":\"NO_BUTTON\",\"trayShown\":true"
                    + ",\"trayRect\":\"" + Rect4(trayRect) + "\",\"ms\":" + sw.ElapsedMilliseconds + "}";
            }

            Phase("arrow", ph);
            System.Windows.Rect rb = ElementRect(arrow);
            if (rb.Width < 1 || rb.Height < 1)
            {
                NativeTrayFailRestore(tray, fg, priorState, priorVisible, priorWork, hadWork);
                return "{\"ok\":false,\"opened\":false,\"error\":\"NO_BUTTON\",\"trayShown\":true"
                    + ",\"trayRect\":\"" + Rect4(trayRect) + "\",\"ms\":" + sw.ElapsedMilliseconds + "}";
            }
            int cx = (int)Math.Round(rb.Left + rb.Width / 2);
            int cy = (int)Math.Round(rb.Top + rb.Height / 2);
            IntPtr flyPre = FindTrayFlyout();
            bool preVis = IsFlyoutVisible(flyPre);
            int clickCount = 0;
            IntPtr fly = IntPtr.Zero;
            bool opened = false;

            // 最多点两次：第一击后等 750ms，仍未可见就重新读一次箭头矩形再点（此时任务栏已稳定）。
            for (int attempt = 0; attempt < 3 && !opened; attempt++)
            {
                if (attempt > 0)
                {
                    // 第一击可能其实已经打开、只是轮询没赶上：先确认仍是关闭状态，绝不把已弹出的弹层再点关。
                    fly = FindTrayFlyout();
                    if (IsFlyoutVisible(fly)) { opened = true; break; }
                    trayDocked = WaitTrayDocked(tray, 700, out trayRect);
                    try
                    {
                        var arrow2 = FindOverflowButton(tray);
                        if (arrow2 != null)
                        {
                            System.Windows.Rect rb2 = ElementRect(arrow2);
                            if (rb2.Width >= 1 && rb2.Height >= 1)
                            {
                                cx = (int)Math.Round(rb2.Left + rb2.Width / 2);
                                cy = (int)Math.Round(rb2.Top + rb2.Height / 2);
                            }
                        }
                    }
                    catch { }
                }

                ClickScreenPoint(cx, cy);
                clickCount++;
                if (hadCursor) SetCursorPos(cursor.X, cursor.Y);   // 光标还原，别把用户鼠标扔到任务栏上
                Phase(attempt == 0 ? "click" : "click2", ph);

                int budget = 1500;
                int flyWaited = 0;
                while (flyWaited < budget)
                {
                    fly = FindTrayFlyout();
                    if (IsFlyoutVisible(fly)) break;
                    Pause(20);
                    flyWaited += 20;
                }
                opened = IsFlyoutVisible(fly);
                if (nativeTrayDiag) nativeTrayPhases.Append("w" + attempt + "=" + flyWaited + (opened ? "+" : "-") + ";");
            }
            if (!opened)
            {
                bool trayShownNow = IsWindowVisible(tray);
                NATIVE_RECT trayNow;
                if (!GetWindowRect(tray, out trayNow)) trayNow = trayRect;
                NativeTrayFailRestore(tray, fg, priorState, priorVisible, priorWork, hadWork);
                return "{\"ok\":false,\"opened\":false,\"error\":\"NO_FLYOUT\""
                    + ",\"trayShown\":" + (trayShownNow ? "true" : "false")
                    + ",\"trayRect\":\"" + Rect4(trayNow) + "\""
                    + ",\"arrowAt\":\"" + cx + "," + cy + "\""
                    + ",\"clickCount\":" + clickCount
                    + ",\"preVis\":" + (preVis ? "true" : "false") + ",\"docked\":" + (trayDocked ? "true" : "false")
                    + ",\"ms\":" + sw.ElapsedMilliseconds
                    + (nativeTrayDiag ? ",\"phases\":\"" + nativeTrayPhases + "\"" : "") + "}";
            }

            Phase("fly", ph);
            NATIVE_RECT flyRect;
            if (!GetWindowRect(fly, out flyRect)) flyRect = new NATIVE_RECT();
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(NativeTrayStatePath()));
                File.WriteAllText(NativeTrayStatePath(), fg.ToInt64() + ";" + (priorVisible ? "1" : "0") + ";" + priorState);
            }
            catch { }

            return "{\"ok\":true,\"opened\":true,\"fgSaved\":" + fg.ToInt64()
                + ",\"trayRect\":\"" + Rect4(trayRect) + "\",\"flyRect\":\"" + Rect4(flyRect)
                + "\",\"ms\":" + sw.ElapsedMilliseconds
                + ",\"fgSet\":" + (fgSet ? "true" : "false") + ",\"fgNow\":" + fgNow.ToInt64()
                + ",\"arrowAt\":\"" + cx + "," + cy + "\",\"preVis\":" + (preVis ? "true" : "false")
                + (nativeTrayDiag ? ",\"phases\":\"" + nativeTrayPhases.ToString() + "\"" : "") + "}";
        }
        catch (Exception ex)
        {
            try { NativeTrayFailRestore(tray, fg, priorState, priorVisible, priorWork, hadWork); } catch { }
            return "{\"ok\":false,\"error\":\"EXCEPTION\",\"detail\":\"" + JsonEscape(ex.GetType().Name) + "\",\"ms\":" + sw.ElapsedMilliseconds + "}";
        }
        finally { if (hadCursor) SetCursorPos(cursor.X, cursor.Y); }
    }

    /// <summary>native-tray close：收掉原生弹层，任务栏回到 dock 模式的隐藏状态，焦点还给原窗口。</summary>
    private static string NativeTrayClose(Stopwatch sw, bool keepTaskbar)
    {
        IntPtr tray = FindTrayWin();
        IntPtr fg = IntPtr.Zero;
        try
        {
            string[] parts = File.ReadAllText(NativeTrayStatePath()).Split(';');
            if (parts.Length >= 3)
            {
                long v;
                if (long.TryParse(parts[0], out v)) fg = new IntPtr(v);
            }
        }
        catch { }

        IntPtr fly = FindTrayFlyout();
        IntPtr foregroundAtClose = GetForegroundWindow();
        bool restoreFocus = foregroundAtClose == IntPtr.Zero || foregroundAtClose == tray || foregroundAtClose == fly;
        if (IsFlyoutVisible(fly) && !restoreFocus)
        {
            // A click outside may already have activated another application.
            // Do not send it Escape or steal focus just to dismiss Shell UI.
            ShowWindowAsync(fly, SwHide);
            WaitInvisible(fly, 300);
        }
        else if (IsFlyoutVisible(fly))
        {
            try { SetForegroundWindow(fly); } catch { }
            Pause(40);
            keybd_event(0x1B, 0, 0, UIntPtr.Zero);       // VK_ESCAPE
            Pause(30);
            keybd_event(0x1B, 0, 0x0002, UIntPtr.Zero);
            if (!WaitInvisible(fly, 400))
            {
                // ESC 没接手时点任务栏空白处（点桌面会激活别的窗口、还可能误触应用 UI）
                NATIVE_RECT tr;
                if (tray != IntPtr.Zero && GetWindowRect(tray, out tr) && tr.Right > tr.Left)
                {
                    NATIVE_POINT cur = new NATIVE_POINT();
                    bool had = GetCursorPos(out cur);
                    ClickScreenPoint(tr.Left + 40, (tr.Top + tr.Bottom) / 2);
                    if (had) SetCursorPos(cur.X, cur.Y);
                }
                WaitInvisible(fly, 300);
            }
            if (IsFlyoutVisible(fly)) { try { ShowWindowAsync(fly, SwHide); } catch { } WaitInvisible(fly, 200); }
        }

        try
        {
            // 不论 open 前是什么状态，close 之后一律回到 dock 模式：自动隐藏 + 隐藏。
            // 用 priorState 恢复会出现「上一轮 close 没藏干净 → 下一轮把任务栏留在可见」的连锁。
            if (!keepTaskbar && tray != IntPtr.Zero)
            {
                uint currentState = GetAppBarState(tray);
                if ((currentState & 1u) == 0) SetAppBarState(tray, currentState | 1u);   // ABS_AUTOHIDE
                ShowWindowAsync(tray, SwHide);
                // open 里的 ShowWindowAsync 消息可能比我们这个隐藏更晚才被 explorer 处理，
                // 所以收尾多守 ~900ms：只要还可见就再藏一次，实测能把「close 后过一会儿又冒出来」压掉。
                var guard = Stopwatch.StartNew();
                int hiddenStreak = 0;
                while (guard.ElapsedMilliseconds < 800)
                {
                    if (IsWindowVisible(tray)) { hiddenStreak = 0; ShowWindowAsync(tray, SwHide); }
                    else if (++hiddenStreak >= 5) break;   // 连续 200ms 不可见就认为晚到的 show 已处理完
                    Pause(40);
                }
            }
            // Apply the same cleanup to secondary monitor taskbars.
            if (!keepTaskbar) { ApplyTaskbar("hide"); EnsureFullWorkArea(); }
        }
        catch { }

        // 只把焦点还给「本来是普通窗口、现在仍然可见」的目标。fg 是任务栏/弹层，或已不可见时一律跳过：
        // FocusWindow 内部会对不可见窗口补 ShowWindow，用在任务栏上就是把 close 刚藏好的任务栏重新拉出来。
        IntPtr flyNow = FindTrayFlyout();
        IntPtr currentForeground = GetForegroundWindow();
        bool stillShell = currentForeground == IntPtr.Zero || currentForeground == tray || currentForeground == fly || currentForeground == flyNow;
        if (restoreFocus && stillShell && fg != IntPtr.Zero && fg != tray && fg != flyNow && IsWindow(fg) && IsWindowVisible(fg))
        {
            try { FocusWindow(fg.ToInt64().ToString()); } catch { }
        }
        try { File.Delete(NativeTrayStatePath()); } catch { }
        return "{\"ok\":true,\"ms\":" + sw.ElapsedMilliseconds + "}";
    }

    /// <summary>
    /// Only inspect the current taskbar UIA tree. Background unread polling must
    /// never show the taskbar, dismiss Shell overlays, change AppBar/workarea,
    /// or restore focus: each of those can reveal Explorer over the Dock.
    /// An empty/unavailable tree is unreadable, not evidence of no attention.
    /// </summary>
    private static bool attentionDiag;

    public static string Attention()
    {
        var sw = Stopwatch.StartNew();
        IntPtr tray = FindTrayWin();
        if (tray == IntPtr.Zero)
            return "{\"ok\":false,\"error\":\"NO_TRAY\",\"ms\":" + sw.ElapsedMilliseconds + "}";

        var rows = new List<string>();
        var attentions = new List<string>();
        try
        {
            var root = System.Windows.Automation.AutomationElement.FromHandle(tray);
            var cond = new System.Windows.Automation.PropertyCondition(
                System.Windows.Automation.AutomationElement.ControlTypeProperty,
                System.Windows.Automation.ControlType.Button);
            // One snapshot, without waiting for a hidden taskbar to become visible.
            var buttons = root.FindAll(System.Windows.Automation.TreeScope.Descendants, cond);
            foreach (System.Windows.Automation.AutomationElement el in buttons)
            {
                string aid, name, help;
                try
                {
                    aid = el.Current.AutomationId ?? "";
                    name = el.Current.Name ?? "";
                    help = el.Current.HelpText ?? "";
                }
                catch { continue; }
                if (!aid.StartsWith("Appid:", StringComparison.Ordinal)) continue;
                bool attention = help.IndexOf("已请求注意", StringComparison.Ordinal) >= 0
                    || help.IndexOf("Requested attention", StringComparison.OrdinalIgnoreCase) >= 0;
                System.Windows.Rect r = ElementRect(el);
                string appid = aid.Substring("Appid:".Length);
                rows.Add("{\"name\":\"" + JsonEscape(name) + "\",\"appid\":\"" + JsonEscape(appid)
                    + "\",\"attention\":" + (attention ? "true" : "false")
                    + ",\"x\":" + (int)Math.Round(r.Left) + ",\"y\":" + (int)Math.Round(r.Top)
                    + ",\"w\":" + (int)Math.Round(r.Width) + ",\"h\":" + (int)Math.Round(r.Height) + "}");
                if (attention) attentions.Add("\"" + JsonEscape(name) + "\"");
            }
        }
        catch (Exception ex)
        {
            return "{\"ok\":false,\"error\":\"EXCEPTION\",\"detail\":\"" + JsonEscape(ex.GetType().Name) + "\",\"ms\":" + sw.ElapsedMilliseconds + "}";
        }

        string tail = rows.Count == 0 ? ",\"unreadable\":true" : "";
        tail += ",\"exitVis\":" + (IsWindowVisible(tray) ? "true" : "false");
        if (attentionDiag) tail += ",\"diag\":\"passive snapshot\"";
        return "{\"ok\":true,\"ms\":" + sw.ElapsedMilliseconds + ",\"buttons\":[" + string.Join(",", rows)
            + "],\"attentions\":[" + string.Join(",", attentions) + "]" + tail + "}";
    }
    public static int Main(string[] args)
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        try { Console.OutputEncoding = System.Text.Encoding.UTF8; } catch { /* ignore */ }
        try { timeBeginPeriod(1); } catch { }   // 短轮询要 1ms 精度，见 timeBeginPeriod 注释
        try
        {
            if (args.Length > 0 && string.Equals(args[0], "serve", StringComparison.OrdinalIgnoreCase))
                return Serve();
            RunCommand(args);
            return 0;
        }
        finally { try { timeEndPeriod(1); } catch { } }
    }

    /// <summary>执行一条子命令。一次性进程和 serve 常驻进程共用这一份分发。</summary>
    // ===== tray-host：dev 模式托盘宿主 =====
    // 原理：本进程注册一个同名的 Shell_TrayWnd（0x0、topmost），让 Shell_NotifyIcon 的 WM_COPYDATA
    // 先落到我们这里；每条登记都原样转发给 explorer 的真 Shell_TrayWnd，所以用户托盘完全不受影响。
    private const int ThWmNull = 0x0000;
    private const int ThWmClose = 0x0010;
    private const int ThWmDestroy = 0x0002;
    private const int ThWmCopyData = 0x004A;
    private const int ThWmTimer = 0x0113;
    private const int ThWmContextMenu = 0x007B;
    private const int ThWmLButtonDown = 0x0201;
    private const int ThWmLButtonUp = 0x0202;
    private const int ThWmRButtonDown = 0x0204;
    private const int ThWmRButtonUp = 0x0205;
    private const int ThWmMButtonDown = 0x0207;
    private const int ThWmMButtonUp = 0x0208;
    private const int ThNinSelect = 0x0400;
    private const uint ThSmtoAbortIfHung = 0x0002;
    private const uint ThWsPopup = 0x80000000u;
    private const uint ThWsExTopmost = 0x00000008u;
    private const uint ThWsExToolWindow = 0x00000080u;
    private const uint ThWsExNoActivate = 0x08000000u;
    private static readonly IntPtr ThHwndBroadcast = new IntPtr(0xFFFF);
    private static readonly IntPtr ThHwndTopmost = new IntPtr(-1);

    private delegate IntPtr ThWndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct ThMsg
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
        public uint lPrivate;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ThCopyData
    {
        public IntPtr dwData;
        public uint cbData;
        public IntPtr lpData;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ThNotifyIconData
    {
        public uint cbSize;
        public IntPtr hWnd;
        public uint uID;
        public uint uFlags;
        public uint uCallbackMessage;
        public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string szTip;
        public uint dwState;
        public uint dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string szInfo;
        public uint uVersionOrTimeout;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string szInfoTitle;
        public uint dwInfoFlags;
        public Guid guidItem;
        public IntPtr hBalloonIcon;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ThWndClass
    {
        public uint style;
        public IntPtr lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
    }

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern ushort RegisterClassW(ref ThWndClass wndClass);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool UnregisterClassW(string className, IntPtr instance);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateWindowExW(uint exStyle, string className, string windowName, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")]
    private static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessageW(string name);
    [DllImport("user32.dll")]
    private static extern bool SendNotifyMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")]
    private static extern IntPtr SetTimer(IntPtr hWnd, IntPtr id, uint elapse, IntPtr timerProc);
    [DllImport("user32.dll")]
    private static extern bool KillTimer(IntPtr hWnd, IntPtr id);
    [DllImport("user32.dll")]
    private static extern bool DestroyWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern int GetMessageW(out ThMsg msg, IntPtr hWnd, uint min, uint max);
    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref ThMsg msg);
    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessageW(ref ThMsg msg);
    [DllImport("user32.dll")]
    private static extern void PostQuitMessage(int exitCode);
    [DllImport("user32.dll")]
    private static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(uint processId);
    [DllImport("user32.dll")]
    private static extern IntPtr CopyIcon(IntPtr hIcon);
    [DllImport("user32.dll")]
    private static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr hIcon, int width, int height, uint istepIfAniCur, IntPtr hbrFlickerFreeDraw, uint diFlags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetModuleHandleW(string moduleName);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool ChangeWindowMessageFilterEx(IntPtr hwnd, uint message, uint action, IntPtr changeInfo);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Shell_NotifyIconW(uint message, ref ThNotifyIconData data);

    private sealed class TrayHostEntry
    {
        public IntPtr Hwnd;
        public uint Uid;
        public Guid Guid;
        public uint Callback;
        public uint Version;
        public string Tip;
        public IntPtr Icon;
        // Original HICON pointer sent by the app (compare before CopyIcon). WeChat 4.x
        // and similar Qt clients blink/replace the tray icon for unread messages.
        public IntPtr LastSourceIcon;
        public bool SourceIconValid;
        public long LastBlinkSignal;
        public string Icon48;
        public string Icon32;
        public string NotificationExe;
        public bool HasUnreadTip;
        public uint OwnerPid;
        public long OwnerStarted;
        public string OwnerClass;
        public bool Restored;
        public NATIVE_RECT PanelBounds;
        public long BoundsTimestamp;
    }

    private sealed class TrayNotice
    {
        public int UnreadCount = -1;
        public long Sequence;
        public long Time;
        public string App;
        public string Title;
        public string Body;
        public string Exe;
        public IntPtr Owner;
        public uint Uid;
        public uint Pid;
        public string Source, Key;
    }

    private static Thread trayHostThread;
    private static IntPtr trayHostHwnd;
    private static uint trayHostTaskbarCreated;
    private static ThWndProcDelegate trayHostProcKeepAlive;
    private static readonly List<TrayHostEntry> trayHostEntries = new List<TrayHostEntry>();
    private static readonly object trayHostLock = new object();
    private static readonly List<TrayNotice> trayHostNotices = new List<TrayNotice>();
    private static long trayHostNoticeSequence;
    private static long trayHostLastNoticeTime;
    private static readonly List<string> trayHostRaw = new List<string>();

    [DllImport("user32.dll")]
    private static extern IntPtr GetShellWindow();

    private static IntPtr ThExplorerTray()
    {
        // The tray host may live in a DIFFERENT helper process. Comparing
        // only with this process's static trayHostHwnd makes one-shot commands
        // mistake that zero-size host for Explorer's real taskbar. Identify
        // the Shell process instead; never change another host's visibility.
        uint shellPid;
        GetWindowThreadProcessId(GetShellWindow(), out shellPid);
        IntPtr current = FindWindow(TrayWindowClass, null);
        for (int guard = 0; guard < 32 && current != IntPtr.Zero; guard++)
        {
            uint pid;
            GetWindowThreadProcessId(current, out pid);
            if (current != trayHostHwnd && pid != 0)
            {
                if (shellPid != 0 && pid == shellPid) return current;
                if (shellPid == 0)
                {
                    try
                    {
                        using (Process process = Process.GetProcessById((int)pid))
                        {
                            if (string.Equals(process.ProcessName, "explorer", StringComparison.OrdinalIgnoreCase)) return current;
                        }
                    }
                    catch { }
                }
            }
            current = FindWindowEx(IntPtr.Zero, current, TrayWindowClass, null);
        }
        return IntPtr.Zero;
    }

    /// <summary>取 explorer 的真任务栏窗口：tray-host 运行时会先命中我们自己，这里跳过自己按 Z 序继续找。</summary>
    private static IntPtr FindTrayWin()
    {
        try { return ThExplorerTray(); }
        catch { return IntPtr.Zero; }
    }

    private static void BroadcastTaskbarCreated()
    {
        try
        {
            if (trayHostTaskbarCreated == 0) trayHostTaskbarCreated = RegisterWindowMessageW("TaskbarCreated");
            if (trayHostTaskbarCreated == 0) return;
            SendNotifyMessageW(ThHwndBroadcast, trayHostTaskbarCreated, IntPtr.Zero, IntPtr.Zero);
        }
        catch { }
    }

    private static void TrayHostRecordRaw(int cb, uint flags, uint version, uint uid, string tip, byte[] raw)
    {
        try
        {
            string line = tip == null ? "" : tip.Replace("\r", " ").Replace("\n", " ");
            if (line.Length > 48) line = line.Substring(0, 48);
            lock (trayHostRaw)
            {
                if (trayHostRaw.Count >= 80) trayHostRaw.RemoveAt(0);
                var hex = new StringBuilder();
            for (int i = 0; i < raw.Length && i < 72; i++) hex.Append(raw[i].ToString("x2"));
            trayHostRaw.Add("cb=" + cb + " fl=" + flags + " ver=" + version + " uid=" + uid + " hex=" + hex + " tip=" + line);
            }
        }
        catch { }
    }

    private static string TrayHostRenderIcon(IntPtr hIcon, int size)
    {
        if (hIcon == IntPtr.Zero || size <= 0) return "";
        try
        {
            using (var bmp = new System.Drawing.Bitmap(size, size, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            using (var g = System.Drawing.Graphics.FromImage(bmp))
            {
                g.Clear(System.Drawing.Color.Transparent);
                IntPtr hdc = g.GetHdc();
                try { DrawIconEx(hdc, 0, 0, hIcon, size, size, 0, IntPtr.Zero, 3); }
                finally { g.ReleaseHdc(hdc); }
                using (var ms = new MemoryStream())
                {
                    bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                    return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
                }
            }
        }
        catch { return ""; }
    }

    private static string TrayHostExe(IntPtr hwnd)
    {
        try
        {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0) return "";
            IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (process == IntPtr.Zero) return "";
            try
            {
                var buffer = new StringBuilder(1024);
                int length = buffer.Capacity;
                if (QueryFullProcessImageName(process, 0, buffer, ref length)) return buffer.ToString();
            }
            finally { CloseHandle(process); }
        }
        catch { }
        return "";
    }

    private static IntPtr TrayHostWndProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        try
        {
            if (msg == ThWmCopyData) return TrayHostOnCopyData(wParam, lParam);
            if (msg == ThWmTimer) { TrayHostTick(hwnd); return IntPtr.Zero; }
            if (msg == ThWmClose) { DestroyWindow(hwnd); return IntPtr.Zero; }
            if (msg == ThWmDestroy)
            {
                TaskProgressDetach(hwnd);
                if (trayHostHwnd == hwnd) trayHostHwnd = IntPtr.Zero;
                PostQuitMessage(0);
                return IntPtr.Zero;
            }
        }
        catch { }
        return DefWindowProc(hwnd, msg, wParam, lParam);
    }

    private static void TrayHostTick(IntPtr hwnd)
    {
        try
        {
            if (IsWindowVisible(hwnd)) ShowWindow(hwnd, SwHide);
            if (FindWindow(TrayWindowClass, null) != hwnd)
            {
                SetWindowPos(hwnd, ThHwndTopmost, 0, 0, 0, 0, SwpNoMove | SwpNoSize | SwpNoActivate);
            }
        }
        catch { }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TrayRectQuery {
        public uint Magic, Corner, Size, Padding, Owner, Id;
        public Guid Guid;
    }

    private static bool TryTrayPanelCorner(ThCopyData data, out IntPtr corner)
    {
        corner = IntPtr.Zero;
        if (data.dwData != new IntPtr(3) || data.lpData == IntPtr.Zero || data.cbData != Marshal.SizeOf(typeof(TrayRectQuery))) return false;
        var query = (TrayRectQuery)Marshal.PtrToStructure(data.lpData, typeof(TrayRectQuery));
        if (query.Corner != 1 && query.Corner != 2) return false;
        var owner = new IntPtr(unchecked((int)query.Owner));
        lock (trayHostLock) foreach (var entry in trayHostEntries) {
            if (!TrayHostMatches(entry, owner, query.Id, query.Guid) || entry.BoundsTimestamp == 0
                || Stopwatch.GetTimestamp() - entry.BoundsTimestamp > Stopwatch.Frequency * 4) continue;
            var bounds = entry.PanelBounds;
            int x = query.Corner == 1 ? bounds.Left : bounds.Right;
            int y = query.Corner == 1 ? bounds.Top : bounds.Bottom;
            corner = new IntPtr((x & 0xffff) | ((y & 0xffff) << 16));
            return true;
        }
        return false;
    }

    private static NATIVE_RECT? ParseTrayBounds(string value)
    {
        string[] parts = value.Split(',');
        NATIVE_RECT bounds = new NATIVE_RECT();
        if (parts.Length != 4 || !int.TryParse(parts[0], out bounds.Left) || !int.TryParse(parts[1], out bounds.Top)
            || !int.TryParse(parts[2], out bounds.Right) || !int.TryParse(parts[3], out bounds.Bottom)
            || bounds.Right <= bounds.Left || bounds.Bottom <= bounds.Top) return null;
        return bounds;
    }

    private static IntPtr TrayHostOnCopyData(IntPtr sender, IntPtr lParam)
    {
        ThCopyData cds = (ThCopyData)Marshal.PtrToStructure(lParam, typeof(ThCopyData));
        // Shell_TrayWnd also receives AppBar control packets (dwData != 1).
        // Dropping those makes SHAppBarMessage silently read zero / fail to
        // release Explorer's reservation while our host owns the class lookup.
        // Forward every COPYDATA packet and preserve the actual Shell reply.
        IntPtr result = IntPtr.Zero;
        if (TryTrayPanelCorner(cds, out result)) return result;
        IntPtr explorer = ThExplorerTray();
        if (explorer != IntPtr.Zero)
        {
            // Store the original notification payload first. Keep Explorer's
            // registration/update traffic intact, but clear NIF_INFO from a
            // copied NIM_ADD/NIM_MODIFY packet to avoid duplicating the native
            // balloon beside the persistent in-app glass notification.
            if (cds.dwData == new IntPtr(1) && cds.lpData != IntPtr.Zero && cds.cbData >= 32 && cds.cbData <= 4096)
            {
                int size = (int)cds.cbData;
                byte[] buffer = new byte[size];
                Marshal.Copy(cds.lpData, buffer, 0, size);
                int notify = BitConverter.ToInt32(buffer, 4);
                uint flags = BitConverter.ToUInt32(buffer, 20);
                bool balloon = (notify == 0 || notify == 1) && (flags & 0x10u) != 0
                    && notificationHwnd != IntPtr.Zero && NotificationAllowed(TrayHostExe(new IntPtr(BitConverter.ToInt32(buffer, 12))));
                if (balloon)
                {
                    IntPtr owner = new IntPtr(BitConverter.ToInt32(buffer, 12));
                    uint uid = BitConverter.ToUInt32(buffer, 16);
                    int dataSize = BitConverter.ToInt32(buffer, 8);
                    if (dataSize < 0 || dataSize > size - 12) dataSize = size - 12;
                    TrayHostParse(new ThCopyData { dwData = cds.dwData, cbData = (uint)size, lpData = cds.lpData });
                    Array.Copy(BitConverter.GetBytes(flags & ~0x10u), 0, buffer, 20, 4);
                    GCHandle pinned = GCHandle.Alloc(buffer, GCHandleType.Pinned);
                    try
                    {
                        var adjusted = new ThCopyData { dwData = cds.dwData, cbData = (uint)size, lpData = pinned.AddrOfPinnedObject() };
                        IntPtr packet = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(ThCopyData)));
                        try
                        {
                            Marshal.StructureToPtr(adjusted, packet, false);
                            SendMessageTimeoutW(explorer, ThWmCopyData, sender, packet, ThSmtoAbortIfHung, 1000, out result);
                        }
                        finally { Marshal.FreeHGlobal(packet); }
                    }
                    finally { pinned.Free(); }
                    return new IntPtr(1);
                }
            }
            SendMessageTimeoutW(explorer, ThWmCopyData, sender, lParam, ThSmtoAbortIfHung, 1000, out result);
        }
        if (cds.dwData != new IntPtr(1) || cds.lpData == IntPtr.Zero || cds.cbData == 0) return result;
        try { TrayHostParse(cds); } catch { }
        // 返回 1 = 登记成功；绝不返回 0，否则应用会以为托盘不可用。
        return new IntPtr(1);
    }

    private const uint ThTrayDataMagic = 0x34753423u;

    private static string TrayHostReadWString(byte[] buffer, int offset, int maxChars)
    {
        int limit = Math.Min(buffer.Length, offset + maxChars * 2);
        int end = offset;
        while (end + 1 < limit)
        {
            if (buffer[end] == 0 && buffer[end + 1] == 0) break;
            end += 2;
        }
        if (end <= offset) return "";
        try { return Encoding.Unicode.GetString(buffer, offset, end - offset); }
        catch { return ""; }
    }

    private static void TrayHostParse(ThCopyData cds)
    {
        int capacity = 4096;
        int size = (int)Math.Min((long)cds.cbData, (long)capacity);
        if (size < 12) return;
        byte[] buffer = new byte[capacity];
        Marshal.Copy(cds.lpData, buffer, 0, size);
        if (BitConverter.ToUInt32(buffer, 0) == ThTrayDataMagic) TrayHostParseCompact(buffer, size);
        else TrayHostParseLegacy(buffer, size);
    }

    /// <summary>
    /// Win11 实际发来的是「12 字节信封 + 32 位指针版 NOTIFYICONDATA」：
    /// 0=magic(0x34753423) 4=NIM_* 8=body 长度 12=信封后的结构体。
    /// 结构体: hWnd(4) uID(4) uFlags(4) uCallback(4) hIcon(4) szTip(256B) ...
    /// </summary>
    private static void TrayHostParseCompact(byte[] buffer, int size)
    {
        if (size < 32 || size > buffer.Length) return;
        int notifyMessage = BitConverter.ToInt32(buffer, 4);
        int bodySize = BitConverter.ToInt32(buffer, 8);
        if (bodySize < 20 || bodySize > 4096) bodySize = size - 12;
        IntPtr owner = new IntPtr(BitConverter.ToInt32(buffer, 12));
        uint uid = BitConverter.ToUInt32(buffer, 16);
        uint flags = BitConverter.ToUInt32(buffer, 20);
        Guid guid = Guid.Empty;
        if ((flags & 0x20u) != 0) {
            // The DWORD at offset 8 is cbSize of the packed 32-bit NID.
            // guidItem is NID+936, including cbSize, hence packet+944.
            if (size < 960 || bodySize < 952) return;
            var guidBytes = new byte[16]; Array.Copy(buffer, 944, guidBytes, 0, 16);
            guid = new Guid(guidBytes);
            if (guid == Guid.Empty) return;
        }
        if (owner == IntPtr.Zero && (guid == Guid.Empty || (notifyMessage != 2 && notifyMessage != 4))) return;
        uint callback = BitConverter.ToUInt32(buffer, 24);
        IntPtr icon = new IntPtr(BitConverter.ToInt32(buffer, 28));
        string tip = TrayHostReadWString(buffer, 32, 128);
        // NIF_INFO payload in the Win11 32-bit shell packet follows the v4
        // NOTIFYICONDATA layout inside the 12-byte WM_COPYDATA envelope.
        // Only forward supported tray-app balloons; never synthesize or parse
        // packet memory beyond its reported size.
        if ((notifyMessage == 0 || notifyMessage == 1) && size >= 940 && bodySize >= 928 && (flags & 0x10u) != 0)
        {
            string body = TrayHostReadWString(buffer, 296, 256);
            string title = TrayHostReadWString(buffer, 812, 64);
            TrayHostRecordNotice(owner, uid, title, body, "balloon");
        }
        int versionOffset = 12 + 796;
        uint version = (versionOffset + 4 <= size && versionOffset - 12 + 4 <= bodySize) ? BitConverter.ToUInt32(buffer, versionOffset) : 0u;
        TrayHostRecordRaw(bodySize, flags, version, uid, tip, buffer);

        if (notifyMessage == 2)
        {
            lock (trayHostLock)
            {
                for (int i = trayHostEntries.Count - 1; i >= 0; i--)
                {
                    TrayHostEntry item = trayHostEntries[i];
                    if (TrayHostMatches(item, owner, uid, guid)) { TrayHostReleaseIcon(item); trayHostEntries.RemoveAt(i); }
                }
            }
            return;
        }
        if (notifyMessage == 4)
        {
            lock (trayHostLock)
            {
                foreach (TrayHostEntry item in trayHostEntries)
                {
                    if (TrayHostMatches(item, owner, uid, guid)) { if (version <= 4) item.Version = version; return; }
                }
            }
            return;
        }
        if (notifyMessage != 0 && notifyMessage != 1) return;
        // uTimeout and uVersion share storage. Only NIM_SETVERSION carries a
        // callback version; NIM_ADD starts a fresh legacy registration.
        if (notifyMessage == 0) TrayHostResetVersion(owner, uid, guid);
        TrayHostUpsert(owner, uid, guid, flags, callback, icon, tip, 0);
    }

    private static void TrayHostParseLegacy(byte[] buffer, int size)
    {
        int structSize = Marshal.SizeOf(typeof(ThNotifyIconData));
        int capacity = Math.Max(structSize + 32, size);
        byte[] copy = new byte[capacity];
        Array.Copy(buffer, copy, Math.Min(buffer.Length, capacity));
        ThNotifyIconData nid;
        GCHandle pin = GCHandle.Alloc(copy, GCHandleType.Pinned);
        try { nid = (ThNotifyIconData)Marshal.PtrToStructure(pin.AddrOfPinnedObject(), typeof(ThNotifyIconData)); }
        finally { pin.Free(); }

        int cb = (int)nid.cbSize;
        if (cb < 16 || cb > 4096 || cb > size) return;
        IntPtr owner = nid.hWnd;
        if (owner == IntPtr.Zero) return;
        uint uid = cb >= 20 ? nid.uID : 0u;
        uint flags = cb >= 24 ? nid.uFlags : 0u;
        uint callback = cb >= 28 ? nid.uCallbackMessage : 0u;
        IntPtr icon = cb >= 40 ? nid.hIcon : IntPtr.Zero;
        string tip = (cb >= 168 && nid.szTip != null) ? nid.szTip : "";
        if (cb >= 948 && (flags & 0x10u) != 0)
            TrayHostRecordNotice(owner, uid, nid.szInfoTitle, nid.szInfo, "balloon");
        int versionOffset = Marshal.OffsetOf(typeof(ThNotifyIconData), "uVersionOrTimeout").ToInt32();
        uint version = cb >= versionOffset + 4 ? nid.uVersionOrTimeout : 0u;
        int guidOffset = Marshal.OffsetOf(typeof(ThNotifyIconData), "guidItem").ToInt32();
        Guid guid = (cb >= guidOffset + 16) ? nid.guidItem : Guid.Empty;
        TrayHostRecordRaw(cb, flags, version, uid, tip, buffer);

        if (version != 0 && flags == 0 && icon == IntPtr.Zero && (tip == null || tip.Length == 0))
        {
            if (version <= 4) lock (trayHostLock) foreach (TrayHostEntry item in trayHostEntries)
                if (item.Hwnd == owner && item.Uid == uid && item.Guid == guid) item.Version = version;
            return;
        }
        if (flags == 0 && version == 0 && icon == IntPtr.Zero && (tip == null || tip.Length == 0))
        {
            lock (trayHostLock)
            {
                for (int i = trayHostEntries.Count - 1; i >= 0; i--)
                {
                    TrayHostEntry item = trayHostEntries[i];
                    if (item.Hwnd == owner && item.Uid == uid && item.Guid == guid) { TrayHostReleaseIcon(item); trayHostEntries.RemoveAt(i); }
                }
            }
            return;
        }
        TrayHostUpsert(owner, uid, guid, flags, callback, icon, tip, 0);
    }

    private static bool TrayHostMatches(TrayHostEntry item, IntPtr owner, uint uid, Guid guid)
    {
        return guid != Guid.Empty ? item.Guid == guid : item.Guid == Guid.Empty && item.Hwnd == owner && item.Uid == uid;
    }

    private static void TrayHostResetVersion(IntPtr owner, uint uid, Guid guid)
    {
        lock (trayHostLock) foreach (TrayHostEntry item in trayHostEntries)
            if (TrayHostMatches(item, owner, uid, guid)) item.Version = 0;
    }

    private static void TrayHostReleaseIcon(TrayHostEntry item)
    {
        if (item.Icon != IntPtr.Zero) { try { DestroyIcon(item.Icon); } catch { } item.Icon = IntPtr.Zero; }
        item.Icon48 = null; item.Icon32 = null;
    }

    private static void TrayHostUpsert(IntPtr owner, uint uid, Guid guid, uint flags, uint callback, IntPtr icon, string tip, uint version)
    {
        uint ownerPid;
        if (owner == IntPtr.Zero || !IsWindow(owner) || GetWindowThreadProcessId(owner, out ownerPid) == 0 || ownerPid == 0) return;
        // Tray callbacks are application messages. Never let an invalid packet
        // turn a click into a system message such as WM_CLOSE.
        if ((flags & 1) != 0 && (callback < 0x400 || callback > 0xffff)) return;
        IntPtr iconCopy = IntPtr.Zero;
        if ((flags & 2) != 0 && icon != IntPtr.Zero)
        {
            try { iconCopy = CopyIcon(icon); }
            catch { iconCopy = IntPtr.Zero; }
        }
        lock (trayHostLock)
        {
            // Previous builds did not decode GUIDs and saved these icons as
            // HWND/uID entries. Retire only restored aliases; fresh numeric
            // registrations and separate application accounts remain intact.
            if (guid != Guid.Empty) for (int i = trayHostEntries.Count - 1; i >= 0; --i) {
                var old = trayHostEntries[i];
                if (old.Restored && old.Guid == Guid.Empty && old.Hwnd == owner && old.Uid == uid) {
                    TrayHostReleaseIcon(old); trayHostEntries.RemoveAt(i);
                }
            }
            TrayHostEntry entry = null;
            foreach (TrayHostEntry item in trayHostEntries)
            {
                if (TrayHostMatches(item, owner, uid, guid)) {
                    uint currentPid;GetWindowThreadProcessId(owner, out currentPid);
                    if (item.Hwnd == owner && currentPid == item.OwnerPid && TrayHostOwnerAlive(item)) entry = item;
                    else { TrayHostReleaseIcon(item); trayHostEntries.Remove(item); }
                    break;
                }
            }
            if (entry == null)
            {
                if (trayHostEntries.Count >= 512)
                {
                    for (int i = trayHostEntries.Count - 1; i >= 0; --i)
                        if (!TrayHostOwnerAlive(trayHostEntries[i])) { TrayHostReleaseIcon(trayHostEntries[i]); trayHostEntries.RemoveAt(i); }
                    if (trayHostEntries.Count >= 512) { if (iconCopy != IntPtr.Zero) DestroyIcon(iconCopy); return; }
                }
                entry = new TrayHostEntry();
                entry.Hwnd = owner;
                entry.Uid = uid;
                entry.Guid = guid;
                trayHostEntries.Add(entry);
            }
            if (entry.OwnerPid == 0) TrayHostIdentify(entry);
            // Detect chat-app tray icon updates caused by unread-message blinking.
            // CopyIcon returns a fresh handle every time, so compare the original
            // HICON pointer supplied by the application, skipping initial setup.
            // WeChat 4.x blinks by alternating its real HICON with NULL every ~500ms;
            // both transitions must be tracked (the old check ignored NULL frames).
            if (entry.NotificationExe == null) entry.NotificationExe = TrayHostExe(entry.Hwnd);
            bool sourceIconChanged = false;
            if ((flags & 2) != 0)
            {
                if (entry.SourceIconValid && entry.LastSourceIcon != icon) sourceIconChanged = true;
                entry.LastSourceIcon = icon; entry.SourceIconValid = true;
            }
            // MODIFY fields without their NIF_* flag are undefined. Icon blink
            // packets must never replace a working callback with stale memory.
            if ((flags & 1) != 0) { entry.Callback = callback; entry.Restored = false; }
            if (version != 0) entry.Version = version;
            if ((flags & 4) != 0) entry.Tip = tip ?? "";
            NotificationObserveTray(entry, flags);
            if (sourceIconChanged) NotificationTrayIconChanged(entry);
            if (iconCopy != IntPtr.Zero)
            {
                IntPtr previous = entry.Icon;
                entry.Icon = iconCopy;
                entry.Icon48 = null;
                entry.Icon32 = null;
                if (previous != IntPtr.Zero) { try { DestroyIcon(previous); } catch { } }
            }
        }
    }
    private static string TrayHostThreadBody(ManualResetEventSlim ready)
    {
        IntPtr hwnd = IntPtr.Zero;
        ThWndClass wndClass = new ThWndClass();
        try
        {
            trayHostProcKeepAlive = new ThWndProcDelegate(TrayHostWndProc);
            wndClass.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(trayHostProcKeepAlive);
            wndClass.hInstance = GetModuleHandleW(null);
            wndClass.lpszClassName = TrayWindowClass;
            ushort atom = RegisterClassW(ref wndClass);
            if (atom == 0)
            {
                int code = Marshal.GetLastWin32Error();
                ready.Set();
                return "REGISTER_CLASS_" + code;
            }
            hwnd = CreateWindowExW(ThWsExTopmost | ThWsExToolWindow | ThWsExNoActivate, TrayWindowClass, "Shell_TrayWnd", ThWsPopup, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wndClass.hInstance, IntPtr.Zero);
            if (hwnd == IntPtr.Zero)
            {
                int code = Marshal.GetLastWin32Error();
                try { UnregisterClassW(TrayWindowClass, wndClass.hInstance); } catch { }
                ready.Set();
                return "CREATE_WINDOW_" + code;
            }
            try { SetWindowPos(hwnd, ThHwndTopmost, 0, 0, 0, 0, SwpNoMove | SwpNoSize | SwpNoActivate); } catch { }
            // 本进程是 High 完整性，应用是 Medium：不放行 UIPI 的话 WM_COPYDATA 会被静默丢弃。
            try { ChangeWindowMessageFilterEx(hwnd, (uint)ThWmCopyData, 1, IntPtr.Zero); } catch { }
            trayHostHwnd = hwnd;
            TaskProgressAttach(hwnd);
            SetTimer(hwnd, new IntPtr(1), 100, IntPtr.Zero);
            ready.Set();

            ThMsg message;
            int result;
            while ((result = GetMessageW(out message, IntPtr.Zero, 0, 0)) > 0)
            {
                TranslateMessage(ref message);
                DispatchMessageW(ref message);
            }
            KillTimer(hwnd, new IntPtr(1));
            try { UnregisterClassW(TrayWindowClass, wndClass.hInstance); } catch { }
            return null;
        }
        catch (Exception ex)
        {
            ready.Set();
            return "EXCEPTION_" + ex.GetType().Name;
        }
    }

    private static string TrayHostStart()
    {
        var watch = Stopwatch.StartNew();
        if (trayHostHwnd != IntPtr.Zero)
        {
            return "{\"ok\":true,\"running\":true,\"hwnd\":" + trayHostHwnd.ToInt64() + ",\"ms\":" + watch.ElapsedMilliseconds + "}";
        }
        if (FindTrayWin() == IntPtr.Zero)
        {
            return "{\"ok\":false,\"error\":\"NO_EXPLORER_TRAY\",\"ms\":" + watch.ElapsedMilliseconds + "}";
        }
        var ready = new ManualResetEventSlim(false);
        string[] error = new string[1];
        trayHostThread = new Thread(delegate() { error[0] = TrayHostThreadBody(ready); });
        trayHostThread.IsBackground = true;
        trayHostThread.SetApartmentState(ApartmentState.STA);
        trayHostThread.Start();
        ready.Wait(3000);
        if (trayHostHwnd == IntPtr.Zero)
        {
            if (trayHostThread != null) { try { trayHostThread.Join(1000); } catch { } }
            trayHostThread = null;
            return "{\"ok\":false,\"error\":\"" + JsonEscape(error[0] != null ? error[0] : "START_TIMEOUT") + "\",\"ms\":" + watch.ElapsedMilliseconds + "}";
        }
        TrayHostLoadRegistrations(TrayHostRegistrationPath());
        BroadcastTaskbarCreated();
        return "{\"ok\":true,\"running\":true,\"hwnd\":" + trayHostHwnd.ToInt64() + ",\"ms\":" + watch.ElapsedMilliseconds + "}";
    }

    private static string TrayHostStop()
    {
        var watch = Stopwatch.StartNew();
        IntPtr hwnd = trayHostHwnd;
        if (hwnd != IntPtr.Zero)
        {
            TrayHostSaveRegistrations(TrayHostRegistrationPath());
            PostMessageW(hwnd, ThWmClose, IntPtr.Zero, IntPtr.Zero);
            if (trayHostThread != null) { try { trayHostThread.Join(2500); } catch { } }
            trayHostHwnd = IntPtr.Zero;
            trayHostThread = null;
        }
        lock (trayHostLock)
        {
            foreach (TrayHostEntry entry in trayHostEntries)
            {
                if (entry.Icon != IntPtr.Zero) { try { DestroyIcon(entry.Icon); } catch { } }
            }
            trayHostEntries.Clear();
        }
        lock (trayHostRaw) { trayHostRaw.Clear(); }
        BroadcastTaskbarCreated();
        return "{\"ok\":true,\"running\":false,\"ms\":" + watch.ElapsedMilliseconds + "}";
    }

    private static string TrayHostStatus()
    {
        int count;
        lock (trayHostLock) { count = trayHostEntries.Count; }
        return "{\"ok\":true,\"running\":" + (trayHostHwnd != IntPtr.Zero ? "true" : "false") + ",\"hwnd\":" + trayHostHwnd.ToInt64() + ",\"items\":" + count + ",\"ms\":0}";
    }

    private static readonly Dictionary<string, string> trayHostExeNameCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    private static string TrayHostExeName(string exe)
    {
        if (string.IsNullOrEmpty(exe)) return "";
        lock (trayHostExeNameCache)
        {
            string cached;
            if (trayHostExeNameCache.TryGetValue(exe, out cached)) return cached;
        }
        string name = "";
        try
        {
            if (File.Exists(exe))
            {
                FileVersionInfo info = FileVersionInfo.GetVersionInfo(exe);
                name = (info.FileDescription ?? "").Trim();
                if (name.Length == 0) name = (info.ProductName ?? "").Trim();
            }
        }
        catch { }
        if (name.Length == 0)
        {
            try { name = Path.GetFileNameWithoutExtension(exe) ?? ""; } catch { }
        }
        lock (trayHostExeNameCache) { trayHostExeNameCache[exe] = name; }
        return name;
    }

    private static string TrayHostList(bool native = false)
    {
        var watch = Stopwatch.StartNew();
        if (trayHostHwnd == IntPtr.Zero) return "{\"ok\":false,\"error\":\"NOT_RUNNING\",\"ms\":" + watch.ElapsedMilliseconds + "}";
        var alive = new List<TrayHostEntry>();
        lock (trayHostLock)
        {
            for (int i = trayHostEntries.Count - 1; i >= 0; i--)
            {
                if (!TrayHostOwnerAlive(trayHostEntries[i])) { TrayHostReleaseIcon(trayHostEntries[i]); trayHostEntries.RemoveAt(i); }
            }
            alive.AddRange(trayHostEntries);
        }
        var items = new StringBuilder();
        var exeCache = new Dictionary<long, string>();
        int index = 0;
        foreach (TrayHostEntry entry in alive)
        {
            if (index > 0) items.Append(',');
            string exe;
            long key = entry.Hwnd.ToInt64();
            if (!exeCache.TryGetValue(key, out exe)) { exe = TrayHostExe(entry.Hwnd); exeCache[key] = exe; }
            string tip = entry.Tip != null ? entry.Tip : "";
            string name = TrayDisplayName(tip);
            if (name.Length == 0) name = TrayHostExeName(exe);
            string label = name;
            items.Append("{\"i\":").Append(index)
                 .Append(",\"key\":\"").Append(entry.Hwnd.ToInt64()).Append(':').Append(entry.Uid).Append(':').Append(entry.Guid.ToString("N")).Append('"')
                 .Append(",\"n\":\"").Append(JsonEscape(name)).Append('"')
                 .Append(",\"t\":\"").Append(JsonEscape(tip)).Append('"')
                 .Append(",\"label\":\"").Append(JsonEscape(label)).Append('"')
                 .Append(",\"exe\":\"").Append(JsonEscape(exe)).Append('"')
                 .Append(",\"e\":\"").Append(JsonEscape(exe)).Append('"')
                 .Append(",\"ver\":").Append(entry.Version).Append(",\"cb\":").Append(entry.Callback).Append(",\"x\":0,\"y\":0,\"w\":0,\"h\":0")
                 .Append(",\"hicon\":").Append(entry.Icon.ToInt64());
            if (!native) {
                if (entry.Icon48 == null) entry.Icon48 = TrayHostRenderIcon(entry.Icon, 48);
                if (entry.Icon32 == null) entry.Icon32 = TrayHostRenderIcon(entry.Icon, 32);
                items.Append(",\"icon\":\"").Append(entry.Icon48 != null ? entry.Icon48 : "").Append('"');
                if (!string.IsNullOrEmpty(entry.Icon32)) items.Append(",\"icon32\":\"").Append(entry.Icon32).Append('"');
            }
            items.Append('}');
            index++;
        }
        return "{\"ok\":true,\"ms\":" + watch.ElapsedMilliseconds + ",\"src\":\"host\",\"items\":[" + items + "]}";
    }

    private static string TrayHostRawJson()
    {
        var sb = new StringBuilder();
        sb.Append("{\"ok\":true,\"msgs\":[");
        lock (trayHostRaw)
        {
            for (int i = 0; i < trayHostRaw.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('"').Append(JsonEscape(trayHostRaw[i])).Append('"');
            }
        }
        sb.Append("]}");
        return sb.ToString();
    }

    private static bool trayHostForceV4;
    private static bool trayHostRightUp;
    private static int trayHostPostOk;
    private static int trayHostPostFail;

    private static void TryBringAppToForeground(uint pid)
    {
        IntPtr target = IntPtr.Zero;
        try
        {
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                uint wpid;
                GetWindowThreadProcessId(h, out wpid);
                if (wpid != pid) return true;
                if (!IsWindowVisible(h)) return true;
                if (GetWindow(h, 4 /*GW_OWNER*/) != IntPtr.Zero) return true;
                target = h;
                return false;
            }, IntPtr.Zero);
        }
        catch { }
        if (target == IntPtr.Zero) return;
        try
        {
            uint dummy;
            uint targetThread = GetWindowThreadProcessId(target, out dummy);
            uint myThread = GetCurrentThreadId();
            bool attached = false;
            try
            {
                attached = AttachThreadInput(myThread, targetThread, true);
                SetForegroundWindow(target);
                BringWindowToTop(target);
            }
            finally
            {
                if (attached) AttachThreadInput(myThread, targetThread, false);
            }
        }
        catch { }
    }
    // 只发一套 payload：ver>=4 用 v4（wParam=屏幕坐标、lParam=事件|uid<<16），
    // 否则用 legacy（wParam=uid、lParam=事件）。绝不能两套都发——真实托盘应用
    // 会把第二次消息当成「再点一下」，菜单刚弹出就被关掉。
    private static string trayHostClickMode;   // 诊断用：Environment DSH_CLICK_MODE 覆盖默认单 payload 策略
    private static string trayHostClickLog;    // 诊断用：Environment DSH_CLICK_DEBUG 指向追加日志文件

    private static void HostClickTrace(string line)
    {
        try
        {
            if (trayHostClickLog == null) trayHostClickLog = Environment.GetEnvironmentVariable("DSH_CLICK_DEBUG");
            if (string.IsNullOrEmpty(trayHostClickLog)) return;
            File.AppendAllText(trayHostClickLog, DateTime.Now.ToString("HH:mm:ss.fff") + " " + line + "\n");
        }
        catch { }
    }

    private static void PostIconEvent(TrayHostEntry hit, int eventCode, IntPtr point)
    {
        bool ok;
        if (trayHostClickMode == null) trayHostClickMode = Environment.GetEnvironmentVariable("DSH_CLICK_MODE");
        string mode = trayHostClickMode != null ? trayHostClickMode : "";
        bool v4 = hit.Version >= 4 || trayHostForceV4;
        IntPtr v4Param = new IntPtr((int)((hit.Uid & 0xFFFF) << 16) | (eventCode & 0xFFFF));
        IntPtr legacyW = new IntPtr(unchecked((int)hit.Uid));
        if (mode == "cb_v4" || mode == "both_v4")
        {
            ok = PostMessageW(hit.Hwnd, hit.Callback, point, v4Param);
            if (ok) trayHostPostOk++; else trayHostPostFail++;
            HostClickTrace("cb_v4 ev=" + eventCode + " ok=" + ok + " hwnd=" + hit.Hwnd.ToInt64() + " cb=" + hit.Callback + " uid=" + hit.Uid + " ver=" + hit.Version);
        }
        if (mode == "cb_legacy" || mode == "both_legacy")
        {
            ok = PostMessageW(hit.Hwnd, hit.Callback, legacyW, new IntPtr(eventCode));
            if (ok) trayHostPostOk++; else trayHostPostFail++;
            HostClickTrace("cb_legacy ev=" + eventCode + " ok=" + ok);
        }
        if (mode == "direct" || mode == "both_legacy" || mode == "both_v4")
        {
            if (eventCode != ThWmNull)
            {
                ok = PostMessageW(hit.Hwnd, (uint)eventCode, legacyW, point);
                if (ok) trayHostPostOk++; else trayHostPostFail++;
                HostClickTrace("direct ev=" + eventCode + " ok=" + ok);
            }
            return;
        }
        if (mode.Length == 0)
        {
            // 默认：只发一套 payload，且一律走 uCallbackMessage。
            // 实测（Electron 测试图标 ver=0）：legacy 编码 wParam=uid / lParam=鼠标消息 能触发；
            // 直接 PostMessage(hwnd, WM_LBUTTONDOWN, ...) 和 v4 编码它都不理。
            if (eventCode == ThWmNull) { ok = true; }
            else if (v4) ok = PostMessageW(hit.Hwnd, hit.Callback, point, v4Param);
            else ok = PostMessageW(hit.Hwnd, hit.Callback, legacyW, new IntPtr(eventCode));
            HostClickTrace("default ev=" + eventCode + " v4=" + v4 + " ok=" + ok + " hwnd=" + hit.Hwnd.ToInt64() + " cb=" + hit.Callback + " uid=" + hit.Uid);
            if (ok) trayHostPostOk++; else trayHostPostFail++;
        }
    }

    private static string TrayHostClick(string target, string button, bool dry)
    {
        return TrayHostClickAt(target, button, dry, null);
    }

    private static string TrayHostClickAt(string target, string button, bool dry, NATIVE_POINT? clickPoint, NATIVE_RECT? bounds = null)
    {
        var watch = Stopwatch.StartNew();
        if (string.IsNullOrEmpty(button)) button = "left";
        button = button.ToLowerInvariant();
        TrayHostEntry hit = null;
        int hitIndex = -1;
        lock (trayHostLock)
        {
            int wanted;
            if (target.IndexOf(':') >= 0)
            {
                for (int i = 0; i < trayHostEntries.Count; i++)
                {
                    TrayHostEntry e = trayHostEntries[i];
                    string key = e.Hwnd.ToInt64() + ":" + e.Uid + ":" + e.Guid.ToString("N");
                    if (key == target) { hit = e; hitIndex = i; break; }
                }
            }
            if (hit == null && target.Length > 0 && int.TryParse(target, out wanted) && wanted >= 0 && wanted < trayHostEntries.Count)
            {
                hit = trayHostEntries[wanted];
                hitIndex = wanted;
            }
            if (hit == null && target.Length > 0 && target.IndexOf(':') < 0)
            {
                for (int i = 0; i < trayHostEntries.Count; i++)
                {
                    string name = TrayDisplayName(trayHostEntries[i].Tip != null ? trayHostEntries[i].Tip : "");
                    if (TrayNameStrongMatch(name, target) || TrayNameMatches(name, target) || name.StartsWith(target, StringComparison.OrdinalIgnoreCase)) { hit = trayHostEntries[i]; hitIndex = i; break; }
                }
            }
        }
        if (hit == null) return "{\"ok\":false,\"how\":\"NOTFOUND\",\"error\":\"NOTFOUND\",\"ms\":" + watch.ElapsedMilliseconds + "}";
        if (!TrayHostOwnerAlive(hit)) return "{\"ok\":false,\"error\":\"STALE_WINDOW\"}";
        string label = TrayDisplayName(hit.Tip != null ? hit.Tip : "");
        if (hit.Callback == 0) return "{\"ok\":false,\"error\":\"NO_CALLBACK\"}";
        if (dry)
        {
            return "{\"ok\":true,\"how\":\"WOULD_CLICK\",\"dry\":true,\"button\":\"" + button + "\",\"i\":" + hitIndex +
                   ",\"n\":\"" + JsonEscape(label) + "\",\"t\":\"" + JsonEscape(hit.Tip != null ? hit.Tip : "") + "\",\"ms\":" + watch.ElapsedMilliseconds + "}";
        }
        if (bounds.HasValue) lock (trayHostLock) { hit.PanelBounds = bounds.Value; hit.BoundsTimestamp = Stopwatch.GetTimestamp(); }
        trayHostPostOk = 0;
        trayHostPostFail = 0;

        NATIVE_POINT cursor;
        int x = 0;
        int y = 0;
        if (clickPoint.HasValue) { x = clickPoint.Value.X; y = clickPoint.Value.Y; }
        else if (GetCursorPos(out cursor)) { x = cursor.X; y = cursor.Y; }
        uint pid;
        GetWindowThreadProcessId(hit.Hwnd, out pid);
        IntPtr cursorPoint = new IntPtr(((y & 0xFFFF) << 16) | (x & 0xFFFF));
        try { AllowSetForegroundWindow(pid); } catch { }
        // Let the registered callback choose its own main window. Foregrounding
        // the first window of this PID can expose a hidden/login helper window.
        // 每个动作只发一条消息（真实托盘只会收到一条）。
        // 真实鼠标是一次「按下 + 抬起」；只发抬起，应用会当成没有按下而忽略。
        // 也绝不能发第二次（CONTEXTMENU 之类），否则菜单会被第二条消息立刻关掉。
        bool v4 = hit.Version >= 4 || trayHostForceV4;
        int downCode;
        int upCode;
        if (button == "right") { downCode = ThWmRButtonDown; upCode = ThWmRButtonUp; }
        else if (button == "middle") { downCode = ThWmMButtonDown; upCode = ThWmMButtonUp; }
        else { downCode = ThWmLButtonDown; upCode = v4 ? ThNinSelect : ThWmLButtonUp; }
        string evMode = Environment.GetEnvironmentVariable("DSH_CLICK_EVENTS");
        bool sendDown = evMode != "up";
        bool sendUp = evMode != "down";
        if (v4 && button == "right") PostIconEvent(hit, ThWmContextMenu, cursorPoint);
        else if (button == "double") {
            PostIconEvent(hit, 0x203 /*WM_LBUTTONDBLCLK*/, cursorPoint);
            PostIconEvent(hit, v4 ? ThNinSelect : ThWmLButtonUp, cursorPoint);
        }
        else if (button == "open") {
            PostIconEvent(hit, ThWmLButtonDown, cursorPoint);
            PostIconEvent(hit, v4 ? ThNinSelect : ThWmLButtonUp, cursorPoint);
            PostIconEvent(hit, 0x203 /*WM_LBUTTONDBLCLK*/, cursorPoint);
            PostIconEvent(hit, v4 ? ThNinSelect : ThWmLButtonUp, cursorPoint);
        }
        else {
            if (sendDown) PostIconEvent(hit, downCode, cursorPoint);
            if (sendUp) PostIconEvent(hit, upCode, cursorPoint);
        }
        if (v4 && button != "right") PostIconEvent(hit, ThWmNull, cursorPoint);
        if (button == "right") PostMessageW(hit.Hwnd, ThWmNull, IntPtr.Zero, IntPtr.Zero);
        return "{\"ok\":" + (trayHostPostOk > 0 && trayHostPostFail == 0 ? "true" : "false") + ",\"how\":\"CLICKED\",\"button\":\"" + button + "\",\"i\":" + hitIndex + ",\"ver\":" + hit.Version + ",\"pmOk\":" + trayHostPostOk + ",\"pmFail\":" + trayHostPostFail + ",\"ms\":" + watch.ElapsedMilliseconds + "}";
    }

    private static string TrayHostWindows()
    {
        var sb = new StringBuilder();
        sb.Append("{\"ok\":true,\"self\":").Append(trayHostHwnd.ToInt64())
          .Append(",\"explorer\":").Append(FindTrayWin().ToInt64()).Append(",\"windows\":[");
        IntPtr h = FindWindow(TrayWindowClass, null);
        int n = 0;
        while (h != IntPtr.Zero && n < 8)
        {
            if (n > 0) sb.Append(',');
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            NATIVE_RECT rect;
            GetWindowRect(h, out rect);
            sb.Append("{\"h\":").Append(h.ToInt64()).Append(",\"pid\":").Append(pid)
              .Append(",\"self\":").Append(h == trayHostHwnd ? "true" : "false")
              .Append(",\"vis\":").Append(IsWindowVisible(h) ? "true" : "false")
              .Append(",\"rect\":\"").Append(rect.Left).Append(',').Append(rect.Top).Append(',').Append(rect.Right - rect.Left).Append(',').Append(rect.Bottom - rect.Top).Append("\"}");
            n++;
            h = FindWindowEx(IntPtr.Zero, h, TrayWindowClass, null);
        }
        sb.Append("]}");
        return sb.ToString();
    }
    private static string TrayHostSelfTest()
    {
        var watch = Stopwatch.StartNew();
        if (trayHostHwnd == IntPtr.Zero) return "{\"ok\":false,\"error\":\"NOT_RUNNING\"}";
        ThNotifyIconData nid = new ThNotifyIconData();
        nid.cbSize = (uint)Marshal.SizeOf(typeof(ThNotifyIconData));
        nid.hWnd = trayHostHwnd;
        nid.uID = 0x7A11;
        nid.uFlags = 1 | 4;
        nid.uCallbackMessage = 0x0800 + 1;
        nid.szTip = "tray-host selftest";
        bool added = false;
        try { added = Shell_NotifyIconW(0, ref nid); } catch { }
        Pause(150);
        int afterAdd;
        lock (trayHostLock) { afterAdd = trayHostEntries.Count; }
        bool deleted = false;
        try { deleted = Shell_NotifyIconW(2, ref nid); } catch { }
        Pause(120);
        int afterDelete;
        lock (trayHostLock) { afterDelete = trayHostEntries.Count; }
        return "{\"ok\":true,\"hwnd\":" + trayHostHwnd.ToInt64() + ",\"added\":" + (added ? "true" : "false") + ",\"deleted\":" + (deleted ? "true" : "false") +
               ",\"afterAdd\":" + afterAdd + ",\"afterDelete\":" + afterDelete + ",\"ms\":" + watch.ElapsedMilliseconds + "}";
    }
    public static string TrayHostCommand(string[] args)
    {
        string action = args.Length > 1 ? args[1].ToLowerInvariant() : "status";
        if (action == "start") return TrayHostStart();
        if (action == "stop") return TrayHostStop();
        if (action == "status") return TrayHostStatus();
        if (action == "list") return TrayHostList(Array.IndexOf(args, "--native") >= 0);
        if (action == "notifications") return TrayHostNotifications(args);
        if (action == "raw") return TrayHostRawJson();
        if (action == "windows") return TrayHostWindows();
        if (action == "selftest") return TrayHostSelfTest();
        if (action == "click")
        {
            string target = args.Length > 2 ? args[2] : "";
            string button = "left";
            string exe = "";
            NATIVE_RECT? bounds = null;
            int clickX = 0, clickY = 0;
            bool hasX = false, hasY = false;
            bool dry = false;
            trayHostForceV4 = false;
            trayHostRightUp = true;
            for (int i = 3; i < args.Length; i++)
            {
                if (args[i].StartsWith("--button=")) button = args[i].Substring(9);
                else if (args[i].StartsWith("--exe=")) exe = args[i].Substring(6);
                else if (args[i].StartsWith("--bounds=")) bounds = ParseTrayBounds(args[i].Substring(9));
                else if (args[i].StartsWith("--x=")) hasX = int.TryParse(args[i].Substring(4), out clickX);
                else if (args[i].StartsWith("--y=")) hasY = int.TryParse(args[i].Substring(4), out clickY);
                else if (args[i] == "--dry") dry = true;
                else if (args[i] == "--forcev4") trayHostForceV4 = true;
                else if (args[i] == "--rmode=context") trayHostRightUp = false;
            }
            try { return TrayHostClickCurrentAt(target, exe, button, dry, hasX && hasY ? (NATIVE_POINT?)new NATIVE_POINT { X = clickX, Y = clickY } : null, bounds); }
            finally { trayHostForceV4 = false; trayHostRightUp = true; }
        }
        return "{\"ok\":false,\"error\":\"BADMODE\"}";
    }

    public static void RunCommand(string[] args)
    {
        string mode = args.Length > 0 ? args[0].ToLowerInvariant() : "query";
        if (mode == "notification-monitor") { Console.WriteLine(NotificationMonitor(args)); return; }
        if (mode == "app-activate") { Console.WriteLine(AppActivate(args)); return; }
        if (mode == "task-windows") { Console.WriteLine(TaskWindows()); return; }
        if (mode == "window-events") { WatchWindowEvents(args.Length > 1 ? args[1] : ""); return; }
        if (mode == "genie-release") { int owner; if (args.Length > 1 && int.TryParse(args[1], out owner)) RestoreGenieTransition(owner); return; }
        if (mode == "shortcut-app-id") { Console.WriteLine(ShortcutAppId(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "topbar-reserve") { Console.WriteLine(TopbarReserve(args)); return; }
        if (mode == "task-progress") { Console.WriteLine(TaskProgressList(args)); return; }
        if (mode == "topbar-release") { Console.WriteLine(TopbarRelease(args.Length > 1 ? args[1] : null)); return; }
        if (mode == "shell-context") { Console.WriteLine(ShellContext(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "window-snapshot") { Console.WriteLine(WindowSnapshot(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "")); return; }
        if (mode == "minimize-window") { Console.WriteLine(MinimizeWindow(args.Length > 1 ? args[1] : "", args.Length > 2 && args[2] == "immediate")); return; }
        if (mode == "shell-window-action") { Console.WriteLine(ShellWindowAction(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "")); return; }
        if (mode == "workarea-query") { Console.WriteLine(WorkAreaState()); return; }
        if (mode == "workarea-repair") { Console.WriteLine(EnsureFullWorkArea()); return; }
        if (mode == "toggle-window") { Console.WriteLine(ToggleTaskWindow(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "anchor-dock" || mode == "anchor-topbar") { Console.WriteLine(AnchorDock(args)); return; }
        if (mode == "system-action") { Console.WriteLine(SystemAction(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "media") { Console.WriteLine(MediaKey(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "watchdog") { Console.WriteLine(Watchdog(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "")); return; }
        if (mode == "debug") { Console.WriteLine(Diagnose()); return; }
        if (mode == "start-menu") { Console.WriteLine(ToggleStartMenu()); return; }
        if (mode == "tray-probe") { Console.WriteLine(TrayProbe()); return; }
        if (mode == "volume-get") { Console.WriteLine(VolumeGet()); return; }
        if (mode == "volume-set") { Console.WriteLine(VolumeSet(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "volume-mute") { Console.WriteLine(VolumeMute(args.Length > 1 ? args[1] : "toggle")); return; }
        if (mode == "battery") { Console.WriteLine(Battery()); return; }
        if (mode == "dock-state") { Console.WriteLine(DockState()); return; }
        if (mode == "tray-popup") { Console.WriteLine(TrayPopup()); return; }
        if (mode == "tray-state") { Console.WriteLine(TrayState()); return; }
        if (mode == "native-tray")
        {
            nativeTrayDiag = Array.IndexOf(args, "--diag") >= 0;
            nativeTrayPhases.Length = 0;
            Console.WriteLine(NativeTray(args.Length > 1 ? args[1] : "", Array.IndexOf(args, "--keep-taskbar") >= 0));
            nativeTrayDiag = false;
            return;
        }
        if (mode == "attention")
        {
            attentionDiag = Array.IndexOf(args, "--diag") >= 0;
            try { Console.WriteLine(Attention()); }
            finally { attentionDiag = false; }
            return;
        }
        if (mode == "tray-host")
        {
            Console.WriteLine(TrayHostCommand(args));
            return;
        }        if (mode == "tray-click")
        {
            // tray-click <index|name> [--dry]：--dry 只匹配不点（自测/排错）
            string target = "";
            bool dry = false;
            for (int i = 1; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--dry", StringComparison.OrdinalIgnoreCase)) dry = true;
                else if (target.Length == 0) target = args[i];
            }
            Console.WriteLine(TrayClick(target, dry));
            return;
        }
        if (mode == "tray-list")
        {
            // 默认走 UIA 弹层（契约 v2）；-reg 是只读注册表兜底的诊断开关，--diag 追加分阶段耗时
            bool wantRegistry = false;
            bool diag = false;
            trayShotSavePath = null;
            for (int i = 1; i < args.Length; i++)
            {
                if (string.Equals(args[i], "-reg", StringComparison.OrdinalIgnoreCase)) wantRegistry = true;
                else if (string.Equals(args[i], "--diag", StringComparison.OrdinalIgnoreCase)) diag = true;
                else if (string.Equals(args[i], "--nogrow", StringComparison.OrdinalIgnoreCase)) trayGrowFlyout = false;
                else if (string.Equals(args[i], "--shot", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    trayShotSavePath = args[i + 1];
                    i++;
                }
            }
            if (wantRegistry)
            {
                var reg = TrayListRegistryEntries();
                Console.WriteLine(TrayListJson(reg.Count > 0, "registry", 0, reg, reg.Count > 0 ? "" : "NO_REGISTRY"));
                return;
            }
            if (diag) trayDiag = new StringBuilder();
            string json = TrayList();
            Console.WriteLine(json);
            trayDiag = null;
            return;
        }
        if (mode == "tray-shot") { Console.WriteLine(TrayShot(args.Length > 1 ? args[1] : "shot.png", args.Length > 2 ? args[2] : "0")); return; }
        if (mode == "move") { Console.WriteLine(MoveCursor(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "")); return; }
        if (mode == "click") { Console.WriteLine(ClickPoint(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "")); return; }
        if (mode == "activate") { Console.WriteLine(Activate(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "windows") { Console.WriteLine(ListWindows(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "focus") { Console.WriteLine(FocusWindow(args.Length > 1 ? args[1] : "")); return; }
        if (mode == "close-window") { Console.WriteLine(CloseWindow(args.Length > 1 ? args[1] : "")); return; }
        if (mode.StartsWith("taskbar-")) { Console.WriteLine(ApplyTaskbar(mode.Substring(8))); return; }
        if (mode.StartsWith("workarea-")) { Console.WriteLine(ApplyWorkArea(mode.Substring(9))); return; }
        Console.WriteLine(Apply(mode));
    }

    /// <summary>
    /// 常驻模式：逐行读 stdin(UTF-8)，按 shell 规则切 argv 后等价执行子命令，
    /// 把该子命令本该写 stdout 的内容打出来后补一行 __DSH_END__ 哨兵。
    /// 单条失败绝不退出（先输出错误文本再哨兵），读不到输入（EOF）才退出。
    /// 每次 spawn 进程约 79ms，Dock 频繁刷新托盘时这个常驻进程是刚需。
    /// </summary>
    private static int Serve()
    {
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        output.AutoFlush = true;
        output.NewLine = "\n";
        while (true)
        {
            string line;
            try { line = input.ReadLine(); }
            catch { break; }
            if (line == null) break;

            var collected = new StringBuilder();
            TextWriter previous = Console.Out;
            try
            {
                Console.SetOut(new StringWriter(collected));
                string[] argv = SplitCommandLine(line);
                if (argv.Length == 0)
                {
                    // 空行：什么都不做，只回哨兵，调用方的心跳不会被打破
                }
                else if (string.Equals(argv[0], "serve", StringComparison.OrdinalIgnoreCase)
                      || string.Equals(argv[0], "watchdog", StringComparison.OrdinalIgnoreCase))
                {
                    collected.Append("REFUSED: ").Append(argv[0]).Append(" is not allowed inside serve");
                }
                else
                {
                    RunCommand(argv);
                }
            }
            catch (Exception ex)
            {
                collected.Append("ERROR ").Append(ex.GetType().Name).Append(": ").Append(ex.Message);
            }
            finally
            {
                Console.SetOut(previous);
            }

            string text = collected.ToString();
            if (text.Length > 0)
            {
                output.Write(text.TrimEnd('\r', '\n'));
                output.Write('\n');
            }
            output.Write(HelperEndMarker);
            output.Write('\n');
            output.Flush();
        }
        return 0;
    }

    /// <summary>按 shell 规则切 argv：支持 "双引号包裹带空格路径"，内部 \" 反转义</summary>
    private static string[] SplitCommandLine(string line)
    {
        var parts = new List<string>();
        if (line == null) return parts.ToArray();
        var sb = new StringBuilder();
        bool inQuotes = false;
        bool hasToken = false;
        for (int i = 0; i < line.Length; i++)
        {
            char c = line[i];
            if (c == '\\' && i + 1 < line.Length && line[i + 1] == '"')
            {
                sb.Append('"');
                hasToken = true;
                i++;
                continue;
            }
            if (c == '"')
            {
                inQuotes = !inQuotes;
                hasToken = true;
                continue;
            }
            if (!inQuotes && (c == ' ' || c == '\t'))
            {
                if (hasToken)
                {
                    parts.Add(sb.ToString());
                    sb.Length = 0;
                    hasToken = false;
                }
                continue;
            }
            sb.Append(c);
            hasToken = true;
        }
        if (hasToken) parts.Add(sb.ToString());
        return parts.ToArray();
    }
}
