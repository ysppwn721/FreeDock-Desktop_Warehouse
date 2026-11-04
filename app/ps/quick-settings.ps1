param(
    [ValidateSet('query','radio','brightness','airplane','darkmode','notifications')][string]$Mode = 'query',
    [string]$Target = '',
    [int]$Value = 0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$ThemeKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
$NotifyKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings'

function Broadcast-SettingsChange {
    if (-not ('QuickSettingsNative' -as [type])) {
        Add-Type -Namespace QuickSettingsNative -Name User32 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Auto)]
public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);
'@
    }
    $result = [System.UIntPtr]::Zero
    $null = [QuickSettingsNative.User32]::SendMessageTimeout([System.IntPtr]::new(0xffff), 0x1A, [System.UIntPtr]::Zero, 'ImmersiveColorSet', 2, 1500, [ref]$result)
}

function Get-ThemeValue([string]$name) {
    try { return [int](Get-ItemProperty -Path $ThemeKey -Name $name -ErrorAction Stop).$name } catch { return 1 }
}

function Get-ToastsEnabled {
    try { return ([int](Get-ItemProperty -Path $NotifyKey -Name 'NOC_GLOBAL_SETTING_TOASTS_ENABLED' -ErrorAction Stop).NOC_GLOBAL_SETTING_TOASTS_ENABLED) -ne 0 } catch { return $true }
}

try {
    if ($Mode -eq 'brightness') {
        if ($Value -lt 0 -or $Value -gt 100) { throw 'Invalid brightness' }
        $methods = @(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | Where-Object Active)
        if (!$methods.Count) { throw 'This display does not support brightness control' }
        foreach ($monitor in $methods) {
            $result = Invoke-CimMethod -InputObject $monitor -MethodName WmiSetBrightness -Arguments @{Timeout=[uint32]0; Brightness=[byte]$Value}
            if ($null -ne $result.ReturnValue -and $result.ReturnValue -ne 0) { throw 'Display rejected brightness change' }
        }
        @{ok=$true; level=$Value} | ConvertTo-Json -Compress
        exit
    }

    if ($Mode -eq 'darkmode') {
        $dark = $Value -ne 0
        $light = if ($dark) { 0 } else { 1 }
        if (!(Test-Path $ThemeKey)) { New-Item -Path $ThemeKey -Force | Out-Null }
        Set-ItemProperty -Path $ThemeKey -Name 'AppsUseLightTheme' -Value $light -Type DWord
        Set-ItemProperty -Path $ThemeKey -Name 'SystemUsesLightTheme' -Value $light -Type DWord
        Broadcast-SettingsChange
        @{ok=$true; on=$dark} | ConvertTo-Json -Compress
        exit
    }

    if ($Mode -eq 'notifications') {
        $on = $Value -ne 0
        if (!(Test-Path $NotifyKey)) { New-Item -Path $NotifyKey -Force | Out-Null }
        Set-ItemProperty -Path $NotifyKey -Name 'NOC_GLOBAL_SETTING_TOASTS_ENABLED' -Value $(if ($on) { 1 } else { 0 }) -Type DWord
        @{ok=$true; on=$on} | ConvertTo-Json -Compress
        exit
    }

    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime]
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and
        $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    function Await-WinRT($operation, [Type]$resultType) {
        $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
        if (!$task.Wait(8000)) { throw 'Windows radio operation timed out' }
        return $task.GetAwaiter().GetResult()
    }
    $radios = @()
    $radioError = ''
    try { $radios = @(Await-WinRT ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])) }
    catch { $radioError = $_.Exception.Message }

    if ($Mode -eq 'radio' -or $Mode -eq 'airplane') {
        if ($Mode -eq 'radio' -and $Target -notin @('wifi','bluetooth')) { throw 'Invalid radio request' }
        if ($Value -notin @(0,1)) { throw 'Invalid radio request' }
        $access = Await-WinRT ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus])
        if ($access.ToString() -ne 'Allowed') { throw ('Windows denied radio control: ' + $access) }
        $matching = if ($Mode -eq 'airplane') { @($radios | Where-Object { $_.Kind.ToString() -in @('WiFi','Bluetooth') }) }
                    else { @($radios | Where-Object { $_.Kind.ToString() -eq $(if ($Target -eq 'wifi') { 'WiFi' } else { 'Bluetooth' }) }) }
        if (!$matching.Count) { throw 'Radio unavailable' }
        $desired = if ($Value) { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }
        foreach ($radio in $matching) {
            $changed = Await-WinRT ($radio.SetStateAsync($desired)) ([Windows.Devices.Radios.RadioAccessStatus])
            if ($changed.ToString() -ne 'Allowed') { throw ('Windows denied radio change: ' + $changed) }
        }
        @{ok=$true; on=[bool]$Value} | ConvertTo-Json -Compress
        exit
    }

    $states = @{}
    foreach ($entry in @(@('wifi','WiFi'), @('bluetooth','Bluetooth'))) {
        $matching = @($radios | Where-Object { $_.Kind.ToString() -eq $entry[1] })
        $states[$entry[0]] = @{available=[bool]$matching.Count; on=[bool](@($matching | Where-Object { $_.State.ToString() -eq 'On' }).Count)}
    }
    $radioTotal = $states.wifi.available -or $states.bluetooth.available
    $airplane = $radioTotal -and -not $states.wifi.on -and -not $states.bluetooth.on
    $brightness = @{available=$false; level=0}
    try {
        $monitor = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Where-Object Active | Select-Object -First 1
        if ($monitor) { $brightness = @{available=$true; level=[int]$monitor.CurrentBrightness} }
    } catch {}
    $network = ''
    try {
        $null = [Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]
        $profile = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
        if ($profile -and $profile.IsWlanConnectionProfile) { $network = $profile.WlanConnectionProfileDetails.GetConnectedSsid() }
    } catch {}
    @{ok=$true; radios=$states; brightness=$brightness; network=$network; radioError=$radioError;
      dark=[bool]((Get-ThemeValue 'AppsUseLightTheme') -eq 0);
      notifications=[bool](Get-ToastsEnabled);
      airplane=[bool]$airplane} | ConvertTo-Json -Depth 5 -Compress
} catch {
    @{ok=$false; error=$_.Exception.Message} | ConvertTo-Json -Compress
}
