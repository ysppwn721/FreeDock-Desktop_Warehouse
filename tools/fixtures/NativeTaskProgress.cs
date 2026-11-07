using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

[ComImport,Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface FixtureTaskbar {
 [PreserveSig] int HrInit();[PreserveSig] int AddTab(IntPtr h);[PreserveSig] int DeleteTab(IntPtr h);[PreserveSig] int ActivateTab(IntPtr h);[PreserveSig] int SetActiveAlt(IntPtr h);[PreserveSig] int MarkFullscreenWindow(IntPtr h,[MarshalAs(UnmanagedType.Bool)]bool full);
 [PreserveSig] int SetProgressValue(IntPtr h,ulong complete,ulong total);[PreserveSig] int SetProgressState(IntPtr h,uint state);
}
class NativeTaskProgressFixture:Form {
 FixtureTaskbar taskbar;
 NativeTaskProgressFixture(){Text="Vault shell fixture task progress COM";Width=520;Height=300;StartPosition=FormStartPosition.CenterScreen;taskbar=(FixtureTaskbar)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("56fdf344-fd6d-11d0-958a-006097c9a090")));Marshal.ThrowExceptionForHR(taskbar.HrInit());Controls.Add(new Label{Dock=DockStyle.Fill,Text="Disposable Windows ITaskbarList3 progress fixture",TextAlign=System.Drawing.ContentAlignment.MiddleCenter});}
 protected override void WndProc(ref Message m){if(m.Msg==0x8040){uint state=(uint)m.WParam.ToInt64();int result=taskbar.SetProgressState(Handle,state);if(result>=0&&(state==2||state==4||state==8))result=taskbar.SetProgressValue(Handle,(ulong)m.LParam.ToInt64(),10000);m.Result=new IntPtr(result);return;}base.WndProc(ref m);}
 protected override void OnFormClosed(FormClosedEventArgs e){taskbar.SetProgressState(Handle,0);Marshal.ReleaseComObject(taskbar);base.OnFormClosed(e);}
 [STAThread]static void Main(){Application.EnableVisualStyles();Application.Run(new NativeTaskProgressFixture());}
}
