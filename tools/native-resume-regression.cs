using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Delivers power/display messages only to this checkout's --safe instance.
// Never suspends Windows, restarts Explorer, or opens an actual user app.
class NativeResumeRegression {
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int cmd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h,uint affinity);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint code,uint param,out Rect rect,uint flags);
    static string root,dir;static IntPtr dock;static int passed;static JavaScriptSerializer json=new JavaScriptSerializer();
    static void Pump(int ms){var watch=Stopwatch.StartNew();while(watch.ElapsedMilliseconds<ms){Application.DoEvents();Thread.Sleep(5);}}
    static bool Wait(Func<bool> check,int ms){var watch=Stopwatch.StartNew();while(watch.ElapsedMilliseconds<ms){if(check())return true;Pump(20);}return check();}
    static long Num(Dictionary<string,object> value,string key){return value.ContainsKey(key)?Convert.ToInt64(value[key]):0;}
    static Dictionary<string,object> State(){SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));}
    static void Inspect(int op){SendMessage(dock,0x8028,new IntPtr(op),IntPtr.Zero);}
    static void Power(IntPtr h,int op){SendMessage(h,0x218,new IntPtr(op),IntPtr.Zero);}
    static void Check(bool ok,string label){File.AppendAllText(Path.Combine(dir,"checks.txt"),(ok?"PASS ":"FAIL ")+label+Environment.NewLine);if(!ok)throw new Exception(label);++passed;}
    static bool Equal(Rect a,Rect b){return a.L==b.L&&a.T==b.T&&a.R==b.R&&a.B==b.B;}
    static Rect Bounds(IntPtr h){Rect r;GetWindowRect(h,out r);return r;}
    static bool Recovered(){var s=State();return !(bool)s["displayRecovery"]&&!(bool)s["displayRecoveryPending"]&&!(bool)s["displaySuspended"];}
    static bool Animation(Form fixture,int op){long before=Num(State(),"animations");PostMessage(dock,0x8004,new IntPtr(op),fixture.Handle);return Wait(()=>Num(State(),"animations")>before,4000);}
    sealed class ResumeSource : Form{
        protected override void OnPaint(PaintEventArgs e){
            int half=ClientSize.Width/2;
            e.Graphics.FillRectangle(Brushes.Gold,0,0,half,ClientSize.Height);
            e.Graphics.FillRectangle(Brushes.DarkViolet,half,0,ClientSize.Width-half,ClientSize.Height);
        }
        public bool ShowsBothColors(){
            if(IsIconic(Handle)||!IsWindowVisible(Handle))return false;
            SetWindowPos(Handle,new IntPtr(-1),0,0,0,0,0x13);
            var left=PointToScreen(new System.Drawing.Point(ClientSize.Width/4,ClientSize.Height/2));
            var right=PointToScreen(new System.Drawing.Point(ClientSize.Width*3/4,ClientSize.Height/2));
            using(var b=new Bitmap(2,1)){
                using(var g=Graphics.FromImage(b)){
                    g.CopyFromScreen(left.X,left.Y,0,0,new Size(1,1));
                    g.CopyFromScreen(right.X,right.Y,1,0,new Size(1,1));
                }
                var a=b.GetPixel(0,0);var c=b.GetPixel(1,0);
                bool visible=a.R>220&&a.G>175&&a.B<50&&c.R>105&&c.R<185&&c.G<40&&c.B>160;
                if(visible)SetWindowPos(Handle,new IntPtr(-2),0,0,0,0,0x13);
                return visible;
            }
        }
    }
    [STAThread] static int Main(string[] args){
        SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data","tmp","native-resume-regression");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");
        Process app=null;ResumeSource fixture=null;Point cursor;GetCursorPos(out cursor);IntPtr foreground=GetForegroundWindow();Rect work;SystemParametersInfo(48,0,out work,0);byte[] settings=File.ReadAllBytes(Path.Combine(root,"data","settings.json"));
        try{
            fixture=new ResumeSource{Text="Vault shell fixture suspend and resume",Width=900,Height=600,StartPosition=FormStartPosition.CenterScreen};fixture.Show();ShowWindow(fixture.Handle,5);SetForegroundWindow(fixture.Handle);fixture.Refresh();
            Check(Wait(fixture.ShowsBothColors,2500),"disposable application has presented its two colored regions before WGC capture");
            app=Process.Start(new ProcessStartInfo(args[1],"--safe"){UseShellExecute=false,CreateNoWindow=true});
            Check(Wait(()=>{try{var s=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));if(Num(s,"pid")!=app.Id||!(bool)s["initialized"])return false;dock=new IntPtr(Num(s,"dock"));return true;}catch{return false;}},15000),"safe native instance initializes for power lifecycle tests");
            IntPtr top=new IntPtr(Num(State(),"topbar"));long baseCount=Num(State(),"displayRecoveryCount");
            Inspect(1);Pump(160);IntPtr panel=new IntPtr(Num(State(),"panel"));
            SetWindowPos(panel,IntPtr.Zero,-20000,-20000,1100,900,0x14);SetWindowPos(top,IntPtr.Zero,-10000,-10000,300,80,0x14);
            Rect fixtureBounds=Bounds(fixture.Handle);
            Power(dock,4);var suspended=State();
            Check((bool)suspended["displaySuspended"]&&!IsWindowVisible(dock)&&!IsWindowVisible(top),"suspend hides stale dock and topbar immediately");
            Check(!(bool)suspended["animationActive"]&&IsWindowVisible(fixture.Handle)&&!IsIconic(fixture.Handle),"suspend stops animations and preserves the visible application");
            for(int i=0;i<10;i++){SendMessage(dock,0x7e,IntPtr.Zero,IntPtr.Zero);SendMessage(top,0x7e,IntPtr.Zero,IntPtr.Zero);SendMessage(panel,0x7e,IntPtr.Zero,IntPtr.Zero);}
            app.Refresh();var cpu=app.TotalProcessorTime;Pump(1100);app.Refresh();var sleepCpu=(app.TotalProcessorTime-cpu).TotalMilliseconds;
            Check((bool)State()["displaySuspended"]&&Num(State(),"displayRecoveryCount")==baseCount,"display broadcasts during suspend cannot prematurely restore the shell");
            Check(!(bool)State()["fastPacing"]&&sleepCpu<200,"suspended instance stops fast animation pacing and stays idle (CPU ms="+sleepCpu+")");
            Power(dock,18);Power(top,18);Power(panel,18);Power(dock,7);
            for(int i=0;i<12;i++){SendMessage(dock,0x7e,IntPtr.Zero,IntPtr.Zero);SendMessage(top,0x7e,IntPtr.Zero,IntPtr.Zero);SendMessage(panel,0x7e,IntPtr.Zero,IntPtr.Zero);}
            Check(Wait(Recovered,8000),"paired automatic and interactive resume messages finish one recovery");
            Check(Num(State(),"displayRecoveryCount")==baseCount+1,"resume and display broadcast storm coalesce into a single layout update");
            var screen=Screen.PrimaryScreen.Bounds;var tr=Bounds(top);var dr=Bounds(dock);
            Check(tr.L==screen.Left&&tr.T==screen.Top&&tr.R==screen.Right&&tr.B-tr.T==(int)(30*GetDpiForWindow(top)/96),"topbar returns to the primary monitor with its correct DPI height");
            Check(dr.L==screen.Left&&dr.R==screen.Right&&dr.B==screen.Bottom&&dr.B-dr.T==(int)(154*GetDpiForWindow(dock)/96),"dock returns to the physical bottom edge with its correct DPI height");
            Check(IsWindowVisible(top),"top menu and its exit entry remain visible after resume");
            Rect pr=Bounds(panel);Check(pr.T>=screen.Top&&pr.L>=screen.Left&&pr.R<=screen.Right&&pr.B<=screen.Bottom,"offscreen warehouse panel is clamped back into the available display");
            Rect afterWork;SystemParametersInfo(48,0,out afterWork,0);Check(Equal(work,afterWork)&&Equal(fixtureBounds,Bounds(fixture.Handle)),"safe recovery preserves system work area and unrelated fixture bounds");
            bool stable=true;for(int i=0;i<20;i++){Pump(60);stable&=Equal(tr,Bounds(top))&&Equal(dr,Bounds(dock));}
            Check(stable&&Num(State(),"displayRecoveryCount")==baseCount+1,"dock and topbar stop moving after one recovery");
            Check(Num(State(),"systemSyncs")==0,"safe power tests never touch Explorer reservations or tray registration");
            ShowWindow(panel,0);SetForegroundWindow(fixture.Handle);fixture.Refresh();
            Check(Wait(fixture.ShowsBothColors,2500),"restored display presents the actual application content before minimizing");
            Check(Animation(fixture,1),"first minimize after wake uses a fresh native genie frame");Check(Wait(()=>IsIconic(fixture.Handle)&&!(bool)State()["animationActive"],3000),"post-resume minimize finishes without leaving a running frame timer");
            Check(Animation(fixture,2),"restore after wake still uses the native genie");Check(Wait(()=>!IsIconic(fixture.Handle)&&!(bool)State()["animationActive"],3000),"post-resume restore hands off a visible usable window");
            Check(SetWindowDisplayAffinity(fixture.Handle,0x11),"fixture excludes its compositor surface from capture");
            ShowWindow(fixture.Handle,6);Pump(650);Inspect(18);
            long beforeProtected=Num(State(),"animations");
            PostMessage(dock,0x8004,new IntPtr(2),fixture.Handle);
            Check(Wait(()=>!IsIconic(fixture.Handle)&&IsWindowVisible(fixture.Handle),3000)&&Num(State(),"animations")==beforeProtected,
                  "capture-excluded window restores directly with no artificial animation");
            Check(SetWindowDisplayAffinity(fixture.Handle,0),"fixture permits window-only capture again");
            fixture.Refresh();Check(Wait(fixture.ShowsBothColors,2500),"real content is visible after removing capture exclusion");
            Check(Animation(fixture,1)&&Wait(()=>IsIconic(fixture.Handle)&&!(bool)State()["animationActive"],3000),
                  "a fresh captured frame is available for the suspend-during-restore scenario");
            long beforeCancel=Num(State(),"animations");
            PostMessage(dock,0x8004,new IntPtr(2),fixture.Handle);
            Check(Wait(()=>{var s=State();return (bool)s["animationActive"]&&Num(s,"animations")==beforeCancel+1&&
                Num(s,"animationTarget")==fixture.Handle.ToInt64()&&IsIconic(fixture.Handle);},3000),
                "source stays minimized while its captured restore animates");
            Power(dock,4);Pump(650);
            var cancelled=State();
            Check(!(bool)cancelled["animationActive"]&&IsIconic(fixture.Handle),"suspend cancels the restore before the real window is shown");
            Check(Num(cancelled,"animations")==beforeCancel+1&&!(bool)cancelled["capturePending"]&&(GetWindowLong(fixture.Handle,-20)&0x80000)==0,
                  "cancelled restore leaves the original window style and releases capture work");
            Power(dock,6);Check(Wait(Recovered,8000),"critical resume recovers through the same bounded path");
            Pump(650);
            Check(IsIconic(fixture.Handle)&&!(bool)State()["animationActive"]&&Num(State(),"animations")==beforeCancel+1,
                  "waking does not replay an interrupted restore or reopen its real window");
            // The DPI suggested rectangle can be a stale size/location. Anchors
            // use the actual monitor/DPI again instead of accepting it verbatim.
            var suggested=new Rect{L=-7000,T=-7000,R=-6000,B=-6900};IntPtr memory=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Rect)));
            try{Marshal.StructureToPtr(suggested,memory,false);int dpi=192;SendMessage(top,0x2e0,new IntPtr((dpi<<16)|dpi),memory);SendMessage(dock,0x2e0,new IntPtr((dpi<<16)|dpi),memory);}finally{Marshal.FreeHGlobal(memory);}
            Check(Wait(Recovered,8000),"DPI change settles through the combined display recovery");
            tr=Bounds(top);dr=Bounds(dock);Check(tr.T==screen.Top&&tr.B-tr.T==(int)(30*GetDpiForWindow(top)/96)&&dr.B==screen.Bottom,"stale DPI suggested rectangles cannot move shell anchors offscreen");
            Check(Animation(fixture,2)&&IsIconic(fixture.Handle),"an explicit restore after wake animates before showing the minimized window");
            Check(Wait(()=>!IsIconic(fixture.Handle)&&IsWindowVisible(fixture.Handle)&&!(bool)State()["animationActive"],3000),"cold restore after wake hands off the visible window");
            long oldDeviceCount=Num(State(),"graphicsResets");Inspect(32);
            Check(Wait(Recovered,8000)&&Num(State(),"graphicsResets")==oldDeviceCount+1,"driver-reset recovery recreates native graphics surfaces on existing window handles");
            Check(IsWindowVisible(top)&&new IntPtr(Num(State(),"topbar"))==top&&new IntPtr(Num(State(),"dock"))==dock,"graphics replacement preserves dock and topbar identities");
            fixture.Refresh();Check(Wait(fixture.ShowsBothColors,2500),"device reset has presented both source colors before minimizing again");
            ShowWindow(fixture.Handle,6);Pump(100);Check(Animation(fixture,2),"genie renders again after replacing the DirectComposition device");Check(Wait(()=>!IsIconic(fixture.Handle)&&!(bool)State()["animationActive"],3000),"device replacement leaves the restored application usable");
            Pump(300);app.Refresh();int handles=app.HandleCount,threads=app.Threads.Count;long memoryBefore=app.PrivateMemorySize64;
            for(int cycle=0;cycle<4;cycle++){Power(dock,4);Power(dock,18);Power(dock,7);Check(Wait(Recovered,8000),"repeated suspend/resume cycle "+cycle+" settles");}
            SetCursorPos(screen.Left+5,screen.Top+screen.Height/2);Pump(700);app.Refresh();
            Check(!(bool)State()["animationActive"]&&!(bool)State()["capturePending"]&&!(bool)State()["fastPacing"],"repeated resume leaves no capture or fast animation timer behind");
            Check(app.HandleCount<=handles+12&&app.Threads.Count<=threads+3,"repeated resume does not accumulate animation handles or threads");
            Check(app.PrivateMemorySize64<=memoryBefore+32*1024*1024,"repeated resume keeps memory within a bounded transient allowance");
            Check(Convert.ToBase64String(settings)==Convert.ToBase64String(File.ReadAllBytes(Path.Combine(root,"data","settings.json"))),"resume tests preserve real settings byte for byte");
            Inspect(9);Check(app.WaitForExit(10000),"native instance shuts down normally after repeated resumes");
            File.WriteAllText(Path.Combine(dir,"results.json"),json.Serialize(new{passed=passed,failed=0,suspendedCpuMs=sleepCpu}));return 0;
        }catch(Exception e){File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;}
        finally{
            if(fixture!=null)fixture.Dispose();
            if(app!=null&&!app.HasExited){
                uint owner;GetWindowThreadProcessId(dock,out owner);
                if(owner==app.Id)PostMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);
                if(!app.WaitForExit(5000)){app.Kill();app.WaitForExit(1500);}
            }
            SetCursorPos(cursor.X,cursor.Y);if(foreground!=IntPtr.Zero)SetForegroundWindow(foreground);
        }
    }
}
