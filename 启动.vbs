Option Explicit
' Desktop Vault - silent launcher (no console window)
'
' Electron is started through WMI (Win32_Process.Create) instead of
' WScript.Shell.Run. A WMI-created process belongs to the WMI provider, not to
' this script's process tree / job object. Without that, launching the app from
' inside another program (e.g. DeepSeek Harness) makes Windows kill the whole
' tree when that program exits - taking the Dock and the hidden taskbar with it.
Dim fso, sh, root, exePath, appPath, cmdLine, wmi, procClass, procId, rc, wdCmd, wdPid

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = root & "\runtime\electron\electron.exe"
appPath = root & "\app"

If Not fso.FileExists(exePath) Then
  MsgBox "Electron runtime not found:" & vbCrLf & exePath, 16, "Desktop Vault"
  WScript.Quit 1
End If

' Remove inherited ELECTRON_RUN_AS_NODE (otherwise Electron degrades to plain Node)
On Error Resume Next
sh.Environment("Process").Remove("ELECTRON_RUN_AS_NODE")
On Error GoTo 0

cmdLine = """" & exePath & """ """ & appPath & """"
rc = -1
procId = 0

On Error Resume Next
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
If Err.Number = 0 Then
  Set procClass = wmi.Get("Win32_Process")
  If Err.Number = 0 Then rc = procClass.Create(cmdLine, root, Null, procId)
End If
On Error GoTo 0

If rc = 0 And procId > 0 Then
  ' Watchdog: if the app is ever force-killed or crashes, put the taskbar and the
  ' desktop icons back (otherwise the desktop stays hidden with no Dock). It is a
  ' WMI process too, so it outlives whatever started this script.
  On Error Resume Next
  wdCmd = """" & root & "\app\bin\DesktopIcons.exe"" watchdog " & procId & " """ & exePath & """"
  procClass.Create wdCmd, root, Null, wdPid
  Err.Clear
  On Error GoTo 0
End If

If rc <> 0 Then
  ' WMI unavailable: fall back to a plain launch (still fine when this script
  ' itself was started by Explorer)
  sh.CurrentDirectory = root
  sh.Run cmdLine, 1, False
End If
