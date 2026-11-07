// Capture actual compositor pixels, including the handoff from a native window.
// Only disposable forms and a dark backdrop appear in the resulting sheet.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class GenieTimingProbe {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    static void Pump(int milliseconds) {
        var clock = Stopwatch.StartNew();
        while (clock.ElapsedMilliseconds < milliseconds) { Application.DoEvents(); Thread.Sleep(2); }
    }
    static void Focus(Form form, int settle) {
        using (var helper = Process.Start(new ProcessStartInfo {
            FileName = System.IO.Path.GetFullPath("app/bin/DesktopIcons.exe"), Arguments = "focus " + form.Handle.ToInt64(),
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true
        })) { Pump(settle); }
        if (GetForegroundWindow() != form.Handle || IsIconic(form.Handle)) throw new Exception("Probe lost foreground; capture cancelled");
    }
    static int CountPale(Bitmap frame) {
        var bits = frame.LockBits(new Rectangle(Point.Empty, frame.Size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try {
            byte[] pixels = new byte[bits.Stride * bits.Height]; Marshal.Copy(bits.Scan0, pixels, 0, pixels.Length);
            int count = 0;
            // Exclude the top bar and unrelated edge widgets from color counts.
            for (int y = 20; y < bits.Height-5; y++) for (int x = 40; x < bits.Width-40; x++) {
                int i = y*bits.Stride+x*4;
                if (Math.Abs(pixels[i]-253)<8 && Math.Abs(pixels[i+1]-240)<8 && Math.Abs(pixels[i+2]-221)<8) count++;
            }
            return count;
        } finally { frame.UnlockBits(bits); }
    }
    [STAThread] public static void Main(string[] args) {
        try { Run(args); }
        catch (Exception error) { Console.WriteLine("{\"error\":\"" + error.Message.Replace("\"", "'") + "\"}"); Environment.ExitCode = 1; }
    }
    static void Run(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4)); Application.EnableVisualStyles();
        Rectangle screen = Screen.PrimaryScreen.Bounds;
        using (var background = new Form { Text = "Genie timing backdrop", BackColor = Color.FromArgb(22,28,36), WindowState = FormWindowState.Maximized })
        using (var target = new Form { Text = "Genie timing target", BackColor = Color.FromArgb(221,240,253), Width = 1100, Height = 720, StartPosition = FormStartPosition.CenterScreen })
        using (var sheet = new Bitmap(1600, 960)) {
            target.Controls.Add(new Label { Text = "Window to Dock", ForeColor = Color.FromArgb(44,104,153), Font = new Font("Segoe UI",30), AutoSize = true, Left = 80, Top = 100 });
            background.Show(); Focus(background, 250);
            target.Show(); Focus(target, 1000);
            bool restoring = args.Length > 1 && args[1] == "restore";
            if (restoring) {
                Console.WriteLine("{\"event\":\"request-minimize\",\"h\":" + target.Handle.ToInt64() + "}"); Console.Out.Flush();
                var wait = Stopwatch.StartNew();
                while (!IsIconic(target.Handle) && wait.ElapsedMilliseconds < 4000) Pump(10);
                if (!IsIconic(target.Handle)) throw new Exception("Restore probe was not minimized");
                Pump(650);
            }
            var frames = new List<Bitmap>(); var times = new List<int>(); var minimized = new List<bool>();
            var clock = Stopwatch.StartNew(); int requestedAt = -1;
            try {
                while (frames.Count < 20) {
                    Application.DoEvents(); int ms = (int)clock.ElapsedMilliseconds;
                    if (requestedAt < 0 && ms >= 100) {
                        requestedAt = ms;
                        Console.WriteLine("{\"event\":\"" + (restoring ? "request-restore" : "request-minimize") + "\",\"h\":"+target.Handle.ToInt64()+"}"); Console.Out.Flush();
                        if (!restoring && (args.Length <= 1 || args[1] != "menu")) ShowWindowAsync(target.Handle, 6);
                    }
                    if (ms >= frames.Count * 50) {
                        using (var full = new Bitmap(screen.Width,screen.Height))
                        using (var graphics = Graphics.FromImage(full)) {
                            graphics.CopyFromScreen(screen.Location,Point.Empty,screen.Size);
                            var small = new Bitmap(640,400,PixelFormat.Format32bppArgb);
                            using (var g = Graphics.FromImage(small)) g.DrawImage(full,new Rectangle(0,0,640,400));
                            frames.Add(small); times.Add((int)clock.ElapsedMilliseconds); minimized.Add(IsIconic(target.Handle));
                        }
                    }
                    Thread.Sleep(2);
                }
                var rows = new List<string>();
                using (var output = Graphics.FromImage(sheet)) {
                    output.Clear(Color.FromArgb(22,28,36));
                    for (int index = 0; index < frames.Count; index++) {
                        int pale = CountPale(frames[index]), ms = times[index]-requestedAt, left = index%5*320, top = index/5*240;
                        output.DrawImage(frames[index],new Rectangle(left,top,320,200));
                        output.DrawString(ms+" ms; pixels="+pale,SystemFonts.DefaultFont,Brushes.White,left+8,top+210);
                        rows.Add("{\"ms\":"+ms+",\"iconic\":"+(minimized[index]?"true":"false")+",\"palePixels\":"+pale+"}");
                    }
                    sheet.Save(args[0],ImageFormat.Png);
                }
                Console.WriteLine("{\"h\":"+target.Handle.ToInt64()+",\"frames\":["+string.Join(",",rows)+"]}");
            } finally { foreach (var frame in frames) frame.Dispose(); }
        }
    }
}
