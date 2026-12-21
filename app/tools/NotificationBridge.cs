using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

public static partial class DesktopIcons
{
    private static IntPtr notificationHwnd, notificationShowHook;
    [DllImport("user32.dll")] private static extern bool RegisterShellHookWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool DeregisterShellHookWindow(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern uint RegisterWindowMessage(string name);
    private static uint notificationShellMessage;
    private static bool notificationShellHooked;
    private static Thread notificationThread;
    private static ThWndProcDelegate notificationProc;
    private static WindowEventCallback notificationEvent;
    private static int notificationPopupBusy;
    private static long notificationSignals, notificationPopups;
    private static string notificationPopupError = "";
    private sealed class AttentionState { public long Seen; }
    private static readonly Dictionary<string, AttentionState> notificationAttention = new Dictionary<string, AttentionState>();
    private static readonly Dictionary<long, long> notificationPopupSeen = new Dictionary<long, long>();
    private static long notificationLastFlash, notificationLastWechatAlert;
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
    private static bool NotificationRecord(IntPtr owner, uint uid, string title, string body, string source, string exe, string app, int unreadCount = -1)
    {
        title = (title ?? "").Trim(); body = (body ?? "").Trim();
        if (title.Length == 0 && body.Length == 0) return false;
        if (title.Length > 256) title = title.Substring(0, 256);
        if (body.Length > 2048) body = body.Substring(0, 2048);
        uint pid; GetWindowThreadProcessId(owner, out pid);
        lock (trayHostLock) {
            long stamp = Math.Max(NotificationNow(), trayHostLastNoticeTime + 1);
            foreach (TrayNotice old in trayHostNotices)
                if (source != "wechat-blink" && source != "wechat-flash" && old.Pid == pid && old.Exe == exe && old.Title == title && old.Body == body && stamp - old.Time < 3000) return true;
            trayHostLastNoticeTime = stamp;
            trayHostNotices.Add(new TrayNotice { Sequence = ++trayHostNoticeSequence, Time = stamp, Owner = owner, Uid = uid,
                Pid = pid, App = app, Exe = exe, Title = title, Body = body, Source = source, Key = NotificationTrayKey(owner, uid), UnreadCount = unreadCount });
            while (trayHostNotices.Count > 100) trayHostNotices.RemoveAt(0);
        }
        return true;
    }
    private static void NotificationAttention(TrayHostEntry entry, int unreadCount)
    {
        string exe = entry.NotificationExe;
        uint pid = entry.OwnerPid, foreground; GetWindowThreadProcessId(GetForegroundWindow(), out foreground);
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
        NotificationRecord(entry.Hwnd, entry.Uid, app + "有新消息", "点击查看未读消息。", "unread-tooltip", exe, app, unreadCount);
    }
    private static int NotificationUnreadCount(string tip)
    {
        tip = (tip ?? "").ToLowerInvariant();
        if (Regex.IsMatch(tip, @"(?:没有|无)(?:任何)?(?:未读|新的?消息)|\bno (?:new messages?|unread)\b")) return 0;
        // Only explicit unread-message labels qualify; dates and arbitrary
        // message-body numbers never become a Dock count.
        var match = Regex.Match(tip, @"(?<!\d)(\d{1,6})\s*条\s*(?:未读(?:消息)?|新消息)|(?<!\d)(\d{1,6})\s+(?:unread(?:\s+messages?)?|new messages?)\b");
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
    private static bool NotificationUnreadLabel(string tip, string exe)
    {
        // Match a complete status label. Login prompts and settings such as
        // “登录后接收新消息” contain the same words but describe no unread state.
        string label = tip.Trim();
        foreach (string prefix in new[] { NotificationApp(exe), Path.GetFileNameWithoutExtension(exe) })
            if (prefix.Length > 0 && label.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) {
                label = label.Substring(prefix.Length).TrimStart(' ', '\t', '\r', '\n', '-', '–', '—', ':', '：');
                break;
            }
        return Regex.IsMatch(label, @"^(?:(?:(?:你|您)?(?:有|收到)(?:了)?)?(?:未读|新的?)消息|(?:you have )?(?:a |an )?(?:unread|new) messages?)[。.!！]?$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }
    private static void NotificationObserveTray(TrayHostEntry entry, uint flags)
    {
        if (notificationHwnd == IntPtr.Zero || (flags & 4) == 0) return;
        if (entry.NotificationExe == null) entry.NotificationExe = TrayHostExe(entry.Hwnd);
        if (!NotificationAllowed(entry.NotificationExe)) return;
        string tip = (entry.Tip ?? "").ToLowerInvariant();
        int unread=NotificationUnreadCount(tip);
        if (unread < 0) {
            string n = Path.GetFileNameWithoutExtension(entry.NotificationExe ?? "").ToLowerInvariant();
            if (n == "weixin" || n == "wechat") {
                var nm = Regex.Match(tip, @"^[^（(]*[（(]\s*(\d{1,6})\s*[)）]");
                if (nm.Success) int.TryParse(nm.Groups[1].Value, out unread);
            }
        }
        NotificationBadgeState(entry,unread);
        bool hasUnread = unread > 0 || (unread < 0 && NotificationUnreadLabel(tip, entry.NotificationExe));
        if (hasUnread && !entry.HasUnreadTip) NotificationAttention(entry, unread);
        entry.HasUnreadTip = hasUnread;
    }
    private static void NotificationTrayIconChanged(TrayHostEntry entry)
    {
        if (entry.NotificationExe == null) entry.NotificationExe = TrayHostExe(entry.Hwnd);
        string exe = entry.NotificationExe ?? "";
        string name = Path.GetFileNameWithoutExtension(exe).ToLowerInvariant();
        bool chat = name == "weixin" || name == "wechat";
        if (!chat) return;
        string tipLower = (entry.Tip ?? "").ToLowerInvariant();
        if (tipLower.Contains("登录") || tipLower.Contains("login") || tipLower.Contains("sign in")) return;
        // WeChat's tray icon alternates HICON/NULL every ~500ms for as long as
        // anything is unread, and a follow-up message does not disturb that
        // cadence. The icon is therefore only a fallback for the first/unseen
        // unread state. Individual new messages while the icon is already
        // blinking are carried by HSHELL_FLASH (see NotificationShellFlash).
        uint pid = entry.OwnerPid, foreground = 0; GetWindowThreadProcessId(GetForegroundWindow(), out foreground);
        long now = NotificationNow();
        long gap = entry.LastBlinkSignal == 0 ? -1 : now - entry.LastBlinkSignal;
        bool newEpisode = entry.LastBlinkSignal == 0 || gap >= 1200;
        entry.LastBlinkSignal = now;
        if (!newEpisode) return;
        if (pid != 0 && pid == foreground) return; // user is looking at the chat window
        // The shell flash and first tray frame usually arrive within half a
        // second for the same message. Emit one alert, not two.
        if (notificationLastWechatAlert != 0 && now - notificationLastWechatAlert < 2000) return;
        notificationLastWechatAlert = now;
        ++notificationSignals;
        string app = NotificationApp(exe);
        NotificationRecord(entry.Hwnd, entry.Uid, app + "有新消息", "点击查看未读消息。", "wechat-blink", exe, app, -1);
    }
    private static void NotificationShellFlash(IntPtr hwnd)
    {
        if (notificationHwnd == IntPtr.Zero || hwnd == IntPtr.Zero) return;
        string exe = TrayHostExe(hwnd);
        if (!NotificationAllowed(exe)) return;
        string name = Path.GetFileNameWithoutExtension(exe ?? "").ToLowerInvariant();
        if (name != "weixin" && name != "wechat") return;
        uint pid = ThPid(hwnd), foreground = 0; GetWindowThreadProcessId(GetForegroundWindow(), out foreground);
        long now = NotificationNow();
        lock (trayHostLock) {
            string tip = "";
            IntPtr owner = hwnd; uint uid = 0;
            foreach (TrayHostEntry entry in trayHostEntries) {
                string entryExe = entry.NotificationExe;
                if (string.IsNullOrEmpty(entryExe)) continue;
                if (!string.Equals(Path.GetFileName(entryExe), Path.GetFileName(exe), StringComparison.OrdinalIgnoreCase)) continue;
                tip = entry.Tip ?? ""; owner = entry.Hwnd; uid = entry.Uid; break;
            }
            string tipLower = tip.ToLowerInvariant();
            if (tipLower.Contains("登录") || tipLower.Contains("login") || tipLower.Contains("sign in")) return;
            // One WeChat message calls FlashWindowEx with a four-pulse burst;
            // the shell reports each pulse as HSHELL_FLASH about 0.62s apart.
            // A later message starts a fresh burst after the previous pulse
            // (>=1.12s in the captured trace). Collapse pulses of one burst and
            // always refresh the watermark so a long burst cannot drift into
            // repeated alerts. HSHELL_REDRAW packets are ignored by the caller.
            if (notificationLastFlash != 0 && now - notificationLastFlash < 900) { notificationLastFlash = now; return; }
            notificationLastFlash = now;
            if (pid != 0 && pid == foreground) return; // already looking at the chat
            notificationLastWechatAlert = now;
            ++notificationSignals;
            string app = NotificationApp(exe);
            NotificationRecord(owner, uid, app + "有新消息", "点击查看未读消息。", "wechat-flash", exe, app, -1);
        }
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
        return "{\"running\":" + (notificationHwnd != IntPtr.Zero ? "true" : "false") + ",\"shell\":" + (notificationShellHooked ? "true" : "false")
            + ",\"popupHook\":" + (notificationShowHook != IntPtr.Zero ? "true" : "false") + ",\"attentionSignals\":" + Interlocked.Read(ref notificationSignals)
            + ",\"popupSignals\":" + Interlocked.Read(ref notificationPopups) + ",\"popupError\":\"" + JsonEscape(notificationPopupError) + "\"}";
    }
    private static void NotificationShowEvent(IntPtr hook, uint e, IntPtr hwnd, int objectId, int child, uint thread, uint time)
    {
        if (notificationHwnd == IntPtr.Zero || objectId != 0 || child != 0) return;
        if (!NotificationPopupCandidate(hwnd)) return;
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
        // WeChat 4.x renders its message card with Qt tool windows whose class
        // name contains neither "notification" nor "toast". Allow small Qt tool
        // windows in a screen corner for Weixin/WeChat; UIA text when present is
        // used as the card title/body, otherwise a generic message notice is made.
        bool chatQt = name.StartsWith("qt") && (GetWindowLong(hwnd, -20) & 0x80) != 0;
        if (!named && !shell && !chatQt) return false;
        if ((GetWindowLong(hwnd, -16) & 0x40000000) != 0) return false;
        string exe = TrayHostExe(hwnd);
        string file = Path.GetFileNameWithoutExtension(exe).ToLowerInvariant();
        if (chatQt && !(file == "weixin" || file == "wechat")) return false;
        var screen = System.Windows.Forms.Screen.FromHandle(hwnd).WorkingArea;
        bool corner = rect.Right >= screen.Right - 120 && (rect.Bottom >= screen.Bottom - 160 || rect.Top <= screen.Top + 160);
        if (!named && !corner) return false;
        if (NotificationAllowed(exe)) return named || chatQt;
        return shell && (file == "shellexperiencehost" || file == "sihost" || file == "explorer");
    }
    private static void NotificationReadPopup(IntPtr hwnd)
    {
        if (!NotificationPopupCandidate(hwnd)) return;
        string exe = TrayHostExe(hwnd), app = NotificationAllowed(exe) ? NotificationApp(exe) : "";
        IntPtr owner = hwnd; uint uid = 0;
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
        if (notificationHwnd == IntPtr.Zero) return;
        if (text.Count == 0) {
            string fname = Path.GetFileNameWithoutExtension(exe ?? "").ToLowerInvariant();
            if (app.Length > 0 && (fname == "weixin" || fname == "wechat")) {
                // Qt message cards may not expose any UIA text; still surface a
                // generic attention card instead of silently dropping the event.
                ++notificationPopups;
                NotificationRecord(owner, uid, app + "有新消息", "点击查看未读消息。", "popup", exe, app, -1);
            }
            return;
        }
        ++notificationPopups; string title = text[0]; text.RemoveAt(0);
        NotificationRecord(owner, uid, title, string.Join("\n", text.ToArray()), "popup", exe, app);
    }
    private static IntPtr NotificationWndProc(IntPtr hwnd, uint msg, IntPtr w, IntPtr l)
    {
        try {
            if (notificationShellMessage != 0 && msg == notificationShellMessage) {
                uint code = (uint)w.ToInt64();
                if (code == 0x8006) NotificationShellFlash(l); // HSHELL_FLASH: taskbar button requests attention
                return IntPtr.Zero;
            }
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
                    notificationHwnd = hwnd;
                    notificationEvent = new WindowEventCallback(NotificationShowEvent);
                    notificationShowHook = SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, notificationEvent, 0, 0, 2);
                    notificationShellMessage = RegisterWindowMessage("SHELLHOOK");
                    if (notificationShellMessage != 0) notificationShellHooked = RegisterShellHookWindow(hwnd);
                    ready.Set(); ThMsg message; while (GetMessageW(out message, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref message); DispatchMessageW(ref message); }
                } catch { } finally {
                    if (notificationShowHook != IntPtr.Zero) UnhookWinEvent(notificationShowHook); notificationShowHook = IntPtr.Zero;
                    if (notificationShellHooked && IsWindow(hwnd)) DeregisterShellHookWindow(hwnd); notificationShellHooked = false;
                    if (IsWindow(hwnd)) DestroyWindow(hwnd);
                    notificationHwnd = IntPtr.Zero; ready.Set(); UnregisterClassW(cls, GetModuleHandleW(null));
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
