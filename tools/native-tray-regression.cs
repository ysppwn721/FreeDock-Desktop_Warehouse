using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Isolated helper assembly state and a disposable callback window. Never starts
// the tray host or sends input to an existing application.
class NativeTrayRegression : Form {
    const int Callback = 0x8401;
    readonly List<long[]> received = new List<long[]>();
    static int passed;
    static readonly BindingFlags PrivateStatic = BindingFlags.Static | BindingFlags.NonPublic;
    static object Call(string name, params object[] args) { return typeof(DesktopIcons).GetMethod(name, PrivateStatic).Invoke(null, args); }
    static Dictionary<string,object> Parse(object text) { return new JavaScriptSerializer().Deserialize<Dictionary<string,object>>((string)text); }
    static void Check(bool result, string label) { if (!result) throw new Exception(label); Console.WriteLine("PASS " + label); passed++; }
    protected override void WndProc(ref Message m) { if (m.Msg == Callback) received.Add(new long[] {m.WParam.ToInt64(), m.LParam.ToInt64()}); base.WndProc(ref m); }
    void Pump() { for (int i=0;i<20;i++) { Application.DoEvents(); Thread.Sleep(5); } }
    void Packet(int message, uint uid, uint flags, uint timeoutOrVersion, uint callback=Callback) {
        var bytes=new byte[968];
        Array.Copy(BitConverter.GetBytes(0x34753423u),0,bytes,0,4);
        Array.Copy(BitConverter.GetBytes(message),0,bytes,4,4);
        Array.Copy(BitConverter.GetBytes(956),0,bytes,8,4);
        Array.Copy(BitConverter.GetBytes(unchecked((int)Handle.ToInt64())),0,bytes,12,4);
        Array.Copy(BitConverter.GetBytes(uid),0,bytes,16,4);
        Array.Copy(BitConverter.GetBytes(flags),0,bytes,20,4);
        Array.Copy(BitConverter.GetBytes(callback),0,bytes,24,4);
        Array.Copy(Encoding.Unicode.GetBytes("Packet fixture"),0,bytes,32,28);
        Array.Copy(BitConverter.GetBytes(timeoutOrVersion),0,bytes,808,4);
        Call("TrayHostParseCompact",bytes,bytes.Length);
    }
    void GuidPacket(int message, uint uid, Guid guid, uint version=0, bool owner=true, int length=968) {
        var bytes=new byte[968];
        Array.Copy(BitConverter.GetBytes(0x34753423u),0,bytes,0,4);
        Array.Copy(BitConverter.GetBytes(message),0,bytes,4,4);
        Array.Copy(BitConverter.GetBytes(956),0,bytes,8,4);
        Array.Copy(BitConverter.GetBytes(owner?unchecked((int)Handle.ToInt64()):0),0,bytes,12,4);
        Array.Copy(BitConverter.GetBytes(uid),0,bytes,16,4);
        Array.Copy(BitConverter.GetBytes(0x25u),0,bytes,20,4);
        Array.Copy(BitConverter.GetBytes((uint)Callback),0,bytes,24,4);
        Array.Copy(BitConverter.GetBytes(version),0,bytes,808,4);
        Array.Copy(guid.ToByteArray(),0,bytes,944,16);
        Call("TrayHostParseCompact",bytes,length);
    }
    string Key(uint uid) { return Handle.ToInt64()+":"+uid+":"+Guid.Empty.ToString("N"); }
    bool LegacyRight(uint uid) {
        received.Clear();Call("TrayHostClick",Key(uid),"right",false);Pump();
        return received.Count==2&&received[0][0]==uid&&received[0][1]==0x204&&received[1][1]==0x205;
    }
    bool ModernRight(uint uid) {
        received.Clear();Call("TrayHostClick",Key(uid),"right",false);Pump();
        return received.Count==1&&(received[0][1]>>16)==uid&&(received[0][1]&0xffff)==0x7b;
    }
    [STAThread] static int Main() {
        try {
            Environment.SetEnvironmentVariable("DSH_CLICK_MODE", null);
            Environment.SetEnvironmentVariable("DSH_CLICK_EVENTS", null);
            using (var form = new NativeTrayRegression()) {
                form.Text="Vault shell fixture tray callbacks";
                form.Show();
                typeof(DesktopIcons).GetField("trayHostHwnd", PrivateStatic).SetValue(null, form.Handle);
                Call("TrayHostUpsert", form.Handle, 101u, Guid.Empty, 7u, (uint)Callback, SystemIcons.Information.Handle, "Tray fixture legacy", 0u);
                Call("TrayHostUpsert", form.Handle, 202u, Guid.Empty, 7u, (uint)Callback, SystemIcons.Application.Handle, "Tray fixture v4", 4u);
                var list = Parse(Call("TrayHostList", false));
                var items = (System.Collections.ArrayList)list["items"];
                Check(items.Count==2, "tray enumerates both disposable icons");
                var legacy=(Dictionary<string,object>)items[0]; var modern=(Dictionary<string,object>)items[1];
                string uri=(string)modern["icon"];
                using (var stream=new MemoryStream(Convert.FromBase64String(uri.Substring(uri.IndexOf(',')+1))))
                using (var image=Image.FromStream(stream)) Check(image.Width==48 && image.Height==48, "tray exports a valid high resolution PNG");
                var direct=Parse(Call("TrayHostList", true));
                var directItems=(System.Collections.ArrayList)direct["items"];
                var directItem=(Dictionary<string,object>)directItems[0];
                Check(!directItem.ContainsKey("icon")&&Convert.ToInt64(directItem["hicon"])!=0,"native tray path supplies registered HICON without PNG conversion");
                using(var source=Icon.FromHandle(SystemIcons.Information.Handle))
                using(var native=Icon.FromHandle(new IntPtr(Convert.ToInt64(directItem["hicon"]))))
                    Check(source.Width==native.Width&&source.Height==native.Height,"native tray preserves the supplied icon pixel dimensions");
                string legacyKey=(string)legacy["key"], modernKey=(string)modern["key"];
                Check(legacyKey!=modernKey && modernKey.Contains(":202:"), "tray identities distinguish icons sharing a window");
                Check((bool)Parse(Call("TrayHostClick", legacyKey, "left", false))["ok"], "legacy tray click is accepted");
                form.Pump();
                Check(form.received.Count==2 && form.received[0][0]==101 && form.received[0][1]==0x201 && form.received[1][1]==0x202, "legacy callback gets one down and one up");
                form.received.Clear();
                Call("TrayHostClick", modernKey, "left", false); form.Pump();
                Check(form.received.Count==2 && (form.received[0][1]>>16)==202 && (form.received[0][1]&0xffff)==0x201 && (form.received[1][1]&0xffff)==0x400, "v4 left click uses packed identity and NIN_SELECT once");
                form.received.Clear();
                Call("TrayHostClick", modernKey, "right", false); form.Pump();
                Check(form.received.Count==1 && (form.received[0][1]>>16)==202 && (form.received[0][1]&0xffff)==0x7b, "v4 right click sends one standard WM_CONTEXTMENU callback");
                form.received.Clear();Call("TrayHostClick",modernKey,"open",false);form.Pump();
                Check(form.received.Count==4&&(form.received[2][1]&0xffff)==0x203&&(form.received[3][1]&0xffff)==0x400,"v4 explicit open includes double click with correctly packed identity");
                form.received.Clear();
                DesktopIcons.TrayHostCommand(new[]{"tray-host","click",modernKey,"--button=right","--x=-120","--y=314"});form.Pump();
                Check(form.received.Count==1&&(short)(form.received[0][0]&0xffff)==-120&&(short)((form.received[0][0]>>16)&0xffff)==314,"context callback keeps the original click position including negative monitor coordinates");
                form.received.Clear();
                DesktopIcons.TrayHostCommand(new[]{"tray-host","click",modernKey,"--button=double"});form.Pump();
                Check(form.received.Count==2&&(form.received[0][1]&0xffff)==0x203&&(form.received[1][1]&0xffff)==0x400,"second half of a double click never repeats the initial single click");
                form.received.Clear();
                Check(!(bool)Parse(Call("TrayHostClick", "0:202:"+Guid.Empty.ToString("N"), "left", false))["ok"], "stale tray identity is rejected");
                form.Pump(); Check(form.received.Count==0, "stale identity never clicks another icon");
                form.Packet(0,303,5,15000);
                Check(form.LegacyRight(303),"ADD balloon timeout never becomes a callback version");
                form.Packet(4,303,0,4);
                form.Packet(1,303,4,15000);
                Check(form.ModernRight(303),"MODIFY timeout preserves the explicit v4 protocol");
                form.Packet(4,303,0,0);
                Check(form.LegacyRight(303),"SETVERSION zero explicitly restores legacy callbacks");
                form.Packet(4,303,0,4);
                form.Packet(0,303,5,0);
                Check(form.LegacyRight(303),"re-registration after update resets the old callback version");
                form.Packet(4,303,0,4);
                form.Packet(4,303,0,15000);
                Check(form.ModernRight(303),"invalid SETVERSION does not corrupt a registered protocol");
                form.Packet(1,303,4,0,0x9876);
                Check(form.ModernRight(303),"MODIFY without NIF_MESSAGE never overwrites the live callback");
                form.Packet(1,303,1,0,Callback);
                var snapshot=Path.Combine(Path.GetTempPath(),"vault-tray-"+Guid.NewGuid().ToString("N")+".bin");
                try {
                    Call("TrayHostSaveRegistrations",snapshot);
                    var entries=(System.Collections.IList)typeof(DesktopIcons).GetField("trayHostEntries",PrivateStatic).GetValue(null);
                    foreach(var entry in entries)Call("TrayHostReleaseIcon",entry);entries.Clear();
                    Call("TrayHostLoadRegistrations",snapshot);
                    Check(entries.Count==3&&form.ModernRight(303),"update restores verified live owners with callback and v4 protocol");
                    Check((bool)Parse(Call("TrayHostList",true))["ok"],"restored native icon pixels have live independent handles");
                    form.Packet(0,303,5,0);Call("TrayHostLoadRegistrations",snapshot);
                    Check(form.LegacyRight(303),"fresh registration after restart wins over cached callback version");
                    foreach(var entry in entries)Call("TrayHostReleaseIcon",entry);entries.Clear();
                    // Corrupt only the saved process creation time. A valid HWND
                    // must not make an old process identity safe to resurrect.
                    var bytes=File.ReadAllBytes(snapshot);
                    int creationOffset=4+8+4+8+4+16+4+4+4;
                    Array.Copy(BitConverter.GetBytes(1L),0,bytes,creationOffset,8);File.WriteAllBytes(snapshot,bytes);
                    Call("TrayHostLoadRegistrations",snapshot);
                    Check(entries.Count==2,"reused process or owner identity is rejected during update restore");
                    form.received.Clear();
                    foreach(var entry in entries)Call("TrayHostReleaseIcon",entry);entries.Clear();
                    Call("TrayHostUpsert",form.Handle,909u,Guid.Empty,5u,(uint)Callback,IntPtr.Zero,"current",0u);
                    string exe=System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
                    Call("TrayHostClickCurrent","0:909:"+Guid.Empty.ToString("N"),exe,"right",false);form.Pump();
                    Check(form.received.Count==2&&form.received[0][0]==909,"stale tray entry resolves a unique current app registration exactly once");
                    form.received.Clear();var mismatch=Parse(Call("TrayHostClickCurrent",form.Key(909),exe+".different","left",false));form.Pump();
                    Check(!(bool)mismatch["ok"]&&form.received.Count==0,"reused exact tray key cannot click an unrelated executable identity");
                    Call("TrayHostUpsert",form.Handle,910u,Guid.Empty,5u,(uint)Callback,IntPtr.Zero,"second account",0u);
                    form.received.Clear();var ambiguous=Parse(Call("TrayHostClickCurrent","0:909:"+Guid.Empty.ToString("N"),exe,"left",false));form.Pump();
                    Check(!(bool)ambiguous["ok"]&&form.received.Count==0,"ambiguous stale tray identity never clicks a different account");
                } finally {if(File.Exists(snapshot))File.Delete(snapshot);}
                using(var stale=new Form()) {
                    var staleHandle=stale.Handle;
                    Call("TrayHostUpsert",staleHandle,404u,Guid.Empty,5u,(uint)Callback,IntPtr.Zero,"stale",0u);
                    string staleKey=staleHandle.ToInt64()+":404:"+Guid.Empty.ToString("N");stale.Dispose();
                    Check(!(bool)Parse(Call("TrayHostClick",staleKey,"right",false))["ok"],"destroyed owner window reports failure instead of success");
                }
                var bounded=(System.Collections.IList)typeof(DesktopIcons).GetField("trayHostEntries",PrivateStatic).GetValue(null);
                foreach(var entry in bounded)Call("TrayHostReleaseIcon",entry);bounded.Clear();
                var guidA=Guid.NewGuid();var guidB=Guid.NewGuid();
                var migration=Path.Combine(Path.GetTempPath(),"vault-tray-migration-"+Guid.NewGuid().ToString("N")+".bin");
                try {
                    Call("TrayHostUpsert",form.Handle,42u,Guid.Empty,5u,(uint)Callback,IntPtr.Zero,"old cache",0u);
                    Call("TrayHostSaveRegistrations",migration);
                    foreach(var entry in bounded)Call("TrayHostReleaseIcon",entry);bounded.Clear();
                    Call("TrayHostLoadRegistrations",migration);
                    form.GuidPacket(0,42,guidA);
                    Check(bounded.Count==1,"fresh GUID registration removes its legacy numeric cache alias");
                    Call("TrayHostLoadRegistrations",migration);
                    Check(bounded.Count==1,"late cache restore cannot resurrect an alias after fresh GUID registration");
                    Call("TrayHostUpsert",form.Handle,42u,Guid.Empty,5u,(uint)Callback,IntPtr.Zero,"separate live icon",0u);
                    form.GuidPacket(1,42,guidA);
                    Check(bounded.Count==2,"fresh numeric icons coexist with GUID icons sharing an owner and id");
                } finally { if(File.Exists(migration))File.Delete(migration); }
                foreach(var entry in bounded)Call("TrayHostReleaseIcon",entry);bounded.Clear();
                form.GuidPacket(0,42,guidA);form.GuidPacket(0,42,guidB);
                Check(bounded.Count==2,"two GUID registrations sharing an owner and numeric id remain distinct");
                string guidKey=form.Handle.ToInt64()+":42:"+guidA.ToString("N");
                Check((bool)Parse(Call("TrayHostClick",guidKey,"right",true))["ok"],"GUID registration keeps its clickable stable identity");
                form.GuidPacket(4,999,guidA,4,false);
                form.received.Clear();Call("TrayHostClick",guidKey,"right",false);form.Pump();
                Check(form.received.Count==1&&(form.received[0][1]&0xffff)==0x7b,"GUID-only version update selects the matching icon without an owner or numeric id");
                form.GuidPacket(2,999,guidB,0,false);
                Check(bounded.Count==1&&(bool)Parse(Call("TrayHostClick",guidKey,"right",true))["ok"],"GUID-only deletion leaves the other icon usable");
                form.GuidPacket(0,42,Guid.NewGuid(),0,true,950);
                Check(bounded.Count==1,"truncated GUID packet cannot create or replace a registration");
                using(var replacement=new Form()) {
                    Call("TrayHostUpsert",replacement.Handle,99u,guidA,5u,(uint)Callback,IntPtr.Zero,"updated owner",0u);
                    Check(bounded.Count==1,"updated GUID owner replaces the old registration without leaving a duplicate");
                    string newKey=replacement.Handle.ToInt64()+":99:"+guidA.ToString("N");
                    Check((bool)Parse(Call("TrayHostClick",newKey,"left",true))["ok"]&&!(bool)Parse(Call("TrayHostClick",guidKey,"left",true))["ok"],"updated GUID registration targets only the new live callback");
                    form.GuidPacket(0,42,guidB);
                    var rebound=Parse(Call("TrayHostClickCurrent",guidKey,System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName,"right",true));
                    Check((bool)rebound["ok"]&&(string)rebound["t"]=="updated owner","stale GUID key resolves its updated owner even with another account in the same executable");
                }
                foreach(var entry in bounded)Call("TrayHostReleaseIcon",entry);bounded.Clear();
                Call("TrayHostUpsert",IntPtr.Zero,1u,Guid.Empty,5u,(uint)Callback,IntPtr.Zero,"invalid owner",0u);
                Call("TrayHostUpsert",form.Handle,2u,Guid.Empty,5u,0x10u,IntPtr.Zero,"invalid callback",0u);
                Check(bounded.Count==0,"invalid owners and system-message callbacks cannot register");
                var truncated=new byte[32];Array.Copy(BitConverter.GetBytes(0x34753423u),0,truncated,0,4);
                Call("TrayHostParseCompact",truncated,20);
                Check(bounded.Count==0,"truncated compact tray packets are rejected");
                for(uint i=0;i<520;i++)Call("TrayHostUpsert",form.Handle,1000u+i,Guid.Empty,5u,(uint)Callback,IntPtr.Zero,"bounded fixture",0u);
                Check(bounded.Count==512,"tray registrations have a fixed memory capacity");
                Call("TrayHostUpsert",form.Handle,1000u,Guid.Empty,5u,(uint)Callback,IntPtr.Zero,"updated at capacity",0u);
                Check(bounded.Count==512&&form.LegacyRight(1000),"existing tray callbacks keep working at capacity");
                foreach(var entry in bounded)Call("TrayHostReleaseIcon",entry);bounded.Clear();
                typeof(DesktopIcons).GetField("trayHostHwnd", PrivateStatic).SetValue(null, IntPtr.Zero);
                Console.WriteLine("{\"passed\":"+passed+",\"failed\":0}");
                return 0;
            }
        } catch (Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}
