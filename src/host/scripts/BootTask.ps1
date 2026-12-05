Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:ScBootTaskMarkerPattern = 'install=([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'

function Get-ScBootTaskDescription {
  param(
    [Parameter(Mandatory = $true)][string]$InstallId,
    [Parameter(Mandatory = $true)][string]$ControllerPath,
    [Parameter(Mandatory = $true)][string]$RegisteredAt
  )
  return "Startup Controller boot task | install=$InstallId | controller=$ControllerPath | registered=$RegisteredAt"
}

function Read-ScBootTaskInstallId {
  param([AllowNull()][string]$Description)
  if ([string]::IsNullOrEmpty($Description)) {
    return $null
  }
  $match = [regex]::Match($Description, $script:ScBootTaskMarkerPattern)
  if (-not $match.Success) {
    return $null
  }
  return $match.Groups[1].Value.ToLowerInvariant()
}

function Get-ScTaskXmlHash {
  param([Parameter(Mandatory = $true)][string]$Xml)
  $text = [regex]::Replace($Xml, '<Date>.*?</Date>', '')
  $text = [regex]::Replace($text, '>\s+<', '><')
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($text.Trim())
  $algorithm = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hash = $algorithm.ComputeHash($bytes)
  } finally {
    $algorithm.Dispose()
  }
  return ([System.BitConverter]::ToString($hash)).Replace('-', '').ToLowerInvariant()
}

function Get-ScTaskSchedulerService {
  $service = New-Object -ComObject Schedule.Service
  $service.Connect()
  return $service
}

function Get-ScTaskFolderPath {
  param([Parameter(Mandatory = $true)][string]$TaskPath)
  if ($TaskPath -eq '\' -or [string]::IsNullOrWhiteSpace($TaskPath)) {
    return '\'
  }
  return $TaskPath.TrimStart('\').TrimEnd('\')
}

function Get-ScTaskStateName {
  param([Parameter(Mandatory = $true)][int]$State)
  switch ($State) {
    0 { 'Unknown' }
    1 { 'Disabled' }
    2 { 'Queued' }
    3 { 'Ready' }
    4 { 'Running' }
    default { 'Unknown' }
  }
}

function Select-ScXmlText {
  param(
    [Parameter(Mandatory = $true)][System.Xml.XmlDocument]$Document,
    [Parameter(Mandatory = $true)][string]$XPath
  )
  $node = $Document.SelectSingleNode($XPath)
  if ($null -eq $node) {
    return $null
  }
  return [string]$node.InnerText
}

function Get-ScBootTaskObservation {
  param(
    [Parameter(Mandatory = $true)][string]$TaskPath,
    [Parameter(Mandatory = $true)][string]$TaskName
  )
  $absent = @{
    present      = $false
    taskPath     = $TaskPath
    taskName     = $TaskName
    xmlHash      = $null
    runLevel     = $null
    logonType    = $null
    userId       = $null
    userIdSid    = $null
    triggers     = @()
    actionExecute = $null
    actionArguments = $null
    actionWorkingDirectory = $null
    installId    = $null
    description  = $null
    author       = $null
    enabled      = $null
    state        = $null
    lastRunTime  = $null
  }

  $service = $null
  try {
    $service = Get-ScTaskSchedulerService
    $folder = $null
    try {
      $folder = $service.GetFolder((Get-ScTaskFolderPath -TaskPath $TaskPath))
    } catch {
      return $absent
    }
    $task = $null
    try {
      $task = $folder.GetTask($TaskName)
    } catch {
      return $absent
    }
    $xml = [string]$task.Xml
    $document = [System.Xml.XmlDocument]::new()
    $document.LoadXml($xml)

    $triggers = @()
    foreach ($node in $document.SelectNodes('//*[local-name()="Triggers"]/*')) {
      $triggers += $node.LocalName
    }

    $userId = Select-ScXmlText -Document $document -XPath '//*[local-name()="Principals"]/*[local-name()="Principal"]/*[local-name()="UserId"]'
    $userIdSid = $null
    if (-not [string]::IsNullOrEmpty($userId)) {
      if ($userId -match '^S-1-\d') {
        $userIdSid = $userId
      } else {
        try {
          $userIdSid = ([System.Security.Principal.NTAccount]::new($userId)).Translate([System.Security.Principal.SecurityIdentifier]).Value
        } catch {
          $userIdSid = $null
        }
      }
    }

    $description = Select-ScXmlText -Document $document -XPath '//*[local-name()="RegistrationInfo"]/*[local-name()="Description"]'
    $lastRun = [datetime]$task.LastRunTime
    return @{
      present                = $true
      taskPath               = [string]$task.Path
      taskName               = [string]$task.Name
      xmlHash                = Get-ScTaskXmlHash -Xml $xml
      runLevel               = Select-ScXmlText -Document $document -XPath '//*[local-name()="Principals"]/*[local-name()="Principal"]/*[local-name()="RunLevel"]'
      logonType              = Select-ScXmlText -Document $document -XPath '//*[local-name()="Principals"]/*[local-name()="Principal"]/*[local-name()="LogonType"]'
      userId                 = $userId
      userIdSid              = $userIdSid
      triggers               = $triggers
      actionExecute          = Select-ScXmlText -Document $document -XPath '//*[local-name()="Actions"]/*[local-name()="Exec"]/*[local-name()="Command"]'
      actionArguments        = Select-ScXmlText -Document $document -XPath '//*[local-name()="Actions"]/*[local-name()="Exec"]/*[local-name()="Arguments"]'
      actionWorkingDirectory = Select-ScXmlText -Document $document -XPath '//*[local-name()="Actions"]/*[local-name()="Exec"]/*[local-name()="WorkingDirectory"]'
      installId              = Read-ScBootTaskInstallId -Description $description
      description            = $description
      author                 = Select-ScXmlText -Document $document -XPath '//*[local-name()="RegistrationInfo"]/*[local-name()="Author"]'
      enabled                = [bool]$task.Enabled
      state                  = Get-ScTaskStateName -State ([int]$task.State)
      lastRunTime            = $lastRun.ToUniversalTime().Ticks
    }
  } finally {
    if ($null -ne $service) {
      [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($service)
    }
  }
}
