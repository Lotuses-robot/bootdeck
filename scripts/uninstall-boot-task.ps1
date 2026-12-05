Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\lib\BootTaskLib.ps1')
Enter-ScWindowsPowerShellModulePath

function Write-ScBootUsage {
  Write-Host @'
Usage: uninstall-boot-task.ps1 [-Yes] [-KeepRecord]

Removes the Startup Controller boot task \StartupController\StartupController and
deletes the installation record the controller uses to recognise its own task.

Unregistration is deliberately explicit: without -Yes the script describes the
change and requires typing YES. After removal the controller still runs when
started by hand, but every machine-scope write is refused and the controller
stops starting at logon. Re-registering needs one UAC confirmation again.

  -Yes        Skip the interactive confirmation. Only with explicit approval.
  -KeepRecord Keep boot-task.json so the controller keeps recognising the task
              after it is registered again by hand.
'@
}

$options = @{ Yes = $false; KeepRecord = $false; ElevatedWorker = $false }
for ($index = 0; $index -lt $args.Count; $index += 1) {
  switch ($args[$index]) {
    '-Yes' { $options.Yes = $true }
    '-KeepRecord' { $options.KeepRecord = $true }
    '-ElevatedWorker' { $options.ElevatedWorker = $true }
    '-h' { Write-ScBootUsage; exit 0 }
    '--help' { Write-ScBootUsage; exit 0 }
    default { throw "Unknown argument: $($args[$index]). Run with -help for usage." }
  }
}

$recordPath = Get-ScBootRecordPath
$record = Read-ScInstallRecord -Path $recordPath
$existing = Get-ScBootTaskObservation -TaskPath $script:ScTaskPath -TaskName $script:ScTaskName
$elevated = Test-ScElevated

if ($options.ElevatedWorker) {
  if ($existing.present) {
    Invoke-ScUnregisterTask -TaskName $script:ScTaskName
  }
  if (-not $options.KeepRecord) {
    Remove-ScInstallRecord -Path $recordPath
  }
  $after = Get-ScBootTaskObservation -TaskPath $script:ScTaskPath -TaskName $script:ScTaskName
  if ($after.present) {
    throw 'Removal reported success, but the task is still visible.'
  }
  exit 0
}

if (-not $existing.present -and $null -eq $record) {
  Write-Host "No boot task at $script:ScTaskPath$script:ScTaskName and no install record at $recordPath."
  Write-Host 'Nothing to remove.'
  exit 0
}

if ($existing.present) {
  Write-Host "Task          : $($existing.taskPath)"
  Write-Host "Command       : $($existing.actionExecute) $($existing.actionArguments)"
  Write-Host "Run level     : $($existing.runLevel)"
  Write-Host "Principal     : $($existing.userId) ($($existing.logonType))"
  Write-Host "Install marker: $($existing.installId)"
  $ours = $null -ne $record -and $null -ne $existing.installId -and $existing.installId -eq $record.installId
  if (-not $ours) {
    Write-Host ''
    Write-Host 'WARNING: this task does not carry the install marker recorded at'
    Write-Host "         $recordPath"
    Write-Host '         It may have been created by something else. Removing it cannot be undone.'
  }
} else {
  Write-Host "No task is present, but the install record at $recordPath will be removed."
}

Write-Host ''
Write-Host 'Without the task the controller still starts when launched by hand, but'
Write-Host 'machine-scope operations are refused and the controller no longer starts at logon.'
Write-Host ''

if (-not $options.Yes) {
  $answer = Read-Host 'Remove the boot task? Type YES to proceed'
  if ($answer -ne 'YES') {
    Write-Host 'Aborted; nothing was changed.'
    exit 1
  }
}

if (-not $elevated) {
  Write-Host 'This shell is not elevated; removal will ask for UAC confirmation once.'
  $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Yes', '-ElevatedWorker')
  if ($options.KeepRecord) {
    $arguments += '-KeepRecord'
  }
  $started = Start-Process -FilePath $windowsPowerShell -Verb RunAs -PassThru -Wait -ArgumentList $arguments
  if ($started.ExitCode -ne 0) {
    throw "The elevated removal step exited with code $($started.ExitCode)."
  }
} else {
  if ($existing.present) {
    Invoke-ScUnregisterTask -TaskName $script:ScTaskName
  }
  if (-not $options.KeepRecord) {
    Remove-ScInstallRecord -Path $recordPath
  }
}

$after = Get-ScBootTaskObservation -TaskPath $script:ScTaskPath -TaskName $script:ScTaskName
if ($after.present) {
  throw 'Removal reported success, but the task is still visible.'
}

Write-Host ''
Write-Host "Removed $script:ScTaskPath$script:ScTaskName"
if (-not $options.KeepRecord) {
  Write-Host "Removed the install record at $recordPath"
}
Write-Host 'The controller must now be started by hand and runs without administrator rights.'
Write-Host 'Re-register with: scripts\install-boot-task.ps1'
