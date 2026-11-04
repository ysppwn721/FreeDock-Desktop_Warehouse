using System;
using System.Windows.Forms;
using System.IO;
public class DiagnosticForm : Form {
    public string Log;
    protected override void WndProc(ref Message message) {
        if (Log != null && (message.Msg == 0x18 || message.Msg == 0x112 || message.Msg == 0x10))
            File.AppendAllText(Log, DateTime.UtcNow.ToString("O") + " msg=" + message.Msg.ToString("x") + " w=" + message.WParam + " l=" + message.LParam + "\n");
        base.WndProc(ref message);
    }
}
public static class TaskWindow {
    [STAThread]
    public static void Main(string[] args) {
        var form = new DiagnosticForm();
        form.Text = "Vault taskbar regression " + (args.Length > 0 ? args[0] : "one");
        form.Width = 360;
        form.Height = 240;
        form.StartPosition = FormStartPosition.CenterScreen;
        if (args.Length > 0 && args[0] == "one") form.WindowState = FormWindowState.Maximized;
        form.Controls.Add(new Label { Text = "Disposable window for Dock regression checks", AutoSize = true, Left = 20, Top = 30 });
        string log = Application.ExecutablePath + "-" + (args.Length > 0 ? args[0] : "one") + ".log";
        form.Log = log;
        form.VisibleChanged += (s,e) => File.AppendAllText(log, DateTime.UtcNow.ToString("O") + " visible=" + form.Visible + "\n");
        form.FormClosing += (s,e) => File.AppendAllText(log, DateTime.UtcNow.ToString("O") + " closing=" + e.CloseReason + "\n");
        if (args.Length > 0 && args[0] == "hold") {
            bool firstClose = true;
            form.FormClosing += (s,e) => {
                if (firstClose) {
                    firstClose = false;
                    e.Cancel = true;
                    form.Text = "Vault taskbar regression hold (close deferred)";
                }
            };
        }
        Application.Run(form);
    }
}
