using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

// All writes are intercepted by --safe; real capabilities are queried read-only.
class NativeControlsRegression {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h,int id);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr SendText(IntPtr h,uint m,IntPtr w,string text);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent,IntPtr after,string cls,string title);
    [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr window,IntPtr menu,uint item,out Rect r);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
    [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    static string root,dir;static IntPtr dock,panel;static int passed;static bool fixtureCreated;static JavaScriptSerializer json=new JavaScriptSerializer();
    static void Pump(int ms){Thread.Sleep(ms);}
    static Dictionary<string,object> State(){SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));}
    static long Num(Dictionary<string,object>s,string key){return s.ContainsKey(key)?Convert.ToInt64(s[key]):0;}
    static Dictionary<string,object> Obj(Dictionary<string,object>s,string key){return (Dictionary<string,object>)s[key];}
    static void Check(bool ok,string label){File.AppendAllText(Path.Combine(dir,"checks.txt"),(ok?"PASS ":"FAIL ")+label+Environment.NewLine);if(!ok)throw new Exception(label);++passed;}
    static IntPtr XY(int x,int y){return new IntPtr((x&65535)|((y&65535)<<16));}
    static bool Has(string id){foreach(Dictionary<string,object> hit in (ArrayList)State()["controlUi"])if((string)hit["id"]==id)return true;return false;}
    static void Click(string id){foreach(Dictionary<string,object> hit in (ArrayList)State()["controlUi"])if((string)hit["id"]==id){SendMessage(panel,0x202,IntPtr.Zero,XY((int)Num(hit,"x"),(int)Num(hit,"y")));Pump(90);return;}throw new Exception("No enabled control: "+id);}
    static void AwakeMenu(bool stop){foreach(Dictionary<string,object> hit in (ArrayList)State()["controlUi"])if((string)hit["id"]=="awake"){PostMessage(panel,0x202,IntPtr.Zero,XY((int)Num(hit,"x"),(int)Num(hit,"y")));break;}IntPtr menu=IntPtr.Zero;for(int i=0;i<40;i++){Pump(25);menu=FindWindowEx(IntPtr.Zero,IntPtr.Zero,"#32768",null);if(menu!=IntPtr.Zero)break;}if(menu==IntPtr.Zero)throw new Exception("No awake popup");IntPtr handle=SendMessage(menu,0x1E1,IntPtr.Zero,IntPtr.Zero);Rect item;if(handle==IntPtr.Zero||!GetMenuItemRect(panel,handle,stop?3u:0u,out item))throw new Exception("No awake menu row");SetCursorPos((item.L+item.R)/2,(item.T+item.B)/2);mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);Pump(180);}
    static string Request(){var r=Obj(State(),"controlRequest");return r.ContainsKey("action")?(string)r["action"]:"";}
    static void Key(int key){SendMessage(panel,0x100,new IntPtr(key),IntPtr.Zero);Pump(80);}
    static IntPtr InputDialog(string control,string title){
        foreach(Dictionary<string,object> hit in (ArrayList)State()["controlUi"])if((string)hit["id"]==control){PostMessage(panel,0x202,IntPtr.Zero,XY((int)Num(hit,"x"),(int)Num(hit,"y")));break;}
        for(int i=0;i<100;i++){
            Pump(30);IntPtr h=IntPtr.Zero;
            while((h=FindWindowEx(IntPtr.Zero,h,"STATIC",title))!=IntPtr.Zero){uint pid;GetWindowThreadProcessId(h,out pid);if(pid==Num(State(),"pid"))return h;}
        }
        throw new Exception("Input dialog did not open: "+title);
    }
    static IntPtr CityDialog(){return InputDialog("weather-settings","天气城市（城市名或纬度,经度）");}
    static void WeatherCitySettings(){
        var h=CityDialog();Check(IsWindowVisible(h)&&!IsWindowEnabled(panel),"city setup opens a real modal input and keeps its owner alive");
        SendText(GetDlgItem(h,10),12,IntPtr.Zero,"  山西省太原市  ");SendMessage(GetDlgItem(h,1),0xF5,IntPtr.Zero,IntPtr.Zero);Pump(120);
        Check(!IsWindow(h)&&IsWindowEnabled(panel)&&(string)State()["weatherLocation"]=="山西省太原市","clicking Confirm saves and trims the entered city without pressing Enter");
        Check((string)Obj(State(),"weather")["error"]=="安全测试模式不访问网络","safe city setup uses the real save flow without network access");
        h=CityDialog();SendText(GetDlgItem(h,10),12,IntPtr.Zero,"取消不应保存");SendMessage(GetDlgItem(h,2),0xF5,IntPtr.Zero,IntPtr.Zero);Pump(90);
        Check(!IsWindow(h)&&(string)State()["weatherLocation"]=="山西省太原市","clicking Cancel discards the edited city");
        h=CityDialog();SendText(GetDlgItem(h,10),12,IntPtr.Zero,"广东省深圳市");PostMessage(GetDlgItem(h,10),0x100,new IntPtr(13),IntPtr.Zero);Pump(120);
        Check(!IsWindow(h)&&(string)State()["weatherLocation"]=="广东省深圳市","Enter confirms the city from inside its input field");
        h=CityDialog();SendText(GetDlgItem(h,10),12,IntPtr.Zero,"不要保存");PostMessage(GetDlgItem(h,10),0x100,new IntPtr(27),IntPtr.Zero);Pump(100);
        Check(!IsWindow(h)&&(string)State()["weatherLocation"]=="广东省深圳市","Escape cancels without changing the saved city");
        h=CityDialog();SendMessage(h,0x10,IntPtr.Zero,IntPtr.Zero);Pump(100);
        Check(!IsWindow(h)&&IsWindowEnabled(panel)&&(string)State()["weatherLocation"]=="广东省深圳市","closing the city dialog restores input to the weather panel");
    }
    static void Shot(string name){Rect r;GetWindowRect(panel,out r);using(var b=new Bitmap(r.R-r.L,r.B-r.T)){using(var g=Graphics.FromImage(b))g.CopyFromScreen(r.L,r.T,0,0,b.Size);b.Save(Path.Combine(dir,name+".png"));}}
    static Dictionary<string,object> Fixture(bool available=true){
        var audio=new ArrayList();for(int i=0;i<10;++i)audio.Add(new {id="output-"+i,name="扬声器 "+i,selected=i==0});
        var wifi=new ArrayList();for(int i=0;i<12;++i)wifi.Add(new {name="测试网络 "+i,profile=(i==2||i==4||i==5)?"":"profile-"+i,setup=i==4?"open":i==5?"wpa2":"",ssidHex="4E"+i,connected=i==0,connectable=i!=3,secure=true,signal=98-i*5,@interface="fixture-interface"});
        return json.Deserialize<Dictionary<string,object>>(json.Serialize(new {
            quick=new {output=new {available=available,id="output-0",name="扬声器 0",level=36,muted=true,devices=available?audio:new ArrayList()},brightness=new{available=available,level=64},mixer=new[]{new{id="app-1",name="声音应用",endpoint="output-0",level=37,muted=false}},
                bluetooth=new {available=available,on=available,controllable=available,devices=available?new ArrayList{new{name="键盘",paired=true,enabled=true},new{name="耳机",paired=true,enabled=true}}:new ArrayList(),error=available?"":"未找到可用蓝牙适配器"},
                media=new {available=available,title="玻璃控制中心测试",artist="本地隔离数据",app="fixture.media",playing=true,play=available,prev=false,next=available},power=new{available=true,battery=true,ac=false,charging=false,percent=72,minutes=180}},
            wifi=new {available=available,on=available,controllable=available,name=available?"测试网络 0":"",networks=available?wifi:new ArrayList(),error=available?"":"无线设备不可用"}}));
    }
    static void Load(Dictionary<string,object> fixture){File.WriteAllText(Path.Combine(root,"data","tmp","native-controls-fixture.json"),json.Serialize(fixture));fixtureCreated=true;SendMessage(dock,0x8028,new IntPtr(27),IntPtr.Zero);Pump(100);}
    static void Slider(string name,int percent,bool commit=true){var r=Obj(Obj(State(),"controlSliders"),name);int left=(int)Num(r,"left"),right=(int)Num(r,"right"),y=(int)Num(r,"y");SendMessage(panel,0x201,new IntPtr(1),XY((left+right)/2,y));SendMessage(panel,0x200,new IntPtr(1),XY(left+(right-left)*percent/100,y));if(commit)SendMessage(panel,0x202,IntPtr.Zero,XY(left+(right-left)*percent/100,y));Pump(90);}
    static int Main(string[]args){
        root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data","tmp","native-controls");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");string settings=File.ReadAllText(Path.Combine(root,"data","settings.json"));Process app=null;SetProcessDpiAwarenessContext(new IntPtr(-4));Point original;GetCursorPos(out original);string fixtureFile=Path.Combine(root,"data","tmp","native-controls-fixture.json");
        try{
            SetProcessDpiAwarenessContext(new IntPtr(-4));if(File.Exists(fixtureFile))throw new Exception("Refusing to overwrite a control fixture");app=Process.Start(new ProcessStartInfo(args[1],"--safe"){UseShellExecute=false,CreateNoWindow=true});
            for(int i=0;i<160;++i){Pump(80);try{var s=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));if(Num(s,"pid")==app.Id&&(bool)s["initialized"]){dock=new IntPtr(Num(s,"dock"));break;}}catch(IOException){}}
            Check(dock!=IntPtr.Zero,"safe native control instance initializes");SendMessage(dock,0x8028,new IntPtr(10),IntPtr.Zero);for(int i=0;i<120;++i){Pump(80);if(!(bool)State()["quickBusy"])break;}var state=State();panel=new IntPtr(Num(state,"controls"));var quick=Obj(state,"quick");
            Check(panel!=IntPtr.Zero&&IsWindowVisible(panel),"native glass control center opens");Check(!(bool)state["quickBusy"]&&quick.ContainsKey("output")&&quick.ContainsKey("brightness")&&quick.ContainsKey("bluetooth")&&quick.ContainsKey("media"),"real native hardware capabilities load asynchronously");
            Check((bool)state["controlWorker"],"hardware queries use a separate MTA worker");
            Load(Fixture());Check(Has("wifi")&&Has("bluetooth")&&Has("audio")&&Has("notices")&&Has("awake"),"home exposes connection, audio, notification, and timed-awake controls");Shot("home");
            Click("mute");Check(Request()=="mute"&&Num(Obj(State(),"controlRequest"),"value")==0,"mute control explicitly unmutes the displayed endpoint");Check((string)Obj(Obj(State(),"controlRequest"),"target")["id"]=="output-0","volume action remains tied to the displayed endpoint");
            Slider("volume",73);Check(Request()=="volume"&&Math.Abs(Num(Obj(State(),"controlRequest"),"value")-73)<=1,"volume slider submits the chosen percentage on release");Slider("brightness",27);Check(Request()=="brightness"&&Math.Abs(Num(Obj(State(),"controlRequest"),"value")-27)<=1,"brightness slider submits the chosen percentage on release");
            var request=json.Serialize(State()["controlRequest"]);Slider("volume",15,false);Key(0x1B);Check(json.Serialize(State()["controlRequest"])==request&&IsWindowVisible(panel),"Escape cancels an in-progress slider without applying it");
            Check(Has("media-play")&&!Has("media-prev")&&Has("media-next"),"media buttons follow the current session's supported commands");Click("media-play");Check(Request()=="play"&&(string)Obj(Obj(State(),"controlRequest"),"target")["app"]=="fixture.media","playback action targets its displayed media application");Click("media-next");Check(Request()=="next","next track is routed through the media session");
            Click("audio");Check((string)State()["controlPage"]=="audio"&&Has("output:0")&&Has("output:6")&&!Has("output:7"),"audio page shows the first seven available outputs");Click("output:1");Check(Request()=="output"&&(string)Obj(Obj(State(),"controlRequest"),"target")["id"]=="output-1","audio selection requests the exact selected output identity");Click("list-next");Check(Num(State(),"controlScroll")==3&&Has("output:9"),"audio output pagination clamps at the last page");Shot("audio");Key(0x1B);Check((string)State()["controlPage"]=="home"&&IsWindowVisible(panel),"Escape from a detail page returns home");
            Click("audio");Click("mixer");Click("app-mute:0");Check(Request()=="app-mute"&&Num(Obj(State(),"controlRequest"),"value")==1&&(string)Obj(Obj(State(),"controlRequest"),"target")["endpoint"]=="output-0","application mixer addresses the selected app on the displayed endpoint");Click("back");
            Click("bluetooth");Check((string)State()["controlPage"]=="bluetooth"&&Has("bluetooth-toggle")&&Has("bluetooth-device:1"),"Bluetooth page exposes radio state and paired devices");Click("pair-device");Check(Request()=="pair-device","adding a Bluetooth device routes to the pairing wizard");Click("bluetooth-toggle");Check(Request()=="bluetooth"&&Num(Obj(State(),"controlRequest"),"value")==0,"Bluetooth toggle requests the opposite radio state");Click("bluetooth-device:0");Check(Request()=="settings"&&(string)Obj(State(),"controlRequest")["uri"]=="ms-settings:bluetooth","paired device management opens the correct system settings entry");Shot("bluetooth");Click("back");
            Click("weather");Check((string)State()["controlPage"]=="weather"&&Has("weather-settings")&&!((bool)State()["weatherBusy"]),"weather detail page opens without blocking safe mode on network access");WeatherCitySettings();Check(Request()=="weather-settings","weather city configuration routes to the city setup action");Key(0x1B);Check((string)State()["controlPage"]=="home","Escape returns from weather detail to the control center");
            Click("wifi");Check((string)State()["controlPage"]=="wifi"&&Has("network:6")&&!Has("network:7"),"Wi-Fi page shows bounded network rows");Click("network:0");Check(Request()=="disconnect","connected Wi-Fi row offers a disconnect operation");Click("network:1");Check(Request()=="connect"&&(string)Obj(Obj(State(),"controlRequest"),"target")["profile"]=="profile-1","saved Wi-Fi profile uses its own interface and profile");Click("network:4");Check(Request()=="join"&&(string)Obj(Obj(State(),"controlRequest"),"target")["setup"]=="open","new open network submits its own SSID");
            var passwordDialog=InputDialog("network:5","连接 测试网络 5 · 输入 Wi-Fi 密码");var passwordEdit=GetDlgItem(passwordDialog,10);Check(SendMessage(passwordEdit,0xD2,IntPtr.Zero,IntPtr.Zero)!=IntPtr.Zero,"Wi-Fi input masks the password");
            SendText(passwordEdit,12,IntPtr.Zero,"fixture-password");SendMessage(GetDlgItem(passwordDialog,1),0xF5,IntPtr.Zero,IntPtr.Zero);Pump(100);Check(Request()=="join"&&(string)Obj(Obj(State(),"controlRequest"),"target")["setup"]=="wpa2"&&!json.Serialize(State()["controlRequest"]).Contains("fixture-password"),"WPA2 submission targets its network without exposing credentials in diagnostics");
            Click("network:2");Check(Request()=="network-settings","a new network delegates credential entry to system settings");request=json.Serialize(State()["controlRequest"]);Click("network:3");Check(json.Serialize(State()["controlRequest"])==request&&((string)State()["controlError"]).Contains("无法连接"),"an unavailable network reports failure without submitting a connection");Click("wifi-toggle");Check(Request()=="wifi"&&Num(Obj(State(),"controlRequest"),"value")==0,"Wi-Fi power toggle requests its opposite state");Key(0x22);Check(Num(State(),"wifiScroll")==5&&Has("network:11"),"PageDown reaches the last Wi-Fi entries without overscrolling");SendMessage(panel,0x20A,new IntPtr(120<<16),IntPtr.Zero);Check(Num(State(),"wifiScroll")==4,"Wi-Fi mouse wheel scrolls the list");Shot("wifi");Key(0x08);Check((string)State()["controlPage"]=="home","Backspace returns from connection detail to home");
            bool enabled=(bool)State()["notificationsEnabled"];Click("notices");Check((bool)State()["notificationsEnabled"]!=enabled&&Request()=="notices","notification tile controls this app's new reminders");Click("notices");Check((bool)State()["notificationsEnabled"]==enabled,"notification tile restores its previous reminder state");
            AwakeMenu(false);Check(Request()=="awake"&&Num(Obj(State(),"controlRequest"),"value")==15&&Num(State(),"awakeUntil")>0,"timed awake menu starts a fifteen-minute session without changing safe-test system policy");AwakeMenu(true);Check(Num(Obj(State(),"controlRequest"),"value")==0&&Num(State(),"awakeUntil")==0,"timed awake menu cancels its temporary session");
            Click("power");Check(Request()=="settings"&&(string)Obj(State(),"controlRequest")["uri"]=="ms-settings:powersleep","power entry routes to power settings");Click("display");Check((string)Obj(State(),"controlRequest")["uri"]=="ms-settings:display","display entry routes to display settings");
            Load(Fixture(false));Check(Has("weather"),"weather remains accessible when hardware is unavailable");Click("weather");Check((string)State()["controlPage"]=="weather"&&Has("weather-settings"),"unavailable brightness cannot hide the weather page");Click("back");Check(!Has("mute")&&!Has("media-play"),"missing audio and media disable unsupported actions");request=json.Serialize(State()["controlRequest"]);Slider("brightness",40);Check(json.Serialize(State()["controlRequest"])==request,"unavailable brightness cannot submit a slider write");Click("bluetooth");Check(!Has("bluetooth-toggle")&&Has("system-settings"),"missing Bluetooth adapter retains a usable settings fallback");Shot("unavailable");Key(0x1B);Key(0x1B);Check(!IsWindowVisible(panel),"Escape on home closes control center");
            Check(File.ReadAllText(Path.Combine(root,"data","settings.json"))==settings,"control regression leaves real settings byte-for-byte unchanged");SendMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);Check(app.WaitForExit(8000),"control worker and safe application shut down cleanly");File.WriteAllText(Path.Combine(dir,"results.json"),json.Serialize(new{passed=passed,failed=0}));return 0;
        }catch(Exception e){File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;}
        finally{if(panel!=IntPtr.Zero)PostMessage(panel,0x1F,IntPtr.Zero,IntPtr.Zero);SetCursorPos(original.X,original.Y);if(app!=null&&!app.HasExited&&dock!=IntPtr.Zero){SendMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);app.WaitForExit(8000);}if(fixtureCreated&&File.Exists(fixtureFile))File.Delete(fixtureFile);}
    }
}
