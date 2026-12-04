param([switch]$Mirror)

$ErrorActionPreference = 'Stop'
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw | ConvertFrom-Json
if ($manifest.version -ne 1 -or $manifest.buildId -cnotmatch '^[a-f0-9]{64}$' -or $manifest.files.Count -lt 1) { throw 'Invalid T-Cloud package manifest.' }
$payloadRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'payload'))
$mirrorIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
$mirrorPrincipal = [Security.Principal.WindowsPrincipal]::new($mirrorIdentity)
if (-not $mirrorPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw '管理者として PowerShell を開き、Install.ps1 を実行してください。'
}
$mirrorHome = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'TCloud Mirror'
$appBase = [IO.Path]::GetFullPath((Join-Path $mirrorHome 'app'))
$installDirectory = [IO.Path]::GetFullPath((Join-Path $appBase $manifest.buildId))
if (-not $installDirectory.StartsWith($appBase + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid installation directory.' }
foreach ($base in @($payloadRoot, $installDirectory)) {
    $current = [IO.DirectoryInfo]::new($base)
    while ($null -ne $current) {
        if ($current.Exists -and (($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'Installation through a link is not supported.' }
        $current = $current.Parent
    }
}
foreach ($file in $manifest.files) {
    if ($file.path -match '(^|[/\\])\.\.?([/\\]|$)|:|^[/\\]' -or $file.sha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid package path.' }
    $sourcePath = [IO.Path]::GetFullPath((Join-Path $payloadRoot $file.path))
    if (-not $sourcePath.StartsWith($payloadRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Package path escaped its root.' }
    if (((Get-Item -LiteralPath $sourcePath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'A package file is a link.' }
    if ((Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.sha256) { throw 'Package verification failed.' }
}
if (-not (Test-Path -LiteralPath $mirrorHome)) {
    $secure = [Security.AccessControl.DirectorySecurity]::new()
    $secure.SetAccessRuleProtection($true, $false)
    $adminSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
    $secure.SetOwner($adminSid)
    foreach ($sid in @($adminSid, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $secure.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
    }
    $secure.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($mirrorIdentity.User, 'ReadAndExecute', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
    New-Item -ItemType Directory -Path $mirrorHome | Out-Null
    Set-Acl -LiteralPath $mirrorHome -AclObject $secure
}
$descriptor = Get-Acl -LiteralPath $mirrorHome
if ($descriptor.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne 'S-1-5-32-544' -or -not $descriptor.AreAccessRulesProtected) {
    throw 'The existing mirror application directory is not protected.'
}
$writeRights = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
$untrustedPermission = $descriptor.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object {
    $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18') -and
    ($_.FileSystemRights -band $writeRights)
}
if ($untrustedPermission) { throw 'An unexpected principal can write to the mirror application directory.' }
New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
foreach ($file in $manifest.files) {
    $targetPath = [IO.Path]::GetFullPath((Join-Path $installDirectory $file.path))
    if (-not $targetPath.StartsWith($installDirectory + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid installed file path.' }
    New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($targetPath)) -Force | Out-Null
    if (-not (Test-Path -LiteralPath $targetPath)) { Copy-Item -LiteralPath (Join-Path $payloadRoot $file.path) -Destination $targetPath }
    if (((Get-Item -LiteralPath $targetPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'An installed file is a link.' }
    if ((Get-FileHash -LiteralPath $targetPath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.sha256) { throw 'Installed package verification failed.' }
}
$expected = @($manifest.files | ForEach-Object { $_.path.Replace('/', '\') })
$installed = @(Get-ChildItem -LiteralPath $installDirectory -Recurse -Force -File)
if ($installed.Count -ne $expected.Count -or @($installed | Where-Object {
    ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $_.FullName.Substring($installDirectory.Length + 1) -notin $expected
}).Count -ne 0) { throw 'Unexpected files in the mirror installation.' }
$hostExe = Join-Path $installDirectory 'TCloud.Sync.Host.exe'
$runningMirror = @(Get-CimInstance Win32_Process -Filter "Name='TCloud.Sync.Host.exe'" | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath.StartsWith($appBase + '\', [StringComparison]::OrdinalIgnoreCase) -and
        -not $_.ExecutablePath.Equals($hostExe, [StringComparison]::OrdinalIgnoreCase)
})
if ($runningMirror.Count) {
    throw '通知領域の「T-Cloud HDD閲覧専用同期」を右クリックし、「終了」を選んでから再実行してください。'
}

# Only retire the legacy application entry points and executable directory.
# The old device state and all external-volume data are preserved.
$legacyBase = [IO.Path]::GetFullPath((Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'TCloud\Windows\app'))
$legacyHome = [IO.Path]::GetDirectoryName($legacyBase)
$retiredBase = Join-Path $legacyHome 'retired-app'
if (Test-Path -LiteralPath $legacyBase) {
    $legacyItem = Get-Item -LiteralPath $legacyBase -Force
    for ($current = $legacyItem; $null -ne $current; $current = $current.Parent) {
        if (($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw '旧版のインストール先がリンクです。' }
    }
    if ($legacyItem.FullName -ine $legacyBase -or [IO.Path]::GetDirectoryName($retiredBase) -ine $legacyHome -or
        (Test-Path -LiteralPath $retiredBase)) { throw '旧版の退避先を確認できません。' }
    $legacyProcesses = @(Get-CimInstance Win32_Process -Filter "Name='TCloud.Sync.Host.exe'" | Where-Object {
        $_.ExecutablePath -and $_.ExecutablePath.StartsWith($legacyBase + '\', [StringComparison]::OrdinalIgnoreCase)
    })
    if ($legacyProcesses.Count) { throw '旧版の「T-Cloud HDD同期」を終了してから再実行してください。' }
    Rename-Item -LiteralPath $legacyBase -NewName 'retired-app'
    $retired = Get-Item -LiteralPath $retiredBase -Force
    $retired.Attributes = $retired.Attributes -bor [IO.FileAttributes]::Hidden
}

$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$runValue = (Get-ItemProperty -LiteralPath $runKey -ErrorAction SilentlyContinue).'TCloud.Windows'
if ($runValue -and $runValue.StartsWith('"' + $legacyBase + '\', [StringComparison]::OrdinalIgnoreCase)) {
    Remove-ItemProperty -LiteralPath $runKey -Name 'TCloud.Windows'
}
$taskName = 'TCloud-HDD-Mirror-' + $mirrorIdentity.User.Value
$action = New-ScheduledTaskAction -Execute $hostExe -Argument '--mirror --background' -WorkingDirectory $installDirectory
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $mirrorIdentity.Name
$principal = New-ScheduledTaskPrincipal -UserId $mirrorIdentity.Name -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
$linkPath = Join-Path ([Environment]::GetFolderPath('Programs')) 'T-Cloud HDD閲覧専用同期.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($linkPath)
$shortcut.TargetPath = $hostExe
$shortcut.Arguments = '--mirror'
$shortcut.WorkingDirectory = $installDirectory
$shortcut.Save()
$oldLinkPath = Join-Path ([Environment]::GetFolderPath('Programs')) 'T-Cloud HDD同期.lnk'
if (Test-Path -LiteralPath $oldLinkPath) {
    $oldTarget = $shell.CreateShortcut($oldLinkPath).TargetPath
    if ($oldTarget.StartsWith($legacyBase + '\', [StringComparison]::OrdinalIgnoreCase)) {
        Rename-Item -LiteralPath $oldLinkPath -NewName 'T-Cloud HDD同期.lnk.retired'
        $oldLink = Get-Item -LiteralPath ($oldLinkPath + '.retired') -Force
        $oldLink.Attributes = $oldLink.Attributes -bor [IO.FileAttributes]::Hidden
    }
}
Start-Process -FilePath $hostExe -WindowStyle Normal
Write-Output 'T-Cloud HDD閲覧専用同期をインストールしました。'
