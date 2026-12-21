// Native integration probe: move the real pointer to three screen-bottom
// positions, sample compositor visibility every 16ms, then restore the pointer.
// Does not click, change settings, or show/hide any windows.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class TaskbarEdgeProbe
{
    // The native Dock is a transparent, always-visible layered window; its real
    // revealed state is published in native-state.json (dockVisible = visible
    // window && reveal > 0.5). Testing IsWindowVisible(dock) here would always be
    // true on current builds and cannot tell whether the Dock actually appeared.
    static readonly string StateFile = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "data", "tmp", "native-state.json"));
    static bool DockRevealed()
    {
        try { return Regex.IsMatch(File.ReadAllText(StateFile), "\"dockVisible\":true"); }
        catch { return false; }
    }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }
    delegate bool EnumProc(IntPtr hwnd, IntPtr param);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder buffer, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);

    static List<IntPtr> Taskbars()
    {
        uint shellPid;
        GetWindowThreadProcessId(GetShellWindow(), out shellPid);
        var bars = new List<IntPtr>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != shellPid || pid == 0) return true;
            var cls = new StringBuilder(128);
            GetClassName(hwnd, cls, cls.Capacity);
            if (cls.ToString() == "Shell_TrayWnd" || cls.ToString() == "Shell_SecondaryTrayWnd") bars.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        return bars;
    }

    static bool Rendered(IntPtr hwnd, out int cloak)
    {
        cloak = 0;
        if (DwmGetWindowAttribute(hwnd, 14, out cloak, 4) != 0) throw new Exception("Cannot read taskbar compositor state");
        if (!IsWindowVisible(hwnd) || cloak != 0) return false;
        Rect rect;
        if (!GetWindowRect(hwnd, out rect)) throw new Exception("Cannot read taskbar rect");
        var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        if (!GetMonitorInfo(MonitorFromWindow(hwnd, 2), ref info)) throw new Exception("Cannot read taskbar monitor");
        int width = Math.Min(rect.Right, info.Monitor.Right) - Math.Max(rect.Left, info.Monitor.Left);
        int height = Math.Min(rect.Bottom, info.Monitor.Bottom) - Math.Max(rect.Top, info.Monitor.Top);
        return width > 4 && height > 4;
    }

    public static int Main(string[] args)
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        Point original;
        if (!GetCursorPos(out original)) throw new Exception("Cannot save pointer position");
        var bars = Taskbars();
        if (bars.Count == 0) throw new Exception("Explorer taskbar not found");
        if (Array.IndexOf(args, "--state") >= 0)
        {
            var windows = new List<string>();
            foreach (IntPtr bar in bars)
            {
                int cloak;
                bool isRendered = Rendered(bar, out cloak);
                windows.Add("{\"hwnd\":" + bar.ToInt64() + ",\"visible\":" + (IsWindowVisible(bar) ? "true" : "false")
                    + ",\"cloaked\":" + cloak + ",\"rendered\":" + (isRendered ? "true" : "false") + "}");
            }
            Console.WriteLine("{\"taskbars\":[" + string.Join(",", windows) + "]}");
            return 0;
        }
        IntPtr dock = FindWindow(null, "桌面仓库 · Dock");
        if (dock == IntPtr.Zero) throw new Exception("Running Dock not found");
        var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        if (!GetMonitorInfo(MonitorFromWindow(dock, 2), ref info)) throw new Exception("Dock monitor not found");
        Rect area = info.Monitor;
        int[] xs = { area.Left + 30, area.Left + (area.Right - area.Left) / 2, area.Right - 30 };
        int samples = 0, rendered = 0, cloaked = 0, revealed = 0;
        var cycles = new List<string>();
        try
        {
            foreach (int x in xs)
            {
                if (!SetCursorPos(area.Left + (area.Right - area.Left) / 2, area.Top + 180)) throw new Exception("Cannot move pointer away");
                // Popover dismissal and the Dock hide animation can overlap.
                // Wait for the actual native hide rather than a fixed delay.
                for (int waited = 0; waited < 3000 && DockRevealed(); waited += 40) Thread.Sleep(40);
                Thread.Sleep(200);
                if (DockRevealed()) throw new Exception("Dock did not auto-hide before edge test; close the application panel/popover first");
                if (!SetCursorPos(x, area.Bottom - 1)) throw new Exception("Cannot move pointer to edge");
                int cycleRendered = 0;
                bool dockAppeared = false;
                for (int i = 0; i < 100; i++)
                {
                    foreach (IntPtr bar in bars)
                    {
                        int state;
                        if (Rendered(bar, out state)) { rendered++; cycleRendered++; }
                        if (state != 0) cloaked++;
                        samples++;
                    }
                    if (DockRevealed()) dockAppeared = true;
                    Thread.Sleep(16);
                }
                if (dockAppeared) revealed++;
                cycles.Add("{\"x\":" + x + ",\"dockAppeared\":" + (dockAppeared ? "true" : "false") + ",\"taskbarRenderedSamples\":" + cycleRendered + "}");
            }
        }
        finally { SetCursorPos(original.X, original.Y); }
        bool ok = rendered == 0 && revealed == xs.Length;
        Console.WriteLine("{\"ok\":" + (ok ? "true" : "false") + ",\"samples\":" + samples
            + ",\"taskbarRenderedSamples\":" + rendered + ",\"cloakedSamples\":" + cloaked
            + ",\"cycles\":[" + string.Join(",", cycles) + "]}");
        return ok ? 0 : 1;
    }
}
