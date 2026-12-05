Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\lib\BootTaskLib.ps1')
Enter-ScWindowsPowerShellModulePath

function Write-ScBootUsage {
  Write-Host @'
Usage: install-boot-task.ps1 [-ControllerPath <exe>] [-ControllerArguments <args>] [-Yes] [-Force] [-WhatIfOnly]

Registers the Startup Controller boot task at \StartupController\StartupController.
The task starts the controller at logon, in the interactive session, with the highest
available run level. Registration needs one UAC confirmation; everything afterwards
runs without prompts because the controller holds the administrator token.

  -ControllerPath      Executable the task launches. Defaults to the machine's node.exe.
  -ControllerArguments Arguments for that executable. Defaults to the controller
                       entry point discovered relative to this script.
  -Yes                 Skip the interactive confirmation. Only with explicit approval;
                       the planned definition is printed either way.
  -Force               Replace a task this installer did not write. Without it a
                       foreign task is reported and left untouched.
  -WhatIfOnly          Print the plan and the task XML, then exit without changes.

Remove with: scripts\uninstall-boot-task.ps1
'@
}

function Resolve-ScNodePath {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe')
  )
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }
  $command = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($null -ne $command -and $command.Source -match '^[A-Za-z]:\\') {
    return $command.Source
  }
  throw 'node.exe was not found at an absolute path; pass -ControllerPath and -ControllerArguments explicitly'
}

$options = @{
  ControllerPath      = $null
  ControllerArguments = $null
  Yes                 = $false
  Force               = $false
  WhatIfOnly          = $false
}
for ($index = 0; $index -lt $args.Count; $index += 1) {
  switch ($args[$index]) {
    '-ControllerPath' { $index += 1; $options.ControllerPath = [string]$args[$index] }
    '-ControllerArguments' { $index += 1; $options.ControllerArguments = [string]$args[$index] }
    '-Yes' { $options.Yes = $true }
    '-Force' { $options.Force = $true }
    '-WhatIfOnly' { $options.WhatIfOnly = $true }
    '-h' { Write-ScBootUsage; exit 0 }
    '--help' { Write-ScBootUsage; exit 0 }
    default { throw "Unknown argument: $($args[$index]). Run with -help for usage." }
  }
}

$controllerFile = Join-Path $script:ScBootRoot 'src\main\index.ts'
if (-not (Test-Path -LiteralPath $controllerFile)) {
  throw "Controller entry point not found at $controllerFile"
}

$execute = $options.ControllerPath
$arguments = $options.ControllerArguments
if ($null -eq $execute) {
  $execute = Resolve-ScNodePath
}
if ($null -eq $arguments) {
  $arguments = "`"$controllerFile`""
}
if ($execute -notmatch '^[A-Za-z]:\\') {
  throw "ControllerPath must be an absolute Windows path, got '$execute'"
}

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$userName = $identity.Name
$elevated = Test-ScElevated
$recordPath = Get-ScBootRecordPath
$existingRecord = Read-ScInstallRecord -Path $recordPath
$existing = Get-ScBootTaskObservation -TaskPath $script:ScTaskPath -TaskName $script:ScTaskName

$ownedByThisInstall = $existing.present -and $null -ne $existingRecord -and $null -ne $existing.installId -and $existing.installId -eq $existingRecord.installId

if ($existing.present -and -not $ownedByThisInstall -and -not $options.Force) {
  Write-Host "A scheduled task already exists at $($existing.taskPath)$($existing.taskName), and this installer did not write it:"
  Write-Host "  command     : $($existing.actionExecute) $($existing.actionArguments)"
  Write-Host "  run level   : $($existing.runLevel)"
  Write-Host "  principal   : $($existing.userId) ($($existing.logonType))"
  Write-Host "  install mark: $($existing.installId)"
  Write-Host ''
  Write-Host 'Re-run with -Force to replace it, or remove it with scripts\uninstall-boot-task.ps1 first.'
  Write-Host 'Nothing was changed.'
  exit 4
}

$installId = if ($ownedByThisInstall) { $existing.installId } else { [guid]::NewGuid().ToString().ToLowerInvariant() }
$registeredAt = [DateTime]::UtcNow.ToString('o')
$description = Get-ScBootTaskDescription -InstallId $installId -ControllerPath $script:ScBootRoot -RegisteredAt $registeredAt
$xml = New-ScBootTaskXml -Execute $execute -Arguments $arguments -WorkingDirectory $script:ScBootRoot -Description $description -UserId $userName

Write-Host "Task            : $script:ScTaskPath$script:ScTaskName"
Write-Host "Shell elevated  : $elevated"
Write-Host "Controller root : $script:ScBootRoot"
Write-Host "Command         : `"$execute`" $arguments"
Write-Host "Principal       : $userName | InteractiveToken | RunLevel HighestAvailable"
Write-Host "Trigger         : at logon of $userName"
Write-Host "Install marker  : $installId"
Write-Host "Record file     : $recordPath"
Write-Host ''

if ($options.WhatIfOnly) {
  Write-Host 'WhatIfOnly: nothing was registered. Planned task XML:'
  Write-Host $xml
  exit 0
}

if (-not $options.Yes) {
  $question = if ($existing.present) { 'Replace the existing boot task with this definition? Type YES to proceed' } else { 'Create the boot task now? Type YES to proceed' }
  $answer = Read-Host $question
  if ($answer -ne 'YES') {
    Write-Host 'Aborted; nothing was changed.'
    exit 1
  }
}

$registrationElevated = $elevated
if (-not $elevated) {
  Write-Host 'This shell is not elevated; the registration step will ask for UAC confirmation once.'
  $payloadPath = Join-Path $env:TEMP "sc-boot-payload-$PID.json"
  $resultPath = Join-Path $env:TEMP "sc-boot-result-$PID.json"
  $payload = [ordered]@{
    Execute          = $execute
    Arguments        = $arguments
    WorkingDirectory = $script:ScBootRoot
    Description      = $description
    UserId           = $userName
  }
  [System.IO.File]::WriteAllText($payloadPath, (ConvertTo-Json -InputObject $payload -Depth 4), [System.Text.UTF8Encoding]::new($false))
  Remove-Item -LiteralPath $resultPath -Force -ErrorAction SilentlyContinue
  try {
    $exitCode = Invoke-ScElevatedSelf -PayloadPath $payloadPath -ResultPath $resultPath
  } finally {
    Remove-Item -LiteralPath $payloadPath -Force -ErrorAction SilentlyContinue
  }
  $elevation = $null
  if (Test-Path -LiteralPath $resultPath) {
    $elevation = Get-Content -LiteralPath $resultPath -Raw -Encoding utf8 | ConvertFrom-Json
    Remove-Item -LiteralPath $resultPath -Force -ErrorAction SilentlyContinue
  }
  if ($null -eq $elevation) {
    throw "The elevated registration step exited with code $exitCode and left no result. The task may or may not exist; re-run to inspect."
  }
  if (-not $elevation.ok) {
    throw "Elevated registration failed: $($elevation.error)"
  }
  $registrationElevated = [bool]$elevation.elevated
} else {
  Invoke-ScRegisterTaskXml -Xml $xml
}

$after = Get-ScBootTaskObservation -TaskPath $script:ScTaskPath -TaskName $script:ScTaskName
if (-not $after.present) {
  throw 'Registration reported success, but the task is not visible through the Task Scheduler.'
}
if ($after.runLevel -ne 'HighestAvailable') {
  throw "Registered task has run level '$($after.runLevel)' instead of HighestAvailable"
}

$record = [ordered]@{
  installId        = $installId
  taskPath         = $script:ScTaskPath
  taskName         = $script:ScTaskName
  taskXmlHash      = $after.xmlHash
  controllerPath   = $script:ScBootRoot
  registeredAt     = $registeredAt
  registeredBy     = $userName
  elevated         = $registrationElevated
  launchExecutable = $execute
  launchArguments  = $arguments
}
Write-ScInstallRecord -Path $recordPath -Record $record

Write-Host ''
Write-Host 'Registered:'
Write-Host "  task      : $($after.taskPath)  state=$($after.state) enabled=$($after.enabled)"
Write-Host "  run level : $($after.runLevel)"
Write-Host "  principal : $($after.userId) ($($after.logonType))"
Write-Host "  triggers  : $($after.triggers -join ', ')"
Write-Host "  xml hash  : $($after.xmlHash)"
Write-Host "  marker    : $($after.installId)"
Write-Host ''
Write-Host 'The controller now starts at logon with an administrator token.'
Write-Host 'Remove it with: scripts\uninstall-boot-task.ps1'
