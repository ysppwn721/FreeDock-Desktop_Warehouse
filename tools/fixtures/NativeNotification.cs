using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// Disposable local fixture named QQ.exe in data/tmp/native-notifications.
// No network, messaging account, app injection or real user messages.
class NativeNotification : Form {
    [StructLayout(LayoutKind.Sequential)] struct Flash {public uint size;public IntPtr hwnd;public uint flags,count,timeout;}
    [DllImport("user32.dll")] static extern bool FlashWindowEx(ref Flash info);
    class Popup : Form {
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams {get{var p=base.CreateParams;p.ExStyle|=0x08000000;return p;}}
        public Popup(){Text="Vault shell fixture notification popup";FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;TopMost=true;StartPosition=FormStartPosition.Manual;Width=380;Height=150;var work=Screen.PrimaryScreen.WorkingArea;Location=new Point(work.Right-Width-12,work.Bottom-Height-16);BackColor=Color.LightCyan;Controls.Add(new Label{Text="Synthetic sender",Left=24,Top=18,AutoSize=true});Controls.Add(new Label{Text="Synthetic popup body",Left=24,Top=60,AutoSize=true});}
    }
    Form popup, login;
    int restored;
    protected override bool ShowWithoutActivation {get{return true;}}
    NativeNotification(){Text="Vault shell fixture notification owner";Width=900;Height=680;StartPosition=FormStartPosition.CenterScreen;BackColor=Color.LightBlue;}
    protected override void WndProc(ref Message m){
        if(m.Msg==0x8600){var info=new Flash{size=(uint)Marshal.SizeOf(typeof(Flash)),hwnd=Handle,flags=3,count=3,timeout=120};FlashWindowEx(ref info);return;}
        if(m.Msg==0x8601){popup=new Popup();popup.Show();return;}
        if(m.Msg==0x8602){if(popup!=null){popup.Close();popup=null;}return;}
        if(m.Msg==0x8603){var info=new Flash{size=(uint)Marshal.SizeOf(typeof(Flash)),hwnd=Handle};FlashWindowEx(ref info);return;}
        if(m.Msg==0x8604){m.Result=popup==null?IntPtr.Zero:popup.Handle;return;}
        if(m.Msg==0x8605){Hide();return;}
        if(m.Msg==0x8606){if(login==null)login=new Form{Text="Vault shell fixture small login",Width=230,Height=180};login.Show();return;}
        if(m.Msg==0x8607){m.Result=new IntPtr(restored);return;}
        if(m.Msg==0x8800&&(m.LParam.ToInt64()&0xffff)==0x203){++restored;Show();Activate();return;}
        base.WndProc(ref m);
    }
    [STAThread] static void Main(){Application.EnableVisualStyles();using(var form=new NativeNotification()){form.Shown+=(s,e)=>{Console.WriteLine(form.Handle.ToInt64());Console.Out.Flush();};Application.Run(form);}}
}
