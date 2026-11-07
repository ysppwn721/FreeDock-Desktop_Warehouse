using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using System.Threading;

public class ShellFixture : Form {
    string log;
    static string SignalId { get { return "Local\\VaultFixture-" + new DirectoryInfo(Application.StartupPath).Name.ToLowerInvariant(); } }
    public ShellFixture(string mode, string output, EventWaitHandle reopen = null) {
        log = output;
        Text = "Vault shell fixture " + mode;
        Width = 840; Height = 540; StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(221, 240, 253);
        var heading = new Label { Text = "Window → Dock", Left = 40, Top = 45, AutoSize = true, Font = new Font("Segoe UI", 28), ForeColor = Color.FromArgb(44, 104, 153) };
        Controls.Add(heading);
        Controls.Add(new TextBox { Left = 45, Top = 150, Width = 450, Text = "Disposable window for menu and animation checks" });
        if (mode == "fullscreen") { FormBorderStyle = FormBorderStyle.None; Bounds = Screen.PrimaryScreen.Bounds; }
        if (mode == "hold") FormClosing += (s, e) => { e.Cancel = true; File.AppendAllText(log, "close-request\n"); };
        if (mode == "tray") {
            FormClosing += (s, e) => { e.Cancel = true; Hide(); File.AppendAllText(log, "hidden-on-close\n"); };
            var timer = new System.Windows.Forms.Timer { Interval = 50 };
            timer.Tick += (s, e) => {
                if (reopen != null && reopen.WaitOne(0)) {
                    Show(); WindowState = FormWindowState.Normal; Activate();
                    File.AppendAllText(log, "reopened-by-app\n");
                }
            };
            timer.Start();
        }
        Resize += (s, e) => File.AppendAllText(log, "state=" + WindowState + "\n");
    }
    [STAThread] public static void Main(string[] args) {
        Application.EnableVisualStyles();
        if (args.Length == 0) {
            using (var signal = EventWaitHandle.OpenExisting(SignalId + "-show")) signal.Set();
            return;
        }
        if (args[0] == "tray") {
            string id = SignalId;
            bool created;
            using (var mutex = new Mutex(true, id, out created)) {
                if (!created) { using (var signal = EventWaitHandle.OpenExisting(id + "-show")) signal.Set(); return; }
                using (var signal = new EventWaitHandle(false, EventResetMode.AutoReset, id + "-show"))
                    Application.Run(new ShellFixture(args[0], args[1], signal));
            }
        } else Application.Run(new ShellFixture(args[0], args[1]));
    }
}
