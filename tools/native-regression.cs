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
    [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
    [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int cmd);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p,IntPtr after,string cls,string title);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr SendText(IntPtr h,uint msg,IntPtr w,string text);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h,uint affinity);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h,out uint affinity);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd,System.Text.StringBuilder name,int length);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
    [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    static string root,dir;static int passed;static JavaScriptSerializer json=new JavaScriptSerializer();
    static void Pump(int ms){var watch=Stopwatch.StartNew();while(watch.ElapsedMilliseconds<ms){Application.DoEvents();Thread.Sleep(4);}}
    static bool AnimationSettled(IntPtr dock,IntPtr hwnd,bool minimized){
        var watch=Stopwatch.StartNew();
        while(watch.ElapsedMilliseconds<5000){
            Pump(30);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);var state=State();
            if(IsIconic(hwnd)==minimized&&state.ContainsKey("animationActive")&&!(bool)state["animationActive"]&&!(bool)state["capturePending"])return true;
        }
        return false;
    }
    static Dictionary<string,object> State(){try{return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));}catch{return new Dictionary<string,object>();}}
    static long Num(Dictionary<string,object>s,string k){return s.ContainsKey(k)?Convert.ToInt64(s[k]):0;}
    static void Check(bool result,string label){File.AppendAllText(Path.Combine(dir,"checks.txt"),(result?"PASS ":"FAIL ")+label+Environment.NewLine);if(!result)throw new Exception(label);passed++;}
    static void Shot(string name,IntPtr hwnd){Rect r;GetWindowRect(hwnd,out r);int w=r.R-r.L,h=r.B-r.T;if(w<1||h<1)return;using(var b=new Bitmap(w,h)){using(var g=Graphics.FromImage(b))g.CopyFromScreen(r.L,r.T,0,0,new Size(w,h));b.Save(Path.Combine(dir,name+".png"));}}
    static void GrantLaunchInput(int nativePid,Action action=null){
        // A real Dock click grants Windows foreground activation rights. The
        // inspect message runs from a hidden harness, so establish them first.
        using(var anchor=new Form{Text="Vault shell fixture launch input",TopMost=true,Width=260,Height=150,StartPosition=FormStartPosition.CenterScreen}){
            anchor.Show();ShowWindow(anchor.Handle,5);
            var work=Screen.PrimaryScreen.WorkingArea;
            var point=new Point();
            bool hit=false;
            foreach(var x in new[]{work.Left+36,work.Right-anchor.Width-36}){
                SetWindowPos(anchor.Handle,new IntPtr(-1),x,work.Top+100,0,0,0x41);Pump(80);
                var client=anchor.PointToScreen(new System.Drawing.Point(55,40));point=new Point{X=client.X,Y=client.Y};
                SetCursorPos(point.X,point.Y);Pump(40);
                if(WindowFromPoint(point)==anchor.Handle){hit=true;break;}
            }
            if(!hit)throw new Exception("Launch input fixture is occluded");
            mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);Pump(45);
            if(GetForegroundWindow()!=anchor.Handle||!AllowSetForegroundWindow(nativePid))throw new Exception("Could not grant the safe Dock foreground activation");
            if(action!=null)action();
        }
    }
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
            using(var card=new Form{FormBorderStyle=FormBorderStyle.None,TopMost=true,StartPosition=FormStartPosition.Manual,
                Bounds=new Rectangle(icon.X-100,icon.Y-80,200,160),BackColor=Color.White}){
                SetCursorPos(upper.X,upper.Y);
                card.Show();SetWindowPos(card.Handle,new IntPtr(-1),0,0,0,0,0x13);
                Check(WindowFromPoint(icon)==card.Handle,"the test card actually covers the Dock hit point");
                SetCursorPos(icon.X,icon.Y);
                // Poll for the Dock's periodic topmost repair instead of assuming a
                // fixed 950 ms is always enough under CPU/GPU load.
                var raiseWait=Stopwatch.StartNew();
                while(raiseWait.ElapsedMilliseconds<3000&&!(IsWindowVisible(dock)&&WindowFromPoint(icon)==dock)){Pump(15);}
                var finalUnder=WindowFromPoint(icon);
                Check(IsWindowVisible(dock)&&finalUnder==dock,"a covered Dock again receives input under the pointer (occluding="+finalUnder+", visible="+IsWindowVisible(dock)+")");
                card.Close();Pump(300);
            }
        }
    }
    const uint FixtureAppearances=0x8141, FixtureLayeredChanges=0x8142;
    static IntPtr DockAnimationWindow(int nativePid){
        IntPtr window=IntPtr.Zero;
        while((window=FindWindowEx(IntPtr.Zero,window,"DesktopVault.Native","桌面仓库 · 窗口动画"))!=IntPtr.Zero){
            uint owner;GetWindowThreadProcessId(window,out owner);
            if(owner==nativePid&&IsWindowVisible(window))return window;
        }
        return IntPtr.Zero;
    }
    static bool DockAnimationVisible(int nativePid){return DockAnimationWindow(nativePid)!=IntPtr.Zero;}
    static readonly List<Process> launchedFixtures=new List<Process>();
    static void CloseOpeningFixtures(){
        foreach(var process in launchedFixtures){
            try{
                if(process.HasExited)continue;
                // An inactive/minimized process can have a zero MainWindowHandle.
                IntPtr h=IntPtr.Zero;
                while((h=FindWindowEx(IntPtr.Zero,h,null,"Vault shell fixture opening"))!=IntPtr.Zero){
                    uint owner;GetWindowThreadProcessId(h,out owner);if(owner==process.Id)PostMessage(h,0x10,IntPtr.Zero,IntPtr.Zero);
                }
                if(!process.WaitForExit(2500)){process.Kill();process.WaitForExit(1500);}
            }catch(InvalidOperationException){}
            finally{process.Dispose();}
        }
    }
    static void StopSafeDock(Process native,IntPtr dock){
        if(native!=null&&!native.HasExited){
            uint pid;GetWindowThreadProcessId(dock,out pid);
            if(pid==native.Id)PostMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);
            if(!native.WaitForExit(5000)){
                native.Kill();native.WaitForExit(1500);
            }
        }
    }
    static bool GenieShowsFixture(IntPtr flight,string sample){
        Rect r;if(!GetWindowRect(flight,out r)||r.R<=r.L||r.B<=r.T)return false;
        using(var shot=new Bitmap(r.R-r.L,r.B-r.T)){
            using(var g=Graphics.FromImage(shot))g.CopyFromScreen(r.L,r.T,0,0,shot.Size);
            using(var reduced=new Bitmap(shot,100,80)){
                reduced.Save(Path.Combine(dir,sample+".png"));
                int rows=0;
                for(int y=0;y<reduced.Height;y+=2){
                    int gold=0,violet=0;
                    for(int x=0;x<reduced.Width;x++){
                        var p=reduced.GetPixel(x,y);
                        if(p.R>220&&p.G>175&&p.G<240&&p.B<50)gold++;
                        else if(gold>=4&&p.R>105&&p.R<185&&p.G<40&&p.B>160)violet++;
                    }
                    if(violet>=4&&++rows>=3)return true;
                }
            }
        }
        return false;
    }
    static Process LaunchAndObserve(IntPtr dock,int nativePid,bool splash,bool printable=false){
        GrantLaunchInput(nativePid);
        string executable=printable?"NativeOpeningPrintable.exe":"NativeOpening.exe";
        var existing=new HashSet<int>();
        foreach(var running in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(executable))){existing.Add(running.Id);running.Dispose();}
        SendMessage(dock,0x8028,new IntPtr(splash?17:16),new IntPtr(printable?1:0));
        var elapsed=Stopwatch.StartNew();
        long firstShow=-1;
        IntPtr main=IntPtr.Zero;Process process=null;
        bool sawSplash=false,overlay=false,realFrame=false,lateOverlay=false,disappeared=false,sawMinimized=false;
        while(elapsed.ElapsedMilliseconds<6500 && (firstShow<0 || elapsed.ElapsedMilliseconds-firstShow<1100)){
            sawSplash|=IsWindowVisible(FindWindowEx(IntPtr.Zero,IntPtr.Zero,null,"Vault shell fixture splash"));
            var flight=DockAnimationWindow(nativePid);overlay|=flight!=IntPtr.Zero;
            IntPtr current=IntPtr.Zero;
            while((current=FindWindowEx(IntPtr.Zero,current,null,"Vault shell fixture opening"))!=IntPtr.Zero){
                uint owner;GetWindowThreadProcessId(current,out owner);
                if(existing.Contains((int)owner))continue;
                if(process!=null){if(owner==process.Id)break;continue;}
                using(var candidate=Process.GetProcessById((int)owner)){
                    if(!string.Equals(candidate.MainModule.FileName,Path.Combine(root,"data","tmp",executable),StringComparison.OrdinalIgnoreCase))continue;
                    process=Process.GetProcessById((int)owner);launchedFixtures.Add(process);break;
                }
            }
            if(current!=IntPtr.Zero&&IsIconic(current))sawMinimized=true;
            if(flight!=IntPtr.Zero){
                if(firstShow>=0)lateOverlay=true;
                else if(!realFrame&&IsIconic(current)&&GenieShowsFixture(flight,"cold-launch-frame")&&IsIconic(current))realFrame=true;
            }
            if(current!=IntPtr.Zero&&IsWindowVisible(current)&&!IsIconic(current)){
                if(firstShow<0){main=current;firstShow=elapsed.ElapsedMilliseconds;}
                else if(current!=main)disappeared=true;
                if(flight!=IntPtr.Zero&&IsWindowVisible(flight))lateOverlay=true;
            }else if(firstShow>=0)disappeared=true;
            Pump(3);
        }
        Check(firstShow>=0&&!disappeared,"launched main window stays presented after its first show");
        if(splash)Check(sawSplash,"wrapper shows its splash before yielding to the main window");
        Check(process!=null,"launch reached the requested disposable fixture "+executable);
        if(splash)Check(!overlay,"handoff from a launcher to its splash and child window uses direct presentation");
        else if(printable){
            var cls=new System.Text.StringBuilder(256);GetClassName(main,cls,cls.Capacity);
            uint affinity;bool readable=GetWindowDisplayAffinity(main,out affinity);
            Check(realFrame,"first launch of an application offering its content animates both colors (minimized="+sawMinimized+", animation="+overlay+", class="+cls+
                ", affinity="+readable+"/"+affinity+", DWM frames="+SendMessage(main,0x8146,IntPtr.Zero,IntPtr.Zero)+")");
        }
        else Check(!overlay||realFrame,"an ordinary application opens directly when its first frame is unavailable, and any animated frame contains its actual colors");
        Check(!lateOverlay&&SendMessage(main,FixtureAppearances,IntPtr.Zero,IntPtr.Zero).ToInt32()==1&&
            SendMessage(main,FixtureLayeredChanges,IntPtr.Zero,IntPtr.Zero)==IntPtr.Zero,"cold launch presents its real window once with no later overlay or transparency change");
        return process;
    }
    static void CheckVisibleFocus(IntPtr dock,int nativePid,IntPtr target){
        long before=SendMessage(target,FixtureAppearances,IntPtr.Zero,IntPtr.Zero).ToInt64();
        GrantLaunchInput(nativePid,delegate{
            Check(GetForegroundWindow()!=target,"a separate fixture starts in front of the already-visible target");
            SendMessage(dock,0x8004,new IntPtr(2),target);
        });
        bool overlay=false;
        for(var elapsed=Stopwatch.StartNew();elapsed.ElapsedMilliseconds<900;){
            overlay|=DockAnimationVisible(nativePid);Pump(10);
        }
        Check(GetForegroundWindow()==target&&IsWindowVisible(target)&&!IsIconic(target),"selecting a visible window gives it foreground focus");
        Check(!overlay&&SendMessage(target,FixtureAppearances,IntPtr.Zero,IntPtr.Zero).ToInt64()==before&&
            SendMessage(target,FixtureLayeredChanges,IntPtr.Zero,IntPtr.Zero)==IntPtr.Zero,"focusing an open window leaves its first presentation uninterrupted");
    }
    static void CheckRestoreOrder(IntPtr dock,int nativePid,IntPtr target,string scenario,bool animate=true){
        Check(IsIconic(target),scenario+" starts minimized");
        PostMessage(dock,0x8004,new IntPtr(2),target);
        bool overlaySeen=false,realFrame=false,overlap=false;
        long shown=-1;
        var elapsed=Stopwatch.StartNew();
        while(elapsed.ElapsedMilliseconds<5000 && (shown<0||elapsed.ElapsedMilliseconds-shown<600)){
            var flight=DockAnimationWindow(nativePid);bool overlay=flight!=IntPtr.Zero;overlaySeen|=overlay;
            if(IsIconic(target)){
                if(overlay&&!realFrame&&GenieShowsFixture(flight,scenario+"-frame")&&IsIconic(target))realFrame=true;
            }
            else if(IsWindowVisible(target)){
                if(shown<0)shown=elapsed.ElapsedMilliseconds;
                if(overlay&&DockAnimationVisible(nativePid))overlap=true;
            }
            Pump(3);
        }
        Check(animate?realFrame:!overlaySeen,scenario+(animate?" animates the source pixels while the actual window stays minimized":" restores directly without a synthetic frame"));
        Check(shown>=0&&!overlap&&!IsIconic(target)&&IsWindowVisible(target),scenario+" hands off to the real window without repainting it as an overlay");
    }
    static void LegacyOpeningRecovery(IntPtr dock,Process native){
        using(var fixture=new Form{Text="Vault shell fixture legacy recovery",Width=300,Height=180})
        using(var clean=new EventWaitHandle(true,EventResetMode.ManualReset,"Local\\DesktopVault.Native.Clean."+native.Id)){
            fixture.Show();ShowWindow(fixture.Handle,5);
            int exStyle=GetWindowLong(fixture.Handle,-20);
            var record=Path.Combine(root,"data","tmp","native-opening-"+native.Id+".json");
            fixture.Opacity=.25;
            try{
                File.WriteAllText(record,json.Serialize(new{hwnd=fixture.Handle.ToInt64(),pid=Process.GetCurrentProcess().Id,ex=exStyle,transition=false}));
                using(var guard=Process.Start(new ProcessStartInfo(native.MainModule.FileName,"--watchdog "+native.Id+" --root \""+root+"\""){UseShellExecute=false,CreateNoWindow=true})){
                    SendMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);
                    for(int i=0;i<200&&!guard.HasExited;i++)Pump(40);
                    Check(native.HasExited&&guard.HasExited,"safe Dock exits and watchdog finishes after an upgrade-era recovery record");
                }
                Check(GetWindowLong(fixture.Handle,-20)==exStyle&&!File.Exists(record),"watchdog restores a disposable legacy masked window and consumes its record");
            }finally{if(File.Exists(record))File.Delete(record);}
        }
    }
    static void NotificationSurface(IntPtr dock,IntPtr target) {
        string file=Path.Combine(root,"data","tmp","native-notification-fixture.json");
        long stamp=(DateTime.UtcNow.Ticks-621355968000000000L)/10000;
        var notice=new Dictionary<string,object>{{"at",stamp},{"seq",1},{"app","测试消息"},{"title","有新消息"},{"body","点击查看未读消息。"},{"exe",Process.GetCurrentProcess().MainModule.FileName},{"pid",Process.GetCurrentProcess().Id},{"hwnd",target.ToInt64()},{"source","shell-attention"}};
        Action deliver=()=>{File.WriteAllText(file,json.Serialize(new Dictionary<string,object>{{"notices",new object[]{notice}},{"next",notice["at"]}}),new System.Text.UTF8Encoding(false));SendMessage(dock,0x8028,new IntPtr(20),IntPtr.Zero);};
        try {
            // Synthetic notices use this test process as the source app. Keep its
            // fixture window minimized so arrivals model background messages.
            ShowWindow(target,6);Pump(250);
            foreach(string source in new[]{"shell-attention","popup-attention","tray-attention"}){
                notice["source"]=source;notice["at"]=++stamp;deliver();
                Check(Num(State(),"notificationCount")==0,"legacy "+source+" without an unread count cannot open a card");
            }
            notice["source"]="unread-tooltip";notice["at"]=++stamp;deliver();
            var state=State();IntPtr panel=new IntPtr(Num(state,"notificationWindow"));
            Check(Num(state,"notificationCount")==1&&IsWindowVisible(panel),"an explicit unread notification displays its card immediately");
            Check((bool)state["notificationUnread"]&&Num(state,"notificationUnreadCount")==1&&Num(state,"notificationCards")==1&&Num(state,"notificationDismissed")==0,"a new notification is unread, owns one live card and starts the unread count at 1");
            Rect r;GetWindowRect(panel,out r);var screen=Screen.PrimaryScreen.Bounds;
            Check(r.R<=screen.Right&&r.L>screen.Left+screen.Width/2&&r.T>=screen.Top&&r.T<screen.Top+120,"notification card stays at the upper right below the menu bar");
            Pump(6200);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);
            Check(IsWindowVisible(panel)&&Num(State(),"notificationCount")==1&&Num(State(),"notificationCards")==1,"notification remains visible after the usual popup timeout");
            notice["at"]=++stamp;notice["source"]="popup";notice["title"]="测试联系人";notice["body"]="这是一条独立测试通知，没有发送聊天消息。";deliver();
            state=State();
            Check(Num(state,"notificationCount")==1&&(string)state["notificationLatestSource"]=="popup"&&(bool)state["notificationUnread"]&&Num(state,"notificationCards")==1,"detailed message upgrades the existing attention card instead of duplicating it");
            deliver();state=State();Check(Num(state,"notificationCount")==1&&Num(state,"notificationCards")==1,"replayed helper batch does not duplicate the pending card");
            Shot("notification",panel);ShowWindow(target,6);Pump(750);SendMessage(dock,0x8028,new IntPtr(3),IntPtr.Zero);Pump(250);
            double scale=GetDpiForWindow(panel)/96.0;
            // Click the row's own X: the card folds away but the notice stays pending/unread.
            int closeX=(int)((r.R-r.L)-25*scale),closeY=(int)(50*scale);
            SendMessage(panel,0x202,IntPtr.Zero,new IntPtr(closeX|(closeY<<16)));Pump(300);
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);
            state=State();
            Check(Num(state,"notificationCount")==1&&Num(state,"notificationDismissed")==1&&Num(state,"notificationCards")==0&&(bool)state["notificationUnread"]&&Num(state,"notificationUnreadCount")==1,"closing the card with X keeps it hidden as unread pending history so the top bar keeps its red dot and the number 1");
            Check(!IsWindowVisible(panel),"closing the last card with X hides only the transient card surface");
            // Same application sends again: a finished WeChat blink episode is a new message.
            notice["source"]="wechat-blink";notice["title"]="微信有新消息";notice["body"]="点击查看未读消息。";notice["at"]=++stamp;deliver();
            state=State();panel=new IntPtr(Num(state,"notificationWindow"));
            Check(Num(state,"notificationCount")==1&&Num(state,"notificationCards")==1&&(bool)state["notificationUnread"]&&Num(state,"notificationUnreadCount")==2&&(string)state["notificationLatestSource"]=="wechat-blink","a new WeChat blink episode reopens the X-dismissed row as unread and advances the unread count from 1 to 2");
            Check(panel!=IntPtr.Zero&&IsWindowVisible(panel),"a second message from the same application shows its card again");
            Shot("notification-reopened",panel);GetWindowRect(panel,out r);scale=GetDpiForWindow(panel)/96.0;
            // Close the second alert with X too: it must stay hidden and the retained count becomes 2.
            closeX=(int)((r.R-r.L)-25*scale);closeY=(int)(50*scale);
            SendMessage(panel,0x202,IntPtr.Zero,new IntPtr(closeX|(closeY<<16)));Pump(300);
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);state=State();
            Check(Num(state,"notificationCount")==1&&Num(state,"notificationDismissed")==1&&Num(state,"notificationCards")==0&&(bool)state["notificationUnread"]&&Num(state,"notificationUnreadCount")==2&&!IsWindowVisible(panel),"closing the reopened card hides it again and leaves the top bar showing the retained count 2");
            Pump(3300);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);state=State();
            Check(!IsWindowVisible(panel)&&Num(state,"notificationCards")==0&&(bool)state["notificationUnread"]&&Num(state,"notificationUnreadCount")==2,"the closed card stays closed while unread instead of auto-reopening as a reminder");
            // A third genuinely new message (taskbar HSHELL_FLASH burst while the
            // tray icon is still blinking) pops again and advances 2 -> 3.
            notice["source"]="wechat-flash";notice["title"]="微信有新消息";notice["body"]="点击查看未读消息。";notice["at"]=++stamp;deliver();
            state=State();panel=new IntPtr(Num(state,"notificationWindow"));
            Check(Num(state,"notificationCount")==1&&Num(state,"notificationCards")==1&&IsWindowVisible(panel)&&(bool)state["notificationUnread"]&&Num(state,"notificationUnreadCount")==3&&(string)state["notificationLatestSource"]=="wechat-flash","a third new taskbar-flash message shows the card again and advances the retained unread count from 2 to 3");
            GetWindowRect(panel,out r);scale=GetDpiForWindow(panel)/96.0;
            SendMessage(panel,0x202,IntPtr.Zero,new IntPtr((int)(100*scale)|((int)(90*scale)<<16)));Pump(750);
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);
            state=State();
            Check(!IsIconic(target)&&IsWindowVisible(target),"clicking the card activates its original application window");
            Check(Num(state,"notificationCount")==0&&!(bool)state["notificationUnread"]&&Num(state,"notificationUnreadCount")==0&&!IsWindowVisible(panel),"opening the card consumes the aggregated notice and clears the unread count and indicator");
            // Leave the synthetic target app again so later notices model a message
            // arriving while the source application is in the background.
            ShowWindow(target,6);Pump(250);
            notice["source"]="popup";notice["title"]="另一条提醒";notice["body"]="用于验证关闭后的未读状态。";notice["at"]=++stamp;deliver();
            state=State();panel=new IntPtr(Num(state,"notificationWindow"));GetWindowRect(panel,out r);scale=GetDpiForWindow(panel)/96.0;
            closeX=(int)((r.R-r.L)-25*scale);closeY=(int)(50*scale);
            SendMessage(panel,0x202,IntPtr.Zero,new IntPtr(closeX|(closeY<<16)));Pump(300);state=State();
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);state=State();
            Check(Num(state,"notificationCount")==1&&Num(state,"notificationDismissed")==1&&(bool)state["notificationUnread"]&&!IsWindowVisible(panel),"a detailed card closed with X is also retained as unread");
            // Generic attention without a numeric count must reopen too; badge-state sync is tested separately below.
            notice["source"]="unread-tooltip";notice["title"]="测试联系人有新消息";notice["body"]="点击查看未读消息。";notice["at"]=++stamp;deliver();
            state=State();
            Check(Num(state,"notificationCount")==1&&Num(state,"notificationCards")==1&&IsWindowVisible(panel)&&(bool)state["notificationUnread"]&&(string)state["notificationLatestSource"]=="unread-tooltip","a fresh generic attention episode reopens a dismissed card even without a numeric unread count");
            // Dismiss one row, then let a different detailed notice arrive: hidden history stays and the new row is shown.
            GetWindowRect(panel,out r);scale=GetDpiForWindow(panel)/96.0;closeX=(int)((r.R-r.L)-25*scale);closeY=(int)(50*scale);
            SendMessage(panel,0x202,IntPtr.Zero,new IntPtr(closeX|(closeY<<16)));Pump(250);
            notice["source"]="popup";notice["title"]="另一条提醒";notice["body"]="用于验证清空混合状态。";notice["at"]=++stamp;deliver();
            state=State();panel=new IntPtr(Num(state,"notificationWindow"));
            Check(Num(state,"notificationCount")==1&&Num(state,"notificationCards")==1&&IsWindowVisible(panel)&&(bool)state["notificationUnread"],"a detailed popup replaces the dismissed generic attention row with a visible unread card");
            GetWindowRect(panel,out r);scale=GetDpiForWindow(panel)/96.0;closeX=(int)((r.R-r.L)-25*scale);closeY=(int)(50*scale);
            SendMessage(panel,0x202,IntPtr.Zero,new IntPtr(closeX|(closeY<<16)));Pump(250);
            notice["at"]=++stamp;notice["title"]="第三条提醒";notice["body"]="用于验证清空全部按钮。";deliver();
            state=State();panel=new IntPtr(Num(state,"notificationWindow"));
            Check(Num(state,"notificationCount")==2&&Num(state,"notificationDismissed")==1&&Num(state,"notificationCards")==1&&IsWindowVisible(panel),"a distinct new notice keeps X-dismissed history and shows a separate card");
            GetWindowRect(panel,out r);scale=GetDpiForWindow(panel)/96.0;
            SendMessage(panel,0x202,IntPtr.Zero,new IntPtr((int)((r.R-r.L)-25*scale)|((int)(18*scale)<<16)));Pump(300);state=State();
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);state=State();
            Check(Num(state,"notificationCount")==2&&Num(state,"notificationCards")==0&&Num(state,"notificationDismissed")==2&&(bool)state["notificationUnread"]&&!IsWindowVisible(panel),"the corner-card header X collapses the whole live stack but keeps every notice pending and unread");
            IntPtr top=new IntPtr(Num(state,"topbar"));double topScale=GetDpiForWindow(top)/96.0;
            int noticeHitX=(int)(Num(state,"noticeHitX")*topScale),noticeHitY=(int)(Num(state,"noticeHitY")*topScale);
            SendMessage(top,0x202,IntPtr.Zero,new IntPtr(noticeHitX|(noticeHitY<<16)));Pump(500);
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);state=State();IntPtr center=new IntPtr(Num(state,"notificationCenterWindow"));
            Check((bool)state["notificationCenterOpen"]&&center!=IntPtr.Zero&&IsWindowVisible(center),"the unread top-bar notification counter opens the center with the collapsed notices still in history");
            double centerScale=GetDpiForWindow(center)/96.0;
            int clearX=(int)(102*centerScale),clearY=(int)(521*centerScale);
            SendMessage(center,0x202,IntPtr.Zero,new IntPtr(clearX|(clearY<<16)));Pump(350);
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);state=State();
            Check(Num(state,"notificationCount")==0&&Num(state,"notificationCards")==0&&Num(state,"notificationDismissed")==0&&!(bool)state["notificationUnread"],"the notification center clear-all button is the explicit action that removes pending unread history and clears the indicator");
        } finally {if(File.Exists(file))File.Delete(file);}
    }
    sealed class PreviewForm : Form {
        public int CloseCommands;
        public bool SwapColors;
        protected override void OnPaint(PaintEventArgs e){
            int middle=ClientSize.Width/2;
            e.Graphics.FillRectangle(SwapColors?Brushes.DarkViolet:Brushes.Gold,0,0,middle,ClientSize.Height);
            e.Graphics.FillRectangle(SwapColors?Brushes.Gold:Brushes.DarkViolet,middle,0,ClientSize.Width-middle,ClientSize.Height);
        }
        protected override void WndProc(ref Message msg){
            if(msg.Msg==0x0112&&(msg.WParam.ToInt64()&0xfff0)==0xf060)CloseCommands++;
            base.WndProc(ref msg);
        }
    }
    static IntPtr HoverFixturePreview(IntPtr dock,int expectedWindows=1){
        Rect dockRect;GetWindowRect(dock,out dockRect);
        string fixturePath=Application.ExecutablePath;
        var elapsed=Stopwatch.StartNew();
        string last="not sampled";
        while(elapsed.ElapsedMilliseconds<6000){
            if(!SetCursorPos((dockRect.L+dockRect.R)/2,dockRect.B-1))throw new Exception("Cannot position the cursor on the Dock edge");
            Pump(160);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);var state=State();
            Point actual;GetCursorPos(out actual);
            last="pointer="+actual.X+","+actual.Y+" reveal="+json.Serialize(state.ContainsKey("displays")?state["displays"]:null)
                +" visible="+(state.ContainsKey("dockVisible")?state["dockVisible"]:null)
                +" guard="+(state.ContainsKey("dockGuardRaisesLast")?state["dockGuardRaisesLast"]:null)+" keys="+state.Count;
            if(actual.X<(dockRect.L+dockRect.R)/2-1||actual.X>(dockRect.L+dockRect.R)/2+1||actual.Y<dockRect.B-4||actual.Y>=dockRect.B)continue;
            if(!state.ContainsKey("dockItems")||!state.ContainsKey("dockVisible")||!(bool)state["dockVisible"])continue;
            foreach(Dictionary<string,object> item in (System.Collections.IEnumerable)state["dockItems"]){
                if(!string.Equals((string)item["path"],fixturePath,StringComparison.OrdinalIgnoreCase)||Num(item,"windows")!=expectedWindows)continue;
                int x=dockRect.L+(int)Num(item,"hitX"),y=dockRect.T+(int)Num(item,"hitY");
                if(y>=dockRect.B||y<dockRect.T)break;
                if(!SetCursorPos(x,y)||!GetCursorPos(out actual)||actual.X!=x||actual.Y!=y)continue;
                Pump(750);
                SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);var hover=State();var preview=new IntPtr(Num(hover,"preview"));Rect bounds;
                // Hover lives on the display record, not at the top level.
                string icon="?";
                if(hover.ContainsKey("displays"))foreach(Dictionary<string,object> d in (System.Collections.IEnumerable)hover["displays"])
                    if(d.ContainsKey("hover")){icon=Convert.ToString(d["hover"]);break;}
                last="icon="+icon+" reveal="+json.Serialize(hover.ContainsKey("displays")?hover["displays"]:null)+" visible="+(hover.ContainsKey("dockVisible")?hover["dockVisible"]:null)+" preview="+preview+" pointer="+actual.X+","+actual.Y+" target="+x+","+y;
                if(IsWindowVisible(preview)&&GetWindowRect(preview,out bounds)&&bounds.R-bounds.L>=(expectedWindows*230-2)*GetDpiForWindow(preview)/96.0){
                    SetCursorPos((bounds.L+bounds.R)/2,bounds.T+15);
                    return preview;
                }
                break;
            }
        }
        File.WriteAllText(Path.Combine(dir,"hover-probe.txt"),last);
        throw new Exception("Hovering the fixture's Dock icon did not open its preview: "+last);
    }
    static bool CardHasFixtureColors(Bitmap image,int start,int cardWidth,bool swapped){
        int hits=0;
        for(int row=2;row<=4;row++)for(int column=2;column<=8;column+=2){
            var pixel=image.GetPixel(start+cardWidth*column/10,image.Height*row/6);
            var expected=(column<5)!=swapped?Color.Gold:Color.DarkViolet;
            if(Math.Abs(pixel.R-expected.R)<40&&Math.Abs(pixel.G-expected.G)<40&&Math.Abs(pixel.B-expected.B)<40)hits++;
        }
        return hits>=10;
    }
    static bool PreviewShowsFixture(IntPtr preview,bool swapped,string shot,bool grouped=false){
        // The two colors in this order distinguish the contents from a shell icon,
        // blank card or stale frame. Grouped windows can have either Z order.
        double scale=GetDpiForWindow(preview)/96.0;
        int cardWidth=(int)Math.Round(200*scale),spacing=(int)Math.Round(230*scale);
        int height=(int)Math.Round(100*scale);
        using(var image=new Bitmap(cardWidth+(grouped?spacing:0),height))
        using(var graphics=Graphics.FromImage(image)){
            for(var elapsed=Stopwatch.StartNew();elapsed.ElapsedMilliseconds<4000;){
                Rect bounds;if(!IsWindowVisible(preview)||!GetWindowRect(preview,out bounds))break;
                var center=new Point{X=bounds.L+(int)(115*scale),Y=bounds.T+(int)(95*scale)};
                // The installed Dock may also have received the physical hover. Read only
                // pixels from the candidate's preview, above any other topmost window.
                if(GetAncestor(WindowFromPoint(center),2)!=preview)SetWindowPos(preview,new IntPtr(-1),0,0,0,0,0x13);
                if(GetAncestor(WindowFromPoint(center),2)!=preview){Pump(65);continue;}
                graphics.CopyFromScreen(bounds.L+(int)(15*scale),bounds.T+(int)(45*scale),0,0,image.Size);
                bool matches=CardHasFixtureColors(image,0,cardWidth,swapped);
                if(grouped)matches=matches&&CardHasFixtureColors(image,spacing,cardWidth,!swapped)||
                    CardHasFixtureColors(image,0,cardWidth,!swapped)&&CardHasFixtureColors(image,spacing,cardWidth,swapped);
                if(matches){Shot(shot,preview);return true;}
                Pump(65);
            }
            image.Save(Path.Combine(dir,shot+"-missing.png"));return false;
        }
    }
    static void ClickPreviewClose(IntPtr preview){
        double scale=GetDpiForWindow(preview)/96.0;
        var point=new IntPtr((int)Math.Round(214*scale)|((int)Math.Round(16*scale)<<16));
        SendMessage(preview,0x0201,new IntPtr(1),point);
        SendMessage(preview,0x0202,IntPtr.Zero,point);
    }
    static bool PreviewReleased(IntPtr dock,IntPtr previous){
        for(int i=0;i<40;i++){
            Pump(25);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);
            var state=State();
            if(!IsWindow(previous)&&state.ContainsKey("thumbnails")&&Num(state,"preview")==0&&Num(state,"thumbnails")==0)return true;
        }
        return false;
    }
    static void PreviewLifecycle(IntPtr dock){
        var work=Screen.PrimaryScreen.WorkingArea;
        using(var form=new PreviewForm{Text="Vault shell fixture preview close",Width=550,Height=320,StartPosition=FormStartPosition.Manual,Location=new System.Drawing.Point(work.Left+24,work.Top+50)}){
            form.Show();IntPtr target=form.Handle;ShowWindow(target,5);form.Activate();Pump(100);bool cancel=true;int requests=0;
            form.FormClosing+=(sender,e)=>{requests++;e.Cancel=cancel;};
            foreach(var popup in new[]{new{op=12,key="trayPanel"},new{op=11,key="calendar"},new{op=10,key="controls"}}){
                SendMessage(dock,0x8028,new IntPtr(popup.op),IntPtr.Zero);
                var window=new IntPtr(Num(State(),popup.key));
                Check(IsWindowVisible(window),popup.key+" opens before the preview test");
                SendMessage(window,0x10,IntPtr.Zero,IntPtr.Zero);
                Check(!IsWindowVisible(window),popup.key+" closes without leaving a visible panel");
            }
            form.Activate();
            var preview=HoverFixturePreview(dock);
            Pump(380);
            SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);
            Check(IsWindowVisible(preview)&&Num(State(),"preview")==preview.ToInt64(),"preview survives pointer entry after tray, calendar and controls have closed");
            Check(PreviewShowsFixture(preview,false,"preview"),"hovering the Dock icon visibly presents both colored halves of the live application");
            form.SwapColors=true;form.Refresh();
            bool updated=PreviewShowsFixture(preview,true,"preview-updated");
            if(!updated&&!IsWindowVisible(preview)){
                // The transient host can disappear if another topmost window takes the
                // pointer between positioning and screen capture. Observe a source
                // change within a single visible host after re-entering the Dock.
                preview=HoverFixturePreview(dock);
                Check(PreviewShowsFixture(preview,true,"preview-reopened"),"reopening a released hover card shows the latest frame");
                form.SwapColors=false;form.Refresh();
                Check(PreviewShowsFixture(preview,false,"preview-updated-again"),"a live hover card updates its contents after re-entry");
                form.SwapColors=true;form.Refresh();
            }else Check(updated,"changing the visible source updates the pixels inside its open preview");
            ClickPreviewClose(preview);
            Check(PreviewReleased(dock,preview),"closing a live preview destroys its window and releases the DWM thumbnail");
            Check(form.CloseCommands==1&&requests==1&&IsWindowVisible(target),"preview close uses a single system close command and respects application cancellation");
            using(var other=new PreviewForm{Text="Vault shell fixture second preview",Bounds=new Rectangle(work.Left+80,work.Top+80,480,300),StartPosition=FormStartPosition.Manual}){
                other.Show();preview=HoverFixturePreview(dock,2);
                Check(PreviewShowsFixture(preview,true,"preview-group",true),"hovering a grouped application shows distinct live pixels for each window");
                other.Close();Check(PreviewReleased(dock,preview),"closing one grouped source retires its previous preview");
            }
            preview=HoverFixturePreview(dock);
            form.Hide();
            Check(PreviewReleased(dock,preview),"hiding a previewed source releases the preview even with the pointer inside it");
            form.Show();form.Refresh();SendMessage(dock,0x8004,new IntPtr(1),target);
            Check(AnimationSettled(dock,target,true),"fixture finishes minimizing through the Dock");
            preview=HoverFixturePreview(dock);
            Check(PreviewShowsFixture(preview,true,"preview-minimized")&&IsIconic(target),"minimized application preview visibly retains its contents while the source stays minimized");
            cancel=false;ClickPreviewClose(preview);
            Check(PreviewReleased(dock,preview)&&form.IsDisposed&&!IsWindow(target)&&requests==2&&form.CloseCommands==2,
                "preview close delivers the accepted request to the minimized source and releases both windows");
        }
    }
    [STAThread] static int Main(string[] args){root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data","tmp","native-regression");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");Process native=null,opening=null;Form fixture=null;IntPtr dock=IntPtr.Zero;Point original;GetCursorPos(out original);try{
        // EnableVisualStyles initializes WinForms' DPI state; request physical
        // pixel coordinates afterward so WinForms cannot reset our context.
        Application.EnableVisualStyles();
        if(!SetProcessDpiAwarenessContext(new IntPtr(-4))||GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext())!=2)
            throw new Exception("Cannot enable physical-pixel pointer routing for the regression harness");
        native=Process.Start(new ProcessStartInfo(args.Length>1?args[1]:Path.Combine(root,"app","bin","DesktopVault.exe"),"--safe"){UseShellExecute=false,CreateNoWindow=true});
        for(int i=0;i<150;i++){Pump(80);var state=State();if(Num(state,"pid")==native.Id&&Num(state,"catalog")>0){dock=new IntPtr(Num(state,"dock"));break;}}
        Check(dock!=IntPtr.Zero,"native initializes and scans desktop");
        if(Array.IndexOf(args,"--notifications-only")>=0){
            // Focused notification-card regression: no animation/tray prerequisites.
            fixture=new Form{Text="Vault shell fixture notification target",Width=520,Height=320,StartPosition=FormStartPosition.CenterScreen};
            fixture.Show();ShowWindow(fixture.Handle,5);fixture.Activate();Pump(300);
            NotificationSurface(dock,fixture.Handle);
            SendMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);
            Check(native.WaitForExit(10000),"notification regression exits and closes its helper");
            File.WriteAllText(Path.Combine(dir,"results.json"),"{\"passed\":"+passed+",\"failed\":0}");return 0;
        }
        if(Array.IndexOf(args,"--sequence-only")<0)PreviewLifecycle(dock);
        if(Array.IndexOf(args,"--preview-only")>=0){
            SendMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);
            Check(native.WaitForExit(10000),"preview regression exits and closes its helper");
            File.WriteAllText(Path.Combine(dir,"results.json"),"{\"passed\":"+passed+",\"failed\":0}");return 0;
        }
        opening=LaunchAndObserve(dock,native.Id,false,true);
        opening.CloseMainWindow();Check(opening.WaitForExit(3000),"printable first-launch fixture closes normally");
        opening=LaunchAndObserve(dock,native.Id,false);
        opening.Refresh();IntPtr opened=opening.MainWindowHandle;
        CheckVisibleFocus(dock,native.Id,opened);
        bool sourceReady=false;
        SetWindowPos(opened,new IntPtr(-1),0,0,0,0,0x13);
        for(var wait=Stopwatch.StartNew();wait.ElapsedMilliseconds<2500&&!sourceReady;){
            sourceReady=GenieShowsFixture(opened,"ordinary-first-paint");Pump(45);
        }
        SetWindowPos(opened,new IntPtr(-2),0,0,0,0,0x13);
        Check(sourceReady,"ordinary application has painted both source colors before its first minimize");
        ShowWindow(opened,6);Pump(700);SendMessage(dock,0x8028,new IntPtr(18),IntPtr.Zero);
        CheckRestoreOrder(dock,native.Id,opened,"uncached restore");
        Check(SendMessage(opened,FixtureAppearances,IntPtr.Zero,IntPtr.Zero).ToInt32()==2&&
            SendMessage(opened,FixtureLayeredChanges,IntPtr.Zero,IntPtr.Zero)==IntPtr.Zero,"the uncached restore adds exactly one presentation and keeps the real window style");
        SendMessage(opened,0x10,IntPtr.Zero,IntPtr.Zero);Check(opening.WaitForExit(3000),"temporary launched application closes normally");
        opening=LaunchAndObserve(dock,native.Id,true);opening.CloseMainWindow();Check(opening.WaitForExit(3000),"launcher child exits normally");
        using(var protectedForm=new Form{Text="Vault shell fixture protected capture",Width=540,Height=320}){
            protectedForm.Show();ShowWindow(protectedForm.Handle,5);Pump(100);
            Check(SetWindowDisplayAffinity(protectedForm.Handle,0x11),"protected fixture excludes its contents from recording");
            ShowWindow(protectedForm.Handle,6);Pump(700);SendMessage(dock,0x8028,new IntPtr(18),IntPtr.Zero);
            CheckRestoreOrder(dock,native.Id,protectedForm.Handle,"capture-excluded restore",false);
        }
        if(Array.IndexOf(args,"--sequence-only")>=0){
            LegacyOpeningRecovery(dock,native);
            File.WriteAllText(Path.Combine(dir,"results.json"),"{\"passed\":"+passed+",\"failed\":0}");return 0;
        }
        var initial=State();for(int i=0;i<40&&(!initial.ContainsKey("recycleQueryOk")||!(bool)initial["recycleQueryOk"]);i++){Pump(50);initial=State();}Check(initial.ContainsKey("recycleQueryOk")&&(bool)initial["recycleQueryOk"]&&Num(initial,"recycleItems")>=0,"recycle bin state is queried without changing its contents");Check(Num(initial,"recycleHitX")>0&&Num(initial,"recycleHitY")>0,"recycle bin has a Dock hit region");Check(Num(initial,"pins")==((System.Collections.ArrayList)json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","settings.json")))["dockPins"]).Count,"existing configured pins retained");Check(Num(initial,"catalog")>=100,"desktop catalog preserved");
        long animationsBefore=Num(State(),"animations");SendMessage(dock,0x8028,new IntPtr(1),IntPtr.Zero);Pump(1400);var s=State();IntPtr panel=new IntPtr(Num(s,"panel"));Check(panel!=IntPtr.Zero&&IsWindowVisible(panel),"native main panel opens");Check(Num(s,"animations")>animationsBefore,"panel opening flies from its Dock icon instead of cutting in");IntPtr edit=FindWindowEx(panel,IntPtr.Zero,"Edit",null);Check(edit!=IntPtr.Zero&&IsWindowVisible(edit),"native search field exists and is visible");SendText(edit,0xC,IntPtr.Zero,"native-search-no-match");Pump(120);SendMessage(dock,0x8028,new IntPtr(6),IntPtr.Zero);Check(Num(State(),"filtered")==0,"native search filters catalog");Shot("search",panel);SendText(edit,0xC,IntPtr.Zero,"");Pump(180);Shot("panel",panel);
        long openCount=Num(s,"animations");
        SendMessage(panel,0x10,IntPtr.Zero,IntPtr.Zero);Pump(90);
        SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();
        Check((bool)s["animationActive"]&&!IsWindowVisible(panel)&&Num(s,"animations")==openCount+1,"closing animates with the interactive panel hidden");
        SendMessage(dock,0x312,new IntPtr(1),IntPtr.Zero);Pump(650);
        SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();
        Check(!(bool)s["animationActive"]&&IsWindowVisible(panel)&&Num(s,"animations")==openCount+2,"hotkey reverses a closing flight and hands off once");
        Rect panelRect;GetWindowRect(panel,out panelRect);SetWindowPos(panel,new IntPtr(-1),0,0,0,0,0x13);SetForegroundWindow(panel);for(int i=0;i<30;i++){SetCursorPos(panelRect.L+(int)Num(s,"gridFirstX"),panelRect.T+(int)Num(s,"gridFirstY"));Pump(50);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();if(Convert.ToDouble(s["gridHoverMix"])>.9)break;}Check(Convert.ToDouble(s["gridHoverMix"])>.9,"warehouse icon enlarges smoothly on hover");Shot("warehouse-hover",panel);SetCursorPos(panelRect.L+90,panelRect.T+85);Pump(800);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);Check(Convert.ToDouble(State()["gridHoverMix"])<.02,"warehouse hover returns to rest after pointer leaves");
        SendMessage(dock,0x8028,new IntPtr(11),IntPtr.Zero);Pump(180);s=State();IntPtr calendar=new IntPtr(Num(s,"calendar"));Check(calendar!=IntPtr.Zero&&IsWindowVisible(calendar),"custom glass calendar opens");int month=(int)Num(s,"calendarMonth"),year=(int)Num(s,"calendarYear");SendMessage(dock,0x8028,new IntPtr(14),IntPtr.Zero);s=State();Check(Num(s,"calendarMonth")==month%12+1&&Num(s,"calendarYear")==year+(month==12?1:0),"calendar advances through month and year boundary");SendMessage(dock,0x8028,new IntPtr(15),IntPtr.Zero);Check(Num(State(),"calendarMonth")==month,"calendar navigates back");Shot("calendar",calendar);SendMessage(calendar,0x10,IntPtr.Zero,IntPtr.Zero);
        SendMessage(dock,0x8028,new IntPtr(10),IntPtr.Zero);Pump(200);s=State();IntPtr controls=new IntPtr(Num(s,"controls"));Check(controls!=IntPtr.Zero&&IsWindowVisible(controls),"custom control center opens");for(int i=0;i<80;i++){Pump(100);SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();if(s.ContainsKey("quickBusy")&&!(bool)s["quickBusy"])break;}Check(s.ContainsKey("quick")&&((Dictionary<string,object>)s["quick"]).ContainsKey("brightness"),"control center queries real brightness capability without changing it");Shot("control-center",controls);SendMessage(dock,0x8028,new IntPtr(13),IntPtr.Zero);Pump(160);Shot("wifi",controls);SendMessage(controls,0x10,IntPtr.Zero,IntPtr.Zero);
        SendMessage(dock,0x8028,new IntPtr(12),IntPtr.Zero);Pump(350);s=State();IntPtr trayPanel=new IntPtr(Num(s,"trayPanel"));Check(trayPanel!=IntPtr.Zero&&IsWindowVisible(trayPanel),"custom system tray opens without exposing taskbar");Shot("tray",trayPanel);
        SendMessage(dock,0x8028,new IntPtr(19),IntPtr.Zero);SendMessage(trayPanel,0x205,IntPtr.Zero,new IntPtr(50*3/2 | ((100*3/2)<<16)));Pump(60);
        SendMessage(trayPanel,6,IntPtr.Zero,IntPtr.Zero);Pump(80);Check(IsWindowVisible(trayPanel),"tray stays visible when its application menu takes focus");
        SendMessage(trayPanel,0x10,IntPtr.Zero,IntPtr.Zero);
        DockInput(dock);

        SendMessage(dock,0x8028,new IntPtr(2),IntPtr.Zero);Pump(500);s=State();IntPtr options=new IntPtr(Num(s,"options"));Check(options!=IntPtr.Zero&&IsWindowVisible(options),"native settings open");Shot("settings",options);SendMessage(options,0x10,IntPtr.Zero,IntPtr.Zero);
        SendMessage(dock,0x8028,new IntPtr(4),IntPtr.Zero);Pump(600);s=State();IntPtr stack=new IntPtr(Num(s,"stack"));Check(stack!=IntPtr.Zero&&IsWindowVisible(stack),"folder stack opens without Electron");Shot("stack",stack);SendMessage(stack,0x10,IntPtr.Zero,IntPtr.Zero);
        fixture=new PreviewForm {Text="Vault shell fixture native regression",Width=850,Height=550,StartPosition=FormStartPosition.CenterScreen};
        fixture.Controls.Add(new Label {Text="Native Window → Dock",Left=40,Top=40,AutoSize=true,Font=new Font("Segoe UI",28),ForeColor=Color.FromArgb(44,104,153)});
        fixture.Show();ShowWindow(fixture.Handle,5);fixture.Activate();SetForegroundWindow(fixture.Handle);Pump(700);
        SendMessage(dock,0x8028,new IntPtr(3),IntPtr.Zero);Pump(300);
        Check(IsWindowVisible(fixture.Handle),"fixture is actually visible before capture");PostMessage(dock,0x8004,new IntPtr(1),fixture.Handle);Pump(100);Shot("minimize-frame",fixture.Handle);Check(AnimationSettled(dock,fixture.Handle,true),"minimize transitions real native window");
        SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);s=State();
        Check(Num(s,"snapshotBytes")>0&&Num(s,"snapshotBytes")<=Num(s,"snapshotBudget")&&Num(s,"snapshotBudget")==16*1024*1024,"cached window shares a bounded 16 MiB snapshot budget");
        CheckRestoreOrder(dock,native.Id,fixture.Handle,"cached restore");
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
        LegacyOpeningRecovery(dock,native);
        File.WriteAllText(Path.Combine(dir,"results.json"),"{\"passed\":"+passed+",\"failed\":0}");return 0;
    }catch(Exception e){File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;}
    finally{
        CloseOpeningFixtures();
        SetCursorPos(original.X,original.Y);
        if(fixture!=null)fixture.Dispose();
        StopSafeDock(native,dock);
    }}
}
