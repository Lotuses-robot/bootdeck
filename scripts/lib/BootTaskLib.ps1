Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:ScBootRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$script:ScTaskPath = '\StartupController\'
$script:ScTaskName = 'StartupController'

. (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'src\host\scripts\Common.ps1')
. (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'src\host\scripts\BootTask.ps1')

function Test-ScElevated {
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
  return $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-ScBootTaskName {
  return "$script:ScTaskPath$script:ScTaskName"
}

function New-ScBootTaskXml {
  param(
    [Parameter(Mandatory = $true)][string]$Execute,
    [Parameter(Mandatory = $true)][string]$Arguments,
    [Parameter(Mandatory = $true)][string]$WorkingDirectory,
    [Parameter(Mandatory = $true)][string]$Description,
    [Parameter(Mandatory = $true)][string]$UserId
  )
  $e = [System.Security.SecurityElement]::Escape($Execute)
  $a = [System.Security.SecurityElement]::Escape($Arguments)
  $w = [System.Security.SecurityElement]::Escape($WorkingDirectory)
  $d = [System.Security.SecurityElement]::Escape($Description)
  $u = [System.Security.SecurityElement]::Escape($UserId)
  return @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>$u</Author>
    <Description>$d</Description>
    <URI>$script:ScTaskPath$script:ScTaskName</URI>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>$u</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>$u</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>$e</Command>
      <Arguments>$a</Arguments>
      <WorkingDirectory>$w</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@
}

function Invoke-ScRegisterTaskXml {
  param([Parameter(Mandatory = $true)][string]$Xml)
  $service = Get-ScTaskSchedulerService
  try {
    $root = $service.GetFolder('\')
    $folderName = Get-ScTaskFolderPath -TaskPath $script:ScTaskPath
    $folder = $null
    try {
      $folder = $root.GetFolder($folderName)
    } catch {
      $folder = $root.CreateFolder($folderName, $null)
    }
    $task = $service.NewTask(0)
    $task.XmlText = $Xml
    # 3 = TASK_LOGON_INTERACTIVE_TOKEN, 6 = TASK_CREATE_OR_UPDATE, 4 = TASK_INSTANCES_IGNORE_NEW
    [void]$folder.RegisterTaskDefinition($script:ScTaskName, $task, 6, $null, $null, 3, $null)
  } finally {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($service)
  }
}

function Invoke-ScUnregisterTask {
  param([Parameter(Mandatory = $true)][string]$TaskName)
  $service = Get-ScTaskSchedulerService
  try {
    $root = $service.GetFolder('\')
    $folder = $root.GetFolder((Get-ScTaskFolderPath -TaskPath $script:ScTaskPath))
    $folder.DeleteTask($TaskName, 0)
  } finally {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($service)
  }
}

function Get-ScBootRecordPath {
  return (Join-Path $env:LOCALAPPDATA 'StartupController\boot-task.json')
}

function Read-ScInstallRecord {
  param([Parameter(Mandatory = $true)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) {
    return $null
  }
  try {
    $document = Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json
    if ($null -eq $document.install) { return $null }
    return $document.install
  } catch {
    return $null
  }
}

function Write-ScInstallRecord {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)]$Record
  )
  $directory = Split-Path -Parent $Path
  if (-not (Test-Path -LiteralPath $directory)) {
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
  }
  $document = @{ schemaVersion = 1; install = $Record }
  $json = ConvertTo-Json -InputObject $document -Depth 6
  $temporary = "$Path.tmp-$PID"
  [System.IO.File]::WriteAllText($temporary, "$json`n", [System.Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $temporary -Destination $Path -Force
  try {
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $security = [System.Security.AccessControl.FileSecurity]::new()
    $security.SetAccessRuleProtection($true, $false)
    $inheritance = [System.Security.AccessControl.InheritanceFlags]::None
    $propagation = [System.Security.AccessControl.PropagationFlags]::None
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    $full = [System.Security.AccessControl.FileSystemRights]::FullControl
    [void]$security.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($identity.User, $full, $inheritance, $propagation, $allow))
    [void]$security.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'), $full, $inheritance, $propagation, $allow))
    [void]$security.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'), $full, $inheritance, $propagation, $allow))
    $security.SetOwner($identity.User)
    [System.IO.File]::SetAccessControl($Path, $security)
  } catch {
    Write-Warning "The boot registration record is stored at $Path but its ACL could not be tightened: $($_.Exception.Message)"
  }
}

function Remove-ScInstallRecord {
  param([Parameter(Mandatory = $true)][string]$Path)
  if (Test-Path -LiteralPath $Path) {
    Remove-Item -LiteralPath $Path -Force
  }
}

function Invoke-ScElevatedSelf {
  param(
    [Parameter(Mandatory = $true)][string]$PayloadPath,
    [Parameter(Mandatory = $true)][string]$ResultPath
  )
  $elevator = Join-Path $script:ScBootRoot 'scripts\elevate-register.ps1'
  $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $started = Start-Process -FilePath $windowsPowerShell -Verb RunAs -PassThru -Wait `
    -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$elevator`"", '-PayloadPath', "`"$PayloadPath`"", '-ResultPath', "`"$ResultPath`"")
  return $started.ExitCode
}

function Enter-ScWindowsPowerShellModulePath {
  # Windows PowerShell 5.1 inherits PSModulePath from a PowerShell 7 parent; the
  # PowerShell 7 module directories then shadow Microsoft.PowerShell.Security, so
  # Get-Acl and Set-Acl fail to resolve. Reset to the Windows PowerShell defaults.
  $machine = Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'
  $system = Join-Path $env:SystemRoot 'system32\WindowsPowerShell\v1.0\Modules'
  $user = Join-Path $env:USERPROFILE 'Documents\WindowsPowerShell\Modules'
  $env:PSModulePath = (@($user, $machine, $system) | Where-Object { Test-Path -LiteralPath $_ }) -join ';'
}
