param(
  [Parameter(Mandatory=$true)][string]$Id,
  [string]$Name = '',
  [string]$Prefix = '',
  [string]$Description = 'Echo results from a local DesktopVault plugin',
  [ValidateSet('powershell','pwsh','cmd','exe')][string]$Runtime = 'powershell',
  [string]$OutputDir = '',
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
if ($Id -notmatch '^[A-Za-z0-9_-]{1,48}$') { throw 'Id must be 1-48 ASCII letters, digits, hyphen or underscore.' }
if (-not $Name) { $Name = $Id }
if ([Text.Encoding]::UTF8.GetByteCount($Name) -gt 80) { throw 'Name must be at most 80 UTF-8 bytes.' }
if (-not $Prefix) { $Prefix = "$Id " }
if ([Text.Encoding]::UTF8.GetByteCount($Prefix) -gt 40 -or -not $Prefix.Trim()) { throw 'Prefix must be 1-40 UTF-8 bytes; end it with a space so normal searches stay unaffected.' }
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutputDir) { $OutputDir = Join-Path $root 'data\packages' }
$dir = Join-Path $OutputDir $Id
$manifest = Join-Path $dir 'manifest.json'
if ((Test-Path -LiteralPath $manifest) -and -not $Force) { throw "Package already exists: $dir (use -Force to overwrite manifest and starter files)" }
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$entry = [ordered]@{ runtime = $Runtime; script = 'main.ps1' }
if ($Runtime -eq 'cmd') { $entry.script = 'main.cmd' }
if ($Runtime -eq 'exe') { $entry.Remove('script'); $entry.exe = 'app.exe'; $entry.args = @() }
$doc = [ordered]@{
  schema = 2
  id = $Id
  name = $Name
  version = '0.1.0'
  apiVersion = 2
  author = $env:USERNAME
  description = $Description
  prefixes = @($Prefix)
  queryMode = 'required'
  timeoutMs = 3000
  enabled = [bool]$Enabled
  capabilities = @('query','action')
  entry = $entry
  contributes = [ordered]@{ settings = @(
    [ordered]@{ key = 'uppercase'; type = 'boolean'; label = 'Uppercase output'; default = $false }
  ) }
}
[IO.File]::WriteAllText($manifest, ($doc | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))

if ($Runtime -eq 'powershell' -or $Runtime -eq 'pwsh') {
  $script = @'
$ErrorActionPreference = 'Stop'
try {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [Console]::InputEncoding = $utf8
  [Console]::OutputEncoding = $utf8
  $req = ([Console]::In.ReadToEnd()) | ConvertFrom-Json
  $term = [string]$req.query
  if ([string]::IsNullOrWhiteSpace($term)) { throw 'Type something after the prefix.' }
  $value = $term
  if ($req.settings.uppercase -eq $true) { $value = $value.ToUpperInvariant() }
  if ([string]$req.method -eq 'action') {
    @{ effect = @{ type = 'copy'; text = [string]$value } } | ConvertTo-Json -Depth 6 -Compress
    exit 0
  }
  @{ items = @(@{ id = 'echo'; title = [string]$value; subtitle = 'Enter copies the result'; score = 100; preview = $value; actions = @(@{ id = 'default'; label = 'Copy result' }) }) } | ConvertTo-Json -Depth 8 -Compress
} catch {
  @{ error = @{ code = 'bad_request'; message = [string]$_.Exception.Message } } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}
'@
  # UTF-8 BOM: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
  [IO.File]::WriteAllText((Join-Path $dir 'main.ps1'), "`n" + $script, (New-Object System.Text.UTF8Encoding($true)))
} elseif ($Runtime -eq 'cmd') {
  $script = "@echo off`r`necho {`"error`":{`"code`":`"not_implemented`",`"message`":`"Edit main.cmd to implement the DesktopVault plugin protocol.`"}}`r`nexit /b 0`r`n"
  [IO.File]::WriteAllText((Join-Path $dir 'main.cmd'), $script, (New-Object System.Text.UTF8Encoding($false)))
} else {
  [IO.File]::WriteAllText((Join-Path $dir 'README.txt'), "Place your executable at app.exe. It reads one JSON request from stdin and writes one JSON response to stdout.`r`n", (New-Object System.Text.UTF8Encoding($false)))
}
Write-Host "Created DesktopVault plugin package: $dir"
Write-Host "Manifest: $manifest"
Write-Host "Next: edit the starter entry, then use Settings -> Plugins -> Reload, or type: $Prefix<query>"
Write-Host "For a Chinese display name pass -Name '...' as UTF-8; the manifest is written as UTF-8."
