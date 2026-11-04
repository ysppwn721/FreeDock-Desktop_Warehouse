using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// 桌面仓库 · 桌面图标显隐助手
// 用法一（DLL，推荐）：PowerShell 中 Add-Type -Path DesktopIcons.dll 后调用 [DesktopIcons]::Apply('hide')
// 用法二（exe）：DesktopIcons.exe hide|show|query|debug
// 输出：HIDDEN | SHOWN | NOTFOUND | BADMODE
public static class DesktopIcons
{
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
        IntPtr tray = FindWindow("Shell_TrayWnd", null);
        if (tray == IntPtr.Zero) return "NOTFOUND";

        if (m == "hide") {
            // Hiding Shell_TrayWnd alone leaves its AppBar reservation behind;
            // Explorer also restores that reservation after SPI_SETWORKAREA.
            // Preserve the user's state, then let Explorer release it itself.
            ApplyWorkArea("full");
            SetTaskbarAutoHide(tray, true);
            ShowWindow(tray, 0);
        }
        else if (m == "show") {
            SetTaskbarAutoHide(tray, false);
            ShowWindow(tray, 5);
        }
        else if (m != "query") return "BADMODE";

        // 多显示器副任务栏
        EnumWindows((hwnd, state) => {
            var name = new StringBuilder(128);
            GetClassName(hwnd, name, name.Capacity);
            if (name.ToString() == "Shell_SecondaryTrayWnd") {
                if (m == "hide") ShowWindow(hwnd, 0);
                else if (m == "show") ShowWindow(hwnd, 5);
            }
            return true;
        }, IntPtr.Zero);

        bool after = IsWindowVisible(tray);
        if (m == "hide" && after) return "FAILED";
        if (m == "show" && !after) return "FAILED";

        // 任务栏隐藏后把"工作区"扩到整屏，否则最大化窗口底部仍留一条
        if (m == "hide") ApplyWorkArea("full");
        else if (m == "show") ApplyWorkArea("normal");

        return after ? "SHOWN" : "HIDDEN";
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

    private static void SetTaskbarAutoHide(IntPtr tray, bool hide) {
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
            if (!File.Exists(file)) return;
            uint original;
            if (!uint.TryParse(File.ReadAllText(file), out original)) return;
            data.lParam = new IntPtr(original);
        }
        SHAppBarMessage(10, ref data); // ABM_SETSTATE
        if (!hide) { try { File.Delete(file); } catch { } }
    }

    public static string WorkAreaState() {
        NATIVE_RECT rect = new NATIVE_RECT();
        if (!SystemParametersInfo(0x0030, 0, ref rect, 0)) return "ERROR";
        var data = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = FindWindow("Shell_TrayWnd", null) };
        uint state = (uint)SHAppBarMessage(4, ref data).ToUInt64();
        return "{\"width\":" + GetSystemMetrics(0) + ",\"height\":" + GetSystemMetrics(1) +
            ",\"left\":" + rect.Left + ",\"top\":" + rect.Top + ",\"right\":" + rect.Right + ",\"bottom\":" + rect.Bottom +
            ",\"autoHide\":" + ((state & 1) != 0 ? "true" : "false") + ",\"state\":" + state + "}";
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

    /// <summary>full = 整块屏幕（任务栏隐藏时）；normal = 屏幕减去任务栏高度</summary>
    public static string ApplyWorkArea(string mode)
    {
        int width = GetSystemMetrics(0);   // SM_CXSCREEN
        int height = GetSystemMetrics(1);  // SM_CYSCREEN
        if (width <= 0 || height <= 0) return "FAILED";

        NATIVE_RECT rect = new NATIVE_RECT { Left = 0, Top = 0, Right = width, Bottom = height };
        string savedFile = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "data", "tmp", "taskbar-workarea.txt"));
        if (mode == "full" && !File.Exists(savedFile)) {
            NATIVE_RECT original = new NATIVE_RECT();
            if (SystemParametersInfo(0x0030, 0, ref original, 0)) {
                try {
                    Directory.CreateDirectory(Path.GetDirectoryName(savedFile));
                    File.WriteAllText(savedFile, string.Join(",", new int[] { width, height, original.Left, original.Top, original.Right, original.Bottom }));
                } catch { }
            }
        }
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
            IntPtr tray = FindWindow("Shell_TrayWnd", null);
            NATIVE_RECT trayRect;
            if (!restored && tray != IntPtr.Zero && GetWindowRect(tray, out trayRect))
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

        bool ok = SystemParametersInfo(SPI_SETWORKAREA, 0, ref rect, SPIF_SENDCHANGE);
        if (ok && mode != "full") { try { File.Delete(savedFile); } catch { } }
        return ok ? (mode == "full" ? "FULL" : "NORMAL") : "FAILED";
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
            rows.Add("{\"h\":" + handle + ",\"t\":\"" + JsonEscape(title) + "\",\"v\":" + (visible ? "true" : "false") + ",\"m\":" + (minimized ? "true" : "false") + ",\"a\":" + (active ? "true" : "false") + ",\"z\":" + (zoomed ? "true" : "false") + ",\"w\":" + width + ",\"h2\":" + height + "}");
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
        else if (!IsWindowVisible(hWnd)) ShowWindowAsync(hWnd, IsZoomed(hWnd) ? 3 : 5);
        if (GetForegroundWindow() != hWnd)
        {
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
            if (GetForegroundWindow() != hWnd)
            {
                uint targetPid;
                uint foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out targetPid);
                uint targetThread = GetWindowThreadProcessId(hWnd, out targetPid);
                if (foregroundThread != 0 && targetThread != 0 && foregroundThread != targetThread)
                {
                    bool attached = AttachThreadInput(foregroundThread, targetThread, true);
                    try
                    {
                        BringWindowToTop(hWnd);
                        SetForegroundWindow(hWnd);
                    }
                    finally
                    {
                        if (attached) AttachThreadInput(foregroundThread, targetThread, false);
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
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    // Query all real task windows in a single process, instead of polling each shortcut.
    public static string TaskWindows()
    {
        var rows = new List<string>();
        var paths = new Dictionary<uint, string>();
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
                IntPtr process = OpenProcess(0x1000, false, pid);
                if (process != IntPtr.Zero) {
                    try {
                        var buffer = new StringBuilder(32768);
                        int length = buffer.Capacity;
                        if (QueryFullProcessImageName(process, 0, buffer, ref length)) exe = buffer.ToString();
                    } finally { CloseHandle(process); }
                }
                paths[pid] = exe;
            }
            if (exe.Length == 0 || string.Equals(Path.GetFileName(exe), "dwm.exe", StringComparison.OrdinalIgnoreCase)) return true;
            // Our panel must never become a task item, even when it is focused.
            if (string.Equals(exe, Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "runtime", "electron", "electron.exe"), StringComparison.OrdinalIgnoreCase)
                || string.Equals(Path.GetFullPath(exe), Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "runtime", "electron", "electron.exe")), StringComparison.OrdinalIgnoreCase)) return true;
            NATIVE_RECT rect;
            if (!GetWindowRect(hwnd, out rect)) return true;
            if (!IsIconic(hwnd) && (rect.Right - rect.Left < 80 || rect.Bottom - rect.Top < 60)) return true;
            rows.Add("{\"h\":" + hwnd.ToInt64() + ",\"t\":\"" + JsonEscape(title.ToString()) + "\",\"exe\":\"" + JsonEscape(exe) +
                "\",\"v\":" + (IsWindowVisible(hwnd) ? "true" : "false") + ",\"m\":" + (IsIconic(hwnd) ? "true" : "false") + ",\"a\":" + (hwnd == foreground ? "true" : "false") + ",\"z\":" + (IsZoomed(hwnd) ? "true" : "false") +
                ",\"x\":" + rect.Left + ",\"y\":" + rect.Top + ",\"width\":" + (rect.Right - rect.Left) + ",\"height\":" + (rect.Bottom - rect.Top) + "}");
            return true;
        }, IntPtr.Zero);
        return "[" + string.Join(",", rows) + "]";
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
        return SetWindowPos(hwnd, IntPtr.Zero, x, y, width, height, 0x0010 | 0x0004 | 0x0200) ? "OK" : "FAILED";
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

    // ---------------------------------------------------------------- 托盘探测（可行性诊断）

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
        IntPtr tray = FindWindow("Shell_TrayWnd", null);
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

    /// <summary>唤起 Win11 系统托盘弹层（保持系统默认位置，不挪动）；返回 OK,x,y,w,h</summary>
    public static string TrayPopup()
    {
        IntPtr fly = FindWindow("TopLevelWindowForOverflowXamlIsland", null);
        if (fly == IntPtr.Zero || !IsWindowVisible(fly))
        {
            // Prefer the actual overflow button; Win+B can land on another icon.
            try {
                IntPtr tray = FindWindow("Shell_TrayWnd", null);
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
        SetForegroundWindow(fly);
        return "OK," + rect.Left + "," + rect.Top + "," + width + "," + height;
    }

    /// <summary>
    /// 按名字点系统托盘里的图标，让应用自己把窗口恢复出来。
    /// QQ/微信这类应用隐藏到托盘后再被外部 ShowWindow 强行显示，窗口会变成一张点不动的静态页面，
    /// 只有走它自己的托盘回调才会恢复正常。返回 INVOKED / CLICKED / NOTRAY / NO_FLYOUT。
    /// </summary>
    public static string TrayClick(string appName)
    {
        if (string.IsNullOrWhiteSpace(appName)) return "BADARGS";
        string popup = TrayPopup();
        if (popup != "OK" && !popup.StartsWith("OK,")) return "NO_FLYOUT";
        System.Threading.Thread.Sleep(450);

        var root = System.Windows.Automation.AutomationElement.RootElement;
        var winCond = new System.Windows.Automation.PropertyCondition(
            System.Windows.Automation.AutomationElement.ClassNameProperty, "TopLevelWindowForOverflowXamlIsland");
        var wins = root.FindAll(System.Windows.Automation.TreeScope.Children, winCond);
        System.Windows.Automation.AutomationElement fly = null;
        foreach (System.Windows.Automation.AutomationElement w in wins)
        {
            if (!w.Current.IsOffscreen) { fly = w; break; }
        }
        if (fly == null) return "NO_FLYOUT";

        var btnCond = new System.Windows.Automation.PropertyCondition(
            System.Windows.Automation.AutomationElement.ControlTypeProperty,
            System.Windows.Automation.ControlType.Button);
        var buttons = fly.FindAll(System.Windows.Automation.TreeScope.Descendants, btnCond);
        string target = NormalizeTrayName(appName);
        System.Windows.Automation.AutomationElement match = null;
        foreach (System.Windows.Automation.AutomationElement b in buttons)
        {
            if (TrayNameMatches(b.Current.Name, target)) { match = b; break; }
        }
        if (match == null)
        {
            // 没找到就按 Esc 关掉托盘弹层，别让它留在屏幕上
            const byte VK_ESCAPE = 0x1B;
            keybd_event(VK_ESCAPE, 0, 0, UIntPtr.Zero);
            keybd_event(VK_ESCAPE, 0, 0x0002, UIntPtr.Zero);
            return "NOTRAY";
        }

        object pat;
        if (match.TryGetCurrentPattern(System.Windows.Automation.InvokePattern.Pattern, out pat))
        {
            ((System.Windows.Automation.InvokePattern)pat).Invoke();
            return "INVOKED";
        }
        var r = match.Current.BoundingRectangle;
        if (r.IsEmpty || r.Width <= 0) return "NORECT";
        SetCursorPos((int)(r.Left + r.Width / 2), (int)(r.Top + r.Height / 2));
        System.Threading.Thread.Sleep(150);
        mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(70);
        mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
        return "CLICKED";
    }

    private static string NormalizeTrayName(string s)
    {
        var sb = new StringBuilder();
        foreach (char c in (s ?? "")) { if (!char.IsWhiteSpace(c)) sb.Append(c); }
        return sb.ToString();
    }

    /// <summary>托盘按钮名常带状态后缀（"QQ: 12345678\n声音: 开启…"、"微信（3）"），按前缀匹配，避免误中 "QQ音乐"</summary>
    private static bool TrayNameMatches(string buttonName, string target)
    {
        if (string.IsNullOrEmpty(target)) return false;
        string n = NormalizeTrayName(buttonName);
        if (n.Length == 0) return false;
        if (string.Equals(n, target, StringComparison.OrdinalIgnoreCase)) return true;
        if (n.StartsWith(target + ":", StringComparison.OrdinalIgnoreCase)) return true;
        if (n.StartsWith(target + "：", StringComparison.OrdinalIgnoreCase)) return true;
        if (n.StartsWith(target + "(", StringComparison.OrdinalIgnoreCase)) return true;
        if (n.StartsWith(target + "（", StringComparison.OrdinalIgnoreCase)) return true;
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

        // 给重启留一点时间：连续重启时旧看门狗不能把刚隐藏的图标又放出来
        System.Threading.Thread.Sleep(1800);

        if (!string.IsNullOrEmpty(electronExePath) && OtherInstanceRunning(electronExePath)) return "REPLACED";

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

    public static int Main(string[] args)
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        try { Console.OutputEncoding = System.Text.Encoding.UTF8; } catch { /* ignore */ }
        string mode = args.Length > 0 ? args[0].ToLowerInvariant() : "query";
        if (mode == "task-windows") { Console.WriteLine(TaskWindows()); return 0; }
        if (mode == "workarea-query") { Console.WriteLine(WorkAreaState()); return 0; }
        if (mode == "toggle-window") { Console.WriteLine(ToggleTaskWindow(args.Length > 1 ? args[1] : "")); return 0; }
        if (mode == "anchor-dock") { Console.WriteLine(AnchorDock(args)); return 0; }
        if (mode == "system-action") { Console.WriteLine(SystemAction(args.Length > 1 ? args[1] : "")); return 0; }
        if (mode == "watchdog") { Console.WriteLine(Watchdog(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "")); return 0; }
        if (mode == "debug") { Console.WriteLine(Diagnose()); return 0; }
        if (mode == "start-menu") { Console.WriteLine(ToggleStartMenu()); return 0; }
        if (mode == "tray-probe") { Console.WriteLine(TrayProbe()); return 0; }
        if (mode == "volume-get") { Console.WriteLine(VolumeGet()); return 0; }
        if (mode == "volume-set") { Console.WriteLine(VolumeSet(args.Length > 1 ? args[1] : "")); return 0; }
        if (mode == "volume-mute") { Console.WriteLine(VolumeMute(args.Length > 1 ? args[1] : "toggle")); return 0; }
        if (mode == "battery") { Console.WriteLine(Battery()); return 0; }
        if (mode == "dock-state") { Console.WriteLine(DockState()); return 0; }
        if (mode == "tray-popup") { Console.WriteLine(TrayPopup()); return 0; }
        if (mode == "tray-state") { Console.WriteLine(TrayState()); return 0; }
        if (mode == "tray-click") { Console.WriteLine(TrayClick(args.Length > 1 ? args[1] : "")); return 0; }
        if (mode == "move") { Console.WriteLine(MoveCursor(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "")); return 0; }
        if (mode == "click") { Console.WriteLine(ClickPoint(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "")); return 0; }
        if (mode == "activate") { Console.WriteLine(Activate(args.Length > 1 ? args[1] : "")); return 0; }
        if (mode == "windows") { Console.WriteLine(ListWindows(args.Length > 1 ? args[1] : "")); return 0; }
        if (mode == "focus") { Console.WriteLine(FocusWindow(args.Length > 1 ? args[1] : "")); return 0; }
        if (mode == "close-window") { Console.WriteLine(CloseWindow(args.Length > 1 ? args[1] : "")); return 0; }
        if (mode.StartsWith("taskbar-")) { Console.WriteLine(ApplyTaskbar(mode.Substring(8))); return 0; }
        if (mode.StartsWith("workarea-")) { Console.WriteLine(ApplyWorkArea(mode.Substring(9))); return 0; }
        Console.WriteLine(Apply(mode));
        return 0;
    }
}
