using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

// Drives only a --safe native instance and injected icons. No user application
// receives callbacks, and no real taskbar or input state is changed.
class NativeTrayPanelRegression {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int n);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    static string root; static IntPtr dock; static Process app; static int passed;
    static readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static Dictionary<string, object> State() {
        if (dock != IntPtr.Zero) SendMessage(dock, 0x8028, IntPtr.Zero, IntPtr.Zero);
        return json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "tmp", "native-safe-state.json")));
    }
    static bool Wait(Func<bool> f, int timeout=5000) {
        var watch=Stopwatch.StartNew();
        while(watch.ElapsedMilliseconds<timeout) { if(f())return true; Thread.Sleep(25); } return f();
    }
    static void Check(bool ok, string name) { if(!ok)throw new Exception(name); Console.WriteLine("PASS "+name); passed++; }
    static long N(Dictionary<string,object> state,string key) { return Convert.ToInt64(state[key]); }
    static void Op(int code) { SendMessage(dock,0x8028,new IntPtr(code),IntPtr.Zero); }
    static IntPtr Point(int x,int y) { return new IntPtr((y<<16)|(x&0xffff)); }
    static IntPtr Open() { Op(12); return new IntPtr(N(State(),"trayPanel")); }
    static int Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        root=Path.GetFullPath(args[0]);
        string fixture=Path.Combine(root,"data","tmp","native-tray-fixture.json");
        byte[] old=File.Exists(fixture)?File.ReadAllBytes(fixture):null;
        try {
            File.WriteAllText(fixture,"{\"ok\":true,\"src\":\"host\",\"items\":[{\"i\":0,\"key\":\"fixture\",\"n\":\"Fixture\"}]}");
            app=Process.Start(new ProcessStartInfo(args[1],"--safe --root \""+root+"\""){UseShellExecute=false,CreateNoWindow=true});
            Check(Wait(()=>{try{var s=State();if(N(s,"pid")!=app.Id||!(bool)s["initialized"])return false;dock=new IntPtr(N(s,"dock"));return true;}catch{return false;}},15000),"isolated native tray starts");
            Op(38);var tray=Open();
            Check(IsWindowVisible(tray),"tray fixture is visible");
            double scale=GetDpiForWindow(tray)/96.0;
            var point=Point((int)(50*scale),(int)(112*scale));
            SendMessage(tray,0x205,IntPtr.Zero,point);
            Check((bool)State()["trayContext"]&&IsWindowVisible(tray),"right click preserves the tray panel");
            Thread.Sleep(300);
            Check((GetWindowLong(tray,-20)&8)==0,"tray stays below custom app context menus after timer ticks");
            Op(12);tray=Open();
            Check((GetWindowLong(tray,-20)&8)!=0,"reopening restores the topmost panel");
            SendMessage(tray,0x202,IntPtr.Zero,point);
            Check(IsWindowVisible(tray),"first click keeps a window for double click");
            long clicks=N(State(),"trayClicks");
            SendMessage(tray,0x203,IntPtr.Zero,point);
            SendMessage(tray,0x202,IntPtr.Zero,point);
            Check(IsWindowVisible(tray)&&N(State(),"trayClicks")==clicks+1&&(string)State()["trayLastButton"]=="double","double click release does not start a third action");
            Check(Wait(()=>!IsWindowVisible(tray),2000),"left interaction closes the panel after double click interval");
            tray=Open();SendMessage(tray,0x205,IntPtr.Zero,point);
            Thread.Sleep(800);
            Check(IsWindowVisible(tray)&&(bool)State()["trayContext"],"right menu session is not closed by stale left click timers");
            Check(N(State(),"systemSyncs")==0,"tray test does not change the real Windows taskbar");
            Op(9);Check(app.WaitForExit(10000),"test instance exits cleanly");
            Console.WriteLine("{\"passed\":"+passed+",\"failed\":0}");return 0;
        } catch(Exception e) { Console.Error.WriteLine(e);return 1; }
        finally {
            if(app!=null&&!app.HasExited) { if(dock!=IntPtr.Zero)Op(9);if(!app.WaitForExit(10000))app.Kill(); }
            if(old!=null)File.WriteAllBytes(fixture,old);else if(File.Exists(fixture))File.Delete(fixture);
        }
    }
}
