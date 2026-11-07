using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static partial class DesktopIcons
{
    [DllImport("user32.dll")] private static extern bool RegisterShellHookWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool DeregisterShellHookWindow(IntPtr hwnd);
    private static IntPtr notificationHwnd, notificationShowHook;
    private static Thread notificationThread;
    private static ThWndProcDelegate notificationProc;
    private static WindowEventCallback notificationEvent;
    private static uint notificationShellMessage;
    private static bool notificationShellRegistered;
    private static int notificationPopupBusy;
    private static long notificationSignals, notificationPopups;
    private static string notificationPopupError = "";
    private sealed class AttentionState { public long Seen; }
    private sealed class IconAttention
    {
        public ulong Last, Previous;
        public long Changed;
        public int Alternations;
    }
    private static readonly Dictionary<string, AttentionState> notificationAttention = new Dictionary<string, AttentionState>();
    private static readonly Dictionary<long, long> notificationPopupSeen = new Dictionary<long, long>();
    private static long NotificationNow() { return (DateTime.UtcNow.Ticks - 621355968000000000L) / 10000; }
    private static bool NotificationAllowed(string exe)
    {
        // The isolated regression uses a local QQ.exe with synthetic text.
        // A running production monitor must not surface those test messages.
        bool fixture=(exe ?? "").Replace('/', '\\').IndexOf("\\data\\tmp\\native-notifications\\", StringComparison.OrdinalIgnoreCase) >= 0;
        bool testing=Environment.GetEnvironmentVariable("DESKTOP_VAULT_NOTIFICATION_FIXTURES") == "1";
        if (testing ? !fixture : fixture) return false;
        string name = Path.GetFileNameWithoutExtension(exe ?? "").ToLowerInvariant();
        string[] names = { "weixin", "wechat", "wechatapp", "wechatappex", "qq", "tim", "wxwork", "wecom", "dingtalk", "feishu", "lark", "telegram", "whatsapp", "line", "skype", "discord", "slack", "teams", "ms-teams", "outlook", "deepseek harness", "codex" };
        foreach (string allowed in names) if (name == allowed) return true;
        return false;
    }
    private static string NotificationApp(string exe)
    {
        string name = Path.GetFileNameWithoutExtension(exe ?? "");
        switch (name.ToLowerInvariant()) {
            case "weixin": case "wechat": case "wechatapp": case "wechatappex": return "微信";
            case "qq": return "QQ";
            case "wxwork": case "wecom": return "企业微信";
            case "dingtalk": return "钉钉";
            case "feishu": case "lark": return "飞书";
            default: return name;
        }
    }
    private static string NotificationTrayKey(IntPtr owner, uint uid)
    {
        lock (trayHostLock) foreach (TrayHostEntry entry in trayHostEntries)
            if (entry.Hwnd == owner && entry.Uid == uid) return entry.Hwnd.ToInt64() + ":" + entry.Uid + ":" + entry.Guid.ToString("N");
        return "";
    }
    private static bool TrayHostRecordNotice(IntPtr owner, uint uid, string title, string body, string source)
    {
        if (notificationHwnd == IntPtr.Zero) return false;
        string exe = TrayHostExe(owner);
        if (!NotificationAllowed(exe)) return false;
        return NotificationRecord(owner, uid, title, body, source, exe, NotificationApp(exe));
    }
    private static bool NotificationRecord(IntPtr owner, uint uid, string title, string body, string source, string exe, string app)
    {
        title = (title ?? "").Trim(); body = (body ?? "").Trim();
        if (title.Length == 0 && body.Length == 0) return false;
        if (title.Length > 256) title = title.Substring(0, 256);
        if (body.Length > 2048) body = body.Substring(0, 2048);
        uint pid; GetWindowThreadProcessId(owner, out pid);
        lock (trayHostLock) {
            long stamp = Math.Max(NotificationNow(), trayHostLastNoticeTime + 1);
            foreach (TrayNotice old in trayHostNotices)
                if (old.Pid == pid && old.Exe == exe && old.Title == title && old.Body == body && stamp - old.Time < 3000) return true;
            trayHostLastNoticeTime = stamp;
            trayHostNotices.Add(new TrayNotice { Sequence = ++trayHostNoticeSequence, Time = stamp, Owner = owner, Uid = uid,
                Pid = pid, App = app, Exe = exe, Title = title, Body = body, Source = source, Key = NotificationTrayKey(owner, uid) });
            while (trayHostNotices.Count > 100) trayHostNotices.RemoveAt(0);
        }
        return true;
    }
    private static void NotificationAttention(IntPtr owner, uint uid, string source)
    {
        if (!IsWindow(owner)) return;
        string exe = TrayHostExe(owner); if (!NotificationAllowed(exe)) return;
        uint pid, foreground; GetWindowThreadProcessId(owner, out pid); GetWindowThreadProcessId(GetForegroundWindow(), out foreground);
        string key = pid + ":" + exe; long stamp = NotificationNow();
        lock (trayHostLock) {
            AttentionState state;
            if (!notificationAttention.TryGetValue(key, out state)) {
                if (notificationAttention.Count >= 128) notificationAttention.Clear();
                state = new AttentionState(); notificationAttention[key] = state;
            }
            if (pid == foreground) { state.Seen = 0; return; }
            long previous = state.Seen; state.Seen = stamp; ++notificationSignals;
            if (previous != 0 && stamp - previous < 12000) return;
            // A detailed message already received in this episode supersedes
            // the generic attention signal, regardless of the window handle.
            foreach (TrayNotice old in trayHostNotices)
                if (old.Pid == pid && old.Source != "badge-state" && stamp - old.Time < 5000) return;
        }
        string app = NotificationApp(exe);
        TrayHostRecordNotice(owner, uid, app + "有新消息", "点击查看未读消息。", source);
    }
    private static ulong NotificationIconHash(IntPtr icon)
    {
        using (var bitmap = new System.Drawing.Bitmap(16, 16, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
        using (var graphics = System.Drawing.Graphics.FromImage(bitmap)) {
            graphics.Clear(System.Drawing.Color.Transparent); IntPtr dc = graphics.GetHdc();
            try { DrawIconEx(dc, 0, 0, icon, 16, 16, 0, IntPtr.Zero, 3); } finally { graphics.ReleaseHdc(dc); }
            ulong hash = 1469598103934665603UL;
            for (int y = 0; y < 16; ++y) for (int x = 0; x < 16; ++x) unchecked { hash = (hash ^ (uint)bitmap.GetPixel(x, y).ToArgb()) * 1099511628211UL; }
            return hash;
        }
    }
    private static int NotificationUnreadCount(string tip)
    {
        tip = (tip ?? "").ToLowerInvariant();
        if (tip.Contains("无未读") || tip.Contains("没有未读") || tip.Contains("no unread")) return 0;
        // Only explicit unread-message labels qualify; dates and arbitrary
        // message-body numbers never become a Dock count.
        var match = System.Text.RegularExpressions.Regex.Match(tip, @"(?<!\d)(\d{1,6})\s*条\s*(?:未读(?:消息)?|新消息)|(?<!\d)(\d{1,6})\s+unread(?:\s+messages?)?\b");
        int count;return match.Success && int.TryParse(match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value, out count) ? count : -1;
    }
    private static void NotificationBadgeState(TrayHostEntry entry, int count)
    {
        if (count < 0) return;
        lock (trayHostLock) {
            for (int i=trayHostNotices.Count-1;i>=0;--i) {
                TrayNotice old=trayHostNotices[i];
                if (old.Source=="badge-state" && old.Exe==entry.NotificationExe && old.Pid==ThPid(entry.Hwnd)) {
                    if (old.UnreadCount==count) return;break;
                }
            }
            long stamp=Math.Max(NotificationNow(),trayHostLastNoticeTime+1);trayHostLastNoticeTime=stamp;
            trayHostNotices.Add(new TrayNotice {Sequence=++trayHostNoticeSequence,Time=stamp,Owner=entry.Hwnd,Uid=entry.Uid,
                Pid=ThPid(entry.Hwnd),App=NotificationApp(entry.NotificationExe),Exe=entry.NotificationExe,Title="",Body="",Source="badge-state",Key=NotificationTrayKey(entry.Hwnd,entry.Uid),UnreadCount=count});
            while(trayHostNotices.Count>100)trayHostNotices.RemoveAt(0);
        }
    }
    private static uint ThPid(IntPtr hwnd) {uint pid;GetWindowThreadProcessId(hwnd,out pid);return pid;}
    private static void NotificationObserveTray(TrayHostEntry entry, uint flags, IntPtr icon)
    {
        if (notificationHwnd == IntPtr.Zero) return;
        if (entry.NotificationExe == null) entry.NotificationExe = TrayHostExe(entry.Hwnd);
        if (!NotificationAllowed(entry.NotificationExe)) return;
        string tip = (entry.Tip ?? "").ToLowerInvariant();
        int unread=NotificationUnreadCount(tip);
        if ((flags & 4) != 0) NotificationBadgeState(entry,unread);
        if ((flags & 4) != 0 && (tip.Contains("新消息") || tip.Contains("未读") || tip.Contains("new message") || tip.Contains("unread"))
            && !tip.Contains("没有") && !tip.Contains("无未读") && unread != 0 && !tip.Contains("no unread"))
            NotificationAttention(entry.Hwnd, entry.Uid, "tray-attention");
        if ((flags & 2) == 0 || icon == IntPtr.Zero || unread==0) return;
        if (entry.AttentionIcon == null) entry.AttentionIcon = new IconAttention();
        IconAttention state = entry.AttentionIcon; ulong hash = NotificationIconHash(icon); long stamp = NotificationNow();
        if (hash == state.Last) return;
        state.Alternations = stamp - state.Changed < 2500 && hash == state.Previous ? state.Alternations + 1 : 0;
        state.Previous = state.Last; state.Last = hash; state.Changed = stamp;
        if (state.Alternations >= 2) NotificationAttention(entry.Hwnd, entry.Uid, "tray-attention");
    }
    private static string TrayHostNotifications(string[] args)
    {
        long after = 0; if (args.Length > 2) long.TryParse(args[2], out after);
        var output = new StringBuilder("{\"ok\":true,\"notices\":[");
        lock (trayHostLock) {
            bool first = true; long latest = 0;
            foreach (TrayNotice notice in trayHostNotices) {
                latest = Math.Max(latest, notice.Time); if (notice.Time <= after) continue;
                if (!first) output.Append(','); first = false;
                output.Append("{\"seq\":").Append(notice.Sequence).Append(",\"at\":").Append(notice.Time)
                    .Append(",\"unreadCount\":").Append(notice.UnreadCount).Append(",\"hwnd\":").Append(notice.Owner.ToInt64()).Append(",\"pid\":").Append(notice.Pid)
                    .Append(",\"app\":\"").Append(JsonEscape(notice.App)).Append("\",\"exe\":\"").Append(JsonEscape(notice.Exe))
                    .Append("\",\"title\":\"").Append(JsonEscape(notice.Title)).Append("\",\"body\":\"").Append(JsonEscape(notice.Body))
                    .Append("\",\"source\":\"").Append(JsonEscape(notice.Source)).Append("\",\"key\":\"").Append(JsonEscape(notice.Key)).Append("\"}");
            }
            output.Append("],\"next\":").Append(latest).Append(",\"monitor\":").Append(NotificationStatus()).Append('}');
        }
        return output.ToString();
    }
    private static string NotificationStatus()
    {
        return "{\"running\":" + (notificationHwnd != IntPtr.Zero ? "true" : "false") + ",\"shell\":" + (notificationShellRegistered ? "true" : "false")
            + ",\"popupHook\":" + (notificationShowHook != IntPtr.Zero ? "true" : "false") + ",\"attentionSignals\":" + Interlocked.Read(ref notificationSignals)
            + ",\"popupSignals\":" + Interlocked.Read(ref notificationPopups) + ",\"popupError\":\"" + JsonEscape(notificationPopupError) + "\"}";
    }
    private static void NotificationShowEvent(IntPtr hook, uint e, IntPtr hwnd, int objectId, int child, uint thread, uint time)
    {
        if (notificationHwnd == IntPtr.Zero || objectId != 0 || child != 0 || !NotificationPopupCandidate(hwnd)) return;
        lock (notificationPopupSeen) {
            long stamp = NotificationNow(), previous;
            if (notificationPopupSeen.TryGetValue(hwnd.ToInt64(), out previous) && stamp - previous < 1500) return;
            if (notificationPopupSeen.Count >= 64) notificationPopupSeen.Clear();
            notificationPopupSeen[hwnd.ToInt64()] = stamp;
        }
        if (Interlocked.CompareExchange(ref notificationPopupBusy, 1, 0) != 0) return;
        ThreadPool.QueueUserWorkItem(delegate { try { Thread.Sleep(80); NotificationReadPopup(hwnd); } catch (Exception error) { notificationPopupError = error.GetType().Name; } finally { Interlocked.Exchange(ref notificationPopupBusy, 0); } });
    }
    private static bool NotificationPopupCandidate(IntPtr hwnd)
    {
        NATIVE_RECT rect;
        if (!IsWindowVisible(hwnd) || IsIconic(hwnd) || !GetWindowRect(hwnd, out rect)) return false;
        int width = rect.Right - rect.Left, height = rect.Bottom - rect.Top;
        if (width < 160 || width > 900 || height < 48 || height > 600) return false;
        var cls = new StringBuilder(128); GetClassName(hwnd, cls, cls.Capacity); string name = cls.ToString().ToLowerInvariant();
        bool named = name.Contains("notification") || name.Contains("toast");
        bool shell = name == "windows.ui.core.corewindow" || name.Contains("xamlexplorerhostislandwindow");
        if (!named && !shell && (GetWindowLong(hwnd, -20) & 0x08000000) == 0) return false;
        var screen = System.Windows.Forms.Screen.FromHandle(hwnd).WorkingArea;
        bool corner = rect.Right >= screen.Right - 120 && (rect.Bottom >= screen.Bottom - 160 || rect.Top <= screen.Top + 160);
        if (!named && !corner) return false;
        string exe = TrayHostExe(hwnd);
        if (NotificationAllowed(exe)) return named || (GetWindowLong(hwnd, -20) & 0x08000000) != 0;
        string file = Path.GetFileNameWithoutExtension(exe).ToLowerInvariant();
        return shell && (file == "shellexperiencehost" || file == "sihost" || file == "explorer");
    }
    private static void NotificationReadPopup(IntPtr hwnd)
    {
        if (!NotificationPopupCandidate(hwnd)) return;
        string exe = TrayHostExe(hwnd), app = NotificationAllowed(exe) ? NotificationApp(exe) : "";
        IntPtr owner = hwnd; uint uid = 0;
        if (app.Length > 0) NotificationAttention(hwnd, 0, "popup-attention");
        var text = new List<string>(); var labels = new HashSet<string>(StringComparer.OrdinalIgnoreCase); var positions = new Dictionary<string, System.Windows.Rect>(); var queue = new Queue<AutomationElement>();
        queue.Enqueue(AutomationElement.FromHandle(hwnd)); var watch = Stopwatch.StartNew();
        for (int visited = 0; queue.Count > 0 && visited < 64 && watch.ElapsedMilliseconds < 500; ++visited) {
            var element = queue.Dequeue(); var current = element.Current;
            string value = (current.Name ?? "").Trim();
            if (value.Length > 0 && value.Length < 128) labels.Add(value);
            if (current.ControlType == ControlType.Text && value.Length > 0 && value.Length <= 2048 && !text.Contains(value)) { text.Add(value); positions[value] = current.BoundingRectangle; }
            var walker = TreeWalker.ControlViewWalker; var child = walker.GetFirstChild(element);
            for (int i = 0; child != null && i < 20 && queue.Count < 64; ++i) { queue.Enqueue(child); child = walker.GetNextSibling(child); }
        }
        text.Sort(delegate(string a, string b) { int y = positions[a].Top.CompareTo(positions[b].Top); return y != 0 ? y : positions[a].Left.CompareTo(positions[b].Left); });
        if (app.Length == 0) {
            string[] supported = { "微信", "QQ", "企业微信", "钉钉", "飞书", "WeChat", "Telegram", "Discord", "Slack", "Microsoft Teams", "Outlook" };
            foreach (string item in supported) if (labels.Contains(item)) { app = item; break; }
            if (app.Length == 0) return;
            exe = "";
            lock (trayHostLock) foreach (TrayHostEntry entry in trayHostEntries) {
                string path = entry.NotificationExe ?? TrayHostExe(entry.Hwnd);
                if (string.Equals(NotificationApp(path), app, StringComparison.OrdinalIgnoreCase)) { exe = path; owner = entry.Hwnd; uid = entry.Uid; break; }
            }
        }
        text.RemoveAll(delegate(string value) { return string.Equals(value, app, StringComparison.OrdinalIgnoreCase); });
        if (text.Count == 0 || notificationHwnd == IntPtr.Zero) return;
        ++notificationPopups; string title = text[0]; text.RemoveAt(0);
        NotificationRecord(owner, uid, title, string.Join("\n", text.ToArray()), "popup", exe, app);
    }
    private static IntPtr NotificationWndProc(IntPtr hwnd, uint msg, IntPtr w, IntPtr l)
    {
        try {
            if (msg == notificationShellMessage && w.ToInt64() == 0x8006) { NotificationAttention(l, 0, "shell-attention"); return IntPtr.Zero; }
            if (msg == ThWmClose) { DestroyWindow(hwnd); return IntPtr.Zero; }
            if (msg == ThWmDestroy) { PostQuitMessage(0); return IntPtr.Zero; }
        } catch { }
        return DefWindowProc(hwnd, msg, w, l);
    }
    private static string NotificationMonitor(string[] args)
    {
        string action = args.Length > 1 ? args[1] : "status";
        if (action == "notifications") return TrayHostNotifications(args);
        if (action == "activate") {
            uint pid = 0; if(args.Length > 2) uint.TryParse(args[2], out pid);
            return AppActivateExisting(args.Length > 3 ? args[3] : "", pid, args.Length > 4 ? args[4] : "", false);
        }
        if (action == "start" && notificationHwnd == IntPtr.Zero) {
            var ready = new ManualResetEventSlim(false);
            notificationThread = new Thread(delegate() {
                string cls = "DesktopVault.NotificationBridge"; IntPtr hwnd = IntPtr.Zero;
                try {
                    notificationProc = new ThWndProcDelegate(NotificationWndProc);
                    var wc = new ThWndClass { lpfnWndProc = Marshal.GetFunctionPointerForDelegate(notificationProc), hInstance = GetModuleHandleW(null), lpszClassName = cls };
                    if (RegisterClassW(ref wc) == 0) return;
                    hwnd = CreateWindowExW(ThWsExToolWindow | ThWsExNoActivate, cls, cls, ThWsPopup, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
                    if (hwnd == IntPtr.Zero) return;
                    notificationHwnd = hwnd; notificationShellMessage = RegisterWindowMessageW("SHELLHOOK"); notificationShellRegistered = RegisterShellHookWindow(hwnd);
                    notificationEvent = new WindowEventCallback(NotificationShowEvent);
                    notificationShowHook = SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, notificationEvent, 0, 0, 2);
                    ready.Set(); ThMsg message; while (GetMessageW(out message, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref message); DispatchMessageW(ref message); }
                } catch { } finally {
                    if (notificationShowHook != IntPtr.Zero) UnhookWinEvent(notificationShowHook); notificationShowHook = IntPtr.Zero;
                    if (hwnd != IntPtr.Zero) { DeregisterShellHookWindow(hwnd); if (IsWindow(hwnd)) DestroyWindow(hwnd); }
                    notificationShellRegistered = false; notificationHwnd = IntPtr.Zero; ready.Set(); UnregisterClassW(cls, GetModuleHandleW(null));
                }
            });
            notificationThread.IsBackground = true; notificationThread.SetApartmentState(ApartmentState.MTA); notificationThread.Start(); ready.Wait(2000);
        }
        if (action == "stop") {
            IntPtr hwnd = notificationHwnd; notificationHwnd = IntPtr.Zero;
            if (hwnd != IntPtr.Zero) PostMessageW(hwnd, ThWmClose, IntPtr.Zero, IntPtr.Zero);
            if (notificationThread != null) notificationThread.Join(2000); notificationThread = null;
        }
        return NotificationStatus();
    }
}
