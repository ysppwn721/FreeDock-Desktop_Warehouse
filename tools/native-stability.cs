using System;
using System.Drawing;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Real work-area regression using only a temporary maximized test window.
class NativeStability : Form {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L,T,R,B; }
    [StructLayout(LayoutKind.Sequential)] struct Monitor { public int Size; public Rect Bounds,Work; public uint Flags; }
    delegate bool EnumProc(IntPtr h,IntPtr p);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int cmd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb,IntPtr p);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,System.Text.StringBuilder b,int n);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h,uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr h,ref Monitor m);
    [DllImport("dwmapi.dll",EntryPoint="DwmGetWindowAttribute")] static extern int DwmInt(IntPtr h,int a,out int n,int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int a,out Rect r,int n);
    string output; Timer timer=new Timer {Interval=30};Stopwatch watch=new Stopwatch();Point original;Rect baselineFrame,baselineWork,baselineDock;IntPtr dock;int samples,workChanges,frameChanges,dockChanges,taskbarVisible,stage=-1;
    NativeStability(string root){output=Path.Combine(root,"data","tmp","native-stability.json");var state=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"data","tmp","native-state.json")));dock=new IntPtr(Convert.ToInt64(state["dock"]));Text="Vault shell fixture native work-area stability";BackColor=Color.FromArgb(221,240,253);Controls.Add(new Label {Text="Native Dock work-area stability check",AutoSize=true,Left=70,Top=90,Font=new Font("Segoe UI",26)});GetCursorPos(out original);Shown+=(s,e)=>{ShowWindow(Handle,3);watch.Start();timer.Start();};FormClosed+=(s,e)=>{timer.Stop();SetCursorPos(original.X,original.Y);};timer.Tick+=Tick;}
    static bool Equal(Rect a,Rect b){return a.L==b.L&&a.T==b.T&&a.R==b.R&&a.B==b.B;}
    void Tick(object sender,EventArgs args){var mi=new Monitor {Size=Marshal.SizeOf(typeof(Monitor))};GetMonitorInfo(MonitorFromWindow(Handle,2),ref mi);int next=(int)(watch.ElapsedMilliseconds/5000);if(next!=stage){stage=next;int x=stage==2?mi.Bounds.L+25:stage==3?mi.Bounds.R-25:(mi.Bounds.L+mi.Bounds.R)/2;SetCursorPos(x,stage==0?mi.Bounds.T+200:mi.Bounds.B-1);}if(watch.ElapsedMilliseconds<1200)return;Rect frame,dockRect;DwmGetWindowAttribute(Handle,9,out frame,Marshal.SizeOf(typeof(Rect)));GetWindowRect(dock,out dockRect);if(samples==0){baselineFrame=frame;baselineWork=mi.Work;baselineDock=dockRect;}else{if(!Equal(mi.Work,baselineWork))workChanges++;if(!Equal(frame,baselineFrame))frameChanges++;if(!Equal(dockRect,baselineDock))dockChanges++;}uint shellPid;GetWindowThreadProcessId(GetShellWindow(),out shellPid);EnumWindows((h,p)=>{uint pid;GetWindowThreadProcessId(h,out pid);if(pid!=shellPid)return true;var name=new System.Text.StringBuilder(100);GetClassName(h,name,100);if((name.ToString()=="Shell_TrayWnd"||name.ToString()=="Shell_SecondaryTrayWnd")&&IsWindowVisible(h)){int cloak;DwmInt(h,14,out cloak,4);Rect tr;GetWindowRect(h,out tr);if(cloak==0&&tr.R>mi.Bounds.L&&tr.L<mi.Bounds.R&&tr.B>mi.Bounds.T+4&&tr.T<mi.Bounds.B-4)taskbarVisible++;}return true;},IntPtr.Zero);samples++;if(watch.ElapsedMilliseconds<20000)return;bool ok=workChanges==0&&frameChanges==0&&dockChanges==0&&taskbarVisible==0&&mi.Work.T==45&&mi.Work.B==mi.Bounds.B&&frame.B==mi.Bounds.B;File.WriteAllText(output,"{\"ok\":"+(ok?"true":"false")+",\"samples\":"+samples+",\"workChanges\":"+workChanges+",\"frameChanges\":"+frameChanges+",\"dockChanges\":"+dockChanges+",\"taskbarVisible\":"+taskbarVisible+",\"workTop\":"+mi.Work.T+",\"workBottom\":"+mi.Work.B+"}");Environment.ExitCode=ok?0:1;Close();}
    [STAThread] static void Main(string[]args){SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();Application.Run(new NativeStability(Path.GetFullPath(args[0])));}
}
