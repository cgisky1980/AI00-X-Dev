[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidateSet('status', 'enable', 'disable')]
    [string]$Mode = 'status',
    [string]$Executable
)

$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Winlogon'
$current = if (Test-Path -LiteralPath $key) {
    (Get-Item -LiteralPath $key).GetValue('Shell', $null, 'DoNotExpandEnvironmentNames')
}
$owned = $current -match '^"[A-Za-z]:\\[^"]+\\ai00-x-desktop\.exe" --desktop-shell$'
if ($Mode -eq 'status') {
    if ($null -eq $current) { 'System default' } else { $current }
    return
}
if ($Mode -eq 'disable') {
    if ($null -eq $current) { return }
    if (!$owned) { throw 'Refusing to remove a different shell.' }
    if ($PSCmdlet.ShouldProcess($key, 'Restore system shell at next logon')) {
        Remove-ItemProperty -LiteralPath $key -Name Shell
    }
    return
}
if ($null -ne $current -and !$owned) { throw 'A custom shell is already configured.' }
if (!$Executable) { throw 'Specify -Executable with the installed Ai00-X desktop executable.' }
$file = Get-Item -LiteralPath $Executable
if ($file.PSIsContainer -or $file.Name -ne 'ai00-x-desktop.exe' -or
    $file.FullName -notmatch '^[A-Za-z]:\\.+\\ai00-x-desktop\.exe$') {
    throw 'Expected a local ai00-x-desktop.exe installation.'
}
$command = '"{0}" --desktop-shell' -f $file.FullName
if ($PSCmdlet.ShouldProcess($key, "Use $command at next logon")) {
    if (!(Test-Path -LiteralPath $key)) { New-Item -Path $key | Out-Null }
    New-ItemProperty -LiteralPath $key -Name Shell -Value $command -PropertyType String -Force | Out-Null
}
