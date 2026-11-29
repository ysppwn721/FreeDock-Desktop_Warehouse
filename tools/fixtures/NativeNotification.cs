using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// Disposable local fixture named QQ.exe in data/tmp/native-notifications.
// No network, messaging account, app injection or real user messages.
class NativeNotification : Form {
    [StructLayout(LayoutKind.Sequential)] struct Flash {public uint size;public IntPtr hwnd;public uint flags,count,timeout;}
    [DllImport("user32.dll")] static extern bool FlashWindowEx(ref Flash info);
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct WindowClass {
        public uint style;
        public IntPtr procedure;
        public int classExtra, windowExtra;
        public IntPtr instance, icon, cursor, background, menu;
        public string name;
    }
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern ushort RegisterClassW(ref WindowClass cls);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateWindowExW(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string module);
    [DllImport("kernel32.dll", CharSet=CharSet.Ansi, ExactSpelling=true)] static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int show);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hwnd);
    static IntPtr ShowToast(IntPtr owner, bool withText) {
        var cls = new WindowClass {
            name="VaultFixtureToast", instance=GetModuleHandleW(null),
            procedure=GetProcAddress(GetModuleHandleW("user32.dll"), "DefWindowProcW"), background=new IntPtr(6)
        };
        if (RegisterClassW(ref cls)==0 && Marshal.GetLastWin32Error()!=1410) throw new System.ComponentModel.Win32Exception();
        var work=Screen.PrimaryScreen.WorkingArea;
        IntPtr window=CreateWindowExW(0x08000088, cls.name, "QQ", 0x80000000, work.Right-392, work.Bottom-166, 380, 150, owner, IntPtr.Zero, cls.instance, IntPtr.Zero);
        if (window==IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        if(withText) {
            CreateWindowExW(0,"STATIC","Synthetic sender",0x50000000,24,18,320,28,window,IntPtr.Zero,cls.instance,IntPtr.Zero);
            CreateWindowExW(0,"STATIC","Synthetic popup body",0x50000000,24,60,320,28,window,IntPtr.Zero,cls.instance,IntPtr.Zero);
        }
        ShowWindow(window,4);
        return window;
    }
    class LoginPopup : Form {
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams {get{var p=base.CreateParams;p.ExStyle|=0x08000000;return p;}}
        public LoginPopup(){Text="Vault shell fixture login";FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;TopMost=true;StartPosition=FormStartPosition.Manual;Width=380;Height=150;var work=Screen.PrimaryScreen.WorkingArea;Location=new Point(work.Right-Width-12,work.Bottom-Height-16);Controls.Add(new Label{Text="QQ",Left=24,Top=18,AutoSize=true});Controls.Add(new Label{Text="扫码登录",Left=24,Top=60,AutoSize=true});}
    }
    IntPtr popup;
    Form login;
    int restored;
    protected override bool ShowWithoutActivation {get{return true;}}
    NativeNotification(){Text="Vault shell fixture notification owner";Width=900;Height=680;StartPosition=FormStartPosition.CenterScreen;BackColor=Color.LightBlue;}
    protected override void WndProc(ref Message m){
        if(m.Msg==0x8600){var info=new Flash{size=(uint)Marshal.SizeOf(typeof(Flash)),hwnd=Handle,flags=3,count=3,timeout=120};FlashWindowEx(ref info);return;}
        if(m.Msg==0x8601){popup=ShowToast(Handle, m.WParam==IntPtr.Zero);return;}
        if(m.Msg==0x8602){if(popup!=IntPtr.Zero){DestroyWindow(popup);popup=IntPtr.Zero;}return;}
        if(m.Msg==0x8603){var info=new Flash{size=(uint)Marshal.SizeOf(typeof(Flash)),hwnd=Handle};FlashWindowEx(ref info);return;}
        if(m.Msg==0x8604){m.Result=popup;return;}
        if(m.Msg==0x8605){Hide();return;}
        if(m.Msg==0x8606){if(login==null)login=new LoginPopup();login.Show();m.Result=login.Handle;return;}
        if(m.Msg==0x8608){if(login!=null)login.Hide();return;}
        if(m.Msg==0x8607){m.Result=new IntPtr(restored);return;}
        if(m.Msg==0x8800&&(m.LParam.ToInt64()&0xffff)==0x203){++restored;Show();Activate();return;}
        base.WndProc(ref m);
    }
    [STAThread] static void Main(){Application.EnableVisualStyles();using(var form=new NativeNotification()){form.Shown+=(s,e)=>{Console.WriteLine(form.Handle.ToInt64());Console.Out.Flush();};Application.Run(form);}}
}
