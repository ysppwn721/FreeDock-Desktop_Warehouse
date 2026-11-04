using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

// 一次性探针：把 Win11 托盘（通知区域 XAML + 溢出弹层）的 UIA 树吐成 JSON，
// 用来确定「有哪些托盘图标、每个图标能用什么键稳定定位、隐藏弹层时 UIA 是否可见」。
// 编译：见 tools\probe\build-probe.cmd
public static class TrayUiaDump
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string cls, string win);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string win);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")]
    static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    static string Esc(string s)
    {
        if (s == null) return "";
        var sb = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 32) sb.Append(' ');
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static void DumpElement(AutomationElement el, int depth, StringBuilder sb)
    {
        string name = "", autoId = "", cls = "", help = "", ct = "";
        bool offscreen = false;
        System.Windows.Rect r = System.Windows.Rect.Empty;
        try { name = el.Current.Name ?? ""; } catch { }
        try { autoId = el.Current.AutomationId ?? ""; } catch { }
        try { cls = el.Current.ClassName ?? ""; } catch { }
        try { help = el.Current.HelpText ?? ""; } catch { }
        try { ct = el.Current.ControlType.ProgrammaticName ?? ""; } catch { }
        try { offscreen = el.Current.IsOffscreen; } catch { }
        try { r = el.Current.BoundingRectangle; } catch { }
        bool hasInvoke = false, hasToggle = false, hasSelItem = false;
        try { object p; hasInvoke = el.TryGetCurrentPattern(InvokePattern.Pattern, out p); } catch { }
        try { object p; hasToggle = el.TryGetCurrentPattern(TogglePattern.Pattern, out p); } catch { }
        try { object p; hasSelItem = el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p); } catch { }
        long hwnd = 0;
        try { hwnd = (long)el.Current.NativeWindowHandle; } catch { }

        sb.Append("{\"d\":").Append(depth)
          .Append(",\"ct\":\"").Append(Esc(ct.Replace("ControlType.", "")))
          .Append("\",\"n\":\"").Append(Esc(name))
          .Append("\",\"aid\":\"").Append(Esc(autoId))
          .Append("\",\"cls\":\"").Append(Esc(cls))
          .Append("\",\"help\":\"").Append(Esc(help))
          .Append("\",\"off\":").Append(offscreen ? "1" : "0")
          .Append(",\"x\":").Append((int)r.Left).Append(",\"y\":").Append((int)r.Top)
          .Append(",\"w\":").Append((int)r.Width).Append(",\"h\":").Append((int)r.Height)
          .Append(",\"inv\":").Append(hasInvoke ? "1" : "0")
          .Append(",\"tog\":").Append(hasToggle ? "1" : "0")
          .Append(",\"sel\":").Append(hasSelItem ? "1" : "0")
          .Append(",\"hwnd\":").Append(hwnd)
          .AppendLine("}");

        if (depth >= 6) return;
        AutomationElementCollection kids = null;
        try { kids = el.FindAll(TreeScope.Children, Condition.TrueCondition); } catch { }
        if (kids == null) return;
        foreach (AutomationElement k in kids) DumpElement(k, depth + 1, sb);
    }

    static IntPtr Overflow()
    {
        return FindWindow("TopLevelWindowForOverflowXamlIsland", null);
    }

    static bool OpenFlyout()
    {
        IntPtr fly = Overflow();
        if (fly != IntPtr.Zero && IsWindowVisible(fly)) return true;
        try
        {
            IntPtr tray = FindWindow("Shell_TrayWnd", null);
            if (tray == IntPtr.Zero) return false;
            var root = AutomationElement.FromHandle(tray);
            var buttons = root.FindAll(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
            foreach (AutomationElement b in buttons)
            {
                string name = "";
                try { name = b.Current.Name ?? ""; } catch { }
                if (name.IndexOf("隐藏的图标", StringComparison.OrdinalIgnoreCase) < 0
                    && name.IndexOf("hidden icons", StringComparison.OrdinalIgnoreCase) < 0) continue;
                object inv;
                if (b.TryGetCurrentPattern(InvokePattern.Pattern, out inv))
                {
                    ((InvokePattern)inv).Invoke();
                    System.Threading.Thread.Sleep(400);
                    fly = Overflow();
                    return fly != IntPtr.Zero && IsWindowVisible(fly);
                }
            }
        }
        catch { }
        return false;
    }

    static void CloseFlyout()
    {
        keybd_event(0x1B, 0, 0, UIntPtr.Zero);
        keybd_event(0x1B, 0, 2, UIntPtr.Zero);
        System.Threading.Thread.Sleep(200);
    }

    public static int Main(string[] args)
    {
        string mode = args.Length > 0 ? args[0].ToLowerInvariant() : "hidden";
        var sb = new StringBuilder();
        sb.AppendLine("{\"mode\":\"" + Esc(mode) + "\",\"elements\":[");
        int n = 0;
        Action<AutomationElement> dump = (root) =>
        {
            var inner = new StringBuilder();
            DumpElement(root, 0, inner);
            foreach (var line in inner.ToString().Split('\n'))
            {
                string t = line.Trim();
                if (t.Length == 0) continue;
                if (n > 0) sb.AppendLine(",");
                sb.Append(t);
                n++;
            }
        };
        try
        {
            if (mode == "tray")
            {
                IntPtr tray = FindWindow("Shell_TrayWnd", null);
                if (tray != IntPtr.Zero) dump(AutomationElement.FromHandle(tray));
            }
            else if (mode == "hidden")
            {
                IntPtr fly = Overflow();
                sb.AppendLine("{\"d\":-1,\"ct\":\"INFO\",\"n\":\"hwnd=" + fly.ToInt64() +
                    " visible=" + (fly != IntPtr.Zero && IsWindowVisible(fly)) + "\"}");
                n++;
                if (fly != IntPtr.Zero) dump(AutomationElement.FromHandle(fly));
            }
            else if (mode == "open")
            {
                bool ok = OpenFlyout();
                IntPtr fly = Overflow();
                RECT r; GetWindowRect(fly, out r);
                sb.AppendLine("{\"d\":-1,\"ct\":\"INFO\",\"n\":\"opened=" + ok + " hwnd=" + fly.ToInt64() +
                    " rect=" + r.Left + "," + r.Top + "," + (r.Right - r.Left) + "," + (r.Bottom - r.Top) + "\"}");
                n++;
                if (fly != IntPtr.Zero) dump(AutomationElement.FromHandle(fly));
                CloseFlyout();
            }
            if (n > 0) sb.AppendLine();
        }
        catch (Exception ex)
        {
            sb.AppendLine("{\"d\":-1,\"ct\":\"ERROR\",\"n\":\"" + Esc(ex.Message) + "\"}");
        }
        sb.Append("]}");
        Console.OutputEncoding = Encoding.UTF8;
        Console.WriteLine(sb.ToString());
        return 0;
    }
}
