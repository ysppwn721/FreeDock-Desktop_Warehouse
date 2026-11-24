using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static partial class DesktopIcons
{
    private static string TrayHostRegistrationPath()
    {
        return Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "data", "tmp", "tray-registrations.bin"));
    }
    private static long TrayOwnerStarted(uint pid)
    {
        try { using (var p = Process.GetProcessById((int)pid)) return p.StartTime.ToUniversalTime().Ticks; }
        catch { return 0; }
    }
    private static string TrayOwnerClass(IntPtr hwnd)
    {
        var text = new StringBuilder(256); GetClassName(hwnd, text, text.Capacity); return text.ToString();
    }
    private static void TrayHostIdentify(TrayHostEntry entry)
    {
        GetWindowThreadProcessId(entry.Hwnd, out entry.OwnerPid);
        entry.OwnerStarted = TrayOwnerStarted(entry.OwnerPid);
        entry.OwnerClass = TrayOwnerClass(entry.Hwnd);
        entry.NotificationExe = TrayHostExe(entry.Hwnd);
    }
    private static bool TrayHostOwnerAlive(TrayHostEntry entry)
    {
        uint pid;
        return IsWindow(entry.Hwnd) && GetWindowThreadProcessId(entry.Hwnd, out pid) != 0
            && pid == entry.OwnerPid && entry.OwnerStarted != 0 && TrayOwnerStarted(pid) == entry.OwnerStarted
            && TrayOwnerClass(entry.Hwnd) == entry.OwnerClass;
    }
    // Only live registrations survive an update. Never persist naked HWND/HICON
    // pointers: verify process creation time, executable and window class; save
    // icon pixels, not handles. The cache is bounded and contains no messages.
    private static void TrayHostSaveRegistrations(string path)
    {
        try {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            using (var stream = new MemoryStream()) {
                using (var writer = new BinaryWriter(stream, Encoding.UTF8, true)) {
                    writer.Write(0x44565431); writer.Write(DateTime.UtcNow.Ticks);
                    lock (trayHostLock) {
                        var live = trayHostEntries.FindAll(delegate(TrayHostEntry e) { return e.Callback != 0 && TrayHostOwnerAlive(e); });
                        writer.Write(Math.Min(128, live.Count));
                        for (int i = 0; i < live.Count && i < 128; ++i) {
                            var e = live[i]; writer.Write(e.Hwnd.ToInt64()); writer.Write(e.Uid); writer.Write(e.Guid.ToByteArray());
                            writer.Write(e.Callback); writer.Write(e.Version); writer.Write(e.OwnerPid); writer.Write(e.OwnerStarted);
                            writer.Write(e.OwnerClass ?? ""); writer.Write(TrayHostExe(e.Hwnd)); writer.Write(e.Tip ?? "");
                            byte[] pixels = new byte[0];
                            try { if (e.Icon != IntPtr.Zero) using (var icon = Icon.FromHandle(e.Icon)) using (var image = new MemoryStream()) { icon.Save(image); pixels = image.ToArray(); } } catch { }
                            if (pixels.Length > 65536) pixels = new byte[0];
                            writer.Write(pixels.Length); writer.Write(pixels);
                        }
                    }
                }
                if (stream.Length > 2 * 1024 * 1024) return;
                string pending = path + ".new"; File.WriteAllBytes(pending, stream.ToArray());
                if (File.Exists(path)) File.Replace(pending, path, null); else File.Move(pending, path);
            }
        } catch { }
    }
    private static void TrayHostLoadRegistrations(string path)
    {
        try {
            if (!File.Exists(path) || new FileInfo(path).Length > 2 * 1024 * 1024) return;
            using (var reader = new BinaryReader(File.OpenRead(path), Encoding.UTF8)) {
                if (reader.ReadInt32() != 0x44565431) return;
                long age = DateTime.UtcNow.Ticks - reader.ReadInt64();
                if (age < 0 || age > TimeSpan.FromHours(24).Ticks) return;
                int count = reader.ReadInt32(); if (count < 0 || count > 128) return;
                for (int i = 0; i < count; ++i) {
                    var e = new TrayHostEntry { Hwnd = new IntPtr(reader.ReadInt64()), Uid = reader.ReadUInt32(), Guid = new Guid(reader.ReadBytes(16)),
                        Callback = reader.ReadUInt32(), Version = reader.ReadUInt32(), OwnerPid = reader.ReadUInt32(), OwnerStarted = reader.ReadInt64(),
                        OwnerClass = reader.ReadString(), NotificationExe = reader.ReadString(), Tip = reader.ReadString(), Restored = true };
                    int size = reader.ReadInt32(); if (size < 0 || size > 65536) return;
                    byte[] pixels = reader.ReadBytes(size); if (pixels.Length != size) return;
                    if (e.Callback < 0x400 || e.Callback > 0xffff || e.Version > 4 || !TrayHostOwnerAlive(e)
                        || !string.Equals(e.NotificationExe, TrayHostExe(e.Hwnd), StringComparison.OrdinalIgnoreCase)) continue;
                    lock (trayHostLock) {
                        // An app may already have registered against the new host.
                        // Its fresh callback/version always win over the snapshot.
                        if (e.Guid == Guid.Empty && trayHostEntries.Exists(delegate(TrayHostEntry item) {
                            return !item.Restored && item.Guid != Guid.Empty && item.Hwnd == e.Hwnd && item.Uid == e.Uid;
                        })) continue;
                        var current = trayHostEntries.Find(delegate(TrayHostEntry item) { return item.Hwnd == e.Hwnd && item.Uid == e.Uid && item.Guid == e.Guid; });
                        if (current != null) {
                            // An early icon-only MODIFY is not a registration.
                            if (current.Callback == 0 && TrayHostOwnerAlive(current)) { current.Callback = e.Callback; current.Version = e.Version; current.Restored = true; }
                            continue;
                        }
                        try { if (pixels.Length > 0) using (var stream = new MemoryStream(pixels)) using (var icon = new Icon(stream)) e.Icon = CopyIcon(icon.Handle); } catch { }
                        trayHostEntries.Add(e);
                    }
                }
            }
        } catch { }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ActivationPlacement { public uint length, flags, show; public NATIVE_POINT min, max; public NATIVE_RECT normal; }
    [DllImport("user32.dll")] private static extern bool GetWindowPlacement(IntPtr hwnd, ref ActivationPlacement placement);
    private sealed class ActivationWindow { public IntPtr Hwnd; public uint Pid; public long Area; public bool Visible; }
    private static List<ActivationWindow> AppActivationWindows(HashSet<uint> pids)
    {
        var windows = new List<ActivationWindow>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            uint pid; GetWindowThreadProcessId(hwnd, out pid);
            if (!pids.Contains(pid) || GetWindow(hwnd, GW_OWNER) != IntPtr.Zero || (GetWindowLong(hwnd, GWL_EXSTYLE) & (WS_EX_TOOLWINDOW | 0x08000000)) != 0) return true;
            if (GetWindowTextLength(hwnd) == 0) return true;
            string cls = TrayOwnerClass(hwnd);
            if (cls.IndexOf("Tray", StringComparison.OrdinalIgnoreCase) >= 0 || cls == "IME" || cls == "MSCTFIME UI") return true;
            NATIVE_RECT r; if (!GetWindowRect(hwnd, out r)) return true;
            if (IsIconic(hwnd)) { var placement = new ActivationPlacement { length = (uint)Marshal.SizeOf(typeof(ActivationPlacement)) }; if (GetWindowPlacement(hwnd, ref placement)) r = placement.normal; }
            long width = r.Right - r.Left, height = r.Bottom - r.Top;
            if (width < 160 || height < 100) return true;
            windows.Add(new ActivationWindow { Hwnd = hwnd, Pid = pid, Area = width * height, Visible = IsWindowVisible(hwnd) || IsIconic(hwnd) }); return true;
        }, IntPtr.Zero);
        windows.Sort(delegate(ActivationWindow a, ActivationWindow b) { return b.Area.CompareTo(a.Area); }); return windows;
    }
    private static string ActivationResult(bool ok, bool running, string how, IntPtr hwnd)
    {
        return "{\"ok\":" + (ok ? "true" : "false") + ",\"running\":" + (running ? "true" : "false") + ",\"how\":\"" + how + "\",\"hwnd\":" + hwnd.ToInt64() + "}";
    }
    private static string AppActivate(string[] args)
    {
        uint pid = 0; if (args.Length > 2) uint.TryParse(args[2], out pid);
        return AppActivateExisting(args.Length > 1 ? args[1] : "", pid, args.Length > 3 ? args[3] : "", Array.IndexOf(args, "--dry") >= 0);
    }
    private static string AppActivateExisting(string exe, uint pid, string oldKey, bool dry)
    {
        string full;
        try { full = Path.GetFullPath(exe); } catch { return ActivationResult(false, true, "BAD_IDENTITY", IntPtr.Zero); }
        var pids = PidsForExe(full);
        if (pids.Count == 0) return ActivationResult(false, false, "NOT_RUNNING", IntPtr.Zero);
        var windows = AppActivationWindows(pids);
        if (pid != 0 && pids.Contains(pid)) windows.Sort(delegate(ActivationWindow a, ActivationWindow b) {
            int preferred = (b.Pid == pid ? 1 : 0).CompareTo(a.Pid == pid ? 1 : 0);
            return preferred != 0 ? preferred : b.Area.CompareTo(a.Area);
        });
        // A large hidden main window takes precedence over a tiny visible login
        // window. Restore it through the app's own tray lifecycle.
        ActivationWindow best = windows.Count > 0 ? windows[0] : null;
        if (best != null && best.Visible) {
            if (dry) return ActivationResult(true, true, "WOULD_FOCUS", best.Hwnd);
            bool active = GetForegroundWindow() == best.Hwnd && !IsIconic(best.Hwnd);
            return ActivationResult(FocusWindow(best.Hwnd.ToInt64().ToString()) == "OK", true, active ? "ACTIVE" : "FOCUSED", best.Hwnd);
        }
        TrayHostEntry tray = null;
        uint preferredPid = pid != 0 && pids.Contains(pid) ? pid : (best != null ? best.Pid : 0);
        lock (trayHostLock) foreach (var e in trayHostEntries) {
            if (!pids.Contains(e.OwnerPid) || e.Callback == 0 || !TrayHostOwnerAlive(e)) continue;
            if (tray == null || e.OwnerPid == preferredPid) tray = e;
            if (e.OwnerPid == preferredPid && preferredPid != 0) break;
        }
        if (tray == null) {
            // If another account still has a normal visible window, it is safer
            // to focus it than to manufacture a second login process.
            foreach (var w in windows) if (w.Visible && (best == null || w.Area >= best.Area * 0.65)) {
                if (dry) return ActivationResult(true, true, "WOULD_FOCUS", w.Hwnd);
                return ActivationResult(FocusWindow(w.Hwnd.ToInt64().ToString()) == "OK", true, "FOCUSED", w.Hwnd);
            }
            return ActivationResult(false, true, "NO_LIVE_TRAY", IntPtr.Zero);
        }
        if (dry) return ActivationResult(true, true, "WOULD_RESTORE_TRAY", tray.Hwnd);
        var before = new HashSet<IntPtr>(); foreach (var w in windows) if (w.Visible && !IsIconic(w.Hwnd)) before.Add(w.Hwnd);
        string key = tray.Hwnd.ToInt64() + ":" + tray.Uid + ":" + tray.Guid.ToString("N");
        // oldKey is only a hint. Re-resolve from the verified executable even
        // after PID/owner/icon identities have changed since the notification.
        string name = Path.GetFileName(full).ToLowerInvariant();
        bool doubleClick = name == "qq.exe" || name == "tim.exe" || name == "weixin.exe" || name == "wechat.exe"
            || Environment.GetEnvironmentVariable("DESKTOP_VAULT_NOTIFICATION_FIXTURES") == "1";
        TrayHostClick(key, doubleClick ? "open" : "left", false);
        var watch = Stopwatch.StartNew();
        do {
            foreach (var w in AppActivationWindows(pids)) if (w.Visible && !IsIconic(w.Hwnd)
                && (!before.Contains(w.Hwnd) || GetForegroundWindow() == w.Hwnd && (best == null || w.Area >= best.Area * 0.65))) {
                FocusWindow(w.Hwnd.ToInt64().ToString()); return ActivationResult(true, true, "RESTORED_TRAY", w.Hwnd);
            }
            Thread.Sleep(25);
        } while (watch.ElapsedMilliseconds < 900);
        return ActivationResult(false, true, "RESTORE_NOT_CONFIRMED", IntPtr.Zero);
    }

    private static string TrayHostClickCurrent(string key, string exe, string button, bool dry)
    {
        return TrayHostClickCurrentAt(key, exe, button, dry, null);
    }

    private static string TrayHostClickCurrentAt(string key, string exe, string button, bool dry, NATIVE_POINT? clickPoint, NATIVE_RECT? bounds = null)
    {
        // Retry resolution, never delivery: a failed stale identity must not
        // turn into two callbacks which toggle the same context menu twice.
        string result = TrayHostClick(key, button, true);
        if (!string.IsNullOrEmpty(exe)) lock (trayHostLock) {
            var exact = trayHostEntries.Find(delegate(TrayHostEntry e) { return key == e.Hwnd.ToInt64() + ":" + e.Uid + ":" + e.Guid.ToString("N"); });
            if (exact == null || !string.Equals(exe, TrayHostExe(exact.Hwnd), StringComparison.OrdinalIgnoreCase))
                result = "{\"ok\":false,\"error\":\"IDENTITY_CHANGED\"}";
        }
        if (result.IndexOf("\"ok\":true", StringComparison.Ordinal) < 0 && !string.IsNullOrEmpty(exe)) {
            TrayHostEntry match = null;
            Guid stableGuid = Guid.Empty;
            string[] identity = key.Split(':');
            bool byGuid = identity.Length == 3 && Guid.TryParse(identity[2], out stableGuid) && stableGuid != Guid.Empty;
            if (!byGuid) stableGuid = Guid.Empty;
            lock (trayHostLock) foreach (var e in trayHostEntries) {
                if (e.Callback == 0 || !TrayHostOwnerAlive(e) || !string.Equals(exe, TrayHostExe(e.Hwnd), StringComparison.OrdinalIgnoreCase)) continue;
                if (byGuid && e.Guid != stableGuid) continue;
                if (match != null) return "{\"ok\":false,\"error\":\"AMBIGUOUS_IDENTITY\"}";
                match = e;
            }
            if (match == null) return result;
            key = match.Hwnd.ToInt64() + ":" + match.Uid + ":" + match.Guid.ToString("N");
        }
        return TrayHostClickAt(key, button, dry, clickPoint, bounds);
    }
}
