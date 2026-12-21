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

// Exercises badges, overview and contrast using only --safe and disposable forms.
class NativeShellFeaturesRegression {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,IntPtr p);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a,uint b,bool attach);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("dwmapi.dll")] static extern int DwmFlush();
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
    static string root,dir,fixture,exe;static IntPtr dock;static int passed,shellPid;static long stamp;
    static JavaScriptSerializer json=new JavaScriptSerializer();
    static void Pump(int ms){var timer=Stopwatch.StartNew();while(timer.ElapsedMilliseconds<ms){Application.DoEvents();Thread.Sleep(5);}}
    static long Num(Dictionary<string,object>s,string key){return s.ContainsKey(key)?Convert.ToInt64(s[key]):0;}
    static IntPtr XY(int x,int y){return new IntPtr((x&65535)|((y&65535)<<16));}
    static void Inspect(int action,IntPtr arg){SendMessage(dock,0x8028,new IntPtr(action),arg);}
    static Dictionary<string,object> State(){Inspect(0,IntPtr.Zero);return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));}
    static void Check(bool ok,string label){File.AppendAllText(Path.Combine(dir,"checks.txt"),(ok?"PASS ":"FAIL ")+label+Environment.NewLine);if(!ok)throw new Exception(label);++passed;}
    static Dictionary<string,object> Item(){foreach(Dictionary<string,object> item in (ArrayList)State()["dockItems"])if(string.Equals((string)item["path"],exe,StringComparison.OrdinalIgnoreCase))return item;throw new Exception("No fixture Dock item");}
    static void Deliver(string source,int count=-1,string path=null){stamp+=11001;var n=new {at=stamp,seq=stamp,app="隔离测试",title=source=="badge-state"?"":"本地测试通知",body=source=="badge-state"?"":"没有发送真实聊天消息",exe=path??exe,pid=Process.GetCurrentProcess().Id,source=source,unreadCount=count};File.WriteAllText(fixture,json.Serialize(new{notices=new object[]{n},next=stamp}));Inspect(20,IntPtr.Zero);Pump(80);}
    static Bitmap Capture(string name,IntPtr window){SendMessage(window,0xF,IntPtr.Zero,IntPtr.Zero);Pump(350);DwmFlush();Rect r;if(!IsWindowVisible(window)||!GetWindowRect(window,out r)||r.L>=r.R||r.T>=r.B)throw new Exception(name+" capture lost its visible window; foreground="+GetForegroundWindow());var b=new Bitmap(r.R-r.L,r.B-r.T);using(var g=Graphics.FromImage(b))g.CopyFromScreen(r.L,r.T,0,0,b.Size);b.Save(Path.Combine(dir,name+".png"));return b;}
    static void Key(IntPtr window,int key){SendMessage(window,0x100,new IntPtr(key),IntPtr.Zero);Pump(60);}
    static void FocusFixture(Form form){
        for(int attempt=0;attempt<5;attempt++){
            uint self=GetCurrentThreadId(),other=GetWindowThreadProcessId(GetForegroundWindow(),IntPtr.Zero);
            bool attached=self!=other&&other!=0&&AttachThreadInput(self,other,true);
            try{BringWindowToTop(form.Handle);SetForegroundWindow(form.Handle);}
            finally{if(attached)AttachThreadInput(self,other,false);}
            form.Activate();Pump(80);
            if(GetForegroundWindow()==form.Handle)return;
        }
        throw new Exception("Fixture failed to acquire foreground; window="+form.Handle+", foreground="+GetForegroundWindow());
    }
    // Programmatic inspection commands do not carry a real Dock click's last-input
    // foreground entitlement. The fixture owns the foreground and grants it here.
    static IntPtr Open(bool scoped,Form origin){
        FocusFixture(origin);
        if(GetForegroundWindow()!=origin.Handle||!AllowSetForegroundWindow(shellPid))
            throw new Exception("Could not grant the safe Dock foreground access from the fixture");
        Inspect(scoped?29:28,scoped?origin.Handle:IntPtr.Zero);
        IntPtr window=new IntPtr(Num(State(),"overview"));
        for(int i=0;i<20&&GetForegroundWindow()!=window;i++)Pump(20);
        if(window==IntPtr.Zero||GetForegroundWindow()!=window||!IsWindowVisible(window))
            throw new Exception("Overview did not acquire the foreground; window="+window+", foreground="+GetForegroundWindow());
        return window;
    }
    static double Channel(double value){value/=255;return value<=.04045?value/12.92:Math.Pow((value+.055)/1.055,2.4);}
    static double Lum(Color c){return .2126*Channel(c.R)+.7152*Channel(c.G)+.0722*Channel(c.B);}
    static double Contrast(Bitmap b,Rectangle r){var samples=new List<double>();r.Intersect(new Rectangle(0,0,b.Width,b.Height));for(int y=r.Top;y<r.Bottom;y++)for(int x=r.Left;x<r.Right;x++)samples.Add(Lum(b.GetPixel(x,y)));samples.Sort();return (samples[(int)(samples.Count*.90)]+.05)/(samples[0]+.05);}
    [STAThread] static int Main(string[]args){
        SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data","tmp","native-shell-features");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");
        fixture=Path.Combine(root,"data","tmp","native-notification-fixture.json");exe=Process.GetCurrentProcess().MainModule.FileName;stamp=(DateTime.UtcNow.Ticks-621355968000000000L)/10000;
        Process app=null;var forms=new List<Form>();bool ownsFixture=false;Point cursor;GetCursorPos(out cursor);string settings=File.ReadAllText(Path.Combine(root,"data","settings.json"));
        try{
            if(File.Exists(fixture))throw new Exception("Notification fixture already exists");ownsFixture=true;
            for(int i=0;i<16;i++){var f=new Form{Text="Vault shell fixture overview "+i.ToString("D2"),Width=420,Height=240,Location=new System.Drawing.Point(90+i*13,110+i*8),BackColor=i%2==0?Color.LightBlue:Color.LightGoldenrodYellow};f.Show();forms.Add(f);}
            var black=new Form{Text="Vault shell fixture contrast backdrop",FormBorderStyle=FormBorderStyle.None,Bounds=Screen.PrimaryScreen.Bounds,BackColor=Color.Black,TopMost=true};black.Show();forms.Add(black);
            app=Process.Start(new ProcessStartInfo(args[1],"--safe"){UseShellExecute=false,CreateNoWindow=true});shellPid=app.Id;
            for(int i=0;i<160;i++){Pump(60);try{var s=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));if(Num(s,"pid")==app.Id&&Num(s,"catalog")>0){dock=new IntPtr(Num(s,"dock"));break;}}catch(IOException){}}
            Check(dock!=IntPtr.Zero,"safe instance initializes without touching real settings");Inspect(3,IntPtr.Zero);Pump(500);
            Inspect(1,IntPtr.Zero);Pump(150);IntPtr panel=new IntPtr(Num(State(),"panel"));SetForegroundWindow(panel);Pump(80);
            Deliver("popup");Check((bool)Item()["badge"]&&Num(Item(),"unreadCount")==-1,"unknown unread quantity produces a red dot instead of a fabricated number");
            long cards=Num(State(),"notificationCount");Deliver("badge-state",7);Check((bool)Item()["badge"]&&Num(Item(),"unreadCount")==7,"explicit unread total updates the existing application badge");Check(Num(State(),"notificationCount")==cards,"count update keeps the existing message card");
            Deliver("badge-state",132);Check(Num(Item(),"unreadCount")==132,"large unread totals are retained for a capped 99+ display");
            Deliver("badge-state",3,exe+".other");Check(Num(Item(),"unreadCount")==132,"a different executable identity cannot overwrite this badge");
            SetCursorPos(Screen.PrimaryScreen.Bounds.Width/2,Screen.PrimaryScreen.Bounds.Bottom-2);Pump(900);using(var b=Capture("badges",dock)){}
            SetForegroundWindow(forms[0].Handle);forms[0].Activate();Pump(400);Check(!(bool)Item()["badge"],"activating the corresponding application acknowledges its badge");Check(Num(State(),"notificationCount")>0,"acknowledging a badge preserves manually retained notification cards");
            SetForegroundWindow(panel);Pump(80);Deliver("popup");Check((bool)Item()["badge"],"a later attention episode can show the application badge again");
            Deliver("badge-state",0);Check(!(bool)Item()["badge"],"explicit zero unread clears the badge");
            Inspect(20,IntPtr.Zero);Check(!(bool)Item()["badge"],"replayed notification batches cannot resurrect a cleared badge");
            Deliver("popup");var s0=State();IntPtr notices=new IntPtr(Num(s0,"notificationWindow"));Rect nr;GetWindowRect(notices,out nr);double ns=GetDpiForWindow(notices)/96.0;SendMessage(notices,0x202,IntPtr.Zero,XY((int)((nr.R-nr.L)-25*ns),(int)(18*ns)));var collapsed=State();Check((bool)Item()["badge"]&&Num(collapsed,"notificationCount")>0&&Num(collapsed,"notificationCards")==0&&(bool)collapsed["notificationUnread"],"corner-card header X collapses the stack but keeps pending notices unread and the Dock badge visible");
            ShowWindow(panel,0);black.TopMost=false;ShowWindow(forms[0].Handle,6);Inspect(3,IntPtr.Zero);Pump(400);
            IntPtr overview=Open(true,forms[1]);var state=State();
            Check(overview!=IntPtr.Zero&&IsWindowVisible(overview),"current-application overview opens as a separate native surface");
            Check((bool)state["overviewScoped"]&&Num(state,"overviewWindows")==forms.Count,"application scope includes only the requested executable's windows");
            Check(Num(state,"overviewThumbnails")>0&&Num(state,"overviewThumbnails")<=12,"overview uses a bounded set of real DWM thumbnails");
            Check(IsIconic(forms[0].Handle),"opening overview does not restore minimized windows for capture");
            Check(Num(state,"overviewWindows")>Num(state,"overviewCapacity"),"large window sets paginate instead of allocating unbounded previews");
            using(var b=Capture("overview",overview)){}
            Key(overview,0x22);Check(Num(State(),"overviewPage")==1,"PageDown reaches the next overview page");
            Key(overview,0x21);Check(Num(State(),"overviewPage")==0,"PageUp returns to the first overview page");
            Key(overview,0x27);Check(Num(State(),"overviewSelected")==1,"arrow keys move overview selection");
            Key(overview,0x09);Check(!(bool)State()["overviewScoped"],"Tab switches to all-window overview");
            Key(overview,0x09);Check((bool)State()["overviewScoped"]&&Num(State(),"overviewWindows")==forms.Count,"Tab restores the original application scope");
            bool found=false;for(int page=0;page<10&&!found;page++){foreach(Dictionary<string,object> tile in (ArrayList)State()["overviewTiles"])if(Num(tile,"hwnd")==forms[0].Handle.ToInt64()){Check(!(bool)tile["live"]&&(bool)tile["minimized"],"minimized window has an honest icon fallback");SendMessage(overview,0x202,IntPtr.Zero,XY((int)Num(tile,"x"),(int)Num(tile,"y")));found=true;break;}if(!found)Key(overview,0x22);}
            Check(found,"minimized fixture remains selectable across overview pages");Pump(850);Check(!IsIconic(forms[0].Handle),"selecting a minimized preview restores its original window");Check(Num(State(),"overview")==0&&Num(State(),"overviewThumbnails")==0,"selection releases overview surface and DWM registrations");
            for(int i=0;i<3;i++){overview=Open(true,forms[1]);Key(overview,0x1B);Check(Num(State(),"overview")==0&&Num(State(),"overviewThumbnails")==0,"Escape releases all overview resources on reopen "+i);}
            overview=Open(true,forms[1]);forms[15].Dispose();forms.RemoveAt(15);for(int wait=0;wait<40;wait++){Inspect(3,IntPtr.Zero);Pump(70);if(Num(State(),"overviewWindows")==forms.Count)break;}Check(Num(State(),"overviewWindows")==forms.Count,"closed source windows are removed while overview is visible (windows="+Num(State(),"overviewWindows")+", expected="+forms.Count+", overview="+Num(State(),"overview")+")");Key(overview,0x1B);
            overview=Open(false,forms[1]);Check(!(bool)State()["overviewScoped"],"all-window overview is available without an application scope");FocusFixture(forms[1]);Pump(300);Check(GetForegroundWindow()==forms[1].Handle&&Num(State(),"overview")==0&&Num(State(),"overviewThumbnails")==0,"clicking another window closes overview and releases previews (requested="+forms[1].Handle+", foreground="+GetForegroundWindow()+")");
            black.TopMost=true;black.Activate();SetForegroundWindow(black.Handle);Pump(120);Inspect(1,IntPtr.Zero);panel=new IntPtr(Num(State(),"panel"));Pump(200);
            double scale=GetDpiForWindow(panel)/96.0;double darkWarehouse,lightWarehouse,darkLaunchpad,lightLaunchpad;
            using(var b=Capture("warehouse-dark",panel)){var st=State();int cx=(int)Num(st,"gridFirstX");darkWarehouse=Contrast(b,new Rectangle(cx-(int)(32*scale),(int)(147*scale),(int)(64*scale),(int)(29*scale)));}
            Check(darkWarehouse>=4.5,"warehouse label has readable contrast over a black background");
            black.BackColor=Color.White;black.Refresh();Pump(120);using(var b=Capture("warehouse-light",panel)){int cx=(int)Num(State(),"gridFirstX");lightWarehouse=Contrast(b,new Rectangle(cx-(int)(32*scale),(int)(147*scale),(int)(64*scale),(int)(29*scale)));}
            Check(lightWarehouse>=4.5,"warehouse label remains readable over a white background");
            black.BackColor=Color.Black;black.Refresh();Inspect(25,IntPtr.Zero);for(int i=0;i<120;i++){Pump(70);if((bool)State()["appsLoaded"])break;}Pump(180);panel=new IntPtr(Num(State(),"panel"));
            using(var b=Capture("launchpad-dark",panel)){int cx=(int)Num(State(),"appFirstX");darkLaunchpad=Contrast(b,new Rectangle(cx-(int)(32*scale),(int)(190*scale),(int)(64*scale),(int)(25*scale)));}
            Check(darkLaunchpad>=4.5,"launchpad label has readable contrast over a black background");
            black.BackColor=Color.White;black.Refresh();Pump(120);using(var b=Capture("launchpad-light",panel)){int cx=(int)Num(State(),"appFirstX");lightLaunchpad=Contrast(b,new Rectangle(cx-(int)(32*scale),(int)(190*scale),(int)(64*scale),(int)(25*scale)));}
            Check(lightLaunchpad>=4.5,"launchpad label remains readable over a white background");
            File.WriteAllText(Path.Combine(dir,"contrast.json"),json.Serialize(new{darkWarehouse,lightWarehouse,darkLaunchpad,lightLaunchpad}));
            Check(File.ReadAllText(Path.Combine(root,"data","settings.json"))==settings,"feature regression leaves real settings byte-for-byte unchanged");Inspect(9,IntPtr.Zero);Check(app.WaitForExit(8000),"native application shuts down with overview and notification state cleaned up");
            File.WriteAllText(Path.Combine(dir,"results.json"),json.Serialize(new{passed,failed=0}));return 0;
        }catch(Exception e){File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;}
        finally{if(app!=null&&!app.HasExited&&dock!=IntPtr.Zero){Inspect(9,IntPtr.Zero);app.WaitForExit(8000);}foreach(var f in forms)f.Dispose();if(ownsFixture&&File.Exists(fixture))File.Delete(fixture);SetCursorPos(cursor.X,cursor.Y);}
    }
}
