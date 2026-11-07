param([string]$Compiler = '')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
 $version=(Get-Content -Raw -Encoding UTF8 app/package.json | ConvertFrom-Json).version
 if($version -notmatch '^\d+\.\d+\.\d+$'){throw 'Invalid package version'}
 if(-not $Compiler -and $env:DESKTOP_VAULT_ISCC){$Compiler=$env:DESKTOP_VAULT_ISCC}
 if(-not $Compiler){
  $command=Get-Command ISCC.exe -ErrorAction SilentlyContinue
  if($command){$Compiler=$command.Source}
 }
 if(-not $Compiler){
  foreach($candidate in @(
   (Join-Path ${env:ProgramFiles} 'Inno Setup 7\ISCC.exe'),
   (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
   (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 7\ISCC.exe'),
   (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
  )){if(Test-Path -LiteralPath $candidate){$Compiler=$candidate;break}}
 }
 if(-not $Compiler){throw 'Install Inno Setup 6.5+ or pass -Compiler <path to ISCC.exe>.'}
 $Compiler=(Resolve-Path -LiteralPath $Compiler).Path
 & node tools/package-portable.mjs
 if($LASTEXITCODE){throw 'Portable package failed'}
 $package=Join-Path $root ('dist\DesktopVault-v{0}-native-win-x64' -f $version)
 $release=Join-Path $root 'dist'
 & $Compiler "/DAppVersion=$version" "/DPackageDir=$package" "/DReleaseDir=$release" installer/DesktopVault.iss
 if($LASTEXITCODE){throw 'Installer compilation failed'}
 $artifacts=@(
  (Join-Path $release ('DesktopVault-v{0}-Setup-win-x64.exe' -f $version)),
  ($package+'.zip')
 )
 $hashes=foreach($artifact in $artifacts){
  $digest=(Get-FileHash -Algorithm SHA256 -LiteralPath $artifact).Hash.ToLowerInvariant()
  '{0}  {1}' -f $digest,[IO.Path]::GetFileName($artifact)
 }
 $checksum=Join-Path $release ('DesktopVault-v{0}-SHA256SUMS.txt' -f $version)
 [IO.File]::WriteAllText($checksum,($hashes -join "`n")+"`n",[Text.UTF8Encoding]::new($false))
 $hashes
} finally { Pop-Location }
