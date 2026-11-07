using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static partial class DesktopIcons
{
    // ITaskbarList3 sends these scalar messages to the window published as
    // Shell_TrayWnd's TaskbandHWND. Verified with a real COM client on Win11.
    private const uint TaskProgressValueMessage = 0x440, TaskProgressStateMessage = 0x441;
    private const string TaskProgressClass = "DesktopVault.TaskbandBridge";
    private static IntPtr taskProgressWindow;
    private static ThWndProcDelegate taskProgressProc;
    private sealed class TaskProgressEntry {
        public IntPtr Window; public uint Pid, State = 2, Value;
        public long Started; public string Exe;
    }
    private static readonly object taskProgressLock = new object();
    private static readonly Dictionary<long, TaskProgressEntry> taskProgress = new Dictionary<long, TaskProgressEntry>();
    private static long taskProgressVersion;
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SetPropW")]
    private static extern bool ProgressSetProp(IntPtr hwnd, string name, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetPropW")]
    private static extern IntPtr ProgressGetProp(IntPtr hwnd, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "RemovePropW")]
    private static extern IntPtr ProgressRemoveProp(IntPtr hwnd, string name);
    private static void TaskProgressAttach(IntPtr host) {
        taskProgressProc = TaskProgressWndProc;
        var wc = new ThWndClass { lpfnWndProc = Marshal.GetFunctionPointerForDelegate(taskProgressProc), hInstance = GetModuleHandleW(null), lpszClassName = TaskProgressClass };
        RegisterClassW(ref wc);
        taskProgressWindow = CreateWindowExW(0, TaskProgressClass, "", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, wc.hInstance, IntPtr.Zero);
        if (taskProgressWindow == IntPtr.Zero) return;
        ChangeWindowMessageFilterEx(taskProgressWindow, TaskProgressValueMessage, 1, IntPtr.Zero);
        ChangeWindowMessageFilterEx(taskProgressWindow, TaskProgressStateMessage, 1, IntPtr.Zero);
        if (!ProgressSetProp(host, "TaskbandHWND", taskProgressWindow)) TaskProgressDetach(host);
    }
    private static void TaskProgressDetach(IntPtr host) {
        ProgressRemoveProp(host, "TaskbandHWND");
        if (taskProgressWindow != IntPtr.Zero) DestroyWindow(taskProgressWindow);
        taskProgressWindow = IntPtr.Zero;
        lock (taskProgressLock) { taskProgress.Clear(); ++taskProgressVersion; }
        UnregisterClassW(TaskProgressClass, GetModuleHandleW(null));
    }
    private static IntPtr TaskProgressWndProc(IntPtr hwnd, uint message, IntPtr w, IntPtr l) {
        if (message == TaskProgressValueMessage || message == TaskProgressStateMessage) {
            try { TaskProgressUpdate(w, message, l.ToInt64()); } catch { }
        }
        if (message >= 0x400 && message < 0x8000 || message == ThWmCopyData) {
            IntPtr explorer = ThExplorerTray(), target = explorer != IntPtr.Zero ? ProgressGetProp(explorer, "TaskbandHWND") : IntPtr.Zero;
            if (target != IntPtr.Zero && target != hwnd && IsWindow(target)) {
                if (message == TaskProgressValueMessage || message == TaskProgressStateMessage) SendNotifyMessageW(target, message, w, l);
                else { IntPtr result; SendMessageTimeoutW(target, message, w, l, ThSmtoAbortIfHung, 1000, out result); return result; }
            }
            return IntPtr.Zero;
        }
        return DefWindowProc(hwnd, message, w, l);
    }
    private static bool TaskProgressAlive(TaskProgressEntry e) {
        uint pid; return IsWindow(e.Window) && GetWindowThreadProcessId(e.Window, out pid) != 0 && pid == e.Pid && TrayOwnerStarted(pid) == e.Started;
    }
    private static void TaskProgressUpdate(IntPtr window, uint message, long value) {
        if (message != TaskProgressValueMessage && message != TaskProgressStateMessage) return;
        if (window == IntPtr.Zero || !IsWindow(window)) return;
        if (message == TaskProgressStateMessage && value != 0 && value != 1 && value != 2 && value != 4 && value != 8) return;
        if (message == TaskProgressValueMessage && (value < 0 || value > 65534)) return;
        uint pid; GetWindowThreadProcessId(window, out pid); if (pid == 0) return;
        lock (taskProgressLock) {
            TaskProgressEntry e; long key = window.ToInt64();
            if (taskProgress.TryGetValue(key, out e) && e.Pid != pid) { taskProgress.Remove(key); e = null; ++taskProgressVersion; }
            if (message == TaskProgressStateMessage && value == 0) { if (taskProgress.Remove(key)) ++taskProgressVersion; return; }
            if (e == null) {
                if (taskProgress.Count >= 256) return;
                long started = TrayOwnerStarted(pid); string exe = TrayHostExe(window); if (started == 0 || string.IsNullOrEmpty(exe)) return;
                e = new TaskProgressEntry { Window = window, Pid = pid, Started = started, Exe = exe }; taskProgress[key] = e; ++taskProgressVersion;
            }
            uint oldState = e.State, oldValue = e.Value;
            if (message == TaskProgressStateMessage) e.State = (uint)value;
            else { e.Value = (uint)value; if (e.State == 1) e.State = 2; }
            if (e.State != oldState || e.Value != oldValue) ++taskProgressVersion;
        }
    }
    private static string TaskProgressList(string[] args) {
        long after = -1; if (args.Length > 2) long.TryParse(args[2], out after);
        lock (taskProgressLock) {
            var dead = new List<long>(); foreach (var p in taskProgress) if (!TaskProgressAlive(p.Value)) dead.Add(p.Key);
            foreach (long key in dead) taskProgress.Remove(key); if (dead.Count > 0) ++taskProgressVersion;
            string prefix = "{\"ok\":true,\"running\":" + (taskProgressWindow != IntPtr.Zero ? "true" : "false") + ",\"version\":" + taskProgressVersion;
            if (after == taskProgressVersion) return prefix + ",\"changed\":false}";
            var result = new StringBuilder(prefix + ",\"changed\":true,\"items\":["); bool comma = false;
            foreach (var p in taskProgress) { var e = p.Value; if (comma) result.Append(','); comma = true;
                result.Append("{\"hwnd\":").Append(e.Window.ToInt64()).Append(",\"pid\":").Append(e.Pid).Append(",\"exe\":\"").Append(JsonEscape(e.Exe)).Append("\",\"state\":").Append(e.State).Append(",\"value\":").Append(e.Value).Append('}'); }
            return result.Append("]}").ToString();
        }
    }
}
