using System;
using System.Drawing;
using System.Windows.Forms;

// A disposable app launched by the native integration suite.
class NativeOpening : Form {
    NativeOpening(){Text="Vault shell fixture opening";Width=820;Height=530;StartPosition=FormStartPosition.CenterScreen;BackColor=Color.FromArgb(221,240,253);Controls.Add(new Label{Text="Opening from Dock",AutoSize=true,Left=48,Top=60,Font=new Font("Segoe UI",28),ForeColor=Color.FromArgb(44,104,153)});}
    [STAThread] static void Main(){Application.EnableVisualStyles();Application.Run(new NativeOpening());}
}
