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
using System.Windows.Forms;

// Uses disposable windows and --safe. No real application's progress changes.
class NativeTaskProgressRegression {
 [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
 [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetProp(IntPtr h,string n);
 [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
 [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
 [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
 [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
 [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
 static string root,dir,exe;static IntPtr dock;static int passed;static JavaScriptSerializer json=new JavaScriptSerializer();
 static BindingFlags PrivateStatic=BindingFlags.NonPublic|BindingFlags.Static;
 static object Call(string name,params object[] args){return typeof(DesktopIcons).GetMethod(name,PrivateStatic).Invoke(null,args);}
 static void Pump(int ms){var t=Stopwatch.StartNew();while(t.ElapsedMilliseconds<ms){Application.DoEvents();Thread.Sleep(5);}}
 static bool Wait(Func<bool> f,int ms){var t=Stopwatch.StartNew();while(t.ElapsedMilliseconds<ms){if(f())return true;Pump(25);}return f();}
 static Dictionary<string,object> Parse(string s){return json.Deserialize<Dictionary<string,object>>(s);}
 static long N(Dictionary<string,object>d,string k){return d.ContainsKey(k)?Convert.ToInt64(d[k]):0;}
 static Dictionary<string,object> State(){SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);return Parse(File.ReadAllText(Path.Combine(root,"data/tmp/native-safe-state.json")));}
 static void Op(int n){SendMessage(dock,0x8028,new IntPtr(n),IntPtr.Zero);}
 static void Check(bool ok,string text){File.AppendAllText(Path.Combine(dir,"checks.txt"),(ok?"PASS ":"FAIL ")+text+Environment.NewLine);if(!ok)throw new Exception(text);passed++;}
 static Dictionary<string,object> Progress(){return Parse((string)Call("TaskProgressList",new object[]{new string[]{"task-progress","list"}}));}
 static void Deliver(){File.WriteAllText(Path.Combine(root,"data/tmp/native-task-progress-fixture.json"),json.Serialize(Progress()));Op(37);}
 static Dictionary<string,object> Item(){foreach(Dictionary<string,object> d in (ArrayList)State()["dockItems"])if(string.Equals((string)d["path"],exe,StringComparison.OrdinalIgnoreCase))return d;throw new Exception("Missing fixture application");}
 static void Click(IntPtr w,int x,int y){SendMessage(w,0x202,IntPtr.Zero,new IntPtr((x&65535)|((y&65535)<<16)));}
 static void TrayFixture(int count){var items=new List<object>();for(int i=0;i<count;i++)items.Add(new{i=i,key="fixture-"+i,n="Fixture "+i,exe=exe});File.WriteAllText(Path.Combine(root,"data/tmp/native-tray-fixture.json"),json.Serialize(new{ok=true,src="fixture",items=items}));Op(38);}
 [STAThread] static int Main(string[] args){
  SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data/tmp/native-task-progress-regression");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");exe=Application.ExecutablePath;
  var original=File.ReadAllBytes(Path.Combine(root,"data/settings.json"));Point pointer;GetCursorPos(out pointer);Process app=null;IntPtr host=IntPtr.Zero;
  try{using(var bridge=new Form())using(var first=new Form{Text="Vault shell fixture progress one",Bounds=new Rectangle(200,200,480,320)})using(var second=new Form{Text="Vault shell fixture progress two",Bounds=new Rectangle(720,200,480,320)}){
   host=bridge.Handle;Call("TaskProgressAttach",host);IntPtr proxy=GetProp(host,"TaskbandHWND");Check(proxy!=IntPtr.Zero&&IsWindow(proxy),"tray host publishes an independent live Taskband progress endpoint");first.Show();second.Show();Pump(100);
   Action<Form,int> status=(f,s)=>SendMessage(proxy,0x441,f.Handle,new IntPtr(s));Action<Form,int> value=(f,v)=>SendMessage(proxy,0x440,f.Handle,new IntPtr(v));
   status(first,2);value(first,24247);var snapshot=Progress();var list=(ArrayList)snapshot["items"];Check(list.Count==1&&N((Dictionary<string,object>)list[0],"value")==24247,"progress endpoint retains the real Windows encoded task value");
   long version=N(snapshot,"version");value(first,24247);Check(N(Progress(),"version")==version,"repeated progress reports do not generate renderer updates");
   var unchanged=Parse((string)Call("TaskProgressList",new object[]{new string[]{"task-progress","list",version.ToString()}}));Check(!(bool)unchanged["changed"]&&!unchanged.ContainsKey("items"),"unchanged polling omits the full progress snapshot");
   status(first,8);value(first,30000);Check(N((Dictionary<string,object>)((ArrayList)Progress()["items"])[0],"state")==8,"a value update preserves the paused state");
   status(first,4);value(first,40000);Check(N((Dictionary<string,object>)((ArrayList)Progress()["items"])[0],"state")==4,"a value update preserves the error state");
   status(first,1);value(first,24247);Check(N((Dictionary<string,object>)((ArrayList)Progress()["items"])[0],"state")==2,"a finite value exits indeterminate mode using Windows semantics");
   version=N(Progress(),"version");status(first,64);value(first,-1);value(first,65535);Check(N(Progress(),"version")==version,"unsupported state and out-of-range protocol values are ignored");
   status(first,0);Check(((ArrayList)Progress()["items"]).Count==0,"completion removes progress immediately");
   app=Process.Start(new ProcessStartInfo(args[1],"--safe"){UseShellExecute=false,CreateNoWindow=true});Check(Wait(()=>{try{var s=Parse(File.ReadAllText(Path.Combine(root,"data/tmp/native-safe-state.json")));if(N(s,"pid")!=app.Id||!(bool)s["initialized"])return false;dock=new IntPtr(N(s,"dock"));return true;}catch{return false;}},15000),"isolated native shell initializes");
   first.Show();second.Show();Pump(200);Op(3);bool fixturesFound=Wait(()=>{try{return N(Item(),"windows")>=2;}catch{return false;}},5000);
   if(!fixturesFound)File.WriteAllText(Path.Combine(dir,"failure-state.json"),json.Serialize(new{exe=exe,process=Process.GetCurrentProcess().MainModule.FileName,first=first.Handle.ToInt64(),firstVisible=IsWindowVisible(first.Handle),second=second.Handle.ToInt64(),secondVisible=IsWindowVisible(second.Handle),state=State()}));
   Check(fixturesFound,"task fixtures are associated with their actual application windows");
   status(first,2);value(first,24247);Deliver();var item=Item();Check((string)item["progressState"]=="normal"&&Math.Abs(Convert.ToDouble(item["progressValue"])-.37)<.001,"Dock shows the real 37 percent task value");
   status(first,8);Deliver();Check((string)Item()["progressState"]=="paused","Dock exposes paused task state");status(first,4);Deliver();Check((string)Item()["progressState"]=="error","Dock exposes task errors");status(first,1);Deliver();Check((string)Item()["progressState"]=="indeterminate","unknown-duration work displays no fabricated percentage");
   status(first,2);value(first,0);Deliver();Check(Convert.ToDouble(Item()["progressValue"])==0,"a real zero value remains zero");value(first,65534);Deliver();Check(Convert.ToDouble(Item()["progressValue"])==1,"completed finite progress is clamped to 100 percent");
   value(first,16384);status(second,2);value(second,49150);Deliver();Check(N(Item(),"progressWindows")==2&&Math.Abs(Convert.ToDouble(Item()["progressValue"])-.5)<.001,"multiple windows aggregate their known progress equally");
   status(second,8);Deliver();Check((string)Item()["progressState"]=="paused","paused task takes precedence over a running task");status(first,4);Deliver();Check((string)Item()["progressState"]=="error","error takes precedence over paused tasks");status(first,2);status(second,1);Deliver();Check((string)Item()["progressState"]=="indeterminate","an unknown task prevents a misleading combined percentage");
   status(first,0);status(second,0);Deliver();Check((string)Item()["progressState"]=="none","clearing the last task removes the Dock indicator");
   status(first,2);value(first,24247);snapshot=Progress();foreach(Dictionary<string,object> d in (ArrayList)snapshot["items"])d["exe"]=exe+".different";File.WriteAllText(Path.Combine(root,"data/tmp/native-task-progress-fixture.json"),json.Serialize(snapshot));Op(37);Check((string)Item()["progressState"]=="none","a different executable identity cannot add progress to this application");
   Deliver();SetCursorPos(Screen.PrimaryScreen.Bounds.Width/2,Screen.PrimaryScreen.Bounds.Bottom-2);Pump(900);Rect bounds;GetWindowRect(dock,out bounds);using(var bitmap=new Bitmap(bounds.R-bounds.L,bounds.B-bounds.T)){using(var g=Graphics.FromImage(bitmap))g.CopyFromScreen(bounds.L,bounds.T,0,0,bitmap.Size);bitmap.Save(Path.Combine(dir,"dock-progress.png"));}
   status(second,2);second.Close();Check(((ArrayList)Progress()["items"]).Count==1,"closed task windows are removed without retaining stale progress");
   Op(12);TrayFixture(32);IntPtr tray=new IntPtr(N(State(),"trayPanel"));double scale=GetDpiForWindow(tray)/96.0;Check(N(State(),"trayPages")==3&&N(State(),"trayPage")==0,"tray fixture starts at the first of three pages");
   Click(tray,(int)(188*scale),(int)(334*scale));Check(N(State(),"trayPage")==1,"tray next-page button advances");Click(tray,(int)(116*scale),(int)(334*scale));Check(N(State(),"trayPage")==0,"tray previous-page button returns");Click(tray,(int)(116*scale),(int)(334*scale));Check(N(State(),"trayPage")==0,"previous-page button cannot wrap before the first page");
   SendMessage(tray,0x100,new IntPtr(0x22),IntPtr.Zero);SendMessage(tray,0x100,new IntPtr(0x22),IntPtr.Zero);Click(tray,(int)(188*scale),(int)(334*scale));Check(N(State(),"trayPage")==2,"next-page button stays at the last page");SendMessage(tray,0x100,new IntPtr(0x21),IntPtr.Zero);Check(N(State(),"trayPage")==1,"PageUp provides previous-page keyboard navigation");SendMessage(tray,0x20a,new IntPtr(120<<16),IntPtr.Zero);Check(N(State(),"trayPage")==0,"mouse wheel uses the same previous-page behavior");
   TrayFixture(0);Check(N(State(),"trayPages")==1&&N(State(),"trayPage")==0,"empty tray keeps a valid single page");TrayFixture(32);SendMessage(tray,0x100,new IntPtr(0x22),IntPtr.Zero);SendMessage(tray,0x100,new IntPtr(0x22),IntPtr.Zero);TrayFixture(3);Check(N(State(),"trayPage")==0,"refresh clamps pagination when tray icons disappear");
   Check(Convert.ToBase64String(original)==Convert.ToBase64String(File.ReadAllBytes(Path.Combine(root,"data/settings.json"))),"feature regression preserves real settings byte for byte");
   Op(9);Check(app.WaitForExit(10000),"isolated native shell shuts down cleanly");Call("TaskProgressDetach",host);Check(GetProp(host,"TaskbandHWND")==IntPtr.Zero&&!IsWindow(proxy),"shutdown releases the Taskband endpoint and host property");host=IntPtr.Zero;
   File.WriteAllText(Path.Combine(dir,"results.json"),json.Serialize(new{passed=passed,failed=0}));return 0;
  }}catch(Exception e){File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;}finally{if(host!=IntPtr.Zero)Call("TaskProgressDetach",host);if(app!=null&&!app.HasExited&&dock!=IntPtr.Zero){Op(9);app.WaitForExit(10000);}SetCursorPos(pointer.X,pointer.Y);}
 }
}
