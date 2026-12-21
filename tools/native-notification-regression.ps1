param([string]$HelperExe = 'app\bin\DesktopIcons-next.exe')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  $directory = Join-Path $root 'data\tmp\native-notifications'
  New-Item -ItemType Directory -Force $directory | Out-Null
  $source = (Resolve-Path -LiteralPath $HelperExe).Path
  $assembly = Join-Path $directory ([IO.Path]::GetFileName($source))
  Copy-Item -LiteralPath $source -Destination $assembly -Force
  & $compiler /nologo /target:exe /out:$directory\QQ.exe /r:System.Drawing.dll /r:System.Windows.Forms.dll tools\fixtures\NativeNotification.cs
  if ($LASTEXITCODE) { throw 'Notification fixture build failed' }
  Copy-Item -LiteralPath $directory\QQ.exe -Destination $directory\Weixin.exe -Force
  & $compiler /nologo /target:exe /out:$directory\NativeNotificationRegression.exe /r:$assembly /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll tools\native-notification-regression.cs
  if ($LASTEXITCODE) { throw 'Notification regression build failed' }
  & $directory\NativeNotificationRegression.exe | Tee-Object -FilePath $directory\results.txt
  if ($LASTEXITCODE) { throw 'Notification regression failed' }
  & $compiler /nologo /target:exe /out:$directory\WeChatBlinkRegression.exe /r:$assembly /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll tools\native-wechat-blink-regression.cs
  if ($LASTEXITCODE) { throw 'WeChat blink regression build failed' }
  & $directory\WeChatBlinkRegression.exe | Tee-Object -FilePath $directory\wechat-blink-results.txt
  if ($LASTEXITCODE) { throw 'WeChat blink regression failed' }
} finally { Pop-Location }
