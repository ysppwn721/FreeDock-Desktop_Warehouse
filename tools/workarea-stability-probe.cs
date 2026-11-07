// Real-desktop regression: a disposable maximized window, pointer at the edge,
// and direct work-area/frame measurements spanning multiple repair intervals.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public class WorkAreaStabilityProbe : Form
{
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out Rect rect, int size);
    readonly Timer timer = new Timer { Interval = 16 };
    readonly Stopwatch elapsed = new Stopwatch();
    readonly List<string> changes = new List<string>();
    readonly List<Process> repairs = new List<Process>();
    bool repeatHide, enterReplacement;
    bool interrupted;
    int initialFrameBottom;
    Point original;
    IntPtr foreground, dock;
    Rect monitor;
    string previous = "";
    int samples, reserved, frameGap, workChanges, frameChanges, dockChanges, broadcasts, stage = -1;
    int minWorkBottom = int.MaxValue, maxWorkBottom = int.MinValue;
    int minFrameBottom = int.MaxValue, maxFrameBottom = int.MinValue;
    int priorWork = int.MinValue, priorFrame = int.MinValue, priorDock = int.MinValue;
    int expectedTop, topMismatch, topFrameGap, topWorkChanges, topFrameChanges;
    int priorWorkTop = int.MinValue, priorFrameTop = int.MinValue;
    static string R(Rect r) { return r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom; }
    protected override void WndProc(ref Message message)
    {
        if (message.Msg == 0x1A && elapsed.IsRunning) broadcasts++;
        base.WndProc(ref message);
    }
    WorkAreaStabilityProbe()
    {
        Text = "Dock work-area regression (temporary)";
        Width = 700; Height = 400;
        Controls.Add(new Label { Text = "Dock work-area stability test. This window closes automatically.", AutoSize = true, Left = 30, Top = 50 });
        GetCursorPos(out original);
        foreground = GetForegroundWindow();
        dock = FindWindow(null, "桌面仓库 Dock");
        StartPosition = FormStartPosition.Manual;
        if (dock != IntPtr.Zero)
        {
            var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            GetMonitorInfo(MonitorFromWindow(dock, 2), ref info);
            Left = info.Monitor.Left + 100; Top = info.Monitor.Top + 100;
        }
        WindowState = FormWindowState.Maximized;
        Shown += delegate { elapsed.Start(); timer.Start(); };
        timer.Tick += Sample;
        FormClosed += delegate {
            timer.Stop();
            SetCursorPos(original.X, original.Y);
            if (foreground != IntPtr.Zero && IsWindowVisible(foreground)) SetForegroundWindow(foreground);
        };
    }
    void Sample(object sender, EventArgs unused)
    {
        if (enterReplacement && repairs.Count == 0 && elapsed.ElapsedMilliseconds >= 1000)
        {
            Rect initialFrame;
            if (DwmGetWindowAttribute(Handle, 9, out initialFrame, Marshal.SizeOf(typeof(Rect))) != 0) throw new Exception("Initial frame query failed");
            initialFrameBottom = initialFrame.Bottom;
            repairs.Add(Process.Start(new ProcessStartInfo {
                FileName = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "../../app/bin/DesktopIcons.exe")),
                Arguments = "taskbar-hide", UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            }));
        }
        if (repeatHide && repairs.Count < 2 && elapsed.ElapsedMilliseconds >= 4000 + repairs.Count * 5000)
        {
            repairs.Add(Process.Start(new ProcessStartInfo {
                FileName = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "../../app/bin/DesktopIcons.exe")),
                Arguments = "taskbar-hide", UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            }));
        }
        var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        if (!GetMonitorInfo(MonitorFromWindow(Handle, 2), ref info)) throw new Exception("Monitor query failed");
        monitor = info.Monitor;
        if (elapsed.ElapsedMilliseconds >= (enterReplacement ? 7000 : 42000)) { Finish(); return; }
        int nextStage = enterReplacement ? Math.Min(1, (int)(elapsed.ElapsedMilliseconds / 3500)) : (int)(elapsed.ElapsedMilliseconds / 14000);
        if (nextStage != stage)
        {
            stage = nextStage;
            int x = stage == 2 ? monitor.Right - 30 : (monitor.Left + monitor.Right) / 2;
            SetCursorPos(x, stage == 0 ? monitor.Top + 200 : monitor.Bottom - 1);
        }
        if (elapsed.ElapsedMilliseconds < (enterReplacement ? 3000 : 1000)) return;
        // A manually minimized/restored test window cannot measure maximized
        // geometry. Report interruption instead of treating its -32000 rect as
        // a work-area change or silently accepting the remaining samples.
        if (WindowState != FormWindowState.Maximized) { interrupted = true; Finish(); return; }
        Rect frame, dockRect;
        if (DwmGetWindowAttribute(Handle, 9, out frame, Marshal.SizeOf(typeof(Rect))) != 0) throw new Exception("Frame query failed");
        GetWindowRect(dock, out dockRect);
        samples++;
        if (info.Work.Top != monitor.Top + expectedTop) topMismatch++;
        if (Math.Abs(frame.Top - info.Work.Top) > 2) topFrameGap++;
        if (priorWorkTop != int.MinValue && priorWorkTop != info.Work.Top) topWorkChanges++;
        if (priorFrameTop != int.MinValue && priorFrameTop != frame.Top) topFrameChanges++;
        priorWorkTop = info.Work.Top; priorFrameTop = frame.Top;
        if (info.Work.Bottom != monitor.Bottom) reserved++;
        if (frame.Bottom < monitor.Bottom - 2) frameGap++;
        minWorkBottom = Math.Min(minWorkBottom, info.Work.Bottom); maxWorkBottom = Math.Max(maxWorkBottom, info.Work.Bottom);
        minFrameBottom = Math.Min(minFrameBottom, frame.Bottom); maxFrameBottom = Math.Max(maxFrameBottom, frame.Bottom);
        if (priorWork != int.MinValue && priorWork != info.Work.Bottom) workChanges++;
        if (priorFrame != int.MinValue && priorFrame != frame.Bottom) frameChanges++;
        if (IsWindowVisible(dock) && priorDock != int.MinValue && Math.Abs(priorDock - dockRect.Bottom) > 2) dockChanges++;
        priorWork = info.Work.Bottom; priorFrame = frame.Bottom;
        priorDock = IsWindowVisible(dock) ? dockRect.Bottom : int.MinValue;
        string current = R(info.Work) + "|" + R(frame);
        if (current != previous && changes.Count < 80)
            changes.Add("{\"ms\":" + elapsed.ElapsedMilliseconds + ",\"stage\":" + stage + ",\"work\":\"" + R(info.Work) + "\",\"frame\":\"" + R(frame) + "\"}");
        previous = current;
    }
    void Finish()
    {
        bool repairsOk = (!repeatHide || repairs.Count == 2) && (!enterReplacement || repairs.Count == 1);
        foreach (Process repair in repairs)
        {
            repairsOk &= repair.HasExited && repair.ExitCode == 0 && repair.StandardOutput.ReadToEnd().Trim() == "HIDDEN";
            repair.Dispose();
        }
        bool ok = !interrupted && samples > 100 && reserved == 0 && frameGap == 0 && workChanges == 0 && frameChanges == 0 && dockChanges == 0
            && topMismatch == 0 && topFrameGap == 0 && topWorkChanges == 0 && topFrameChanges == 0
            && repairsOk && (!repeatHide || broadcasts == 0);
        Console.WriteLine("{\"ok\":" + (ok ? "true" : "false") + ",\"durationMs\":" + elapsed.ElapsedMilliseconds
            + ",\"interrupted\":" + (interrupted ? "true" : "false")
            + ",\"samples\":" + samples + ",\"reservedSamples\":" + reserved + ",\"frameGapSamples\":" + frameGap
            + ",\"workChanges\":" + workChanges + ",\"frameChanges\":" + frameChanges + ",\"dockBottomChanges\":" + dockChanges
            + ",\"settingChangeMessages\":" + broadcasts + ",\"monitorBottom\":" + monitor.Bottom
            + ",\"expectedTopInset\":" + expectedTop + ",\"topMismatchSamples\":" + topMismatch + ",\"topFrameGapSamples\":" + topFrameGap
            + ",\"topWorkChanges\":" + topWorkChanges + ",\"topFrameChanges\":" + topFrameChanges
            + ",\"repeatedHideCalls\":" + repairs.Count + ",\"repeatedHideOk\":" + (repairsOk ? "true" : "false")
            + (enterReplacement ? ",\"initialFrameBottom\":" + initialFrameBottom : "")
            + ",\"workBottom\":[" + minWorkBottom + "," + maxWorkBottom + "],\"frameBottom\":[" + minFrameBottom + "," + maxFrameBottom
            + "],\"changes\":[" + string.Join(",", changes) + "]}");
        Environment.ExitCode = ok ? 0 : 1;
        Close();
    }
    [STAThread] public static void Main(string[] args)
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        int expected = 0;
        foreach (string arg in args) if (arg.StartsWith("--expected-top=")) int.TryParse(arg.Substring(15), out expected);
        Application.Run(new WorkAreaStabilityProbe { repeatHide = Array.IndexOf(args, "--rehide") >= 0,
            enterReplacement = Array.IndexOf(args, "--enter") >= 0, expectedTop = expected });
    }
}
