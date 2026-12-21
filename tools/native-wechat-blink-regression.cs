using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

// Isolated helper regression for WeChat tray-blink notifications.
// Uses only a disposable local fixture (data/tmp/native-notifications/Weixin.exe);
// no real WeChat process, account or chat message is touched.
class WeChatBlinkRegression {
    const BindingFlags Private=BindingFlags.Static|BindingFlags.NonPublic;
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern uint RegisterWindowMessage(string name);
    static int passed;
    static JavaScriptSerializer json=new JavaScriptSerializer();
    static object Call(string name,params object[] args){return typeof(DesktopIcons).GetMethod(name,Private).Invoke(null,args);}
    static Dictionary<string,object> Parse(object value){return json.Deserialize<Dictionary<string,object>>((string)value);}
    static ArrayList AllNotices(){return (ArrayList)Parse(Call("TrayHostNotifications",new object[]{new string[]{"notification-monitor","notifications","0"}}))["notices"];}
    static ArrayList Notices(){var result=new ArrayList();foreach(Dictionary<string,object> item in AllNotices())if((string)item["source"]!="badge-state")result.Add(item);return result;}
    static void Reset(){((IList)typeof(DesktopIcons).GetField("trayHostNotices",Private).GetValue(null)).Clear();((IDictionary)typeof(DesktopIcons).GetField("notificationAttention",Private).GetValue(null)).Clear();}
    static void Check(bool value,string label){if(!value)throw new Exception(label);++passed;Console.WriteLine("PASS "+label);}
    static void Tray(IntPtr owner,uint flags,IntPtr icon,string tip){
        object[] args=flags==4u?new object[]{owner,830u,Guid.Empty,flags,0x8900u,IntPtr.Zero,tip,0u}:new object[]{owner,830u,Guid.Empty,flags,0x8900u,icon,tip,0u};
        Call("TrayHostUpsert",args);
    }
    static int Main(){
        Process fixture=null;IntPtr owner=IntPtr.Zero;
        try{
            Environment.SetEnvironmentVariable("DESKTOP_VAULT_NOTIFICATION_FIXTURES","1");
            string fixturePath=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Weixin.exe");
            if(!File.Exists(fixturePath))throw new Exception("Weixin fixture is missing");
            var status=Parse(Call("NotificationMonitor",new object[]{new string[]{"notification-monitor","start"}}));
            Check((bool)status["running"]&&(bool)status["popupHook"],"passive notification monitor starts for the WeChat blink regression");
            fixture=Process.Start(new ProcessStartInfo(fixturePath){UseShellExecute=false,RedirectStandardOutput=true,CreateNoWindow=true});
            owner=new IntPtr(long.Parse(fixture.StandardOutput.ReadLine()));Thread.Sleep(250);

            Reset();
            Tray(owner,7u,SystemIcons.Information.Handle,"微信");
            Check(Notices().Count==0,"initial WeChat tray registration does not fabricate a message");

            // WeChat 4.x blinks by alternating the registered HICON with NULL.
            Tray(owner,2u,IntPtr.Zero,null);
            var notices=Notices();
            Check(notices.Count==1,"the first WeChat tray blink frame produces one message notice");
            var first=(Dictionary<string,object>)notices[0];
            Check((string)first["source"]=="wechat-blink"&&(string)first["app"]=="微信"&&(string)first["title"]=="微信有新消息"&&(string)first["body"]=="点击查看未读消息。",
                "WeChat blink notice carries the generic new-message text and source");
            Check(Convert.ToInt32(first["unreadCount"])==-1&&((string)first["exe"]).EndsWith("Weixin.exe",StringComparison.OrdinalIgnoreCase)&&Convert.ToUInt32(first["pid"])==(uint)fixture.Id,
                "WeChat blink notice keeps the unknown unread dot and the fixture tray identity");

            Thread.Sleep(300);Tray(owner,2u,SystemIcons.Warning.Handle,null);
            Thread.Sleep(300);Tray(owner,2u,IntPtr.Zero,null);
            Thread.Sleep(300);Tray(owner,2u,SystemIcons.Information.Handle,null);
            notices=Notices();
            Check(notices.Count==1,"rapid alternating icon frames inside one blink episode stay one notice");
            Check((uint)Convert.ToInt64(first["seq"])==Convert.ToUInt32(((Dictionary<string,object>)notices[0])["seq"]),"repeated blink frames do not create another queued notice");

            // A quiet gap ends the episode. The next blink is a new message and
            // is recorded even though title/body repeat inside the old 3s dedup.
            Thread.Sleep(1300);Tray(owner,2u,SystemIcons.Warning.Handle,null);
            notices=Notices();
            Check(notices.Count==2,"a later blink episode produces a second new-message notice");
            var second=(Dictionary<string,object>)notices[1];
            Check((string)second["source"]=="wechat-blink"&&Convert.ToInt64(second["at"])>Convert.ToInt64(first["at"])&&Convert.ToInt64(second["seq"])>Convert.ToInt64(first["seq"]),
                "the second WeChat episode has a newer timestamp and sequence for native re-notification");
            Check(second["title"].Equals(first["title"])&&second["body"].Equals(first["body"]),"identical generic titles from a new episode are not swallowed by dedup");

            // Frames inside the same continuing blink run (about every 500ms,
            // no 1.2s quiet gap) are one unread alert: they must never be
            // re-emitted as reminders which would reopen a closed card.
            int beforeQuiet=Notices().Count;IntPtr[] icons={IntPtr.Zero,SystemIcons.Information.Handle,SystemIcons.Warning.Handle};int frame=2;
            var quietWatch=Stopwatch.StartNew();
            while(quietWatch.ElapsedMilliseconds<4200){
                Thread.Sleep(300);frame=(frame+1)%icons.Length;Tray(owner,2u,icons[frame],null);
            }
            notices=Notices();
            Check(notices.Count==beforeQuiet,"continuous blink frames in one episode never emit reminder notices that would reopen a closed card");
            // After the blink truly stops (quiet gap), a later episode is a new
            // message signal again and carries fresh timestamp/sequence.
            Thread.Sleep(1300);Tray(owner,2u,icons[(frame+1)%icons.Length],null);
            notices=Notices();
            Check(notices.Count==beforeQuiet+1,"a new blink episode after a quiet gap emits the next message alert");
            var nextEvent=(Dictionary<string,object>)notices[notices.Count-1];
            Check((string)nextEvent["source"]=="wechat-blink"&&Convert.ToInt64(nextEvent["at"])>Convert.ToInt64(second["at"])&&Convert.ToInt64(nextEvent["seq"])>Convert.ToInt64(second["seq"]),
                "the next-episode alert carries a newer timestamp/sequence so native can reopen the card and advance its count");

            // WeChat 4.x may also publish an unread count through its tray tip.
            Reset();
            Tray(owner,4u,IntPtr.Zero,"微信(4)");
            notices=Notices();
            Check(notices.Count==1&&(string)((Dictionary<string,object>)notices[0])["source"]=="unread-tooltip"&&Convert.ToInt32(((Dictionary<string,object>)notices[0])["unreadCount"])==4,
                "WeChat tray tooltip unread counts in parentheses reach the notification protocol");
            Tray(owner,4u,IntPtr.Zero,"微信没有新消息");
            Check(Notices().Count==1,"a WeChat tooltip without unread messages creates no extra attention notice");

            // While WeChat already has unread messages its tray icon keeps the
            // same cadence forever. Each new message instead starts a fresh
            // taskbar FlashWindowEx burst, delivered by the shell as HSHELL_FLASH.
            Reset();
            IntPtr notifyHwnd=(IntPtr)typeof(DesktopIcons).GetField("notificationHwnd",Private).GetValue(null);
            uint shellHook=RegisterWindowMessage("SHELLHOOK");
            Check(notifyHwnd!=IntPtr.Zero&&shellHook!=0,"the notification window is registered for shell hook messages");
            Action flash=()=>SendMessage(notifyHwnd,shellHook,new IntPtr(0x8006),owner);
            flash();
            notices=Notices();
            Check(notices.Count==1&&(string)((Dictionary<string,object>)notices[0])["source"]=="wechat-flash","a HSHELL_FLASH burst creates one per-message WeChat alert");
            Dictionary<string,object> firstFlash=(Dictionary<string,object>)notices[0];
            Check((string)firstFlash["title"]=="微信有新消息"&&Convert.ToInt32(firstFlash["unreadCount"])==-1&&((string)firstFlash["exe"]).EndsWith("Weixin.exe",StringComparison.OrdinalIgnoreCase),
                "the taskbar-flash alert carries the generic honest text and the WeChat tray identity");
            // Four pulses per message, about 0.62s apart. Only the first emits.
            for(int pulse=0;pulse<3;pulse++){Thread.Sleep(620);flash();}
            Check(Notices().Count==1,"the remaining pulses of the same taskbar flash burst are folded into the first alert");
            // A follow-up message starts another burst after the previous pulse.
            Thread.Sleep(1000);flash();
            notices=Notices();
            Check(notices.Count==2,"a follow-up message starts a new flash burst during the ongoing tray blink and creates a second alert");
            Dictionary<string,object> secondFlash=(Dictionary<string,object>)notices[1];
            Check((string)secondFlash["source"]=="wechat-flash"&&Convert.ToInt64(secondFlash["at"])>Convert.ToInt64(firstFlash["at"])&&Convert.ToInt64(secondFlash["seq"])>Convert.ToInt64(firstFlash["seq"]),
                "the follow-up flash alert has a newer timestamp/sequence so native reopens the card and advances 1 to 2");
            Check(Convert.ToInt64(secondFlash["at"])-Convert.ToInt64(firstFlash["at"])<3000,"the flash bypasses the old same-title 3s dedup for quick follow-ups");
            // The tray icon first-frame signal for that same message must not duplicate it.
            Tray(owner,7u,SystemIcons.Error.Handle,"微信");
            Check(Notices().Count==2,"the tray blink first frame within 2s does not duplicate the flash alert for the same message");
            Thread.Sleep(1300);flash();
            Check(Notices().Count==3,"a later message flash burst is emitted as another new alert");

            Console.WriteLine("{\"passed\":"+passed+",\"failed\":0}");return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}finally{
            try{Call("NotificationMonitor",new object[]{new string[]{"notification-monitor","stop"}});}catch{}
            if(owner!=IntPtr.Zero){try{SendMessage(owner,0x10,IntPtr.Zero,IntPtr.Zero);}catch{}}
            if(fixture!=null&&!fixture.HasExited&&!fixture.WaitForExit(2500)){
                try{
                    string expected=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Weixin.exe");
                    if(string.Equals(fixture.MainModule.FileName,expected,StringComparison.OrdinalIgnoreCase)){fixture.Kill();fixture.WaitForExit(2500);}
                }catch{}
            }
        }
    }
}
