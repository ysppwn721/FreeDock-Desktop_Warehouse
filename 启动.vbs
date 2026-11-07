Option Explicit
' Native Win32 launcher; WMI detaches from the launching terminal/job.
Dim fso, sh, root, exePath, cmdLine, wmi, rc, processId
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = root & "\app\bin\DesktopVault.exe"
If Not fso.FileExists(exePath) Then
  MsgBox "Native application missing. Run native\build.cmd first." & vbCrLf & exePath, 16, "Desktop Vault"
  WScript.Quit 1
End If
cmdLine = """" & exePath & """"
rc = -1
On Error Resume Next
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
If Err.Number = 0 Then rc = wmi.Get("Win32_Process").Create(cmdLine, root, Null, processId)
On Error GoTo 0
If rc <> 0 Then
  sh.CurrentDirectory = root
  sh.Run cmdLine, 1, False
End If