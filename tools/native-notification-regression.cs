using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

class NativeNotificationRegression {
    const BindingFlags Private=BindingFlags.Static|BindingFlags.NonPublic;
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string cls,string title);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action,uint p,out Rect rect,uint flags);
    static int passed;
    static object Call(string name,params object[] args){return typeof(DesktopIcons).GetMethod(name,Private).Invoke(null,args);}
    static Dictionary<string,object> Parse(object value){return new JavaScriptSerializer().Deserialize<Dictionary<string,object>>((string)value);}
    static ArrayList AllNotices(){return (ArrayList)Parse(Call("TrayHostNotifications",new object[]{new string[]{"notification-monitor","notifications","0"}}))["notices"];}
    static ArrayList Notices(){var result=new ArrayList();foreach(Dictionary<string,object> item in AllNotices())if((string)item["source"]!="badge-state")result.Add(item);return result;}
    static void Reset(){((IList)typeof(DesktopIcons).GetField("trayHostNotices",Private).GetValue(null)).Clear();((IDictionary)typeof(DesktopIcons).GetField("notificationAttention",Private).GetValue(null)).Clear();}
    static void Check(bool value,string label){if(!value)throw new Exception(label);++passed;Console.WriteLine("PASS "+label);}
    static bool Wait(Func<bool> condition,int ms){var timer=Stopwatch.StartNew();while(timer.ElapsedMilliseconds<ms){if(condition())return true;Thread.Sleep(25);}return condition();}
    [STAThread] static int Main(string[] args){Process fixture=null;Form anchor=null;IntPtr owner=IntPtr.Zero;IntPtr originalForeground=GetForegroundWindow();IntPtr foreground=originalForeground;try{
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Environment.SetEnvironmentVariable("DESKTOP_VAULT_NOTIFICATION_FIXTURES","1");
        anchor=new Form{Text="Vault shell fixture passive monitor focus",Width=360,Height=180};anchor.Show();anchor.Activate();SetForegroundWindow(anchor.Handle);Application.DoEvents();foreground=GetForegroundWindow();
        IntPtr taskbar=FindWindow("Shell_TrayWnd",null);bool taskbarVisible=IsWindowVisible(taskbar);Rect before;SystemParametersInfo(48,0,out before,0);
        var status=Parse(Call("NotificationMonitor",new object[]{new string[]{"notification-monitor","start"}}));
        Check((bool)status["running"] && (bool)status["popupHook"],"passive monitor starts the popup event hook");
        fixture=Process.Start(new ProcessStartInfo(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"QQ.exe")){UseShellExecute=false,RedirectStandardOutput=true,CreateNoWindow=true});
        owner=new IntPtr(long.Parse(fixture.StandardOutput.ReadLine()));Thread.Sleep(250);
        Check(Notices().Count==0,"ordinary application window creates no notification");
        SendMessage(owner,0x8600,IntPtr.Zero,IntPtr.Zero);
        Check(!Wait(()=>AllNotices().Count>0,650),"taskbar flashing during startup leaves the card queue and badge empty");
        SendMessage(owner,0x8603,IntPtr.Zero,IntPtr.Zero);Thread.Sleep(250);
        IntPtr login=SendMessage(owner,0x8606,IntPtr.Zero,IntPtr.Zero);
        Check(IsWindowVisible(login) && !(bool)Call("NotificationPopupCandidate",login),"a non-activating corner login panel with accessible text is excluded");
        Check(!Wait(()=>AllNotices().Count>0,650),"showing a login panel creates no message card or badge");
        SendMessage(owner,0x8608,IntPtr.Zero,IntPtr.Zero);
        Reset();
        Call("TrayHostUpsert",owner,818u,Guid.Empty,7u,0x8800u,SystemIcons.Information.Handle,"QQ",0u);
        Call("TrayHostUpsert",owner,818u,Guid.Empty,2u,0u,SystemIcons.Warning.Handle,"",0u);
        Call("TrayHostUpsert",owner,818u,Guid.Empty,2u,0u,SystemIcons.Information.Handle,"",0u);
        Call("TrayHostUpsert",owner,818u,Guid.Empty,2u,0u,SystemIcons.Warning.Handle,"",0u);
        Check(AllNotices().Count==0,"alternating login tray icons alone leave the card queue and badge empty");
        foreach(string tip in new[]{"QQ - 登录后接收新消息","QQ - Enable new message notifications","QQ - Sign in to read unread messages"})
            Call("TrayHostUpsert",owner,818u,Guid.Empty,4u,0u,IntPtr.Zero,tip,0u);
        Check(AllNotices().Count==0,"login and preference tooltips mentioning messages create no cards");
        Call("TrayHostUpsert",owner,818u,Guid.Empty,4u,0u,IntPtr.Zero,"QQ - 有新消息",0u);
        var message=(Dictionary<string,object>)Notices()[0];
        Check((string)message["source"]=="unread-tooltip" && Convert.ToInt32(message["unreadCount"])==-1,"explicit new-message tooltip without a count produces one card");
        Call("TrayHostUpsert",owner,818u,Guid.Empty,4u,0u,IntPtr.Zero,"QQ - 没有新消息",0u);
        Check(Notices().Count==1,"explicit absence of new messages creates no further card");
        Reset();Call("TrayHostUpsert",owner,818u,Guid.Empty,4u,0u,IntPtr.Zero,"QQ - 2 条未读消息",0u);
        Check(Notices().Count==1,"new-message tray tooltip works without a system balloon");
        message=(Dictionary<string,object>)Notices()[0];Check(((string)message["key"]).Contains(":818:") && Convert.ToInt32(message["unreadCount"])==2,"counted notice retains its unread count and registered tray identity");
        Check((int)Call("NotificationUnreadCount","QQ - 2 条未读消息")==2&&(int)Call("NotificationUnreadCount","QQ 15 unread messages")==15,"unread count parses only an explicit localized unread label");
        Check((int)Call("NotificationUnreadCount","QQ - 2026/11/7 联系人 12")==-1,"dates and unrelated tooltip numbers cannot become unread counts");
        bool countFound=false;foreach(Dictionary<string,object> n in AllNotices())if((string)n["source"]=="badge-state"&&Convert.ToInt32(n["unreadCount"])==2)countFound=true;
        Check(countFound,"real tray tooltip count reaches the native notification protocol");
        int stateCount=AllNotices().Count;Call("TrayHostUpsert",owner,818u,Guid.Empty,4u,0u,IntPtr.Zero,"QQ - 2 条未读消息",0u);
        Check(AllNotices().Count==stateCount,"unchanged unread counts do not flood the helper queue");
        Call("TrayHostUpsert",owner,818u,Guid.Empty,4u,0u,IntPtr.Zero,"QQ - 0 条未读消息",0u);var zero=(Dictionary<string,object>)AllNotices()[AllNotices().Count-1];
        Check((string)zero["source"]=="badge-state"&&Convert.ToInt32(zero["unreadCount"])==0,"explicit zero unread emits a badge reset without creating a message card");
        Reset();Call("TrayHostUpsert",owner,818u,Guid.Empty,4u,0u,IntPtr.Zero,"QQ - 10 条未读消息",0u);
        Check(Notices().Count==1,"a positive count ending in zero still produces a message notification");
        Reset();
        byte[] raw=new byte[960];Action<int,byte[]> put=(at,data)=>Buffer.BlockCopy(data,0,raw,at,data.Length);
        put(0,BitConverter.GetBytes(0x34753423u));put(4,BitConverter.GetBytes(1));put(8,BitConverter.GetBytes(948));put(12,BitConverter.GetBytes(owner.ToInt32()));put(16,BitConverter.GetBytes(818u));put(20,BitConverter.GetBytes(0x10u));put(296,Encoding.Unicode.GetBytes("Synthetic balloon body"));put(812,Encoding.Unicode.GetBytes("Synthetic balloon title"));
        Call("TrayHostParseCompact",raw,raw.Length);message=(Dictionary<string,object>)Notices()[0];
        Check((string)message["body"]=="Synthetic balloon body"&&(string)message["source"]=="balloon","original shell balloon still carries its actual title and body");
        long timestamp=Convert.ToInt64(message["at"]),unix=(DateTime.UtcNow.Ticks-621355968000000000L)/10000;
        Check(Math.Abs(timestamp-unix)<5000,"notification timestamp uses Unix milliseconds across native and helper runtimes");
        var consumed=Parse(Call("TrayHostNotifications",new object[]{new string[]{"notification-monitor","notifications",timestamp.ToString()}}));
        Check(((ArrayList)consumed["notices"]).Count==0,"notification cursor prevents replaying an already consumed message");
        using(var unrelated=new Form()){var handle=unrelated.Handle;Check(!(bool)Call("TrayHostRecordNotice",handle,0u,"Unrelated updater","Ignore this","balloon"),"unsupported applications are not silently consumed by the notification bridge");}
        Reset();
        SendMessage(owner,0x8601,new IntPtr(1),IntPtr.Zero);
        var emptyToast=SendMessage(owner,0x8604,IntPtr.Zero,IntPtr.Zero);
        Check((bool)Call("NotificationPopupCandidate",emptyToast) && !Wait(()=>Notices().Count>0,700),"empty accessible toast contains no message to forward");
        SendMessage(owner,0x8602,IntPtr.Zero,IntPtr.Zero);
        SendMessage(owner,0x8601,IntPtr.Zero,IntPtr.Zero);
        Func<Dictionary<string,object>> popup=()=>{foreach(Dictionary<string,object> n in Notices())if((string)n["source"]=="popup")return n;return null;};
        bool captured=Wait(()=>popup()!=null,4000);
        if(!captured){var popupHandle=SendMessage(owner,0x8604,IntPtr.Zero,IntPtr.Zero);Console.WriteLine("fixture popup candidate="+Call("NotificationPopupCandidate",popupHandle)+" monitor="+Call("NotificationStatus"));}
        Check(captured,"accessible application notification popup is captured without opening its chat window");
        message=popup();Check((string)message["title"]=="Synthetic sender"&&((string)message["body"]).Contains("Synthetic popup body"),"custom popup forwards the exposed sender and message text in visual order");
        SendMessage(owner,0x8602,IntPtr.Zero,IntPtr.Zero);
        Rect after;SystemParametersInfo(48,0,out after,0);
        Check(IsWindowVisible(taskbar)==taskbarVisible&&before.L==after.L&&before.T==after.T&&before.R==after.R&&before.B==after.B,"notification monitoring preserves taskbar visibility and desktop work area");
        Check(GetForegroundWindow()==foreground,"passive notification capture preserves the foreground window (expected="+foreground+", actual="+GetForegroundWindow()+", exe="+Call("TrayHostExe",GetForegroundWindow())+")");
        string fixtureExe=fixture.MainModule.FileName;
        SendMessage(owner,0x8605,IntPtr.Zero,IntPtr.Zero);SendMessage(owner,0x8606,IntPtr.Zero,IntPtr.Zero);
        Check(!IsWindowVisible(owner),"fixture main window closes to tray with a separate tiny login window");
        Call("TrayHostUpsert",owner,818u,Guid.Empty,7u,0x8800u,SystemIcons.Information.Handle,"QQ",0u);
        var preview=Parse(Call("AppActivateExisting",fixtureExe,uint.MaxValue,"0:old",true));
        Check((bool)preview["ok"]&&(string)preview["how"]=="WOULD_RESTORE_TRAY"&&!IsWindowVisible(owner),"dry activation finds hidden main without focusing the login window");
        var activation=Parse(Call("AppActivateExisting",fixtureExe,uint.MaxValue,"0:old",false));
        Check((bool)activation["ok"]&&(string)activation["how"]=="RESTORED_TRAY"&&IsWindowVisible(owner),"notification activation restores closed-to-tray main using current registration despite stale PID and key");
        Check(Convert.ToInt64(activation["hwnd"])==owner.ToInt64()&&SendMessage(owner,0x8607,IntPtr.Zero,IntPtr.Zero).ToInt64()==1,"one restore callback opens the main window rather than the tiny login");
        SendMessage(owner,0x8605,IntPtr.Zero,IntPtr.Zero);
        var entries=(System.Collections.IList)typeof(DesktopIcons).GetField("trayHostEntries",BindingFlags.Static|BindingFlags.NonPublic).GetValue(null);
        foreach(var entry in entries)Call("TrayHostReleaseIcon",entry);entries.Clear();
        Call("TrayHostUpsert",owner,999u,Guid.Empty,7u,0x8800u,SystemIcons.Information.Handle,"QQ",0u);
        var monitorActivate=Parse(Call("NotificationMonitor",new object[]{new string[]{"notification-monitor","activate",uint.MaxValue.ToString(),fixtureExe,"0:818:old"}}));
        Check((bool)monitorActivate["ok"]&&IsWindowVisible(owner),"notification bridge re-resolves a changed tray icon identity after an update");
        SendMessage(owner,0x8605,IntPtr.Zero,IntPtr.Zero);
        Call("TrayHostUpsert",owner,999u,Guid.Empty,1u,0x8800u,IntPtr.Zero,"",4u);
        var modernRestore=Parse(Call("AppActivateExisting",fixtureExe,(uint)fixture.Id,"old",false));
        Check((bool)modernRestore["ok"]&&IsWindowVisible(owner),"v4 tray activation supports apps which open only on a double click");
        SendMessage(owner,0x8605,IntPtr.Zero,IntPtr.Zero);foreach(var entry in entries)Call("TrayHostReleaseIcon",entry);entries.Clear();
        var unavailable=Parse(Call("AppActivateExisting",fixtureExe,0u,"old",false));
        Check(!(bool)unavailable["ok"]&&(bool)unavailable["running"]&&!IsWindowVisible(owner),"failed tray restore keeps existing login session and reports failure without relaunching");
        Check(!fixture.HasExited,"activation keeps the original fixture process alive");
        Console.WriteLine("{\"passed\":"+passed+",\"failed\":0}");return 0;
    }catch(Exception e){Console.Error.WriteLine(e);return 1;}finally{
        Call("NotificationMonitor",new object[]{new string[]{"notification-monitor","stop"}});
        if(owner!=IntPtr.Zero)SendMessage(owner,0x10,IntPtr.Zero,IntPtr.Zero);
        if(fixture!=null&&!fixture.HasExited&&!fixture.WaitForExit(3000)){
            string expected=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"QQ.exe");
            if(string.Equals(fixture.MainModule.FileName,expected,StringComparison.OrdinalIgnoreCase)){fixture.Kill();fixture.WaitForExit(3000);}
        }
        if(anchor!=null)anchor.Dispose();
        if(originalForeground!=IntPtr.Zero&&GetForegroundWindow()!=originalForeground)SetForegroundWindow(originalForeground);
    }}
}
