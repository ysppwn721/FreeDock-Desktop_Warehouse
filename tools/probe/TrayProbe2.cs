using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

// 托盘研究探针（不参与产品运行）：验证 Win11 托盘 UIA 的各种取用路径与耗时。
// 子命令：
//   state                打印任务栏/弹层可见性
//   tray                 打印 Shell_TrayWnd 的 UIA 树
//   list [cloak]         打开弹层 -> 列出按钮（名/矩形）-> 关闭
//   click <name> [cloak] 打开弹层 -> 按名字匹配 -> Invoke -> 关闭，打印耗时
//   open [cloak]         打开并保持（诊断用）
//   close                关闭弹层
//   restore x y          把弹层挪回指定位置（修复曾被挪到 -30000 的系统）
public static class TrayProbe2
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string win);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string cls, string win);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int value, int size);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")] static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr")] static extern IntPtr SetWindowLongPtr(IntPtr h, int index, IntPtr value);

    [DllImport("shell32.dll")] static extern IntPtr SHAppBarMessage(uint msg, ref APPBARDATA data);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct APPBARDATA
    {
        public uint cbSize; public IntPtr hWnd; public uint uCallbackMessage;
        public uint uEdge; public RECT rc; public IntPtr lParam;
    }

    const uint SWP_NOSIZE = 0x0001, SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_SHOWWINDOW = 0x0040;
    const int DWMWA_CLOAK = 13;

    static IntPtr Fly() { return FindWindow("TopLevelWindowForOverflowXamlIsland", null); }
    static IntPtr Tray() { return FindWindow("Shell_TrayWnd", null); }
    static string outBuf = "";

    static void Emit(string s) { outBuf += s + "\n"; }

    static string Esc(string s)
    {
        if (s == null) return "";
        var sb = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\n') sb.Append("\\n");
            else if (c < 32) sb.Append(' ');
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static void Cloak(IntPtr h, bool on)
    {
        if (h == IntPtr.Zero) return;
        int v = on ? 1 : 0;
        DwmSetWindowAttribute(h, DWMWA_CLOAK, ref v, 4);
    }

    static string StateLine(string tag)
    {
        IntPtr tray = Tray(), fly = Fly();
        RECT tr = new RECT(), fr = new RECT();
        if (tray != IntPtr.Zero) GetWindowRect(tray, out tr);
        if (fly != IntPtr.Zero) GetWindowRect(fly, out fr);
        return tag + " tray=" + tray.ToInt64() + " vis=" + (tray != IntPtr.Zero && IsWindowVisible(tray))
            + " trayRect=" + tr.Left + "," + tr.Top + "," + (tr.Right - tr.Left) + "," + (tr.Bottom - tr.Top)
            + " fly=" + fly.ToInt64() + " flyVis=" + (fly != IntPtr.Zero && IsWindowVisible(fly))
            + " flyRect=" + fr.Left + "," + fr.Top + "," + (fr.Right - fr.Left) + "," + (fr.Bottom - fr.Top);
    }

    // 找到任务栏里的「隐藏的图标 / hidden icons」按钮
    static AutomationElement FindOverflowButton(IntPtr tray)
    {
        var root = AutomationElement.FromHandle(tray);
        if (root == null) return null;
        var buttons = root.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
        AutomationElement loose = null;
        foreach (AutomationElement b in buttons)
        {
            string name = "";
            try { name = b.Current.Name ?? ""; } catch { }
            if (name.IndexOf("隐藏的图标", StringComparison.OrdinalIgnoreCase) >= 0
                || name.IndexOf("hidden icons", StringComparison.OrdinalIgnoreCase) >= 0) return b;
            if (name.IndexOf("通知", StringComparison.OrdinalIgnoreCase) >= 0
                || name.IndexOf("notification", StringComparison.OrdinalIgnoreCase) >= 0) loose = loose ?? b;
        }
        return loose;
    }

    // 打开弹层：确保任务栏"可见"，然后 Invoke 溢出按钮。
    // cloak=true 时用 DWM 隐身（不渲染、不可见，但 XAML/UIA 仍活）。
    static bool trayWasHidden;

    static bool OpenFlyout(bool cloak, bool keepVisible)
    {
        IntPtr fly = Fly();
        if (fly != IntPtr.Zero && IsWindowVisible(fly)) return true;

        IntPtr tray = Tray();
        if (tray == IntPtr.Zero) return false;
        bool wasHidden = !IsWindowVisible(tray);
        trayWasHidden = wasHidden;
        if (wasHidden)
        {
            ShowWindow(tray, 5);              // SW_SHOW：让 XAML 树活过来
            System.Threading.Thread.Sleep(120);
        }
        if (cloak)
        {
            Cloak(tray, true);
            IntPtr notify = FindWindowEx(tray, IntPtr.Zero, "TrayNotifyWnd", null);
            if (notify != IntPtr.Zero) Cloak(notify, true);
        }
        bool ok = false;
        var btn = FindOverflowButton(tray);
        if (btn != null)
        {
            object inv;
            if (btn.TryGetCurrentPattern(InvokePattern.Pattern, out inv))
            {
                try { ((InvokePattern)inv).Invoke(); } catch { }
                for (int i = 0; i < 20; i++)
                {
                    System.Threading.Thread.Sleep(50);
                    fly = Fly();
                    if (fly != IntPtr.Zero && IsWindowVisible(fly)) { ok = true; break; }
                }
            }
        }
        if (!ok)
        {
            // 退路：Win+B 聚焦通知区域，Enter 打开
            keybd_event(0x5B, 0, 0, UIntPtr.Zero); keybd_event(0x42, 0, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(70);
            keybd_event(0x42, 0, 2, UIntPtr.Zero); keybd_event(0x5B, 0, 2, UIntPtr.Zero);
            System.Threading.Thread.Sleep(400);
            keybd_event(0x0D, 0, 0, UIntPtr.Zero); keybd_event(0x0D, 0, 2, UIntPtr.Zero);
            for (int i = 0; i < 20; i++)
            {
                System.Threading.Thread.Sleep(50);
                fly = Fly();
                if (fly != IntPtr.Zero && IsWindowVisible(fly)) { ok = true; break; }
            }
        }
        if (ok && cloak)
        {
            fly = Fly();
            Cloak(fly, true);
        }
        if (!keepVisible) return ok;
        if (wasHidden && !cloak)
        {
            // 保持任务栏原状态：调用方决定何时恢复
        }
        return ok;
    }

    // 原生展示用：任务栏「隐身但处于显示状态」（不渲染、不闪屏），弹层按正常位置显示、
    // 不隐身，留给用户点。用来验证「点 Dock 的托盘按钮 -> 弹系统自己的弹层」这条路。
    static string GetWindowText2(IntPtr hwnd)
    {
        var sb = new System.Text.StringBuilder(512);
        GetWindowText(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    static bool OpenNativeFlyout(bool cloakTaskbar, bool foreground = true){
        IntPtr fly = Fly();
        if (fly != IntPtr.Zero && IsWindowVisible(fly)) return true;
        IntPtr tray = Tray();
        if (tray == IntPtr.Zero) return false;
        bool wasHidden = !IsWindowVisible(tray);
        trayWasHidden = wasHidden;
        if (wasHidden && cloakTaskbar) Cloak(tray, true);
        if (wasHidden)
        {
            ShowWindow(tray, 4);              // SW_SHOWNOACTIVATE
            System.Threading.Thread.Sleep(120);
        }
        if (wasHidden && cloakTaskbar)
        {
            IntPtr notify = FindWindowEx(tray, IntPtr.Zero, "TrayNotifyWnd", null);
            if (notify != IntPtr.Zero) Cloak(notify, true);
        }
        var btn = FindOverflowButton(tray);
        if (btn == null) return false;
        object inv;
        if (!btn.TryGetCurrentPattern(InvokePattern.Pattern, out inv)) return false;
        try { ((InvokePattern)inv).Invoke(); } catch { }
        for (int i = 0; i < 30; i++)
        {
            System.Threading.Thread.Sleep(50);
            fly = Fly();
            if (fly != IntPtr.Zero && IsWindowVisible(fly))
            {
                if (foreground) { SetWindowPos(tray, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040); SetForegroundWindow(fly); SetWindowPos(fly, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040); }
                return true;
            }
        }
        return false;
    }

    static void RestoreTray(){ if (trayWasHidden) { IntPtr t = Tray(); if (t != IntPtr.Zero) ShowWindow(t, 0); trayWasHidden = false; } }

    static void CloseFlyout(bool uncloakTray)
    {
        IntPtr fly = Fly();
        if (fly != IntPtr.Zero) Cloak(fly, false);
        keybd_event(0x1B, 0, 0, UIntPtr.Zero);
        keybd_event(0x1B, 0, 2, UIntPtr.Zero);
        System.Threading.Thread.Sleep(150);
        RestoreTray();
        if (uncloakTray)
        {
            IntPtr tray = Tray();
            if (tray != IntPtr.Zero)
            {
                IntPtr notify = FindWindowEx(tray, IntPtr.Zero, "TrayNotifyWnd", null);
                if (notify != IntPtr.Zero) Cloak(notify, false);
                Cloak(tray, false);
            }
        }
    }

    static List<AutomationElement> FlyoutButtons(IntPtr fly)
    {
        var list = new List<AutomationElement>();
        var root = AutomationElement.FromHandle(fly);
        if (root == null) return list;
        var all = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
        foreach (AutomationElement e in all)
        {
            try
            {
                string ct = e.Current.ControlType == null ? "" : e.Current.ControlType.ProgrammaticName;
                bool inv = false;
                try { object p; inv = e.TryGetCurrentPattern(InvokePattern.Pattern, out p); } catch { }
                bool tog = false;
                try { object p; tog = e.TryGetCurrentPattern(TogglePattern.Pattern, out p); } catch { }
                bool sel = false;
                try { object p; sel = e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p); } catch { }
                string name = e.Current.Name ?? "";
                if (inv || tog || sel || (name.Length > 0 && ct != "ControlType.Pane" && ct != "ControlType.List"))
                    list.Add(e);
            }
            catch { }
        }
        return list;
    }

    public static int Main(string[] args)
    {
        SetProcessDPIAware();
        Console.OutputEncoding = Encoding.UTF8;
        string cmd = args.Length > 0 ? args[0].ToLowerInvariant() : "state";
        bool cloak = false;
        bool noShow = false;
        var rest = new List<string>();
        for (int i = 1; i < args.Length; i++)
        {
            if (args[i] == "cloak") cloak = true;
            else if (args[i] == "noshow") noShow = true;
            else rest.Add(args[i]);
        }
        var sw = Stopwatch.StartNew();
        try
        {
            if (cmd == "state") Emit(StateLine("state"));
            else if (cmd == "tray")
            {
                IntPtr tray = Tray();
                Emit(StateLine("before"));
                if (tray != IntPtr.Zero && !IsWindowVisible(tray)) { trayWasHidden = true; ShowWindow(tray, 5); if (cloak) Cloak(tray, true); System.Threading.Thread.Sleep(250); Emit(StateLine("shown")); }
                if (tray != IntPtr.Zero)
                {
                    var root = AutomationElement.FromHandle(tray);
                    if (root != null)
                    {
                        var all = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
                        Emit("descendants=" + all.Count);
                        foreach (AutomationElement e in all)
                        {
                            string ct = "", name = "", aid = "", cls = "";
                            try { ct = e.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""); } catch { }
                            try { name = e.Current.Name ?? ""; } catch { }
                            try { aid = e.Current.AutomationId ?? ""; } catch { }
                            try { cls = e.Current.ClassName ?? ""; } catch { }
                            System.Windows.Rect r = System.Windows.Rect.Empty;
                            try { r = e.Current.BoundingRectangle; } catch { }
                            Emit("{\"ct\":\"" + Esc(ct) + "\",\"n\":\"" + Esc(name) + "\",\"aid\":\"" + Esc(aid)
                                + "\",\"cls\":\"" + Esc(cls) + "\",\"x\":" + (int)r.Left + ",\"y\":" + (int)r.Top
                                + ",\"w\":" + (int)r.Width + ",\"h\":" + (int)r.Height + "}");
                        }
                    }
                }
            }
            else if (cmd == "traytrans")
            {
                // 实验：任务栏「显示 + 全透明 + 鼠标穿透」，看弹层还会不会被画出来。
                // 如果会，就能在不闪任务栏的前提下让用户点系统原生弹层。
                IntPtr tray = Tray();
                Emit(StateLine("before"));
                if (tray == IntPtr.Zero) { Emit("no-tray"); }
                else {
                IntPtr ex = GetWindowLongPtr(tray, -20);
                SetWindowLongPtr(tray, -20, (IntPtr)(ex.ToInt64() | 0x00080000L | 0x00000020L));
                SetLayeredWindowAttributes(tray, 0, 0, 0x2);
                ShowWindow(tray, 4);
                System.Threading.Thread.Sleep(250);
                Emit("transparent " + StateLine("transparent"));
                var btn = FindOverflowButton(tray);
                bool opened = false;
                if (btn != null)
                {
                    object inv;
                    if (btn.TryGetCurrentPattern(InvokePattern.Pattern, out inv))
                    {
                        try { ((InvokePattern)inv).Invoke(); } catch { }
                        for (int i = 0; i < 30; i++)
                        {
                            System.Threading.Thread.Sleep(50);
                            IntPtr f = Fly();
                            if (f != IntPtr.Zero && IsWindowVisible(f)) { opened = true; break; }
                        }
                    }
                }
                Emit("opened=" + opened + " " + StateLine("opened"));
                for (int i = 0; i < 4; i++) { System.Threading.Thread.Sleep(700); Emit("t=" + (i + 1) + " " + StateLine("hold")); }
                SetLayeredWindowAttributes(tray, 0, 255, 0x2);
                SetWindowLongPtr(tray, -20, ex);
                ShowWindow(tray, 0);
                Emit("restored " + StateLine("restored"));
                }
            }
            else if (cmd == "trayoff")
            {
                // 实验：把任务栏「显示但挪到屏幕外」，看 UIA 树还在不在。
                // 如果还在，就能免掉每次 show+cloak 的代价，用来低频轮询「已请求注意」。
                IntPtr tray = Tray();
                Emit(StateLine("before"));
                if (tray != IntPtr.Zero)
                {
                    ShowWindow(tray, 5);
                    System.Threading.Thread.Sleep(200);
                    SetWindowPos(tray, IntPtr.Zero, 0, -4000, 0, 0, 0x0001 | 0x0004 | 0x0010);
                    System.Threading.Thread.Sleep(400);
                    Emit("moved " + StateLine("moved"));
                    for (int i = 0; i < 4; i++)
                    {
                        System.Threading.Thread.Sleep(700);
                        var root = AutomationElement.FromHandle(tray);
                        int count = 0;
                        if (root != null) count = root.FindAll(TreeScope.Descendants, Condition.TrueCondition).Count;
                        Emit("t=" + (i + 1) + " descendants=" + count + " " + StateLine("tick"));
                    }
                    // 还原：隐藏任务栏
                    ShowWindow(tray, 0);
                    Emit(StateLine("restored"));
                }
            }
            else if (cmd == "win")
            {
                // 直接读某个窗口自己的 UIA 属性，验证「已请求注意」能不能不走任务栏就读到。
                long h = rest.Count > 0 ? long.Parse(rest[0]) : 0;
                IntPtr hwnd = new IntPtr(h);
                Emit("hwnd=" + h + " vis=" + IsWindowVisible(hwnd) + " title=" + Esc(GetWindowText2(hwnd)));
                var el = AutomationElement.FromHandle(hwnd);
                if (el == null) { Emit("no-uia"); }
                else
                {
                    string name = "", status = "", help = "", itemType = "", ct = "";
                    try { name = el.Current.Name ?? ""; } catch { }
                    try { status = el.Current.ItemStatus ?? ""; } catch { }
                    try { help = el.Current.HelpText ?? ""; } catch { }
                    try { itemType = el.Current.ItemType ?? ""; } catch { }
                    try { ct = el.Current.ControlType.ProgrammaticName; } catch { }
                    Emit("self ct=" + Esc(ct) + " n=" + Esc(name) + " status=" + Esc(status) + " help=" + Esc(help) + " itemType=" + Esc(itemType));
                    var kids = el.FindAll(TreeScope.Descendants, Condition.TrueCondition);
                    int n = 0;
                    foreach (AutomationElement k in kids)
                    {
                        if (n++ >= 12) break;
                        string kHelp = "", kStatus = "", kName = "", kAid = "";
                        try { kHelp = k.Current.HelpText ?? ""; } catch { }
                        try { kStatus = k.Current.ItemStatus ?? ""; } catch { }
                        try { kName = k.Current.Name ?? ""; } catch { }
                        try { kAid = k.Current.AutomationId ?? ""; } catch { }
                        if (kHelp == "" && kStatus == "") continue;
                        Emit("child n=" + Esc(kName) + " aid=" + Esc(kAid) + " status=" + Esc(kStatus) + " help=" + Esc(kHelp));
                    }
                }
            }
            else if (cmd == "attention")
            {
                // 任务栏按钮的"需要你注意"状态：把 UIA 能读到的相关属性全打出来，
                // 用来判断来消息闪红这件事到底能不能从 UIA 里看出来。
                IntPtr tray = Tray();
                Emit(StateLine("before"));
                if (tray != IntPtr.Zero && !IsWindowVisible(tray) && !noShow) { trayWasHidden = true; ShowWindow(tray, 5); if (cloak) Cloak(tray, true); System.Threading.Thread.Sleep(250); Emit(StateLine("shown")); }
                if (tray != IntPtr.Zero)
                {
                    var root = AutomationElement.FromHandle(tray);
                    if (root != null)
                    {
                        var all = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
                        Emit("descendants=" + all.Count);
                        foreach (AutomationElement e in all)
                        {
                            string ct = "", name = "", aid = "", status = "", help = "", itemType = "";
                            bool enabled = true, offscreen = false;
                            try { ct = e.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""); } catch { }
                            if (ct != "Button") continue;
                            try { name = e.Current.Name ?? ""; } catch { }
                            try { aid = e.Current.AutomationId ?? ""; } catch { }
                            try { status = e.Current.ItemStatus ?? ""; } catch { }
                            try { help = e.Current.HelpText ?? ""; } catch { }
                            try { itemType = e.Current.ItemType ?? ""; } catch { }
                            try { enabled = e.Current.IsEnabled; } catch { }
                            try { offscreen = e.Current.IsOffscreen; } catch { }
                            System.Windows.Rect r = System.Windows.Rect.Empty;
                            try { r = e.Current.BoundingRectangle; } catch { }
                            Emit("{\"ct\":\"" + Esc(ct) + "\",\"n\":\"" + Esc(name) + "\",\"aid\":\"" + Esc(aid)
                                + "\",\"status\":\"" + Esc(status) + "\",\"help\":\"" + Esc(help)
                                + "\",\"itemType\":\"" + Esc(itemType) + "\",\"enabled\":" + (enabled ? "true" : "false")
                                + ",\"offscreen\":" + (offscreen ? "true" : "false")
                                + ",\"x\":" + (int)r.Left + ",\"y\":" + (int)r.Top
                                + ",\"w\":" + (int)r.Width + ",\"h\":" + (int)r.Height + "}");
                        }
                    }
                }
            }
            else if (cmd == "list")
            {
                Emit(StateLine("before"));
                bool ok = OpenFlyout(cloak, true);
                Emit("opened=" + ok + " ms=" + sw.ElapsedMilliseconds + " " + StateLine("afterOpen"));
                if (ok)
                {
                    IntPtr fly = Fly();
                    var btns = FlyoutButtons(fly);
                    Emit("buttons=" + btns.Count);
                    foreach (var b in btns)
                    {
                        string ct = "", name = "", aid = "", cls = "", help = "";
                        System.Windows.Rect r = System.Windows.Rect.Empty;
                        bool off = false;
                        try { ct = b.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""); } catch { }
                        try { name = b.Current.Name ?? ""; } catch { }
                        try { aid = b.Current.AutomationId ?? ""; } catch { }
                        try { cls = b.Current.ClassName ?? ""; } catch { }
                        try { help = b.Current.HelpText ?? ""; } catch { }
                        try { r = b.Current.BoundingRectangle; } catch { }
                        try { off = b.Current.IsOffscreen; } catch { }
                        bool inv = false;
                        try { object p; inv = b.TryGetCurrentPattern(InvokePattern.Pattern, out p); } catch { }
                        Emit("{\"ct\":\"" + Esc(ct) + "\",\"n\":\"" + Esc(name) + "\",\"aid\":\"" + Esc(aid)
                            + "\",\"cls\":\"" + Esc(cls) + "\",\"help\":\"" + Esc(help) + "\",\"off\":" + (off ? 1 : 0)
                            + ",\"inv\":" + (inv ? 1 : 0)
                            + ",\"x\":" + (int)r.Left + ",\"y\":" + (int)r.Top + ",\"w\":" + (int)r.Width + ",\"h\":" + (int)r.Height + "}");
                    }
                }
                CloseFlyout(cloak);
                Emit("closed ms=" + sw.ElapsedMilliseconds + " " + StateLine("end"));
            }
            else if (cmd == "dismiss")
            {
                Emit(StateLine("before"));
                IntPtr fly = Fly();
                if (fly != IntPtr.Zero && IsWindowVisible(fly))
                {
                    // WinUI 弹层无焦点时 ESC 无效；点一下桌面空白处让它走"点击外部关闭"
                    SetCursorPos(60, 60);
                    System.Threading.Thread.Sleep(120);
                    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
                    System.Threading.Thread.Sleep(60);
                    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
                    System.Threading.Thread.Sleep(300);
                }
                Emit(StateLine("after"));
            }
            else if (cmd == "toggle")
            {
                Emit(StateLine("before"));
                IntPtr tray = Tray();
                bool wasHidden = tray != IntPtr.Zero && !IsWindowVisible(tray);
                trayWasHidden = wasHidden;
                if (wasHidden) { ShowWindow(tray, 5); System.Threading.Thread.Sleep(150); }
                var btn = FindOverflowButton(tray);
                if (btn != null)
                {
                    object inv;
                    if (btn.TryGetCurrentPattern(InvokePattern.Pattern, out inv))
                    {
                        try { ((InvokePattern)inv).Invoke(); Emit("invoked overflow"); }
                        catch (Exception ex) { Emit("invoke err " + ex.Message); }
                    }
                }
                else Emit("no overflow button");
                System.Threading.Thread.Sleep(600);
                Emit(StateLine("after"));
                if (trayWasHidden) { ShowWindow(tray, 0); trayWasHidden = false; }
            }
            else if (cmd == "click")
            {
                string target = rest.Count > 0 ? rest[0] : "";
                Emit(StateLine("before"));
                bool ok = OpenFlyout(cloak, true);
                Emit("opened=" + ok + " ms=" + sw.ElapsedMilliseconds + " " + StateLine("afterOpen"));
                string result = "NO_FLYOUT";
                if (ok)
                {
                    IntPtr fly = Fly();
                    var btns = FlyoutButtons(fly);
                    AutomationElement match = null;
                    foreach (var b in btns)
                    {
                        string name = "";
                        try { name = b.Current.Name ?? ""; } catch { }
                        if (name.IndexOf(target, StringComparison.OrdinalIgnoreCase) >= 0) { match = b; break; }
                    }
                    if (match == null) result = "NOTRAY";
                    else
                    {
                        object inv;
                        if (match.TryGetCurrentPattern(InvokePattern.Pattern, out inv))
                        {
                            try { ((InvokePattern)inv).Invoke(); result = "INVOKED"; }
                            catch (Exception ex) { result = "INVOKE_ERR:" + ex.GetType().Name; }
                        }
                        else result = "NO_INVOKE";
                    }
                }
                Emit("result=" + result + " ms=" + sw.ElapsedMilliseconds);
                CloseFlyout(cloak);
                Emit("end ms=" + sw.ElapsedMilliseconds + " " + StateLine("end"));
            }
            else if (cmd == "open")
            {
                Emit(StateLine("before"));
                bool ok = OpenFlyout(cloak, true);
                Emit("opened=" + ok + " ms=" + sw.ElapsedMilliseconds + " " + StateLine("after"));
                if (cloak)
                {
                    // cloak 模式后恢复
                    CloseFlyout(true);
                    Emit("restored");
                }
            }
            else if (cmd == "slide")
            {
                // 实验：保留自动隐藏，但不要 ShowWindow(0) 硬藏——让 shell 自己把任务栏滑出屏幕。
                // 这样光标碰到底边时它还能自己滑回来，弹层也才可能被合成到桌面。
                int sec = rest.Count > 0 ? int.Parse(rest[0]) : 5;
                IntPtr tray = Tray();
                POINT old;
                GetCursorPos(out old);
                int scrW = GetSystemMetrics(0), scrH = GetSystemMetrics(1);
                var d = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = tray };
                uint cur = (uint)SHAppBarMessage(4, ref d).ToInt64();
                Emit("appbarState=" + cur + " autoHide=" + ((cur & 1) != 0));
                d = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = tray };
                d.lParam = new IntPtr((long)(cur | 1u));
                SHAppBarMessage(10, ref d);
                ShowWindow(tray, 8);
                System.Threading.Thread.Sleep(500);
                Emit("afterAutohide " + StateLine("ah"));
                SetCursorPos(scrW / 2, scrH - 1);
                System.Threading.Thread.Sleep(700);
                Emit("afterHover " + StateLine("hover"));
                var btn = FindOverflowButton(tray);
                Emit("btn=" + (btn == null ? "null" : Esc(btn.Current.Name)));
                if (btn != null)
                {
                    var rb = btn.Current.BoundingRectangle;
                    int cx = (int)System.Math.Round(rb.Left + rb.Width / 2), cy = (int)System.Math.Round(rb.Top + rb.Height / 2);
                    Emit("click " + cx + "," + cy + " rect=" + rb.Left + "," + rb.Top + "," + rb.Width + "x" + rb.Height);
                    SetCursorPos(cx, cy);
                    System.Threading.Thread.Sleep(150);
                    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
                    System.Threading.Thread.Sleep(60);
                    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
                    for (int k = 0; k < 40; k++)
                    {
                        System.Threading.Thread.Sleep(50);
                        IntPtr f = Fly();
                        if (f != IntPtr.Zero && IsWindowVisible(f)) break;
                    }
                    Emit("afterClick " + StateLine("click"));
                }
                for (int k = 0; k < sec; k++)
                {
                    System.Threading.Thread.Sleep(1000);
                    Emit("t=" + (k + 1) + "s " + StateLine("hold"));
                }
                SetCursorPos(old.X, old.Y);
                Emit("cursor-restored " + StateLine("restored"));
            }            else if (cmd == "hover")
            {
                // 实验：不动系统设置（保留自动隐藏），把光标停到屏幕底边让任务栏自己上滑，
                // 再真实点击「显示隐藏的图标」——模拟用户把鼠标甩到屏幕底部点托盘的样子。
                int sec = rest.Count > 0 ? int.Parse(rest[0]) : 6;
                IntPtr tray = Tray();
                POINT old;
                GetCursorPos(out old);
                int scrW = GetSystemMetrics(0), scrH = GetSystemMetrics(1);
                Emit("before " + StateLine("before") + " screen=" + scrW + "x" + scrH + " cursor=" + old.X + "," + old.Y);
                SetCursorPos(scrW / 2, scrH - 1);
                System.Threading.Thread.Sleep(500);
                Emit("hover " + StateLine("hover"));
                var btn = FindOverflowButton(tray);
                Emit("btn=" + (btn == null ? "null" : Esc(btn.Current.Name)));
                bool opened = false;
                string flyRect = "";
                if (btn != null)
                {
                    var rb = btn.Current.BoundingRectangle;
                    int cx = (int)System.Math.Round(rb.Left + rb.Width / 2), cy = (int)System.Math.Round(rb.Top + rb.Height / 2);
                    Emit("click at " + cx + "," + cy + " rect=" + rb.Left + "," + rb.Top + "," + rb.Width + "x" + rb.Height);
                    SetCursorPos(cx, cy);
                    System.Threading.Thread.Sleep(120);
                    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
                    System.Threading.Thread.Sleep(60);
                    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
                    for (int k = 0; k < 40; k++)
                    {
                        System.Threading.Thread.Sleep(50);
                        IntPtr f = Fly();
                        if (f != IntPtr.Zero && IsWindowVisible(f)) { opened = true; break; }
                    }
                    IntPtr fly = Fly();
                    RECT fr;
                    if (fly != IntPtr.Zero && GetWindowRect(fly, out fr)) flyRect = fr.Left + "," + fr.Top + "," + (fr.Right - fr.Left) + "x" + (fr.Bottom - fr.Top);
                }
                Emit("opened=" + opened + " flyRect=" + flyRect + " " + StateLine("opened"));
                if (opened)
                {
                    // 光标停在弹层内侧左上角，保持它不因“鼠标离开”而关闭
                    IntPtr fly = Fly();
                    RECT fr;
                    if (fly != IntPtr.Zero && GetWindowRect(fly, out fr))
                        SetCursorPos(fr.Left + (fr.Right - fr.Left) / 2, fr.Top + 40);
                }
                for (int k = 0; k < sec; k++)
                {
                    System.Threading.Thread.Sleep(1000);
                    Emit("t=" + (k + 1) + "s " + StateLine("hold"));
                }
                SetCursorPos(old.X, old.Y);
                Emit("cursor-restored " + StateLine("restored"));
            }
            else if (cmd == "real")
            {
                // 实验：把任务栏从「自动隐藏」恢复成常显，再打开原生弹层，看能不能真画出来。
                int sec = rest.Count > 0 ? int.Parse(rest[0]) : 6;
                IntPtr tray = Tray();
                Emit(StateLine("before"));
                if (tray == IntPtr.Zero) Emit("no-tray");
                else
                {
                    var d = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = tray };
                    uint cur = (uint)SHAppBarMessage(4, ref d).ToInt64();
                    Emit("appbarState=" + cur + " autoHide=" + ((cur & 1) != 0));
                    d = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = tray };
                    d.lParam = new IntPtr((long)(cur & ~1u));
                    SHAppBarMessage(10, ref d);
                    System.Threading.Thread.Sleep(250);
                    ShowWindow(tray, 8);
                    System.Threading.Thread.Sleep(120);
                    SetForegroundWindow(tray);
                    System.Threading.Thread.Sleep(400);
                    Emit("shown " + StateLine("shown"));
                    var btn = FindOverflowButton(tray);
                    Emit("btn=" + (btn == null ? "null" : Esc(btn.Current.Name)));
                    bool opened = false;
                    if (btn != null)
                    {
                        if (rest.Contains("realclick"))
                        {
                            // 真实鼠标点击（区别于 UIA Invoke）：看 shell 是否会当作真人操作把弹层画出来。
                            var rb = btn.Current.BoundingRectangle;
                            int cx = (int)System.Math.Round(rb.Left + rb.Width / 2), cy = (int)System.Math.Round(rb.Top + rb.Height / 2);
                            Emit("realclick at " + cx + "," + cy + " rect=" + rb.Left + "," + rb.Top + "," + rb.Width + "x" + rb.Height);
                            SetCursorPos(cx, cy);
                            System.Threading.Thread.Sleep(120);
                            mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
                            System.Threading.Thread.Sleep(60);
                            mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
                        }
                        else
                        {
                            object inv;
                            if (btn.TryGetCurrentPattern(InvokePattern.Pattern, out inv))
                            {
                                try { ((InvokePattern)inv).Invoke(); } catch { }
                            }
                        }
                        for (int k = 0; k < 40; k++)
                        {
                            System.Threading.Thread.Sleep(50);
                            IntPtr f = Fly();
                            if (f != IntPtr.Zero && IsWindowVisible(f)) { opened = true; break; }
                        }
                    }
                    Emit("opened=" + opened + " " + StateLine("opened"));
                    for (int k = 0; k < sec; k++)
                    {
                        System.Threading.Thread.Sleep(1000);
                        Emit("t=" + (k + 1) + "s " + StateLine("hold"));
                    }
                    d = new APPBARDATA { cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA)), hWnd = tray };
                    d.lParam = new IntPtr((long)cur);
                    SHAppBarMessage(10, ref d);
                    System.Threading.Thread.Sleep(200);
                    ShowWindow(tray, 0);
                    Emit("restored " + StateLine("restored"));
                }
            }
            else if (cmd == "hold")
            {
                int sec = rest.Count > 0 ? int.Parse(rest[0]) : 6;
                Emit(StateLine("before"));
                bool ok = OpenNativeFlyout(!rest.Contains("nocl"));
                Emit("opened=" + ok + " " + StateLine("after"));
                for (int i = 0; i < sec; i++)
                {
                    System.Threading.Thread.Sleep(1000);
                    Emit("t=" + (i + 1) + "s " + StateLine("hold"));
                }
                Emit("left-open");
            }
            else if (cmd == "close")
            {
                Emit(StateLine("before"));
                CloseFlyout(true);
                Emit(StateLine("after"));
            }
            else if (cmd == "restore")
            {
                int x = rest.Count > 0 ? int.Parse(rest[0]) : 1962;
                int y = rest.Count > 1 ? int.Parse(rest[1]) : 1237;
                IntPtr fly = Fly();
                Emit(StateLine("before"));
                if (fly != IntPtr.Zero)
                {
                    SetWindowPos(fly, IntPtr.Zero, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
                    System.Threading.Thread.Sleep(120);
                }
                Emit(StateLine("after"));
            }
            else if (cmd == "cloaktest")
            {
                IntPtr tray = Tray();
                Emit(StateLine("before"));
                Cloak(tray, true);
                System.Threading.Thread.Sleep(150);
                Emit(StateLine("cloaked"));
                Cloak(tray, false);
                System.Threading.Thread.Sleep(150);
                Emit(StateLine("uncloaked"));
            }
            else Emit("unknown command");
        }
        catch (Exception ex)
        {
            Emit("ERROR " + ex.GetType().Name + ": " + ex.Message);
        }
        Console.WriteLine(outBuf);
        return 0;
    }
}
