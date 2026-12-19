using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Tests isolated shell surfaces with injected layouts; never changes the actual
// Windows display configuration, taskbar reservations, or user applications.
class NativeMultiDisplayRegression {
 [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
 [StructLayout(LayoutKind.Sequential)] struct Rect {public int Left,Top,Right,Bottom;}
 [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
 [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
 [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr c);
 [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int cmd);
 [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags);
 [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
 [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
 static string root,dir;static Process app;static IntPtr dock;static int passed;static JavaScriptSerializer json=new JavaScriptSerializer();
 static void Pump(int ms){var w=Stopwatch.StartNew();while(w.ElapsedMilliseconds<ms){Application.DoEvents();Thread.Sleep(5);}}
 static bool Wait(Func<bool> f,int ms){var w=Stopwatch.StartNew();while(w.ElapsedMilliseconds<ms){if(f())return true;Pump(25);}return f();}
 static Dictionary<string,object> Read(){return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));}
 static Dictionary<string,object> State(){SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);return Read();}
 static long N(Dictionary<string,object>d,string k){return d.ContainsKey(k)?Convert.ToInt64(d[k]):0;}
 static void Op(int n,int value=0){SendMessage(dock,0x8028,new IntPtr(n),new IntPtr(value));}
 static void Check(bool ok,string name){File.AppendAllText(Path.Combine(dir,"checks.txt"),(ok?"PASS ":"FAIL ")+name+Environment.NewLine);if(!ok)throw new Exception(name);passed++;}
 static Dictionary<string,object>[] Displays(){var a=(ArrayList)State()["displays"];var d=new Dictionary<string,object>[a.Count];for(int i=0;i<a.Count;i++)d[i]=(Dictionary<string,object>)a[i];return d;}
 static Dictionary<string,object> Display(string key){foreach(var d in Displays())if((string)d["key"]==key)return d;throw new Exception("Missing display "+key);}
 static Dictionary<string,object> Bounds(Dictionary<string,object>d,string k){return (Dictionary<string,object>)d[k];}
 static object Layout(string key,int l,int t,int r,int b,double scale){return new{key=key,left=l,top=t,right=r,bottom=b,scale=scale};}
 static void Layouts(params object[] list){File.WriteAllText(Path.Combine(root,"data","tmp","native-displays-fixture.json"),json.Serialize(new{displays=list}));Op(33,1);Pump(150);}
 static int WindowCount(string key,string path){foreach(Dictionary<string,object> i in (ArrayList)Display(key)["items"])if(string.Equals((string)i["path"],path,StringComparison.OrdinalIgnoreCase))return (int)N(i,"windows");return 0;}
 static void IconFixture(string path,string source){File.WriteAllText(Path.Combine(root,"data","tmp","native-custom-icon-fixture.json"),json.Serialize(new{path=path,source=source}));}
 [STAThread] static int Main(string[] args){
  Application.EnableVisualStyles();
  if(!SetProcessDpiAwarenessContext(new IntPtr(-4))||GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext())!=2)throw new Exception("Cannot enable physical-pixel pointer routing for the regression harness");
  root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data","tmp","native-multidisplay-regression");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");Point cursor;GetCursorPos(out cursor);
  byte[] original=File.ReadAllBytes(Path.Combine(root,"data","settings.json"));Form left=null,right=null;
  try{
   app=Process.Start(new ProcessStartInfo(args[1],"--safe"){UseShellExecute=false,CreateNoWindow=true});
   Check(Wait(()=>{try{var s=Read();if(N(s,"pid")!=app.Id||!(bool)s["initialized"])return false;dock=new IntPtr(N(s,"dock"));return true;}catch{return false;}},15000),"safe instance initializes without changing Windows display configuration");
   var area=Screen.PrimaryScreen.Bounds;int mid=area.Left+area.Width/2;string exe=Application.ExecutablePath;
   Layouts(Layout("fixture-primary",area.Left,area.Top,mid,area.Bottom,1),Layout("fixture-second",mid,area.Top,area.Right,area.Bottom,1.5));
   var displays=Displays();Check(displays.Length==2,"two independent docks and topbars coexist in one native process");
   var a=Display("fixture-primary");var b=Display("fixture-second");IntPtr secondDock=new IntPtr(N(b,"dock")),secondTop=new IntPtr(N(b,"topbar"));
   Check(N(a,"dock")!=N(b,"dock")&&N(a,"topbar")!=N(b,"topbar"),"each display has distinct shell window handles");
   Check(N(Bounds(a,"dockBounds"),"right")==mid&&N(Bounds(b,"dockBounds"),"left")==mid&&N(Bounds(b,"dockBounds"),"bottom")==area.Bottom,"each dock is anchored to its own bottom edge");
   Check(N(Bounds(a,"topBounds"),"bottom")-area.Top==30&&N(Bounds(b,"topBounds"),"bottom")-area.Top==45,"mixed-scale layouts give topbars independent logical heights");
   Check(Math.Abs(Convert.ToDouble(a["scale"])-1)<.01&&Math.Abs(Convert.ToDouble(b["scale"])-1.5)<.01,"each shell retains its own rendering scale");
   var pinsA=(ArrayList)a["items"];var pinsB=(ArrayList)b["items"];int countA=0,countB=0;foreach(Dictionary<string,object> i in pinsA)if((bool)i["pinned"])countA++;foreach(Dictionary<string,object> i in pinsB)if((bool)i["pinned"])countB++;Check(countA==countB&&countA>0,"configured pinned applications remain available on every display");
   foreach(var entry in new[]{new{op=11,key="calendar"},new{op=10,key="controls"},new{op=12,key="trayPanel"}}){
    Op(entry.op);IntPtr pop=new IntPtr(N(State(),entry.key));Rect pr;GetWindowRect(pop,out pr);
    Check(IsWindowVisible(pop)&&pr.Left>=area.Left&&pr.Right<=mid,"primary "+entry.key+" opens within the triggering display");
    SendMessage(secondTop,0x8028,new IntPtr(entry.op),IntPtr.Zero);GetWindowRect(pop,out pr);
    Check(IsWindowVisible(pop)&&pr.Left>=mid&&pr.Right<=area.Right,"secondary "+entry.key+" immediately takes over an already open panel");
    SendMessage(secondTop,0x8028,new IntPtr(entry.op),IntPtr.Zero);
    Check(!IsWindowVisible(pop),"repeated "+entry.key+" toggle on the same display closes the panel");
   }
   left=new Form{StartPosition=FormStartPosition.Manual,Text="Vault shell fixture left display",Bounds=new Rectangle(area.Left+120,area.Top+160,500,360),BackColor=Color.LightCyan};right=new Form{StartPosition=FormStartPosition.Manual,Text="Vault shell fixture right display",Bounds=new Rectangle(mid+120,area.Top+160,500,360),BackColor=Color.LightBlue};left.Show();right.Show();ShowWindow(left.Handle,5);ShowWindow(right.Handle,5);Pump(250);Op(3);
   Check(Wait(()=>WindowCount("fixture-primary",exe)==1&&WindowCount("fixture-second",exe)==1,5000),"running windows are grouped only on their corresponding display");
   if(!SetCursorPos(area.Left+area.Width/4,area.Bottom-2))throw new Exception("Cannot position cursor for the primary edge fixture");
   Check(Wait(()=>Convert.ToDouble(Display("fixture-primary")["reveal"])>.9&&Convert.ToDouble(Display("fixture-second")["reveal"])<.05,5000),"bottom-edge reveal affects only the pointed display");
   if(!SetCursorPos(mid+area.Width/4,area.Bottom-2))throw new Exception("Cannot position cursor for the secondary edge fixture");
   Check(Wait(()=>Convert.ToDouble(Display("fixture-second")["reveal"])>.9&&Convert.ToDouble(Display("fixture-primary")["reveal"])<.05,5000),"moving to the second bottom edge leaves the first dock independent");
   int center=mid+area.Width/4, bottom=area.Bottom-140;
   Layouts(Layout("fixture-primary",area.Left,area.Top,mid,area.Bottom,1),Layout("fixture-second",mid,area.Top,area.Right,bottom,1.5));
   SetCursorPos(center,bottom-300);
   Check(Wait(()=>Convert.ToDouble(Display("fixture-second")["reveal"])<.01,2500),"secondary dock settles hidden before entry");
   Check(SetWindowPos(secondDock,new IntPtr(-2),0,0,0,0,0x13),"simulate a lost topmost style without moving the dock");
   var foreground=GetForegroundWindow();
   SetCursorPos(center,bottom-5);
   Check(Wait(()=>Convert.ToDouble(Display("fixture-second")["reveal"])>.9,1200),"150 percent scale accepts edge entry five physical pixels from the bottom");
   Check((GetWindowLong(secondDock,-20)&8)!=0&&WindowFromPoint(new Point{X=center,Y=bottom-45})==secondDock,"edge reveal repairs stacking and the dock receives input");
   Check(GetForegroundWindow()==foreground,"revealing the dock preserves foreground focus");
   SetCursorPos(center,bottom-9);Pump(800);
   Check(Convert.ToDouble(Display("fixture-second")["reveal"])>.9,"crossing the gap below the dock does not retract it");
   SetCursorPos(center,bottom-300);
   Check(Wait(()=>Convert.ToDouble(Display("fixture-second")["reveal"])<.01,2500),"leaving the dock still auto-hides it");
   Layouts(Layout("fixture-primary",area.Left,area.Top,mid,area.Bottom,1),Layout("fixture-second",mid,area.Top,area.Right,area.Bottom,1.5));
   left.Bounds=new Rectangle(mid+180,area.Top+220,500,360);Pump(150);Op(3);
   Check(Wait(()=>WindowCount("fixture-primary",exe)==0&&WindowCount("fixture-second",exe)==2,5000),"moving a window between displays updates its dock grouping");
   SendMessage(dock,0x218,new IntPtr(4),IntPtr.Zero);
   Check(!IsWindowVisible(dock)&&!IsWindowVisible(secondDock)&&!IsWindowVisible(secondTop),"suspend hides every display shell together");
   long recovery=N(State(),"displayRecoveryCount");SendMessage(dock,0x218,new IntPtr(18),IntPtr.Zero);SendMessage(secondDock,0x218,new IntPtr(18),IntPtr.Zero);SendMessage(secondTop,0x7e,IntPtr.Zero,IntPtr.Zero);SendMessage(dock,0x218,new IntPtr(7),IntPtr.Zero);
   Check(Wait(()=>!(bool)State()["displayRecovery"],8000)&&N(State(),"displayRecoveryCount")==recovery+1,"broadcasts to multiple shell windows still cause one resume recovery");
   Check(IsWindowVisible(secondTop)&&N(Display("fixture-second"),"dock")==secondDock.ToInt64(),"resume preserves secondary shell identity and restores its topbar");
   Op(32);Check(Wait(()=>!(bool)State()["displayRecovery"],8000)&&N(State(),"graphicsResets")>0,"full graphics reset rebuilds every display surface");
   Check(N(Bounds(Display("fixture-second"),"topBounds"),"bottom")-area.Top==45,"graphics reset preserves the secondary rendering scale");
   Layouts(Layout("fixture-primary",area.Left,area.Top,mid,area.Bottom,1),Layout("fixture-second",-1280,-200,0,880,2));b=Display("fixture-second");
   Check(N(Bounds(b,"dockBounds"),"left")==-1280&&N(Bounds(b,"dockBounds"),"bottom")==880&&N(Bounds(b,"topBounds"),"top")==-200,"negative monitor coordinates are preserved without clamping to the primary screen");
   Layouts(Layout("fixture-primary",area.Left,area.Top,mid,area.Bottom,1));
   Check(Displays().Length==1&&!IsWindow(secondDock)&&!IsWindow(secondTop),"unplugging a display destroys its dock and topbar resources");
   Layouts(Layout("fixture-primary",area.Left,area.Top,mid,area.Bottom,1),Layout("fixture-second",mid,area.Top,area.Right,area.Bottom,1.5));
   Check(Displays().Length==2&&IsWindow(new IntPtr(N(Display("fixture-second"),"dock"))),"reconnecting a display recreates a usable independent shell");
   SendMessage(new IntPtr(N(Display("fixture-second"),"topbar")),0x8028,new IntPtr(36),IntPtr.Zero);Check(Displays().Length==1&&!(bool)State()["multiDisplayShell"],"turning off multi-display from a secondary window safely removes that window");
   Op(36,1);Check(Displays().Length==2,"multi-display can be enabled again without restarting the process");
   string source=Path.Combine(dir,"custom-source.png");using(var image=new Bitmap(300,150,PixelFormat.Format32bppArgb)){using(var g=Graphics.FromImage(image)){g.Clear(Color.FromArgb(255,210,25,165));g.FillRectangle(Brushes.White,130,20,40,110);}image.Save(source,ImageFormat.Png);}byte[] sourceBytes=File.ReadAllBytes(source);
   IconFixture(Path.Combine(root,"data","tmp","native-multidisplay-regression","application-alias.lnk"),source);Op(34);Check(Wait(()=>!(bool)State()["customIconBusy"],5000),"custom image normalization finishes asynchronously");var icons=(Dictionary<string,object>)State()["customAppIcons"];
   string identity="exe:"+exe.Replace('/','\\').ToLowerInvariant();Check(icons.ContainsKey(identity),"customizing a shortcut uses its executable identity for all application surfaces");
   string stored=Path.Combine(root,"data",(string)icons[identity]);Check(File.Exists(stored)&&stored.EndsWith(".png"),"custom icons are copied into the portable data folder");
   SetCursorPos(mid+area.Width/4,area.Bottom-2);Pump(600);Check(Wait(()=>((ArrayList)State()["customIconReady"]).Contains(exe.Replace('/','\\').ToLowerInvariant()),5000),"custom icon is decoded into the shared native renderer cache");
   using(var image=new Bitmap(stored)){Check(image.Width==256&&image.Height==256,"normalized icon keeps a bounded high-resolution canvas");Check(image.GetPixel(128,4).A==0&&image.GetPixel(128,128).A==255,"non-square icons retain aspect ratio and transparent padding");}
   Check(Convert.ToBase64String(sourceBytes)==Convert.ToBase64String(File.ReadAllBytes(source)),"customization leaves the selected source image unchanged");
   string moved=source+".moved";if(File.Exists(moved))File.Delete(moved);File.Move(source,moved);Op(3);Pump(300);Check(File.Exists(stored)&&((Dictionary<string,object>)State()["customAppIcons"]).ContainsKey(identity),"moving the source image cannot invalidate the saved application icon");
   string bad=Path.Combine(dir,"invalid.png");File.WriteAllText(bad,"invalid image");IconFixture(exe,bad);Op(34);Check(Wait(()=>!(bool)State()["customIconBusy"],5000)&&((string)State()["customIconError"]).Length>0,"invalid image input returns a visible error");
   Check((string)((Dictionary<string,object>)State()["customAppIcons"])[identity]==(string)icons[identity],"failed customization preserves the previous valid icon");
   IconFixture(exe,moved);Op(35);Check(!((Dictionary<string,object>)State()["customAppIcons"]).ContainsKey(identity),"restoring the default icon removes its override");
   Check(File.Exists(stored),"restoring an icon keeps assets referenced by older settings snapshots");
   Op(33);Check(Displays().Length==Screen.AllScreens.Length,"ending injected layouts returns to the actual monitor topology");
   Check(Convert.ToBase64String(original)==Convert.ToBase64String(File.ReadAllBytes(Path.Combine(root,"data","settings.json"))),"multi-display and icon tests preserve real settings byte for byte");
   Check(N(State(),"systemSyncs")==0,"isolated tests never register AppBars or change the real taskbar");Op(9);Check(app.WaitForExit(10000),"multi-display instance shuts down without orphan shell windows");
   // Verify disk persistence with a separate root; real settings stay untouched.
   string liveRoot=root;string isolated=Path.Combine(dir,"restart-root");Directory.CreateDirectory(Path.Combine(isolated,"app","bin"));Directory.CreateDirectory(Path.Combine(isolated,"data","custom-icons"));
   string helper=Environment.GetEnvironmentVariable("DESKTOP_VAULT_TEST_HELPER");File.Copy(helper,Path.Combine(isolated,"app","bin","DesktopIcons.exe"),true);File.Copy(stored,Path.Combine(isolated,"data",(string)icons[identity]),true);
   var persisted=new Dictionary<string,object>();persisted["dockPins"]=new[]{exe};persisted["customAppIcons"]=icons;persisted["multiDisplayShell"]=true;persisted["dockAutoHide"]=false;File.WriteAllText(Path.Combine(isolated,"data","settings.json"),json.Serialize(persisted));
   root=isolated;dock=IntPtr.Zero;app=Process.Start(new ProcessStartInfo(args[1],"--safe --root \""+isolated+"\""){UseShellExecute=false,CreateNoWindow=true});
   Check(Wait(()=>{try{var state=Read();if(N(state,"pid")!=app.Id||!(bool)state["initialized"])return false;dock=new IntPtr(N(state,"dock"));return true;}catch{return false;}},15000),"isolated restart loads saved settings successfully");
   Check(Wait(()=>((ArrayList)State()["customIconReady"]).Contains(exe.Replace('/','\\').ToLowerInvariant()),5000),"custom icon survives a process restart after its original source moved");
   Op(9);Check(app.WaitForExit(10000),"isolated persistence instance exits cleanly");root=liveRoot;
   File.WriteAllText(Path.Combine(dir,"results.json"),json.Serialize(new{passed=passed,failed=0,physicalDisplays=Screen.AllScreens.Length,layouts="injected; hardware configuration unchanged"}));return 0;
  }catch(Exception e){try{Point p;GetCursorPos(out p);File.WriteAllText(Path.Combine(dir,"failure-state.json"),json.Serialize(new{state=State(),cursorX=p.X,cursorY=p.Y}));}catch{}File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;}
  finally{if(left!=null)left.Dispose();if(right!=null)right.Dispose();if(app!=null&&!app.HasExited){Op(9);app.WaitForExit(10000);}SetCursorPos(cursor.X,cursor.Y);}
 }
}
