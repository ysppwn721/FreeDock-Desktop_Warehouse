using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Windows.Forms;

// Exercises only this application's --safe test messages and disposable windows.
class NativeRegression {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int cmd);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p,IntPtr after,string cls,string title);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr SendText(IntPtr h,uint msg,IntPtr w,string text);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
    [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr h,out uint color,out byte alpha,out uint flags);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h,uint affinity);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int a,out int value,int size);
    [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    static string root,dir;static int passed;static JavaScriptSerializer json=new JavaScriptSerializer();
    static void Pump(int ms){var watch=Stopwatch.StartNew();while(watch.ElapsedMilliseconds<ms){Application.DoEvents();Thread.Sleep(4);}}
    static Dictionary<string,object> State(){try{return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));}catch{return new Dictionary<string,object>();}}
    static long Num(Dictionary<string,object>s,string k){return s.ContainsKey(k)?Convert.ToInt64(s[k]):0;}
    static void Check(bool result,string label){File.AppendAllText(Path.Combine(dir,"checks.txt"),(result?"PASS ":"FAIL ")+label+Environment.NewLine);if(!result)throw new Exception(label);passed++;}
    static void Shot(string name,IntPtr hwnd){Rect r;GetWindowRect(hwnd,out r);int w=r.R-r.L,h=r.B-r.T;if(w<1||h<1)return;using(var b=new Bitmap(w,h)){using(var g=Graphics.FromImage(b))g.CopyFromScreen(r.L,r.T,0,0,new Size(w,h));b.Save(Path.Combine(dir,name+".png"));}}
    static void DockInput(IntPtr dock) {
        using(var test=new Form {Text="Vault shell fixture bottom input",FormBorderStyle=FormBorderStyle.None,TopMost=true,Bounds=Screen.PrimaryScreen.Bounds,BackColor=Color.LightBlue}) {
            int clicks=0;test.MouseDown+=(sender,e)=>{clicks++;};test.Show();
            // Place the disposable window immediately below this safe Dock so
            // other topmost applications cannot affect the routing assertion.
            SetWindowPos(test.Handle,dock,0,0,0,0,0x13);
            var bounds=Screen.PrimaryScreen.Bounds;
            var bottom=new Point {X=bounds.Left+5,Y=bounds.Bottom-2};
            SetCursorPos(bottom.X,bottom.Y);Pump(800);
            Check(WindowFromPoint(bottom)==test.Handle,"transparent bottom edge routes to the underlying process");
            if(WindowFromPoint(bottom)!=test.Handle)throw new Exception("Input test target changed");
            mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);Pump(100);
            Check(clicks==1,"real bottom-edge click reaches the disposable underlying window");
            Rect rect;GetWindowRect(dock,out rect);var upper=new Point {X=(rect.L+rect.R)/2,Y=rect.T+5};
            Check(WindowFromPoint(upper)==test.Handle,"transparent space above Dock does not block another process");
            SetCursorPos((bounds.Left+bounds.Right)/2,bounds.Bottom-2);Pump(950);
            GetWindowRect(dock,out rect);var icon=new Point {X=(rect.L+rect.R)/2,Y=rect.B-45};
            SetCursorPos(icon.X,icon.Y);Pump(350);
            var actual=WindowFromPoint(icon);
            uint packed=((uint)(ushort)icon.X)|((uint)(ushort)icon.Y<<16);
            long hit=SendMessage(dock,0x84,IntPtr.Zero,new IntPtr(unchecked((int)packed))).ToInt64();
            Check(hit==1,"visible Dock returns HTCLIENT inside its actual hit region (hit="+hit+", occluding window="+actual+")");Shot("dock",dock);
        }
    }
    static void OpeningRecovery(string nativePath) {
        Process test=null,guard=null,fixtureApp=null;
        EventWaitHandle clean=null;
        string record=null;
        try {
            test=Process.Start(new ProcessStartInfo(nativePath,"--safe"){UseShellExecute=false,CreateNoWindow=true});
            IntPtr dock=IntPtr.Zero;
            for(int i=0;i<150;i++){Pump(80);var state=State();if(Num(state,"pid")==test.Id&&Num(state,"catalog")>0){dock=new IntPtr(Num(state,"dock"));break;}}
            Check(dock!=IntPtr.Zero,"recovery fixture initializes a separate safe instance");
            // Keep recovery limited to window attributes, even when this suite
            // runs without a production Dock. The guard restores the window
            // before checking this event and skips taskbar/desktop operations.
            clean=new EventWaitHandle(true,EventResetMode.ManualReset,"Local\\DesktopVault.Native.Clean."+test.Id);
            guard=Process.Start(new ProcessStartInfo(nativePath,"--watchdog "+test.Id+" --root \""+root+"\""){UseShellExecute=false,CreateNoWindow=true});
            record=Path.Combine(root,"data","tmp","native-opening-"+test.Id+".json");
            SendMessage(dock,0x8028,new IntPtr(16),IntPtr.Zero);
            bool masked=false; IntPtr window=IntPtr.Zero;
            for(int i=0;i<800;i++){
                Pump(3);
                try {
                    var data=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(record));
                    window=new IntPtr(Num(data,"hwnd"));
                    if((GetWindowLong(window,-20)&0x80000)==0)continue;
                    fixtureApp=Process.GetProcessById((int)Num(data,"pid"));
                    if(fixtureApp.MainModule.FileName!=Path.Combine(root,"data","tmp","NativeOpening.exe"))throw new Exception("Unexpected recovery target");
                    masked=true;break;
                } catch(IOException) {} catch(ArgumentException) {}
            }
            Check(masked,"recovery fixture interrupts an actual masked opening window");
            // Kill only the Process object started above with --safe, never a
            // name, executable search, descendant tree, or user application.
            test.Kill();test.WaitForExit(3000);
            for(int i=0;i<80&&!guard.HasExited;i++)Pump(50);
            Check(guard.HasExited&&IsWindowVisible(window)&&(GetWindowLong(window,-20)&0x80000)==0,"watchdog restores the real window after renderer interruption");
            Check(!File.Exists(record),"watchdog removes the completed opening recovery record");
        } finally {
            if(test!=null&&!test.HasExited){var state=State();if(Num(state,"pid")==test.Id)SendMessage(new IntPtr(Num(state,"dock")),0x8028,new IntPtr(9),IntPtr.Zero);test.WaitForExit(5000);}
            if(guard!=null&&!guard.HasExited)guard.WaitForExit(5000);
            if(fixtureApp!=null&&!fixtureApp.HasExited){fixtureApp.CloseMainWindow();fixtureApp.WaitForExit(3000);}
            if(clean!=null)clean.Dispose();
        }
    }
    static void CaptureRecovery(IntPtr dock,int owner) {
        string record=Path.Combine(root,"data","tmp","native-opening-"+owner+".json");
        using(var first=new Form {Text="Vault shell fixture protected capture",Width=740,Height=480,BackColor=Color.LightBlue})
        using(var second=new Form {Text="Vault shell fixture superseding capture",Width=710,Height=450,BackColor=Color.LightCyan}) {
            first.Show();Pump(250);
            Check(SetWindowDisplayAffinity(first.Handle,0x11),"capture fixture excludes its own window from recording");
            ShowWindow(first.Handle,6);Pump(750);SendMessage(dock,0x8028,new IntPtr(18),IntPtr.Zero);
            SendMessage(dock,0x8004,new IntPtr(2),first.Handle);
            uint color,flags;byte alpha;
            Check(GetLayeredWindowAttributes(first.Handle,out color,out alpha,out flags)&&alpha==0,"uncached restore masks real window before requesting its frame");
            Pump(800);
            Check(!IsIconic(first.Handle)&&IsWindowVisible(first.Handle)&&(GetWindowLong(first.Handle,-20)&0x80000)==0,"capture failure restores a usable real window with its original style");
            Check(!File.Exists(record),"capture failure removes its temporary recovery record");
            SetWindowDisplayAffinity(first.Handle,0);second.Show();Pump(250);
            SendMessage(dock,0x8028,new IntPtr(18),IntPtr.Zero);
            SendMessage(dock,0x8004,new IntPtr(2),first.Handle);
            SendMessage(dock,0x8004,new IntPtr(2),second.Handle);
            Check((GetWindowLong(first.Handle,-20)&0x80000)==0,"switching animation targets restores the previous window immediately");
            for(int i=0;i<120;i++){Pump(25);if((GetWindowLong(second.Handle,-20)&0x80000)==0&&!File.Exists(record))break;}
            Check((GetWindowLong(second.Handle,-20)&0x80000)==0&&!File.Exists(record),"superseding opening completes without leaving either window masked");
        }
    }
    static void NotificationSurface(IntPtr dock,IntPtr target) {
        string file=Path.Combine(root,"data","tmp","native-notification-fixture.json");
        long stamp=(DateTime.UtcNow.Ticks-621355968000000000L)/10000;
        var notice=new Dictionary<string,object>{{"at",stamp},{"seq",1},{"app","测试消息"},{"title","有新消息"},{"body","点击查看未读消息。"},{"exe",Process.GetCurrentProcess().MainModule.FileName},{"pid",Process.GetCurrentProcess().Id},{"hwnd",target.ToInt64()},{"source","shell-attention"}};
        Action deliver=()=>{File.WriteAllText(file,json.Serialize(new Dictionary<string,object>{{"notices",new object[]{notice}},{"next",notice["at"]}}),new System.Text.UTF8Encoding(false));SendMessage(dock,0x8028,new IntPtr(20),IntPtr.Zero);};
        try {
            deliver();var state=State();IntPtr panel=new IntPtr(Num(state,"notificationWindow"));
            Check(Num(state,"notificationCount")==1&&IsWindowVisible(panel),"attention notification displays its glass card immediately");
            Rect r;GetWindowRect(panel,out r);var screen=Screen.PrimaryScreen.Bounds;
            Check(r.R<=screen.Right&&r.L>screen.Left+screen.Width/2&&r.T>=screen.Top&&r.T<screen.Top+120,"notification card stays at the upper right below the menu bar");
            Pump(6200);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);
            Check(IsWindowVisible(panel)&&Num(State(),"notificationCount")==1,"notification remains visible after the usual popup timeout");
            notice["at"]=++stamp;notice["source"]="popup";notice["title"]="测试联系人";notice["body"]="这是一条独立测试通知，没有发送聊天消息。";deliver();
            Check(Num(State(),"notificationCount")==1&&(string)State()["notificationLatestSource"]=="popup","detailed message upgrades the existing attention card instead of duplicating it");
            deliver();Check(Num(State(),"notificationCount")==1,"replayed helper batch does not duplicate the pending card");
            Shot("notification",panel);ShowWindow(target,6);Pump(750);SendMessage(dock,0x8028,new IntPtr(3),IntPtr.Zero);Pump(250);
            double scale=GetDpiForWindow(panel)/96.0;int point=(int)(100*scale)|((int)(90*scale)<<16);SendMessage(panel,0x202,IntPtr.Zero,new IntPtr(point));Pump(750);
            Check(!IsIconic(target)&&IsWindowVisible(target),"clicking the card activates its original application window");
            SendMessage(panel,0x202,IntPtr.Zero,new IntPtr((int)((r.R-r.L)-25*scale)|((int)(50*scale)<<16)));SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);
            Check(Num(State(),"notificationCount")==0&&!IsWindowVisible(panel),"dismissing a card removes it and hides the empty surface");
        } finally {if(File.Exists(file))File.Delete(file);}
    }
    [STAThread] static int Main(string[] args){root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data","tmp","native-regression");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");Process native=null,opening=null;Form fixture=null;Point original;GetCursorPos(out original);try{
        SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();
        native=Process.Start(new ProcessStartInfo(args.Length>1?args[1]:Path.Combine(root,"app","bin","DesktopVault.exe"),"--safe"){UseShellExecute=false,CreateNoWindow=true});
        IntPtr dock=IntPtr.Zero;for(int i=0;i<150;i++){Pump(80);var state=State();if(Num(state,"pid")==native.Id&&Num(state,"catalog")>0){dock=new IntPtr(Num(state,"dock"));break;}}
        Check(dock!=IntPtr.Zero,"native initializes and scans desktop");var initial=State();for(int i=0;i<40&&(!initial.ContainsKey("recycleQueryOk")||!(bool)initial["recycleQueryOk"]);i++){Pump(50);initial=State();}Check(initial.ContainsKey("recycleQueryOk")&&(bool)initial["recycleQueryOk"]&&Num(initial,"recycleItems")>=0,"recycle bin state is queried without changing its contents");Check(Num(initial,"recycleHitX")>0&&Num(initial,"recycleHitY")>0,"recycle bin has a Dock hit region");Check(Num(initial,"pins")==((System.Collections.ArrayList)json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","settings.json")))["dockPins"]).Count,"existing configured pins retained");Check(Num(initial,"catalog")>=100,"desktop catalog preserved");
        SendMessage(dock,0x8028,new IntPtr(1),IntPtr.Zero);Pump(1400);var s=State();IntPtr panel=new IntPtr(Num(s,"panel"));Check(panel!=IntPtr.Zero&&IsWindowVisible(panel),"native main panel opens");IntPtr edit=FindWindowEx(panel,IntPtr.Zero,"Edit",null);Check(edit!=IntPtr.Zero&&IsWindowVisible(edit),"native search field exists and is visible");SendText(edit,0xC,IntPtr.Zero,"native-search-no-match");Pump(120);SendMessage(dock,0x8028,new IntPtr(6),IntPtr.Zero);Check(Num(State(),"filtered")==0,"native search filters catalog");Shot("search",panel);SendText(edit,0xC,IntPtr.Zero,"");Pump(180);Shot("panel",panel);
        SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();Rect panelRect;GetWindowRect(panel,out panelRect);SetWindowPos(panel,new IntPtr(-1),0,0,0,0,0x13);SetForegroundWindow(panel);for(int i=0;i<30;i++){SetCursorPos(panelRect.L+(int)Num(s,"gridFirstX"),panelRect.T+(int)Num(s,"gridFirstY"));Pump(50);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();if(Convert.ToDouble(s["gridHoverMix"])>.9)break;}Check(Convert.ToDouble(s["gridHoverMix"])>.9,"warehouse icon enlarges smoothly on hover");Shot("warehouse-hover",panel);SetCursorPos(panelRect.L+90,panelRect.T+85);Pump(800);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);Check(Convert.ToDouble(State()["gridHoverMix"])<.02,"warehouse hover returns to rest after pointer leaves");
        SendMessage(dock,0x8028,new IntPtr(11),IntPtr.Zero);Pump(180);s=State();IntPtr calendar=new IntPtr(Num(s,"calendar"));Check(calendar!=IntPtr.Zero&&IsWindowVisible(calendar),"custom glass calendar opens");int month=(int)Num(s,"calendarMonth"),year=(int)Num(s,"calendarYear");SendMessage(dock,0x8028,new IntPtr(14),IntPtr.Zero);s=State();Check(Num(s,"calendarMonth")==month%12+1&&Num(s,"calendarYear")==year+(month==12?1:0),"calendar advances through month and year boundary");SendMessage(dock,0x8028,new IntPtr(15),IntPtr.Zero);Check(Num(State(),"calendarMonth")==month,"calendar navigates back");Shot("calendar",calendar);SendMessage(calendar,0x10,IntPtr.Zero,IntPtr.Zero);
        SendMessage(dock,0x8028,new IntPtr(10),IntPtr.Zero);Pump(200);s=State();IntPtr controls=new IntPtr(Num(s,"controls"));Check(controls!=IntPtr.Zero&&IsWindowVisible(controls),"custom control center opens");for(int i=0;i<80;i++){Pump(100);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();if(s.ContainsKey("quickBusy")&&!(bool)s["quickBusy"])break;}Check(s.ContainsKey("quick")&&((Dictionary<string,object>)s["quick"]).ContainsKey("brightness"),"control center queries real brightness capability without changing it");Shot("control-center",controls);SendMessage(dock,0x8028,new IntPtr(13),IntPtr.Zero);Pump(160);Shot("wifi",controls);SendMessage(controls,0x10,IntPtr.Zero,IntPtr.Zero);
        SendMessage(dock,0x8028,new IntPtr(12),IntPtr.Zero);Pump(350);s=State();IntPtr trayPanel=new IntPtr(Num(s,"trayPanel"));Check(trayPanel!=IntPtr.Zero&&IsWindowVisible(trayPanel),"custom system tray opens without exposing taskbar");Shot("tray",trayPanel);
        SendMessage(dock,0x8028,new IntPtr(19),IntPtr.Zero);SendMessage(trayPanel,0x205,IntPtr.Zero,new IntPtr(50*3/2 | ((100*3/2)<<16)));Pump(60);
        SendMessage(trayPanel,6,IntPtr.Zero,IntPtr.Zero);Pump(80);Check(IsWindowVisible(trayPanel),"tray stays visible when its application menu takes focus");
        SendMessage(trayPanel,0x10,IntPtr.Zero,IntPtr.Zero);
        long beforeOpening=Num(State(),"openingAnimations");SendMessage(dock,0x8028,new IntPtr(16),IntPtr.Zero);bool sawOpening=false;for(int i=0;i<80;i++){Pump(25);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();if(Num(s,"openingAnimations")>beforeOpening){sawOpening=true;break;}}Check(sawOpening,"launching a new application triggers the opening genie");var candidates=Process.GetProcessesByName("NativeOpening");Check(candidates.Length==1,"opening animation starts a single application instance");opening=candidates[0];opening.Refresh();IntPtr opened=opening.MainWindowHandle;for(int i=0;i<40&&opened==IntPtr.Zero;++i){Pump(25);opening.Refresh();opened=opening.MainWindowHandle;}Pump(800);int cloaked;DwmGetWindowAttribute(opened,14,out cloaked,4);Check(opened!=IntPtr.Zero&&IsWindowVisible(opened)&&!IsIconic(opened)&&cloaked==0,"opening animation leaves real window visible");Check((GetWindowLong(opened,-20)&0x80000)==0,"opening animation restores original window transparency style");Check(!File.Exists(Path.Combine(root,"data","tmp","native-opening-"+native.Id+".json")),"opening animation removes recovery record after handoff");long beforeCold=Num(State(),"openingAnimations");SendMessage(dock,0x8028,new IntPtr(18),IntPtr.Zero);ShowWindow(opened,6);Pump(180);PostMessage(dock,0x8004,new IntPtr(2),opened);
        for(int i=0;i<80;i++){Pump(25);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);if(Num(State(),"openingAnimations")>beforeCold)break;}
        Check(Num(State(),"openingAnimations")>beforeCold,"restoring without any cached screenshot triggers opening genie");Pump(700);
        Check(!IsIconic(opened)&&(GetWindowLong(opened,-20)&0x80000)==0,"uncached restore hands off to a visible unmasked window");
        SendMessage(opened,0x10,IntPtr.Zero,IntPtr.Zero);Check(opening.WaitForExit(3000),"temporary launched application closes normally");
        SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);long beforeWrapper=Num(State(),"openingAnimations");SendMessage(dock,0x8028,new IntPtr(17),IntPtr.Zero);
        for(int i=0;i<120;i++){Pump(25);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);if(Num(State(),"openingAnimations")>beforeWrapper)break;}
        Check(Num(State(),"openingAnimations")>beforeWrapper,"launcher child with a different executable triggers the opening genie");Pump(700);
        candidates=Process.GetProcessesByName("NativeOpening");Check(candidates.Length==1,"launcher child starts once");opening=candidates[0];opening.CloseMainWindow();Check(opening.WaitForExit(3000),"launcher child exits normally after animation");
        CaptureRecovery(dock,native.Id);
        DockInput(dock);

        SendMessage(dock,0x8028,new IntPtr(2),IntPtr.Zero);Pump(500);s=State();IntPtr options=new IntPtr(Num(s,"options"));Check(options!=IntPtr.Zero&&IsWindowVisible(options),"native settings open");Shot("settings",options);SendMessage(options,0x10,IntPtr.Zero,IntPtr.Zero);
        SendMessage(dock,0x8028,new IntPtr(4),IntPtr.Zero);Pump(600);s=State();IntPtr stack=new IntPtr(Num(s,"stack"));Check(stack!=IntPtr.Zero&&IsWindowVisible(stack),"folder stack opens without Electron");Shot("stack",stack);SendMessage(stack,0x10,IntPtr.Zero,IntPtr.Zero);
        fixture=new Form {Text="Vault shell fixture native regression",Width=850,Height=550,StartPosition=FormStartPosition.CenterScreen,BackColor=Color.FromArgb(221,240,253)};
        fixture.Controls.Add(new Label {Text="Native Window → Dock",Left=40,Top=40,AutoSize=true,Font=new Font("Segoe UI",28),ForeColor=Color.FromArgb(44,104,153)});
        fixture.Show();ShowWindow(fixture.Handle,5);fixture.Activate();SetForegroundWindow(fixture.Handle);Pump(700);
        SendMessage(dock,0x8028,new IntPtr(3),IntPtr.Zero);Pump(300);
        Check(IsWindowVisible(fixture.Handle),"fixture is actually visible before capture");PostMessage(dock,0x8004,new IntPtr(1),fixture.Handle);Pump(100);Shot("minimize-frame",fixture.Handle);Pump(600);Check(IsIconic(fixture.Handle),"minimize transitions real native window");
        PostMessage(dock,0x8004,new IntPtr(2),fixture.Handle);Pump(700);Check(!IsIconic(fixture.Handle)&&IsWindowVisible(fixture.Handle),"reverse genie restores same native window");
        SendMessage(dock,0x8028,new IntPtr(3),IntPtr.Zero);Pump(100);s=State();Check(Num(s,"animations")>=2,"both animations use native renderer");
        var originalBounds=fixture.Bounds;var work=Screen.PrimaryScreen.WorkingArea;
        for(int side=0;side<2;++side){
            fixture.Bounds=new Rectangle(side==0?work.Left:work.Left+work.Width/2,work.Top,work.Width/2,work.Height);fixture.Activate();SetForegroundWindow(fixture.Handle);Pump(150);
            // Capture runs asynchronously behind system-helper work. Observe
            // completion rather than requiring it to fit in one animation's
            // duration; direction remains available after the last frame.
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);long beforeSideAnimation=Num(State(),"animations");
            PostMessage(dock,0x8004,new IntPtr(1),fixture.Handle);bool observed=false;
            for(int i=0;i<80;++i){Pump(25);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);var state=State();if(Num(state,"animations")>beforeSideAnimation){observed=(string)state["animationDirection"]==(side==0?"left":"right");break;}}
            Check(observed,side==0?"left half window uses the left genie direction":"right half window uses the right genie direction");Pump(600);
            PostMessage(dock,0x8004,new IntPtr(2),fixture.Handle);Pump(800);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);
            Check(!IsIconic(fixture.Handle)&&(string)State()["animationDirection"]==(side==0?"left":"right"),"restoring uses the same side and leaves a usable real window");
        }
        ShowWindow(fixture.Handle,3);Pump(120);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);long beforeMaximizeAnimation=Num(State(),"animations");PostMessage(dock,0x8004,new IntPtr(1),fixture.Handle);bool down=false;for(int i=0;i<80;i++){Pump(25);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);var current=State();if(Num(current,"animations")>beforeMaximizeAnimation){down=(string)current["animationDirection"]=="down";break;}}Check(down,"maximized window contracts downward toward the Dock");Pump(500);PostMessage(dock,0x8004,new IntPtr(2),fixture.Handle);Pump(800);ShowWindow(fixture.Handle,9);fixture.Bounds=originalBounds;
        NotificationSurface(dock,fixture.Handle);
        SendMessage(dock,0x8028,new IntPtr(3),IntPtr.Zero);Pump(180);SendMessage(dock,0x8028,new IntPtr(7),fixture.Handle);Pump(80);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();Check(Num(s,"thumbnails")>0,"DWM preview registers real native thumbnail");Shot("preview",new IntPtr(Num(s,"preview")));bool closeRequested=false;fixture.FormClosing+=(sender,e)=>{closeRequested=true;e.Cancel=true;};PostMessage(dock,0x8004,new IntPtr(3),fixture.Handle);Pump(200);Check(closeRequested&&!fixture.IsDisposed,"close respects application cancellation and never kills process");
        SendMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);Pump(300);Check(native.WaitForExit(10000),"native exits and closes its helper");
        OpeningRecovery(args.Length>1?args[1]:Path.Combine(root,"app","bin","DesktopVault.exe"));
        File.WriteAllText(Path.Combine(dir,"results.json"),"{\"passed\":"+passed+",\"failed\":0}");return 0;
    }catch(Exception e){File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;}finally{foreach(var testApp in Process.GetProcessesByName("NativeOpening")){try{if(testApp.MainModule.FileName==Path.Combine(root,"data","tmp","NativeOpening.exe")){testApp.CloseMainWindow();testApp.WaitForExit(3000);}}catch{}}SetCursorPos(original.X,original.Y);if(opening!=null&&!opening.HasExited){opening.Refresh();PostMessage(opening.MainWindowHandle,0x10,IntPtr.Zero,IntPtr.Zero);opening.WaitForExit(3000);}if(fixture!=null)fixture.Dispose();if(native!=null&&!native.HasExited){var s=State();SendMessage(new IntPtr(Num(s,"dock")),0x8028,new IntPtr(9),IntPtr.Zero);native.WaitForExit(5000);}}}
}
