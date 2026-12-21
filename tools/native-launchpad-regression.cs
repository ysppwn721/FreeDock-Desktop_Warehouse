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

// Uses --safe and shortcuts created only under data/tmp. Never installs an
// application or modifies a real Start Menu, desktop shortcut, or saved pin.
class NativeLaunchpadRegression {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr SendText(IntPtr h,uint msg,IntPtr w,string text);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p,IntPtr after,string cls,string title);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point point);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,IntPtr pid);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h,uint m,IntPtr w,IntPtr l,uint flags,uint milliseconds,out IntPtr result);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread,ref GuiInfo info);
    [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr h,IntPtr menu,uint item,out Rect r);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;}
    [StructLayout(LayoutKind.Sequential)] struct GuiInfo {public uint size,flags;public IntPtr active,focus,capture,menuOwner,moveSize,caret;public Rect caretRect;}
    static string root,dir;static int passed;static IntPtr dock,panel,edit;static JavaScriptSerializer json=new JavaScriptSerializer();
    static void Pump(int ms){var t=Stopwatch.StartNew();while(t.ElapsedMilliseconds<ms){Application.DoEvents();Thread.Sleep(5);}}
    static Dictionary<string,object> State(){SendMessage(dock,0x8028,IntPtr.Zero,IntPtr.Zero);return json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));}
    static long Num(Dictionary<string,object>s,string key){return s.ContainsKey(key)?Convert.ToInt64(s[key]):0;}
    static void Check(bool ok,string label){File.AppendAllText(Path.Combine(dir,"checks.txt"),(ok?"PASS ":"FAIL ")+label+Environment.NewLine);if(!ok)throw new Exception(label);++passed;}
    static ArrayList Results(Dictionary<string,object>s){return (ArrayList)s["appResults"];}
    static void Search(string query){SendText(edit,0xC,IntPtr.Zero,query);}
    static void MoveToPanelPoint(int x,int y){
        var point=new Point{X=x,Y=y};
        if(!ClientToScreen(panel,ref point)||!SetCursorPos(point.X,point.Y))throw new Exception("Cannot position the fixture pointer");
        Pump(25);
    }
    static void Click(int x,int y){
        var point=XY(x,y);
        MoveToPanelPoint(x,y);
        SendMessage(panel,0x201,new IntPtr(1),point);
        SendMessage(panel,0x202,IntPtr.Zero,point);
        Pump(180);
    }
    static void Key(int key){SendMessage(panel,0x100,new IntPtr(key),IntPtr.Zero);Pump(100);}
    static int ResultIndex(Dictionary<string,object>s,string key){int i=0;foreach(Dictionary<string,object> item in Results(s)){if((string)item["identity"]==key)return i;++i;}return -1;}
    static string FixtureKey(int n){foreach(Dictionary<string,object> item in Results(State()))if((string)item["name"]=="Launchpad Fixture "+n.ToString("D3"))return (string)item["identity"];throw new Exception("Missing fixture "+n);}
    static Dictionary<string,object> Tile(string key){
        var s=State();int index=ResultIndex(s,key);if(index<0)throw new Exception("Missing tile "+key);int page=index/(int)Num(s,"appPageSize");
        while(Num(s,"appPage")<page){Key(0x22);s=State();}while(Num(s,"appPage")>page){Key(0x21);s=State();}
        foreach(Dictionary<string,object> t in (ArrayList)State()["appTiles"])if((string)t["identity"]==key)return t;throw new Exception("Tile not rendered "+key);
    }
    static void Root(){Search("");double scale=GetDpiForWindow(panel)/96.0;Click((int)(90*scale),(int)(102*scale));}
    static IntPtr XY(int x,int y){return new IntPtr((x&65535)|((y&65535)<<16));}
    static IntPtr OpenDockPage(bool apps){
        var state=State();
        int x=(int)Num(state,apps?"appDockHitX":"warehouseHitX"),y=(int)Num(state,apps?"appDockHitY":"warehouseHitY");
        SendMessage(dock,0x202,IntPtr.Zero,XY(x,y));
        bool sawFrame=false;
        var elapsed=Stopwatch.StartNew();
        while(elapsed.ElapsedMilliseconds<5000){
            state=State();
            var page=new IntPtr(Num(state,"panel"));
            var flight=new IntPtr(Num(state,"animationWindow"));
            if(IsWindowVisible(flight)&&Num(state,"animationTarget")==page.ToInt64()){
                Check(!IsWindowVisible(page)&&(bool)state["launchpad"]==apps,"the requested page stays hidden behind its own first frame");
                sawFrame=true;
                break;
            }
            if(IsWindowVisible(page))break;
            Pump(10);
        }
        Check(sawFrame,apps?"launchpad opens with a rendered page animation":"warehouse opens with a rendered page animation");
        while(elapsed.ElapsedMilliseconds<5000){
            state=State();var page=new IntPtr(Num(state,"panel"));
            if(IsWindowVisible(page)&&!(bool)state["animationActive"])return page;
            Pump(15);
        }
        throw new Exception("Rendered page did not hand off to its interactive window");
    }
    static void BeginDrag(string key){var t=Tile(key);int x=(int)Num(t,"x"),y=(int)Num(t,"y");MoveToPanelPoint(x,y);SendMessage(panel,0x201,new IntPtr(1),XY(x,y));}
    static void Drag(string source,string target,bool group){
        BeginDrag(source);var t=Tile(target);int x=group?(int)Num(t,"x"):(int)Num(t,"left")+5,y=(int)Num(t,"y");MoveToPanelPoint(x,y);
        var point=XY(x,y);SendMessage(panel,0x200,new IntPtr(1),point);
        if(group){
            var elapsed=Stopwatch.StartNew();var hover=State();
            while(!(bool)hover["appDropMerge"]&&elapsed.ElapsedMilliseconds<2500){
                Pump(40);SendMessage(panel,0x200,new IntPtr(1),point);hover=State();
            }
            if(!(bool)hover["appDropMerge"])throw new Exception("Folder hover did not arm at "+x+","+y+" on page "+hover["appPage"]+"; dragging="+hover["appDragging"]);
        }
        SendMessage(panel,0x202,IntPtr.Zero,point);Pump(160);
    }
    static string Owner(Dictionary<string,object>s,string key){foreach(Dictionary<string,object> f in (ArrayList)((Dictionary<string,object>)s["appLayout"])["folders"])foreach(string member in (ArrayList)f["apps"])if(member==key)return (string)f["id"];return "";}
    static Dictionary<string,object> Folder(Dictionary<string,object>s,string id){foreach(Dictionary<string,object> f in (ArrayList)((Dictionary<string,object>)s["appLayout"])["folders"])if((string)f["id"]==id)return f;throw new Exception("Missing folder "+id);}
    static void FillFolderDialog(string caption,string text){
        IntPtr dialog=IntPtr.Zero,field=IntPtr.Zero;
        for(int i=0;i<80&&field==IntPtr.Zero;i++){
            Pump(30);dialog=IntPtr.Zero;
            while((dialog=FindWindowEx(IntPtr.Zero,dialog,"STATIC",caption))!=IntPtr.Zero){
                if(!IsWindowVisible(dialog)||GetWindowThreadProcessId(dialog,IntPtr.Zero)!=GetWindowThreadProcessId(panel,IntPtr.Zero))continue;
                field=FindWindowEx(dialog,IntPtr.Zero,"EDIT",null);
                if(field!=IntPtr.Zero)break;
            }
        }
        if(field==IntPtr.Zero||SendText(field,0xC,IntPtr.Zero,text)==IntPtr.Zero)throw new Exception("Cannot fill folder dialog "+caption+" panel="+panel+" visible="+IsWindowVisible(panel)+" dialog="+dialog+" field="+field);
        PostMessage(dialog,0x111,new IntPtr(1),IntPtr.Zero);
        for(int i=0;i<80&&IsWindowVisible(dialog);i++)Pump(30);
        if(IsWindowVisible(dialog))throw new Exception("Folder dialog did not close "+caption);
    }
    static void Shot(string name){Rect r;GetWindowRect(panel,out r);using(var b=new Bitmap(r.R-r.L,r.B-r.T)){using(var g=Graphics.FromImage(b))g.CopyFromScreen(r.L,r.T,0,0,b.Size);b.Save(Path.Combine(dir,name+".png"));}}
    static void Shortcut(object shell,string file,string target,string args){
        object shortcut=shell.GetType().InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[]{file});
        shortcut.GetType().InvokeMember("TargetPath",BindingFlags.SetProperty,null,shortcut,new object[]{target});
        shortcut.GetType().InvokeMember("Arguments",BindingFlags.SetProperty,null,shortcut,new object[]{args});
        shortcut.GetType().InvokeMember("Save",BindingFlags.InvokeMethod,null,shortcut,null);Marshal.FinalReleaseComObject(shortcut);
    }
    [STAThread] static int Main(string[] args){
        root=Path.GetFullPath(args[0]);dir=Path.Combine(root,"data","tmp","native-launchpad-regression");Directory.CreateDirectory(dir);File.WriteAllText(Path.Combine(dir,"checks.txt"),"");
        string fixtures=Path.Combine(root,"data","tmp","native-launchpad-fixtures"),settings=File.ReadAllText(Path.Combine(root,"data","settings.json"));bool created=false;Process native=null,launched=null;Point original;GetCursorPos(out original);
        try {
            SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();
            if(Directory.Exists(fixtures))throw new Exception("Fixture directory already exists; refusing to overwrite it");Directory.CreateDirectory(Path.Combine(fixtures,"Nested"));created=true;
            object shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            try {
                string executable=Path.Combine(root,"data","tmp","NativeOpening.exe");
                for(int i=0;i<70;++i)Shortcut(shell,Path.Combine(fixtures,"Nested","Launchpad Fixture "+i.ToString("D3")+".lnk"),executable,"--launchpad-fixture "+i);
                Shortcut(shell,Path.Combine(fixtures,"Launchpad Fixture 000.lnk"),executable,"--launchpad-fixture 0");
                Shortcut(shell,Path.Combine(fixtures,"Uninstall Launchpad Fixture.lnk"),executable,"--launchpad-fixture uninstall");
                Shortcut(shell,Path.Combine(fixtures,"Case sensitive lower.lnk"),executable,"--launchpad-fixture case");Shortcut(shell,Path.Combine(fixtures,"Case sensitive upper.lnk"),executable,"--launchpad-fixture CASE");
                Shortcut(shell,Path.Combine(fixtures,"Directory.lnk"),fixtures,"");
                File.WriteAllText(Path.Combine(fixtures,"document.txt"),"test");Shortcut(shell,Path.Combine(fixtures,"Document.lnk"),Path.Combine(fixtures,"document.txt"),"");
            } finally {Marshal.FinalReleaseComObject(shell);}
            native=Process.Start(new ProcessStartInfo(args[1],"--safe"){UseShellExecute=false,CreateNoWindow=true});
            for(int i=0;i<150;i++){Pump(80);try{var s=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));if(Num(s,"pid")==native.Id&&Num(s,"catalog")>0){dock=new IntPtr(Num(s,"dock"));break;}}catch(IOException){}}
            Check(dock!=IntPtr.Zero,"safe native instance initializes");long desktop=Num(State(),"catalog");
            Rect dockBounds;GetWindowRect(dock,out dockBounds);SetCursorPos((dockBounds.L+dockBounds.R)/2,dockBounds.B-1);
            var dockState=State();
            for(int i=0;i<60;i++){
                bool revealed=false;
                foreach(Dictionary<string,object> display in (ArrayList)dockState["displays"])
                    if(Num(display,"dock")==dock.ToInt64()&&Convert.ToDouble(display["reveal"])>=0.99)revealed=true;
                if(revealed)break;
                Pump(50);dockState=State();
            }
            int dockX=(int)Num(dockState,"appDockHitX"),dockY=(int)Num(dockState,"appDockHitY");Check(dockX>0&&dockY>0&&dockY<dockBounds.B-dockBounds.T,"Dock exposes a separate launchpad button");
            panel=OpenDockPage(false);SendMessage(panel,0x10,IntPtr.Zero,IntPtr.Zero);
            panel=OpenDockPage(true);
            Dictionary<string,object> state=null;
            for(int i=0;i<250;i++){Pump(80);state=State();if((bool)state["appsLoaded"]&&!(bool)state["appsBusy"])break;}
            panel=new IntPtr(Num(state,"panel"));edit=FindWindowEx(panel,IntPtr.Zero,"Edit",null);
            Check((bool)state["launchpad"]&&IsWindowVisible(panel)&&edit!=IntPtr.Zero,"launchpad opens with the native search field");
            Check((bool)state["appsLoaded"]&&Num(state,"appCount")>0&&Num(state,"appScanMs")<10000,"real Windows application catalog loads asynchronously without blocking Dock input");
            Check(Num(state,"appShellCount")>0,"Windows AppsFolder supplements Start Menu shortcuts");
            var identities=new HashSet<string>();bool unique=true;foreach(Dictionary<string,object> item in Results(state))unique&=identities.Add((string)item["identity"]);
            Check(unique,"application identities are deduplicated");
            Check(Num(state,"catalog")==desktop,"application scan preserves the separate desktop warehouse");
            for(int i=0;i<30&&Num(State(),"iconCacheCount")<5;i++)Pump(150);state=State();Check(Num(state,"iconCacheCount")>=5,"visible application icons populate the bounded icon cache");Pump(500);Shot("launchpad");
            string shellName=null;foreach(Dictionary<string,object> item in Results(state))if(((string)item["path"]).StartsWith("shell:",StringComparison.OrdinalIgnoreCase)){shellName=(string)item["name"];break;}
            Search(shellName);state=State();Check(Num(state,"appFiltered")>0,"registered Windows application can be found by its displayed name");Shot("store-search");
            Search("launchpad-no-match-93871");Check(Num(State(),"appFiltered")==0,"search displays an empty result without launching anything");
            Search("");SendMessage(dock,0x8028,new IntPtr(26),IntPtr.Zero);Search("Launchpad Fixture");state=State();
            Check(Num(state,"appFiltered")==70,"recursive fixture shortcuts are indexed and the duplicate target is merged");
            Check(Num(state,"appPages")>1,"application grid paginates rather than loading every icon");
            Key(0x22);state=State();Check(Num(state,"appPage")==1,"PageDown navigates to the next page");Key(0x21);Check(Num(State(),"appPage")==0,"PageUp navigates back");
            SendMessage(panel,0x20A,new IntPtr(-120<<16),IntPtr.Zero);Check(Num(State(),"appPage")==1,"mouse wheel changes the launchpad page");Key(0x21);
            PostMessage(edit,0x100,new IntPtr(0x28),IntPtr.Zero);Pump(200);var focus=new GuiInfo {size=(uint)Marshal.SizeOf(typeof(GuiInfo))};GetGUIThreadInfo(GetWindowThreadProcessId(panel,IntPtr.Zero),ref focus);Check(focus.focus==panel&&Num(State(),"appSelected")==Num(State(),"appCols"),"Down moves keyboard focus from search into the application grid");Key(0x27);Check(Num(State(),"appSelected")==Num(State(),"appCols")+1,"Right selects the next application in the grid");Key(9);focus.size=(uint)Marshal.SizeOf(typeof(GuiInfo));GetGUIThreadInfo(GetWindowThreadProcessId(panel,IntPtr.Zero),ref focus);Check(focus.focus==edit,"Tab returns grid keyboard focus to search");
            Search("Case sensitive");Check(Num(State(),"appFiltered")==2,"deduplication preserves case-sensitive argument variants");Search("Launchpad Fixture");
            PostMessage(edit,0x100,new IntPtr(0x74),IntPtr.Zero);
            for(int i=0;i<250;i++){Pump(80);state=State();if(!(bool)state["appsBusy"]&&Num(state,"appFiltered")==0)break;}
            Check(!(bool)state["appsBusy"]&&Num(state,"appFiltered")==0&&Num(state,"appCount")>0,"F5 from the focused search field reloads the real catalog");
            focus.size=(uint)Marshal.SizeOf(typeof(GuiInfo));GetGUIThreadInfo(GetWindowThreadProcessId(panel,IntPtr.Zero),ref focus);
            Check((string)state["query"]=="Launchpad Fixture"&&focus.focus==edit,"refresh preserves the search text and keyboard focus");
            SendMessage(dock,0x8028,new IntPtr(26),IntPtr.Zero);Search("Launchpad Fixture");
            state=State();int x=(int)Num(state,"appFirstX"),y=(int)Num(state,"appFirstY");MoveToPanelPoint(x,y);PostMessage(panel,0x205,IntPtr.Zero,new IntPtr(x|(y<<16)));
            // The context menu is built after querying Jump List/recent files; on a
            // busy desktop that can exceed a fixed 250ms wait. Poll the actual menu.
            IntPtr menu=IntPtr.Zero;
            for(int wait=0;wait<40;wait++){
                Pump(100);menu=IntPtr.Zero;
                while((menu=FindWindowEx(IntPtr.Zero,menu,"#32768",null))!=IntPtr.Zero)
                    if(IsWindowVisible(menu)&&GetWindowThreadProcessId(menu,IntPtr.Zero)==GetWindowThreadProcessId(panel,IntPtr.Zero))break;
                if(menu!=IntPtr.Zero)break;
            }
            IntPtr menuHandle=menu==IntPtr.Zero?IntPtr.Zero:SendMessage(menu,0x1E1,IntPtr.Zero,IntPtr.Zero);
            Check(menuHandle!=IntPtr.Zero&&GetMenuItemCount(menuHandle)>=7,"right click offers the application actions");
            Rect menuItem;if(!GetMenuItemRect(panel,menuHandle,2,out menuItem))throw new Exception("Missing pin menu item");
            var pinPoint=new Point{X=(menuItem.L+menuItem.R)/2,Y=(menuItem.T+menuItem.B)/2};
            SetCursorPos(pinPoint.X,pinPoint.Y);Pump(80);
            mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);Pump(300);
            state=State();bool pinned=false;foreach(Dictionary<string,object> item in (ArrayList)state["dockItems"])if(((string)item["name"]).StartsWith("Launchpad Fixture"))pinned=true;
            Check(pinned,"application context menu pins its launch target in the safe instance");
            double scale=GetDpiForWindow(panel)/96.0;
            // Sidebar order: 全部应用(86) 常用应用(125) 已固定到 Dock(164) 最近打开(203).
            Click((int)(90*scale),(int)(141*scale));state=State();
            Check((string)state["appSection"]=="frequent"&&Num(state,"appFiltered")==0,"frequent category starts empty before any launch is recorded");
            Click((int)(90*scale),(int)(180*scale));state=State();Check((string)state["appSection"]=="pinned"&&Num(state,"appFiltered")==1,"pinned category lists the selected fixture");
            Click((int)(90*scale),(int)(102*scale));Search("Launchpad Fixture 001");state=State();Check(Num(state,"appFiltered")==1,"search selects a single launch target");
            Click((int)Num(state,"appFirstX"),(int)Num(state,"appFirstY"));
            for(int i=0;i<160;i++){
                Pump(25);var processes=Process.GetProcessesByName("NativeOpening");
                if(processes.Length==1&&IsWindowVisible(processes[0].MainWindowHandle)){launched=processes[0];break;}
            }
            Check(launched!=null,"single click shows the disposable application window");Check(!IsWindowVisible(panel),"launchpad closes after launching the application");
            Pump(800);launched.Refresh();Check(IsWindowVisible(launched.MainWindowHandle),"real application remains visible after animation handoff");launched.CloseMainWindow();launched.WaitForExit(3000);
            SendMessage(dock,0x8028,new IntPtr(25),IntPtr.Zero);state=State();Check((string)state["appSection"]=="all"&&Num(state,"appFiltered")==Num(state,"appCount"),"reopening clears the previous search");
            Click((int)(90*scale),(int)(219*scale));Check(Num(State(),"appFiltered")>=1,"recent category includes an application launched from the grid");
            // 常用应用: the launched app is ranked first and carries its launch count.
            Click((int)(90*scale),(int)(141*scale));state=State();
            var frequent=Results(state);Check((string)state["appSection"]=="frequent"&&frequent.Count>=1&&((string)((Dictionary<string,object>)frequent[0])["name"]).StartsWith("Launchpad Fixture 001"),"frequent category lists the launched application first");
            Check(Num(state,"appFrequentMax")>=1,"frequent ranking records how often an app was launched");
            Search("Launchpad Fixture 001");Check(Num(State(),"appFiltered")==1,"frequent category can be searched");
            Click((int)(90*scale),(int)(102*scale));Search("");
            Rect r;GetWindowRect(panel,out r);Click((int)((r.R-r.L)-110*scale),(int)(31*scale));Check(!(bool)State()["launchpad"]&&Num(State(),"catalog")==desktop,"desktop warehouse is accessible after using launchpad");
            SendMessage(dock,0x8028,new IntPtr(25),IntPtr.Zero);Root();string f10=FixtureKey(10),f11=FixtureKey(11),f12=FixtureKey(12),f13=FixtureKey(13);long foldersBefore=Num(State(),"appFolders");
            Drag(f11,f10,false);state=State();Check(ResultIndex(state,f11)<ResultIndex(state,f10)&&Num(state,"appFolders")==foldersBefore,"quick drag reorders icons without accidentally creating a folder");
            Drag(f10,f11,true);state=State();string folder=Owner(state,f10);Check(folder!=""&&Owner(state,f11)==folder&&Num(state,"appFolders")==foldersBefore+1,"dwelling over an icon creates one folder containing both apps");
            Check(ResultIndex(state,f10)<0&&ResultIndex(state,f11)<0&&ResultIndex(state,folder)>=0,"folder members are represented once in the root grid");
            Search("Launchpad Fixture 010");Check(Num(State(),"appFiltered")==1,"global search finds applications inside custom folders");Root();
            var folderTile=Tile(folder);Click((int)Num(folderTile,"x"),(int)Num(folderTile,"y"));state=State();Check((string)state["appFolder"]==folder&&Num(state,"appFiltered")==2,"single click opens a custom folder without launching its contents");
            PostMessage(panel,0x100,new IntPtr(0x71),IntPtr.Zero);FillFolderDialog("重命名启动台文件夹","开发工具 🐳");state=State();Check((string)Folder(state,folder)["name"]=="开发工具 🐳","F2 renames the actual folder using Chinese and emoji");
            Drag(f10,f11,false);state=State();Check(ResultIndex(state,f10)==0&&ResultIndex(state,f11)==1,"folder contents support manual ordering");Shot("custom-folder");
            Key(0x2E);Check(Owner(State(),f10)==""&&(string)State()["appFolder"]==folder,"Delete moves an app out of its folder without deleting any shortcut");
            BeginDrag(f11);SendMessage(panel,0x200,new IntPtr(1),XY((int)(90*scale),(int)(102*scale)));SendMessage(panel,0x202,IntPtr.Zero,XY((int)(90*scale),(int)(102*scale)));Pump(150);state=State();Check((string)state["appFolder"]==""&&Owner(state,f11)==""&&((ArrayList)Folder(state,folder)["apps"]).Count==0,"dragging to the sidebar moves an app out and preserves its empty folder");
            Drag(f12,folder,true);Check(Owner(State(),f12)==folder,"dragging onto an existing empty folder adds the app");
            Root();var orderBefore=json.Serialize(State()["appLayout"]);BeginDrag(f13);var target=Tile(f10);SendMessage(panel,0x200,new IntPtr(1),XY((int)Num(target,"left")+5,(int)Num(target,"y")));Key(0x1B);SendMessage(panel,0x202,IntPtr.Zero,XY((int)Num(target,"x"),(int)Num(target,"y")));Pump(150);
            Check(json.Serialize(State()["appLayout"])==orderBefore&&IsWindowVisible(panel),"Escape cancels a drag and the following mouse-up cannot launch an app");
            BeginDrag(f13);SendMessage(panel,0x200,new IntPtr(1),XY(-30,-30));SendMessage(panel,0x202,IntPtr.Zero,XY(-30,-30));Check(json.Serialize(State()["appLayout"])==orderBefore,"dropping outside launchpad leaves the saved arrangement unchanged");
            BeginDrag(f13);GetWindowRect(panel,out r);int edgeX=(r.R-r.L)-(int)(15*scale),edgeY=(int)(180*scale);long oldPage=Num(State(),"appPage");
            MoveToPanelPoint(edgeX,edgeY);SendMessage(panel,0x200,new IntPtr(1),XY(edgeX,edgeY));
            for(int i=0;i<40&&Num(State(),"appPage")==oldPage;i++)Pump(40);
            Check(Num(State(),"appPage")==oldPage+1,"holding a dragged icon at the page edge advances one page");
            var nextTile=(Dictionary<string,object>)((ArrayList)State()["appTiles"])[0];
            int dropX=(int)Num(nextTile,"left")+5,dropY=(int)Num(nextTile,"y");MoveToPanelPoint(dropX,dropY);
            SendMessage(panel,0x200,new IntPtr(1),XY(dropX,dropY));SendMessage(panel,0x202,IntPtr.Zero,XY(dropX,dropY));state=State();Check(ResultIndex(state,f13)<ResultIndex(state,(string)nextTile["identity"]),"cross-page drag commits the application at its new position");
            var savedLayout=json.Serialize(State()["appLayout"]);SendMessage(panel,0x10,IntPtr.Zero,IntPtr.Zero);SendMessage(dock,0x8028,new IntPtr(25),IntPtr.Zero);Root();Check(json.Serialize(State()["appLayout"])==savedLayout,"closing and reopening launchpad retains custom ordering and folder names");Shot("custom-layout");
            folderTile=Tile(folder);Click((int)Num(folderTile,"x"),(int)Num(folderTile,"y"));GetWindowRect(panel,out r);Click((int)((r.R-r.L)-105*scale),(int)(92*scale));state=State();Check(Num(state,"appFolders")==foldersBefore&&Owner(state,f12)==""&&ResultIndex(state,f12)>=0,"dissolving a folder keeps its applications in the root grid");
            PostMessage(panel,0x202,IntPtr.Zero,XY((int)(265*scale),(int)(92*scale)));FillFolderDialog("新建启动台文件夹","空文件夹");state=State();string emptyFolder=(string)state["appFolder"];Check(emptyFolder!=""&&Num(state,"appFiltered")==0,"toolbar creates an empty named folder ready to receive applications");Key(0x1B);Check(IsWindowVisible(panel)&&(string)State()["appFolder"]=="","Escape in a folder returns to launchpad before closing the panel");
            Check(Process.GetProcessesByName("NativeOpening").Length==0,"layout editing never starts an application fixture");
            Check(File.ReadAllText(Path.Combine(root,"data","settings.json"))==settings,"safe regression leaves persisted settings unchanged");
            SendMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);native.WaitForExit(6000);Check(native.HasExited,"safe native instance shuts down normally");
            string originalRoot=root,restartRoot=Path.Combine(dir,"restart-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(Path.Combine(restartRoot,"data","tmp","native-launchpad-fixtures"));
            foreach(string file in Directory.GetFiles(fixtures,"*",SearchOption.AllDirectories)){string targetFile=Path.Combine(restartRoot,"data","tmp","native-launchpad-fixtures",file.Substring(fixtures.Length+1));Directory.CreateDirectory(Path.GetDirectoryName(targetFile));File.Copy(file,targetFile);}
            string restartSettings=json.Serialize(new Dictionary<string,object>{{"launchpadLayout",json.DeserializeObject(savedLayout)},{"unrelated",new Dictionary<string,object>{{"preserve",17}}}});File.WriteAllText(Path.Combine(restartRoot,"data","settings.json"),restartSettings);
            root=restartRoot;dock=IntPtr.Zero;panel=IntPtr.Zero;edit=IntPtr.Zero;native=Process.Start(new ProcessStartInfo(args[1],"--safe --root \""+restartRoot+"\""){UseShellExecute=false,CreateNoWindow=true});
            for(int i=0;i<160;i++){Pump(80);try{state=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-safe-state.json")));if(Num(state,"pid")==native.Id&&Num(state,"catalog")>0){dock=new IntPtr(Num(state,"dock"));break;}}catch(IOException){}}
            Check(dock!=IntPtr.Zero,"restart fixture initializes from a separate temporary settings directory");SendMessage(dock,0x8028,new IntPtr(25),IntPtr.Zero);
            for(int i=0;i<250;i++){Pump(80);state=State();if((bool)state["appsLoaded"]&&!(bool)state["appsBusy"])break;}
            panel=new IntPtr(Num(state,"panel"));edit=FindWindowEx(panel,IntPtr.Zero,"Edit",null);SendMessage(dock,0x8028,new IntPtr(26),IntPtr.Zero);state=State();
            Check(json.Serialize(state["appLayout"])==savedLayout&&Owner(state,f12)==folder&&(string)Folder(state,folder)["name"]=="开发工具 🐳","process restart restores disk ordering, Chinese folder name, and membership");
            Check(File.ReadAllText(Path.Combine(root,"data","settings.json"))==restartSettings&&File.ReadAllText(Path.Combine(originalRoot,"data","settings.json"))==settings,"restart validation preserves both unrelated settings and the real user settings");
            SendMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);native.WaitForExit(6000);Check(native.HasExited,"restarted test instance shuts down normally");
            File.WriteAllText(Path.Combine(dir,"results.json"),json.Serialize(new{passed=passed,failed=0}));return 0;
        } catch(Exception e){
            try{
                IntPtr ignored;
                if(dock!=IntPtr.Zero)SendMessageTimeout(dock,0x8028,IntPtr.Zero,IntPtr.Zero,2,300,out ignored);
                File.Copy(Path.Combine(root,"data","tmp","native-safe-state.json"),Path.Combine(dir,"failure-state.json"),true);
            }catch(IOException){}
            File.WriteAllText(Path.Combine(dir,"error.txt"),e.ToString());return 1;
        }
        finally {
            if(launched!=null&&!launched.HasExited){
                launched.CloseMainWindow();
                if(!launched.WaitForExit(3000)){launched.Kill();launched.WaitForExit(1500);}
            }
            if(native!=null&&!native.HasExited){
                uint owner;GetWindowThreadProcessId(panel,out owner);
                if(owner==native.Id)PostMessage(panel,0x1F,IntPtr.Zero,IntPtr.Zero);
                GetWindowThreadProcessId(dock,out owner);
                if(owner==native.Id)PostMessage(dock,0x8028,new IntPtr(9),IntPtr.Zero);
                if(!native.WaitForExit(5000)){native.Kill();native.WaitForExit(1500);}
            }
            SetCursorPos(original.X,original.Y);if(created)Directory.Delete(fixtures,true);
        }
    }
}
