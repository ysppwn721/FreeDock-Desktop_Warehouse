param(
  [long]$Hwnd = 0,
  [int]$Cmd = 0,
  [switch]$Query
)
$ErrorActionPreference = 'Stop'
Add-Type -Name Win -Namespace Native -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out RECT r);
public struct RECT { public int Left, Top, Right, Bottom; }
'@
$h = [IntPtr]$Hwnd
if (-not $Query) { [void][Native.Win]::ShowWindow($h, $Cmd); Start-Sleep -Milliseconds 250 }
$r = New-Object Native.Win+RECT
[void][Native.Win]::GetWindowRect($h, [ref]$r)
$vis = [Native.Win]::IsWindowVisible($h)
Write-Output ("VISIBLE={0} RECT={1},{2},{3}x{4}" -f $vis, $r.Left, $r.Top, ($r.Right - $r.Left), ($r.Bottom - $r.Top))
