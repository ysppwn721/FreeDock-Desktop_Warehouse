using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// End-to-end Shell lifecycle test. Owns one disposable maximized window and
// one normal native instance. Production rejects its requests without the env flag.
class NativeShellRegression : Form {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L,T,R,B; }
    delegate bool EnumProc(IntPtr h,IntPtr p);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h,int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb,IntPtr p);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder b,int n);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int a,out int value,int n);
    readonly string root,exe,output;
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    Process app;IntPtr dock;Point cursor;int passed,samples,overlaps,workChanges,frameChanges;
    Rect baselineFrame;System.Drawing.Rectangle baselineWork;
    bool observe;Dictionary<string,object> state;
    NativeShellRegression(string path,string binary){
        root=path;exe=binary;output=Path.Combine(root,"data","tmp","native-shell-regression");
        Directory.CreateDirectory(output);File.WriteAllText(Path.Combine(output,"checks.txt"),"");
        Text="Vault shell fixture native tray lifecycle";WindowState=FormWindowState.Maximized;
        BackColor=System.Drawing.Color.LightBlue;GetCursorPos(out cursor);
        Shown+=(s,e)=>BeginInvoke((MethodInvoker)Run);
    }
    static string Class(IntPtr h){var b=new StringBuilder(120);GetClassName(h,b,b.Capacity);return b.ToString();}
    static List<IntPtr> Bars(){uint shell;GetWindowThreadProcessId(GetShellWindow(),out shell);var bars=new List<IntPtr>();EnumWindows((h,p)=>{uint pid;GetWindowThreadProcessId(h,out pid);string c=Class(h);if(pid==shell&&(c=="Shell_TrayWnd"||c=="Shell_SecondaryTrayWnd"))bars.Add(h);return true;},IntPtr.Zero);return bars;}
    static IntPtr Flyout(){IntPtr found=IntPtr.Zero;EnumWindows((h,p)=>{string c=Class(h);if((c=="TopLevelWindowForOverflowXamlIsland"||c=="NotifyIconOverflowWindow")&&IsWindowVisible(h))found=h;return true;},IntPtr.Zero);return found;}
    static bool Onscreen(IntPtr h){if(!IsWindowVisible(h))return false;int cloak;DwmGetWindowAttribute(h,14,out cloak,4);if(cloak!=0)return false;Rect r;GetWindowRect(h,out r);var bounds=Screen.FromHandle(h).Bounds;var hit=System.Drawing.Rectangle.Intersect(bounds,System.Drawing.Rectangle.FromLTRB(r.L,r.T,r.R,r.B));return hit.Width>4&&hit.Height>4;}
    static bool AnyBar(){foreach(var h in Bars())if(Onscreen(h))return true;return false;}
    void Check(bool ok,string label){File.AppendAllText(Path.Combine(output,"checks.txt"),(ok?"PASS ":"FAIL ")+label+Environment.NewLine);if(!ok)throw new Exception(label);passed++;}
    void Inspect(int op){SendMessage(dock,0x8028,new IntPtr(op),IntPtr.Zero);}
    void Inspect(int op,int arg){SendMessage(dock,0x8028,new IntPtr(op),new IntPtr(arg));}
    void Read(){Inspect(0);state=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-state.json")));}
    string Phase(){Read();return (string)state["nativeTrayPhase"];}
    void VerifyHostTray(){
        Read();
        if((string)state["trayMode"]!="host")return;
        var top=new IntPtr(Convert.ToInt64(state["topbar"]));
        var point=new IntPtr(Convert.ToInt32(state["topTrayHitX"])|((int)(15*Convert.ToDouble(state["topScale"]))<<16));
        SendMessage(top,0x202,IntPtr.Zero,point);
        try{
            var timer=Stopwatch.StartNew();
            int samples=0;
            do{
                Read();
                if((string)state["nativeTrayPhase"]!="idle"||Flyout()!=IntPtr.Zero)
                    throw new Exception("Host tray summoned Explorer in coexistence mode");
                ++samples;
                Pump(15);
            }while(timer.ElapsedMilliseconds<1200);
            var panel=new IntPtr(Convert.ToInt64(state["trayPanel"]));
            Check(samples>1&&IsWindowVisible(panel)&&!(bool)state["replaceTaskbar"]&&
                (string)state["traySource"]=="host"&&Convert.ToInt32(state["trayIcons"])>0,
                "coexistence uses live host icons without opening Explorer overflow");
        }finally{
            var panel=new IntPtr(Convert.ToInt64(state["trayPanel"]));
            if(IsWindowVisible(panel))SendMessage(panel,0x10,IntPtr.Zero,IntPtr.Zero);
        }
    }
    void Sample(){if(!observe)return;samples++;if(AnyBar()&&IsWindowVisible(dock))overlaps++;if(Screen.FromHandle(Handle).WorkingArea!=baselineWork){workChanges++;if(workChanges<=4)File.AppendAllText(Path.Combine(output,"transitions.txt"),"work="+Screen.FromHandle(Handle).WorkingArea+" baseline="+baselineWork+Environment.NewLine);}Rect r;GetWindowRect(Handle,out r);if(r.L!=baselineFrame.L||r.T!=baselineFrame.T||r.R!=baselineFrame.R||r.B!=baselineFrame.B) {frameChanges++;if(frameChanges<=4)File.AppendAllText(Path.Combine(output,"transitions.txt"),"frame="+r.L+","+r.T+","+r.R+","+r.B+" baseline="+baselineFrame.L+","+baselineFrame.T+","+baselineFrame.R+","+baselineFrame.B+Environment.NewLine);}}
    void Pump(int ms){var sw=Stopwatch.StartNew();while(sw.ElapsedMilliseconds<ms){Application.DoEvents();Sample();Thread.Sleep(15);}}
    bool Wait(Func<bool> condition,int ms){var sw=Stopwatch.StartNew();while(sw.ElapsedMilliseconds<ms){if(condition())return true;Pump(60);}return false;}
    void Open(){Inspect(21);Check(!IsWindowVisible(dock),"Dock hides synchronously before Shell open");Check(Wait(()=>Phase()=="open",16000),"real native overflow opens");Check(Flyout()!=IntPtr.Zero,"real Explorer flyout is visible");}
    void VerifyClosed(){Check(Wait(()=>Phase()=="idle"&&!AnyBar(),16000),"dismissal restores hidden Explorer taskbars");Check(!File.Exists(Path.Combine(root,"data","tmp","native-tray-state.txt")),"native tray session file is removed");var bounds=Screen.FromHandle(Handle).Bounds;SetCursorPos((bounds.Left+bounds.Right)/2,bounds.Bottom-1);Check(Wait(()=>{Read();return IsWindowVisible(dock)&&(bool)state["dockVisible"];},4000),"bottom edge reveals Dock again");Pump(900);Check(!AnyBar(),"Explorer stays hidden while hovering bottom edge");}
    void Run(){
        try{
            var start=new ProcessStartInfo(exe){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=root};
            // ProcessStartInfo.GetEnvironmentVariables() throws when the parent environment has case variants such as NO_PROXY and no_proxy. Copy only the variables the fixture needs.
            start.EnvironmentVariables.Clear();
            foreach(System.Collections.DictionaryEntry item in Environment.GetEnvironmentVariables()){var key=Convert.ToString(item.Key);if(key.StartsWith("DESKTOP_VAULT_")||key=="SystemRoot"||key=="WINDIR"||key=="TEMP"||key=="TMP"||key=="USERPROFILE"||key=="APPDATA"||key=="LOCALAPPDATA"||key=="ProgramData"||key=="ProgramFiles"||key=="PATH"||key=="PATHEXT"||key=="COMSPEC"||key=="OS"||key=="NUMBER_OF_PROCESSORS"||key=="PROCESSOR_ARCHITECTURE"||key=="USERNAME"||key=="USERDOMAIN"||key=="HOMEDRIVE"||key=="HOMEPATH"||key=="SESSIONNAME"||key=="PUBLIC")start.EnvironmentVariables[key]=Convert.ToString(item.Value);}
            start.EnvironmentVariables["DESKTOP_VAULT_SHELL_FIXTURES"]="1";app=Process.Start(start);
            Check(Wait(()=>{try{state=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-state.json")));if(Convert.ToInt32(state["pid"])!=app.Id||!(bool)state["initialized"])return false;dock=new IntPtr(Convert.ToInt64(state["dock"]));return true;}catch{return false;}},20000),"normal native instance initializes");
            Check(Wait(()=>!AnyBar(),10000),"replacement mode starts with taskbars hidden");Pump(1800);
            ShowWindowAsync(Handle,3);SetForegroundWindow(Handle);Pump(300);baselineWork=Screen.FromHandle(Handle).WorkingArea;GetWindowRect(Handle,out baselineFrame);observe=true;
            Check(Bars().Count>0,"real Explorer taskbar is identified with tray host running");
            long syncBefore=Convert.ToInt64(state["systemSyncs"]),recoveryBefore=Convert.ToInt64(state["displayRecoveryCount"]);
            var top=new IntPtr(Convert.ToInt64(state["topbar"]));
            string insetFile=Path.Combine(root,"data","tmp","topbar-appbar.txt");var staleInset=File.ReadAllText(insetFile).Split(',');staleInset[3]="1";File.WriteAllText(insetFile,string.Join(",",staleInset));
            SendMessage(dock,0x218,new IntPtr(4),IntPtr.Zero);Pump(100);
            SendMessage(dock,0x218,new IntPtr(18),IntPtr.Zero);SendMessage(dock,0x218,new IntPtr(7),IntPtr.Zero);
            for(int burst=0;burst<15;burst++){SendMessage(dock,0x7e,IntPtr.Zero,IntPtr.Zero);SendMessage(top,0x7e,IntPtr.Zero,IntPtr.Zero);}
            Check(Wait(()=>{Read();return !(bool)state["displayRecovery"]&&Convert.ToInt64(state["displayRecoveryCount"])>recoveryBefore;},12000),"normal instance recovers after synthetic power and display broadcast storm");
            Pump(1500);Read();
            Check(Convert.ToInt64(state["systemSyncs"])==syncBefore+1&&Convert.ToInt64(state["displayRecoveryCount"])==recoveryBefore+1,"one wake performs one Explorer work-area synchronization");
            Rect topRect;GetWindowRect(top,out topRect);Check(topRect.T==Screen.PrimaryScreen.Bounds.Top&&IsWindowVisible(top),"recovered real topbar keeps its menu on the primary screen");
            Check(workChanges==0&&frameChanges==0,"wake resynchronization keeps existing work area and maximized fixture stable (work="+workChanges+", frame="+frameChanges+")");
            Check(!AnyBar(),"wake restores taskbar suppression without overlap");
            Check(File.ReadAllText(insetFile).Split(',')[3]==Screen.PrimaryScreen.Bounds.Width.ToString(),"wake updates a stale-resolution AppBar record without losing live ownership");
            Open();Pump(1100);Check(!IsWindowVisible(dock),"Dock remains suppressed throughout native tray session");Inspect(22);VerifyClosed();
            Open();SetForegroundWindow(Handle);bool selected=GetForegroundWindow()==Handle;ShowWindowAsync(Flyout(),0);Pump(400);VerifyClosed();
            if(selected)Check(GetForegroundWindow()==Handle,"outside dismissal preserves newly selected foreground window");
            else File.AppendAllText(Path.Combine(output,"checks.txt"),"SKIP outside focus assertion: Windows rejected fixture foreground request"+Environment.NewLine);
            Inspect(21);Inspect(22);VerifyClosed();Check(Flyout()==IntPtr.Zero,"rapid open-close leaves no flyout");
            Check(overlaps==0,"normal tray sessions never overlap Dock and taskbar");Check(workChanges==0&&frameChanges==0,"tray sessions preserve work area and maximized fixture bounds (work="+workChanges+", frame="+frameChanges+")");
            observe=false;var bars=Bars();ShowWindowAsync(bars[0],8);Check(Wait(()=>!AnyBar(),4000),"guard hides a resurfaced real taskbar despite same-name host");VerifyClosed();
            // Change only this test instance's in-memory setting, never settings.json.
            Inspect(23);Check(Wait(()=>AnyBar(),8000),"optional coexistence mode restores system taskbar");Pump(500);
            System.Drawing.Rectangle coexistWork=Screen.FromHandle(Handle).WorkingArea;Rect coexistFrame;GetWindowRect(Handle,out coexistFrame);
            VerifyHostTray();
            Open();Check(Screen.FromHandle(Handle).WorkingArea==coexistWork,"opening the tray in coexistence mode preserves the Windows work area");
            Inspect(22);Check(Wait(()=>Phase()=="idle",8000),"coexistence tray closes normally");Pump(800);Check(AnyBar(),"closing tray preserves taskbar when replacement is disabled");
            Rect afterCoexistFrame;GetWindowRect(Handle,out afterCoexistFrame);
            Check(Screen.FromHandle(Handle).WorkingArea==coexistWork&&afterCoexistFrame.L==coexistFrame.L&&afterCoexistFrame.T==coexistFrame.T&&afterCoexistFrame.R==coexistFrame.R&&afterCoexistFrame.B==coexistFrame.B,"coexistence tray leaves the maximized window in place");
            Inspect(24);Check(Wait(()=>!AnyBar(),8000),"returning to replacement mode hides taskbar");
            // Remote-compatibility sessions keep the Dock resident, but the real taskbar always wins.
            Inspect(25,1);Check(Wait(()=>{Read();return (bool)state["remoteCompatibility"]&&IsWindowVisible(dock);},5000),"remote compatibility shows the resident Dock while Explorer taskbar is hidden");
            Pump(500);var remoteBars=Bars();if(remoteBars.Count>0)ShowWindowAsync(remoteBars[0],8);
            Check(Wait(()=>{Read();return !IsWindowVisible(dock)&&!AnyBar();},5000),"remote mode yields to a resurfaced Explorer taskbar");
            Check(Wait(()=>!AnyBar(),4000),"remote mode suppresses the resurfaced Explorer taskbar");
            Check(Wait(()=>IsWindowVisible(dock),4000),"resident remote Dock returns once the taskbar is gone");
            Inspect(25,0);Pump(300);Read();Check(!(bool)state["remoteCompatibility"],"remote fixture disables cleanly");
            Open();PostMessage(dock,0x10,IntPtr.Zero,IntPtr.Zero);Check(Wait(()=>app.HasExited,12000),"shutdown completes while native tray is open");Check(Flyout()==IntPtr.Zero&&!File.Exists(Path.Combine(root,"data","tmp","native-tray-state.txt")),"shutdown removes Shell session and flyout");
            File.WriteAllText(Path.Combine(output,"results.json"),json.Serialize(new{passed=passed,failed=0,samples=samples,overlaps=overlaps,workChanges=workChanges,frameChanges=frameChanges}));
        }catch(Exception error){Environment.ExitCode=1;File.WriteAllText(Path.Combine(output,"error.txt"),error.ToString());}
        finally{
            observe=false;if(app!=null&&!app.HasExited){if(dock!=IntPtr.Zero)PostMessage(dock,0x10,IntPtr.Zero,IntPtr.Zero);Wait(()=>app.HasExited,15000);}
            SetCursorPos(cursor.X,cursor.Y);Close();
        }
    }
    [STAThread] static void Main(string[]args){SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();Application.Run(new NativeShellRegression(Path.GetFullPath(args[0]),Path.GetFullPath(args[1])));}
}
