using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// A disposable app launched by the native integration suite.
class NativeOpening : Form {
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct StartupInfo {
        public int size; public IntPtr reserved,desktop,title;
        public int x,y,width,height,charsX,charsY,fill,flags;
        public short show,reservedBytes; public IntPtr reservedData,input,output,error;
    }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern void GetStartupInfo(out StartupInfo startup);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd,int index);
    int appearances,layeredChanges;
    bool exposed;
    readonly Font titleFont=new Font("Segoe UI",28);
    void PaintDocument(Graphics g,int width,int height){
        int split=width/2;
        g.FillRectangle(Brushes.Gold,0,0,split,height);
        g.FillRectangle(Brushes.DarkViolet,split,0,width-split,height);
        g.DrawString("Opening from Dock",titleFont,Brushes.MidnightBlue,48,60);
    }
    protected override void OnPaint(PaintEventArgs e){PaintDocument(e.Graphics,ClientSize.Width,ClientSize.Height);}
    protected override void Dispose(bool disposing){if(disposing)titleFont.Dispose();base.Dispose(disposing);}
#if PRINTABLE
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr bitmap);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd,int attr,ref int value,int size);
    [DllImport("dwmapi.dll")] static extern int DwmSetIconicThumbnail(IntPtr hwnd,IntPtr bitmap,uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmSetIconicLivePreviewBitmap(IntPtr hwnd,IntPtr bitmap,IntPtr clientOffset,uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmInvalidateIconicBitmaps(IntPtr hwnd);
    int iconicFrames;
    readonly Size documentSize=new Size(800,480);
    protected override void OnHandleCreated(EventArgs e){
        base.OnHandleCreated(e);
        int enabled=1;
        DwmSetWindowAttribute(Handle,7,ref enabled,4);
        DwmSetWindowAttribute(Handle,10,ref enabled,4);
    }
    protected override void OnShown(EventArgs e){base.OnShown(e);DwmInvalidateIconicBitmaps(Handle);}
    void ProvideIconicFrame(bool live,int width,int height){
        if(width<1||height<1)return;
        float scale=Math.Min(1f,Math.Min((float)width/documentSize.Width,(float)height/documentSize.Height));
        using(var b=new Bitmap(Math.Max(1,(int)(documentSize.Width*scale)),Math.Max(1,(int)(documentSize.Height*scale)),System.Drawing.Imaging.PixelFormat.Format32bppPArgb)){
            using(var g=Graphics.FromImage(b)){g.ScaleTransform(scale,scale);PaintDocument(g,documentSize.Width,documentSize.Height);}
            IntPtr image=b.GetHbitmap(Color.Black);
            try{
                int status=live?DwmSetIconicLivePreviewBitmap(Handle,image,IntPtr.Zero,0):DwmSetIconicThumbnail(Handle,image,0);
                if(status>=0)iconicFrames++;
            }finally{DeleteObject(image);}
        }
    }
#endif
    protected override void WndProc(ref Message m){
#if PRINTABLE
        if(m.Msg==0x8146){m.Result=new IntPtr(iconicFrames);return;}
        if(m.Msg==0x0323){
            int size=unchecked((int)m.LParam.ToInt64());
            ProvideIconicFrame(false,(size>>16)&0xffff,size&0xffff);return;
        }
        if(m.Msg==0x0326){ProvideIconicFrame(true,documentSize.Width,documentSize.Height);return;}
#endif
        if(m.Msg==0x8141){m.Result=new IntPtr(appearances);return;}
        if(m.Msg==0x8142){m.Result=new IntPtr(layeredChanges);return;}
        base.WndProc(ref m);
        if(m.Msg==0x007d && unchecked((int)m.WParam.ToInt64())==-20 && (GetWindowLong(m.HWnd,-20)&0x80000)!=0)++layeredChanges;
        if(m.Msg==0x0047 || m.Msg==0x0005 || m.Msg==0x0018){
            bool visible=IsWindowVisible(m.HWnd)&&!IsIconic(m.HWnd);
            if(visible&&!exposed)++appearances;
            exposed=visible;
        }
    }
    NativeOpening(){Text="Vault shell fixture opening";Width=820;Height=530;StartPosition=FormStartPosition.CenterScreen;}
    [STAThread] static void Main(string[] args){
        Application.EnableVisualStyles();
        using(var main=new NativeOpening()){
            if(Array.IndexOf(args,"--splash")<0){
                StartupInfo startup;GetStartupInfo(out startup);
                if((startup.flags&1)!=0&&(startup.show==2||startup.show==6||startup.show==7))main.WindowState=FormWindowState.Minimized;
                Application.Run(main);return;
            }
            using(var splash=new Form{Text="Vault shell fixture splash",Width=420,Height=220})
            using(var timer=new Timer{Interval=260}){
                splash.Show();
                timer.Tick+=(sender,e)=>{timer.Stop();main.Show();main.Activate();splash.Close();};
                main.FormClosed+=(sender,e)=>Application.ExitThread();
                timer.Start();Application.Run();
            }
        }
    }
}
