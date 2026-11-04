param(
    [ValidateSet('query','radio','brightness')][string]$Mode = 'query',
    [string]$Target = '',
    [int]$Value = 0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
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
    if ($Mode -eq 'radio') {
        if ($Target -notin @('wifi','bluetooth') -or $Value -notin @(0,1)) { throw 'Invalid radio request' }
        $access = Await-WinRT ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus])
        if ($access.ToString() -ne 'Allowed') { throw ('Windows denied radio control: ' + $access) }
        $kind = if ($Target -eq 'wifi') { 'WiFi' } else { 'Bluetooth' }
        $matching = @($radios | Where-Object { $_.Kind.ToString() -eq $kind })
        if (!$matching.Count) { throw ('Radio unavailable: ' + $kind) }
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
    @{ok=$true; radios=$states; brightness=$brightness; network=$network; radioError=$radioError} | ConvertTo-Json -Depth 5 -Compress
} catch {
    @{ok=$false; error=$_.Exception.Message} | ConvertTo-Json -Compress
}
