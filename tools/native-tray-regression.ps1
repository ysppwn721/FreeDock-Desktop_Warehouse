param([string]$HelperExe = 'app\bin\DesktopIcons.exe')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
$testDir = Join-Path $env:TEMP ('DesktopVaultTrayRegression-' + [Guid]::NewGuid().ToString('N'))
try {
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  $source = (Resolve-Path -LiteralPath $HelperExe).Path
  New-Item -ItemType Directory -Path $testDir | Out-Null
  $assemblyName = [Reflection.AssemblyName]::GetAssemblyName($source).Name + '.exe'
  $assembly = Join-Path $testDir $assemblyName
  $testExe = Join-Path $testDir 'NativeTrayRegression.exe'
  Copy-Item -LiteralPath $source -Destination $assembly
  & $compiler /nologo /target:exe "/out:$testExe" "/r:$assembly" /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll tools\native-tray-regression.cs
  if ($LASTEXITCODE) { throw 'Tray regression build failed' }
  & $testExe
  if ($LASTEXITCODE) { throw 'Tray regression failed' }
} finally {
  Pop-Location
  if (Test-Path -LiteralPath $testDir) {
    $tempPrefix = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'
    $resolvedTestDir = [IO.Path]::GetFullPath($testDir)
    if (-not $resolvedTestDir.StartsWith($tempPrefix, [StringComparison]::OrdinalIgnoreCase)) {
      throw 'Refusing to remove a regression directory outside the system temp folder.'
    }
    Remove-Item -LiteralPath $resolvedTestDir -Recurse -Force
  }
}
