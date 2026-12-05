Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-ScApprovedState {
  param([AllowNull()][string]$Base64, [Parameter(Mandatory = $true)][string]$KeyKind)
  if ([string]::IsNullOrEmpty($Base64)) {
    return @{ state = 'unknown'; inferred = $true; reason = '系统里没有它的启用记录' }
  }
  $bytes = [Convert]::FromBase64String($Base64)
  if ($bytes.Length -lt 4) {
    return @{ state = 'unknown'; inferred = $true; reason = '启用记录不完整' }
  }
  $flags = [BitConverter]::ToInt32($bytes, 0)
  $enabled = ($flags -band 0x01) -eq 0
  $hasTimestamp = $false
  if ($bytes.Length -ge 12) {
    $stamp = [BitConverter]::ToInt64($bytes, 4)
    $hasTimestamp = $stamp -ne 0
  }
  return @{
    state      = if ($enabled) { 'enabled' } else { 'disabled' }
    inferred   = -not $hasTimestamp
    reason     = if ($hasTimestamp) { $null } else { '没有启用时间戳，按平台默认处理' }
    flags      = $flags
    approvedAt = if ($hasTimestamp) { [DateTime]::FromFileTimeUtc([BitConverter]::ToInt64($bytes, 4)).Ticks } else { $null }
  }
}

function Set-ScStartupApproved {
  param(
    [Parameter(Mandatory = $true)][string]$Scope,
    [Parameter(Mandatory = $true)][string]$KeyKind,
    [Parameter(Mandatory = $true)][string]$EntryName,
    [Parameter(Mandatory = $true)][bool]$Enabled
  )

  $hive = if ($Scope -eq 'current-user') { [Microsoft.Win32.RegistryHive]::CurrentUser } else { [Microsoft.Win32.RegistryHive]::LocalMachine }
  $sub = "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\$KeyKind"
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, [Microsoft.Win32.RegistryView]::Default)
  $key = $null
  try {
    $key = $base.OpenSubKey($sub, $true)
    if ($null -eq $key) {
      $key = $base.CreateSubKey($sub)
    }
    if ($null -eq $key) {
      throw "无法打开或创建 $sub"
    }
    $existing = $key.GetValue($EntryName)
    $bytes = [byte[]]::new(12)
    if ($existing -is [byte[]] -and $existing.Length -ge 12) {
      [Array]::Copy($existing, $bytes, 12)
    }
    $flags = [BitConverter]::ToInt32($bytes, 0)
    if ($flags -eq 0) { $flags = 2 }
    if ($Enabled) { $flags = $flags -band (-bnot 0x01) } else { $flags = $flags -bor 0x01 }
    [BitConverter]::GetBytes([int32]$flags).CopyTo($bytes, 0)
    [BitConverter]::GetBytes([int64][DateTime]::UtcNow.ToFileTimeUtc()).CopyTo($bytes, 4)
    $key.SetValue($EntryName, $bytes, [Microsoft.Win32.RegistryValueKind]::Binary)
    $written = $key.GetValue($EntryName)
    if ($written -isnot [byte[]]) {
      throw 'StartupApproved 的值没有以二进制数据写入'
    }
    return @{
      registry = [Convert]::ToBase64String($written)
      state    = (Get-ScApprovedState -Base64 ([Convert]::ToBase64String($written)) -KeyKind $KeyKind)
    }
  } finally {
    if ($null -ne $key) { $key.Dispose() }
    $base.Dispose()
  }
}

function Set-ScScheduledTaskState {
  param(
    [Parameter(Mandatory = $true)][string]$TaskPath,
    [Parameter(Mandatory = $true)][string]$TaskName,
    [Parameter(Mandatory = $true)][bool]$Enabled
  )

  if ($TaskPath -match '[*?]' -or $TaskName -match '[*?]') {
    throw '任务路径与名称必须是字面量；不允许通配符'
  }

  $task = Get-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -ErrorAction Stop
  if ($null -eq $task) {
    throw "$TaskPath$TaskName 处没有计划任务"
  }

  $logon = $false
  $boot = $false
  foreach ($trigger in @($task.Triggers)) {
    if ($null -eq $trigger) { continue }
    $cim = $trigger.PSObject.Properties['CimClass']
    if ($null -eq $cim) { continue }
    $className = [string]$cim.Value.CimClassName
    if ($className -eq 'MSFT_TaskLogonTrigger') { $logon = $true }
    if ($className -eq 'MSFT_TaskBootTrigger') { $boot = $true }
  }
  if (-not ($logon -or $boot)) {
    throw "$TaskPath$TaskName 既没有登录触发器也没有开机触发器，不属于自启条目"
  }

  if ($Enabled) {
    Enable-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -ErrorAction Stop | Out-Null
  } else {
    Disable-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -ErrorAction Stop | Out-Null
  }

  $verified = Get-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -ErrorAction Stop
  if ($null -eq $verified) {
    throw "写入后无法重新读取 $TaskPath$TaskName 处的任务"
  }
  $taskState = [string]$verified.State
  $observed = if ([bool]$verified.Settings.Enabled) { 'enabled' } else { 'disabled' }
  return @{
    state = $observed
    raw   = $taskState
  }
}

function Invoke-ScAdoptQuery {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][hashtable]$Params
  )

  if ($Name -eq 'startScheduledTask') {
    $taskPath = [string]$Params['taskPath']
    $taskName = [string]$Params['taskName']
    if ([string]::IsNullOrWhiteSpace($taskPath) -or -not $taskPath.StartsWith('\') -or -not $taskPath.EndsWith('\')) {
      return New-ScFailure -Code 'invalid_entry' -Message 'taskPath 必须是绝对任务目录路径，形如 \Subfolder\'
    }
    if ([string]::IsNullOrWhiteSpace($taskName)) {
      return New-ScFailure -Code 'invalid_entry' -Message 'taskName 不能为空'
    }
    if ($taskPath -match '[*?]' -or $taskName -match '[*?]') {
      return New-ScFailure -Code 'invalid_entry' -Message '任务路径与名称必须是字面量；不允许通配符'
    }
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
    if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
      return New-ScFailure -Code 'insufficient_privilege' -Message '启动计划任务需要已提权的控制器'
    }
    try {
      $task = Get-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction Stop
      if ($null -eq $task) {
        return New-ScFailure -Code 'not_found' -Message "$taskPath$taskName 处没有计划任务"
      }
      if ([string]$task.State -eq 'Running') {
        return New-ScFailure -Code 'already_running' -Message "$taskPath$taskName 已在运行"
      }
      Start-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction Stop
      Start-Sleep -Milliseconds 200
      $verified = Get-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction Stop
      $lastRun = $null
      try { $lastRun = $verified.LastRunTime.ToUniversalTime().Ticks } catch { $lastRun = $null }
      return @{
        ok   = $true
        data = @{
          task = @{
            taskPath   = $taskPath
            taskName   = $taskName
            state      = [string]$verified.State
            lastRunAt  = $lastRun
          }
        }
      }
    } catch {
      return New-ScFailure -Code 'start_failed' -Message $_.Exception.Message
    }
  }

  if ($Name -ne 'setAutostartState') {
    return New-ScFailure -Code 'unknown_query' -Message "未知的 adopt 查询：$Name"
  }

  $scope = [string]$Params['scope']
  if ($scope -ne 'current-user' -and $scope -ne 'machine') {
    return New-ScFailure -Code 'invalid_scope' -Message 'scope 必须是 current-user 或 machine'
  }
  $keyKind = [string]$Params['keyKind']
  $allowedKeys = @('Run', 'Run32', 'StartupFolder', 'StartupFolder32', 'ScheduledTask')
  if ($allowedKeys -notcontains $keyKind) {
    return New-ScFailure -Code 'invalid_key_kind' -Message "keyKind 必须是 $($allowedKeys -join ', ') 之一"
  }
  $entryName = [string]$Params['entryName']
  if ([string]::IsNullOrWhiteSpace($entryName)) {
    return New-ScFailure -Code 'invalid_entry' -Message 'entryName 不能为空'
  }
  $enabled = [bool]$Params['enabled']

  if ($scope -eq 'machine') {
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
    if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
      return New-ScFailure -Code 'insufficient_privilege' -Message '写入机器级自启需要已提权的控制器'
    }
  }

  if ($keyKind -eq 'ScheduledTask') {
    if ($scope -ne 'machine') {
      return New-ScFailure -Code 'invalid_scope' -Message '计划任务只有机器级作用域'
    }
    $taskPath = [string]$Params['taskPath']
    if ([string]::IsNullOrWhiteSpace($taskPath) -or -not $taskPath.StartsWith('\') -or -not $taskPath.EndsWith('\')) {
      return New-ScFailure -Code 'invalid_entry' -Message 'taskPath 必须是绝对任务目录路径，形如 \Subfolder\'
    }
    try {
      $result = Set-ScScheduledTaskState -TaskPath $taskPath -TaskName $entryName -Enabled $enabled
      return @{
        ok   = $true
        data = @{
          scope     = $scope
          keyKind   = $keyKind
          entryName = $entryName
          taskPath  = $taskPath
          enabled   = $enabled
          state     = @{ state = $result.state; raw = $result.raw }
        }
      }
    } catch {
      return New-ScFailure -Code 'write_failed' -Message $_.Exception.Message
    }
  }

  try {
    $result = Set-ScStartupApproved -Scope $scope -KeyKind $keyKind -EntryName $entryName -Enabled $enabled
    return @{
      ok   = $true
      data = @{
        scope     = $scope
        keyKind   = $keyKind
        entryName = $entryName
        enabled   = $enabled
        registry  = $result.registry
        state     = $result.state
      }
    }
  } catch {
    return New-ScFailure -Code 'write_failed' -Message $_.Exception.Message
  }
}
