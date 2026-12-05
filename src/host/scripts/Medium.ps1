Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:ScProcessImageCache = @{}
$script:ScProcessCommandCache = @{}

function Get-ScServiceMetadata {
  $map = @{}
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Default)
  try {
    $services = $base.OpenSubKey('SYSTEM\CurrentControlSet\Services')
    if ($null -ne $services) {
      try {
        foreach ($name in $services.GetSubKeyNames()) {
          $key = $services.OpenSubKey($name)
          if ($null -eq $key) { continue }
          try {
            $imagePath = Get-ScText $key.GetValue('ImagePath')
            $start = $key.GetValue('Start')
            $displayName = Get-ScText $key.GetValue('DisplayName')
            $map[$name] = @{
              imagePath   = $imagePath
              start       = $start
              displayName = $displayName
            }
          } finally {
            $key.Dispose()
          }
        }
      } finally {
        $services.Dispose()
      }
    }
  } finally {
    $base.Dispose()
  }
  return $map
}

function ConvertTo-ScStartType {
  param([AllowNull()][object]$Start)
  if ($null -eq $Start) { return 'Unknown' }
  switch ([int]$Start) {
    0 { 'Boot' }
    1 { 'System' }
    2 { 'Automatic' }
    3 { 'Manual' }
    4 { 'Disabled' }
    default { 'Unknown' }
  }
}

function Get-ScProcessTree {
  $items = [System.Collections.Generic.List[object]]::new()
  $paths = $script:ScProcessImageCache
  $commands = $script:ScProcessCommandCache
  $nextPaths = @{}
  $nextCommands = @{}
  foreach ($process in (Get-Process)) {
    $parent = $null
    try { $parent = $process.Parent.Id } catch { $parent = $null }
    $startTicks = $null
    try { $startTicks = $process.StartTime.ToUniversalTime().Ticks } catch { $startTicks = $null }
    $key = "$($process.Id)|$(if ($null -eq $startTicks) { 'unknown' } else { $startTicks })"
    if ($paths.ContainsKey($key)) {
      $imagePath = $paths[$key]
    } else {
      $imagePath = $null
      try { $imagePath = $process.Path } catch { $imagePath = $null }
    }
    if ($commands.ContainsKey($key)) {
      $commandLine = $commands[$key]
    } else {
      $commandLine = Get-ScCommandLine -ProcessId $process.Id
    }
    $nextPaths[$key] = $imagePath
    $nextCommands[$key] = $commandLine
    $items.Add(@{
        id          = $process.Id
        parent      = $parent
        start       = $startTicks
        imagePath   = $imagePath
        commandLine = $commandLine
        name        = [string]$process.ProcessName
      })
  }
  $script:ScProcessImageCache = $nextPaths
  $script:ScProcessCommandCache = $nextCommands
  return $items.ToArray()
}

function Get-ScStartupFolderEntries {
  param([Parameter(Mandatory = $true)][string]$FolderPath, [Parameter(Mandatory = $true)][string]$Scope)
  if (-not (Test-Path -LiteralPath $FolderPath)) {
    return @()
  }
  $shell = $null
  try {
    $shell = New-Object -ComObject WScript.Shell
  } catch {
    $shell = $null
  }
  $results = @()
  try {
    foreach ($file in Get-ChildItem -LiteralPath $FolderPath -Force -File -ErrorAction SilentlyContinue) {
      if (-not (Test-ScStartupFolderFile -File $file)) { continue }
      $target = $null
      $arguments = $null
      if ($file.Extension -ieq '.lnk' -and $null -ne $shell) {
        try {
          $shortcut = $shell.CreateShortcut($file.FullName)
          $target = [string]$shortcut.TargetPath
          $arguments = [string]$shortcut.Arguments
        } catch {
          $target = $null
        }
      }
      $results += @{
        name         = $file.Name
        path         = $file.FullName
        scope        = $Scope
        target       = $target
        arguments    = $arguments
        lastWriteUtc = $file.LastWriteTimeUtc.Ticks
      }
    }
  } finally {
    if ($null -ne $shell) {
      [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
    }
  }
  return $results
}

function Test-ScStartupFolderFile {
  param([Parameter(Mandatory = $true)]$File)
  $name = $File.Name
  if ($name -ieq 'desktop.ini' -or $name -ieq 'thumbs.db') {
    return $false
  }
  $attributes = [int]$File.Attributes
  $hidden = ($attributes -band 0x2) -ne 0
  $system = ($attributes -band 0x4) -ne 0
  return -not ($hidden -and $system)
}

function Get-ScNetstatPorts {
  $netstat = Join-Path $env:SystemRoot 'System32\netstat.exe'
  $lines = & $netstat -ano
  $listeners = [System.Collections.Generic.List[object]]::new()
  $tcp = [System.Collections.Generic.List[object]]::new()
  $seen = @{}
  foreach ($line in $lines) {
    if ($line -notmatch '^\s*(TCP|UDP)\s+(\S+):(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s*$') {
      continue
    }
    $protocol = $Matches[1]
    $localAddress = $Matches[2]
    $localPort = [int]$Matches[3]
    $remoteAddress = $Matches[4]
    $state = $Matches[5]
    $owningPid = [int]$Matches[6]
    if ($protocol -eq 'TCP') {
      if ($state -ne 'LISTENING') {
        continue
      }
      $key = "$localPort|$localAddress|$owningPid"
      if ($seen.ContainsKey($key)) { continue }
      $seen[$key] = $true
      $listeners.Add(@{
          port    = $localPort
          address = $localAddress
          pid     = $owningPid
        })
    }
    if ($protocol -eq 'UDP' -and $remoteAddress -match '^\*:') {
      $key = "udp|$localPort|$localAddress|$owningPid"
      if ($seen.ContainsKey($key)) { continue }
      $seen[$key] = $true
      $tcp.Add(@{
          port    = $localPort
          address = $localAddress
          pid     = $owningPid
        })
    }
  }
  return @{
    tcpListeners = $listeners.ToArray()
    udpListeners = $tcp.ToArray()
  }
}

function Invoke-ScMediumQuery {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][hashtable]$Params
  )

  switch ($Name) {
    'services' {
      $items = [System.Collections.Generic.List[object]]::new()
      $metadata = Get-ScServiceMetadata
      foreach ($service in (Get-CimInstance Win32_Service -Property Name,ProcessId,State)) {
        $name = [string]$service.Name
        $meta = $null
        if ($metadata.ContainsKey($name)) { $meta = $metadata[$name] }
        $imagePath = $null
        $startType = 'Unknown'
        $rawDisplay = $name
        if ($null -ne $meta) {
          $imagePath = $meta.imagePath
          $startType = ConvertTo-ScStartType $meta.start
          if (-not [string]::IsNullOrEmpty($meta.displayName)) {
            $rawDisplay = $meta.displayName
          }
        }
        $displayName = $name
        if ($startType -eq 'Automatic' -or [string]::IsNullOrEmpty($rawDisplay) -eq $false) {
          $displayName = Resolve-ScIndirectString -Reference $rawDisplay -Fallback $name
        }
        $items.Add(@{
            name        = $name
            displayName = $displayName
            status      = [string]$service.State
            startType   = $startType
            canStop     = $false
            imagePath   = $imagePath
            processId   = [int]$service.ProcessId
          })
      }
      return @{ ok = $true; data = @{ services = $items.ToArray() } }
    }
    'processTree' {
      return @{ ok = $true; data = @{ processTree = (Get-ScProcessTree) } }
    }
    'ports' {
      return @{ ok = $true; data = (Get-ScNetstatPorts) }
    }
    'autostart' {
      $runKeys = [System.Collections.Generic.List[object]]::new()
      $targets = @(
        @{ hive = 'HKCU'; view = 'Default'; sub = 'Software\Microsoft\Windows\CurrentVersion\Run'; key = 'Run'; scope = 'current-user' },
        @{ hive = 'HKCU'; view = 'Default'; sub = 'Software\Microsoft\Windows\CurrentVersion\RunOnce'; key = 'RunOnce'; scope = 'current-user' },
        @{ hive = 'HKLM'; view = 'Default'; sub = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Run'; key = 'Run'; scope = 'machine' },
        @{ hive = 'HKLM'; view = 'Default'; sub = 'SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'; key = 'RunOnce'; scope = 'machine' },
        @{ hive = 'HKLM'; view = 'Registry32'; sub = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Run'; key = 'Run32'; scope = 'machine' },
        @{ hive = 'HKLM'; view = 'Registry32'; sub = 'SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'; key = 'RunOnce32'; scope = 'machine' }
      )
      foreach ($target in $targets) {
        $hive = if ($target.hive -eq 'HKCU') { [Microsoft.Win32.RegistryHive]::CurrentUser } else { [Microsoft.Win32.RegistryHive]::LocalMachine }
        $view = if ($target.view -eq 'Registry32') { [Microsoft.Win32.RegistryView]::Registry32 } else { [Microsoft.Win32.RegistryView]::Default }
        foreach ($entry in (Get-ScRegistryValueNames -Hive $hive -View $view -SubKey $target.sub)) {
          $runKeys.Add(@{
              name  = $entry.name
              value = $entry.value
              key   = $target.key
              scope = $target.scope
            })
        }
      }

      $approved = [System.Collections.Generic.List[object]]::new()
      $approvedTargets = @(
        @{ hive = 'HKCU'; view = 'Default'; key = 'Run'; scope = 'current-user' },
        @{ hive = 'HKCU'; view = 'Default'; key = 'Run32'; scope = 'current-user' },
        @{ hive = 'HKCU'; view = 'Default'; key = 'StartupFolder'; scope = 'current-user' },
        @{ hive = 'HKCU'; view = 'Default'; key = 'StartupFolder32'; scope = 'current-user' },
        @{ hive = 'HKLM'; view = 'Default'; key = 'Run'; scope = 'machine' },
        @{ hive = 'HKLM'; view = 'Default'; key = 'Run32'; scope = 'machine' },
        @{ hive = 'HKLM'; view = 'Default'; key = 'StartupFolder'; scope = 'machine' },
        @{ hive = 'HKLM'; view = 'Default'; key = 'StartupFolder32'; scope = 'machine' }
      )
      foreach ($target in $approvedTargets) {
        $hive = if ($target.hive -eq 'HKCU') { [Microsoft.Win32.RegistryHive]::CurrentUser } else { [Microsoft.Win32.RegistryHive]::LocalMachine }
        $sub = "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\$($target.key)"
        foreach ($entry in (Get-ScRegistryBlobNames -Hive $hive -View ([Microsoft.Win32.RegistryView]::Default) -SubKey $sub)) {
          $approved.Add(@{
              name  = $entry.name
              bytes = $entry.bytes
              key   = $target.key
              scope = $target.scope
            })
        }
      }

      $folders = [System.Collections.Generic.List[object]]::new()
      $userStartup = [Environment]::GetFolderPath('Startup')
      $commonStartup = [Environment]::GetFolderPath('CommonStartup')
      foreach ($entry in (Get-ScStartupFolderEntries -FolderPath $userStartup -Scope 'current-user')) { $folders.Add($entry) }
      foreach ($entry in (Get-ScStartupFolderEntries -FolderPath $commonStartup -Scope 'machine')) { $folders.Add($entry) }

      return @{
        ok   = $true
        data = @{
          runKeys       = $runKeys.ToArray()
          approved      = $approved.ToArray()
          startupFolders = @{
            currentUser = $userStartup
            common      = $commonStartup
            entries     = $folders.ToArray()
          }
        }
      }
    }
    'capabilities' {
      $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
      $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
      $isAdmin = $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
      $groups = @()
      foreach ($group in $identity.Groups) {
        try { $groups += $group.Translate([System.Security.Principal.NTAccount]).Value } catch { }
      }
      return @{
        ok   = $true
        data = @{
          capabilities = @{
            user            = $identity.Name
            elevated        = $isAdmin
            authentication  = [string]$identity.AuthenticationType
            integrityGroups = $groups
          }
        }
      }
    }
    default {
      return New-ScFailure -Code 'unknown_query' -Message "未知的 medium 查询：$Name"
    }
  }
}
