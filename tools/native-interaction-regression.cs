using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// All actions target --safe and disposable fixture windows; no real app is minimized.
class NativeInteractionRegression {
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr p);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr Text(IntPtr h,uint m,IntPtr w,string s);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int n);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int n);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extraInfo);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    class CompositorFixture:Form {
        protected override CreateParams CreateParams {get {var p=base.CreateParams;p.ExStyle|=0x00200000;return p;}}
        bool minimized;
        public int Restores {get; private set;}
        protected override void WndProc(ref Message msg){
            if(msg.Msg==0x0005){
                bool nowMinimized=msg.WParam.ToInt32()==1;
                if(minimized&&!nowMinimized)++Restores;
                minimized=nowMinimized;
            }
            base.WndProc(ref msg);
        }
    }
    static IntPtr dock;static string root,dir;static int passed;static JavaScriptSerializer json=new JavaScriptSerializer();
    static void Pump(int ms){var sw=Stopwatch.StartNew();while(sw.ElapsedMilliseconds<ms){Application.DoEvents();Thread.Sleep(5);}}
    static bool Wait(Func<bool> fn,int ms=5000){var sw=Stopwatch.StartNew();while(sw.ElapsedMilliseconds<ms){if(fn())return true;Pump(30);}return fn();}
    static long N(Dictionary<string,object> s,string k){return s.ContainsKey(k)?Convert.ToInt64(s[k]):0;}
    static Dictionary<string,object> State(){SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data/tmp/native-safe-state.json")));}
    static void Inspect(int n){SendMessage(dock,0x8028,new IntPtr(n),IntPtr.Zero);Pump(120);}
    static void Mode(bool on){SendMessage(dock,0x8029,new IntPtr(1),on?new IntPtr(1):IntPtr.Zero);Pump(650);}
    static void Check(bool ok,string name){File.AppendAllText(Path.Combine(dir,"checks.txt"),(ok?"PASS ":"FAIL ")+name+Environment.NewLine);if(!ok)throw new Exception(name);++passed;}
    static IntPtr XY(long x,long y){return new IntPtr((int)x|((int)y<<16));}
    static int HitTest(IntPtr window,int x,int y){
        Rect bounds;GetWindowRect(window,out bounds);double scale=GetDpiForWindow(window)/96.0;
        var screenPoint=XY(bounds.L+(int)(x*scale),bounds.T+(int)(y*scale));
        return SendMessage(window,0x84,IntPtr.Zero,screenPoint).ToInt32();
    }
    static bool DragHeader(IntPtr window,int dx,int dy){
        Rect before;GetWindowRect(window,out before);double scale=GetDpiForWindow(window)/96.0;
        int x=before.L+(int)(160*scale),y=before.T+(int)(30*scale);
        SetCursorPos(x,y);Pump(100);mouse_event(2,0,0,0,UIntPtr.Zero);Pump(80);
        SetCursorPos(x+dx,y+dy);Pump(160);mouse_event(4,0,0,0,UIntPtr.Zero);Pump(240);
        Rect after;GetWindowRect(window,out after);
        return Math.Abs(after.L-before.L)>=Math.Abs(dx)/2&&Math.Abs(after.T-before.T)>=Math.Abs(dy)/2;
    }
    static Bitmap SearchImage(IntPtr edit){Rect r;GetWindowRect(edit,out r);var b=new Bitmap(r.R-r.L,r.B-r.T);using(var g=Graphics.FromImage(b))g.CopyFromScreen(r.L,r.T,0,0,b.Size);return b;}
    static int Diff(Bitmap a,Bitmap b){int n=0;for(int y=0;y<a.Height;y++)for(int x=0;x<a.Width;x++){var p=a.GetPixel(x,y);var q=b.GetPixel(x,y);if(Math.Abs(p.R-q.R)+Math.Abs(p.G-q.G)+Math.Abs(p.B-q.B)>100)n++;}return n;}
    [STAThread] static int Main(string[] args){
        SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data/tmp/native-interaction");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");
        Process app=null;Form fixture=null;Point cursor;GetCursorPos(out cursor);var fg=GetForegroundWindow();var settings=File.ReadAllText(Path.Combine(root,"data/settings.json"));
        try{
            fixture=new Form{Text="Vault shell fixture remote activation",Width=700,Height=420,BackColor=Color.LightCyan};fixture.Show();Pump(80);
            app=Process.Start(new ProcessStartInfo(args[1],"--safe"){UseShellExecute=false,CreateNoWindow=true});
            Check(Wait(()=>{try{var s=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data/tmp/native-safe-state.json")));if(N(s,"pid")!=app.Id||!(bool)s["initialized"])return false;dock=new IntPtr(N(s,"dock"));return true;}catch{return false;}},15000),"safe instance starts");
            Mode(true);var state=State();
            Check((bool)state["remoteCompatibility"]&&(bool)state["dockVisible"],"remote mode keeps Dock visible away from the bottom edge");
            Check(!(bool)state["capturePending"]&&!(bool)state["animationActive"],"remote mode leaves the display ready for direct activation");
            Rect dr;GetWindowRect(dock,out dr);var desktop=new Point{X=dr.L+(int)N(state,"desktopHitX"),Y=dr.T+(int)N(state,"desktopHitY")};
            Check(WindowFromPoint(desktop)==dock,"show-desktop button receives pointer input");
            long animations=N(state,"animations");ShowWindow(fixture.Handle,6);PostMessage(dock,0x8004,new IntPtr(2),fixture.Handle);
            Check(Wait(()=>!IsIconic(fixture.Handle)),"remote restore opens the existing application");
            Check(N(State(),"animations")==animations&&(GetWindowLong(fixture.Handle,-20)&0x80000)==0,"remote restore skips snapshot animation and leaves window styles intact");
            Inspect(3);Inspect(1);var panel=new IntPtr(N(State(),"panel"));SetForegroundWindow(panel);Pump(160);Check(GetForegroundWindow()==panel,"warehouse owns keyboard focus before testing app activation");
            Check(HitTest(panel,160,30)==2,"warehouse title is a native window drag area");
            Check(DragHeader(panel,72,44),"warehouse window moves when its title is dragged");
            state=State();Dictionary<string,object> item=null;string own=Process.GetCurrentProcess().MainModule.FileName;
            foreach(Dictionary<string,object> candidate in (ArrayList)state["dockItems"])if(string.Equals((string)candidate["path"],own,StringComparison.OrdinalIgnoreCase))item=candidate;
            Check(item!=null,"fixture application appears in Dock");
            SendMessage(dock,0x202,IntPtr.Zero,XY(N(item,"hitX"),N(item,"hitY")));Pump(700);
            Check(!IsIconic(fixture.Handle),"clicking a previously active app while warehouse has focus does not minimize it");
            if(!IsWindowVisible(panel))Inspect(1);SetForegroundWindow(panel);Pump(120);
            var edit=new IntPtr(N(State(),"search"));
            Check((GetWindowLong(panel,-20)&0x00200000)==0&&(GetWindowLong(panel,-16)&0x02000000)!=0,"search parent supports native child rendering and clips its composition");
            Text(edit,12,IntPtr.Zero,"");Pump(180);using(var blank=SearchImage(edit)){
                Text(edit,12,IntPtr.Zero,"搜索测试 WWW 123");Pump(220);state=State();
                Check((string)state["query"]=="搜索测试 WWW 123"&&(string)state["searchText"]=="搜索测试 WWW 123","visible search text and query stay synchronized");
                using(var filled=SearchImage(edit)){filled.Save(Path.Combine(dir,"search.png"));Check(Diff(blank,filled)>70,"typing changes visible pixels inside the search field");}
            }
            Text(edit,12,IntPtr.Zero,"");Inspect(25);Text(edit,12,IntPtr.Zero,"启动台搜索 WWW");Pump(220);state=State();
            Check((bool)state["launchpad"]&&(string)state["searchText"]=="启动台搜索 WWW"&&(string)state["query"]=="启动台搜索 WWW","launchpad retains the current search input");
            Check(HitTest(panel,160,30)==2,"launchpad title is a native window drag area");
            Check(DragHeader(panel,-56,40),"launchpad window moves when its title is dragged");
            SendMessage(panel,0x10,IntPtr.Zero,IntPtr.Zero);state=State();SendMessage(dock,0x202,IntPtr.Zero,XY(N(state,"weatherHitX"),N(state,"weatherHitY")));Pump(220);state=State();
            Check((string)state["controlPage"]=="weather"&&IsWindowVisible(new IntPtr(N(state,"controls"))),"Dock weather button opens weather directly");
            bool city=false;foreach(Dictionary<string,object> c in (ArrayList)state["controlUi"])if((string)c["id"]=="weather-settings")city=true;
            Check(city,"unconfigured weather retains the city setup action");
            var controls=new IntPtr(N(state,"controls"));ShowWindow(controls,0);
            long wx=N(state,"weatherHitX"),wy=N(state,"weatherHitY");
            SetCursorPos(dr.L+(int)wx,dr.T+(int)wy);
            SendMessage(dock,0x201,new IntPtr(1),XY(N(item,"hitX"),N(item,"hitY")));
            SendMessage(dock,0x200,new IntPtr(1),XY(wx,wy));
            SendMessage(dock,0x202,IntPtr.Zero,XY(wx,wy));Pump(150);
            Check(!IsWindowVisible(controls),"releasing a dragged Dock icon does not click the button beneath it");
            SendMessage(dock,0x202,IntPtr.Zero,XY(wx,wy));Pump(120);
            Check(IsWindowVisible(controls),"normal Dock clicks work immediately after mouse capture is released");
            ShowWindow(fixture.Handle,5);SendMessage(dock,0x202,IntPtr.Zero,XY(N(State(),"desktopHitX"),N(State(),"desktopHitY")));
            Check(Wait(()=>IsIconic(fixture.Handle)),"Dock show-desktop minimizes the local fixture without Windows-key injection");
            SendMessage(dock,0x8029,new IntPtr(2),IntPtr.Zero);Pump(160);
            Check(IsIconic(fixture.Handle)&&(string)State()["desktopMethod"]=="async-minimize","repeated show-desktop never restores hidden windows");
            Mode(false);Check(!(bool)State()["remoteCompatibility"],"leaving remote mode restores normal behavior");
            fixture.Dispose();
            var compositor=new CompositorFixture{Text="Vault shell fixture compositor safety",Width=720,Height=430};
            fixture=compositor;fixture.Show();ShowWindow(fixture.Handle,6);
            Check(Wait(()=>IsIconic(fixture.Handle)&&!(bool)State()["animationActive"]),"compositor is minimized before requesting the restore");
            Inspect(18);
            long before=N(State(),"animations");
            int restoresBefore=compositor.Restores;
            PostMessage(dock,0x8004,new IntPtr(2),fixture.Handle);
            bool synthetic=false;
            Check(Wait(()=>{
                state=State();synthetic|=(bool)state["animationOutline"];
                return !(bool)state["animationActive"]&&!IsIconic(fixture.Handle)&&
                       IsWindowVisible(fixture.Handle)&&compositor.Restores==restoresBefore+1;
            }),"a window with no redirected bitmap becomes visible exactly once after an uncached restore");
            Check(!synthetic&&N(State(),"animations")<=before+1,"uncached compositor restore never substitutes a contour or replays the transition");
            Check((GetWindowLong(fixture.Handle,-20)&0x00280000)==0x00200000,"compositor retains its original redirection and layered styles");
            using(var other=new Form{Text="Vault shell fixture foreground switch",Width=400,Height=250}){
                other.Show();other.Activate();SetForegroundWindow(other.Handle);
                long animationsBeforeFocus=N(State(),"animations");
                SendMessage(dock,0x8004,new IntPtr(2),fixture.Handle);Pump(700);
                Check(IsWindowVisible(fixture.Handle)&&!IsIconic(fixture.Handle)&&compositor.Restores==restoresBefore+1&&
                      N(State(),"animations")==animationsBeforeFocus,"activating an already visible window does not replay its restore");
            }
            Check(File.ReadAllText(Path.Combine(root,"data/settings.json"))==settings,"regression preserves real settings");
            Inspect(9);Check(app.WaitForExit(10000),"safe application shuts down cleanly");File.WriteAllText(Path.Combine(dir,"results.json"),json.Serialize(new{passed=passed,failed=0}));return 0;
        }catch(Exception e){File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;}
        finally{
            if(fixture!=null)fixture.Dispose();
            if(app!=null&&!app.HasExited){
                uint owner;GetWindowThreadProcessId(dock,out owner);
                if(owner==app.Id)PostMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);
                if(!app.WaitForExit(5000)){app.Kill();app.WaitForExit(1500);}
            }
            SetCursorPos(cursor.X,cursor.Y);if(fg!=IntPtr.Zero)SetForegroundWindow(fg);
        }
    }
}
