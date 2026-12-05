Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-ScMember {
  param([AllowNull()][object]$Object, [Parameter(Mandatory = $true)][string]$Name)
  if ($null -eq $Object) { return $null }
  $property = $Object.PSObject.Properties[$Name]
  if ($null -eq $property) { return $null }
  return $property.Value
}

function ConvertTo-ScHashtable {
  param([AllowNull()][object]$Object)
  $result = @{}
  if ($null -eq $Object) { return $result }
  foreach ($property in $Object.PSObject.Properties) {
    $result[$property.Name] = $property.Value
  }
  return $result
}

function Invoke-ScHostRequest {
  param([Parameter(Mandatory = $true)]$Request)

  $id = Get-ScMember $Request 'id'
  $tier = [string](Get-ScMember $Request 'tier')
  $queries = @(Get-ScMember $Request 'queries')
  $params = ConvertTo-ScHashtable (Get-ScMember $Request 'params')

  $started = Get-ScNowTicks
  $data = @{}
  $errors = @()
  foreach ($query in $queries) {
    $queryName = [string]$query
    $result = switch ($tier) {
      'fast' { Invoke-ScFastQuery -Name $queryName -Params $params }
      'medium' { Invoke-ScMediumQuery -Name $queryName -Params $params }
      'slow' { Invoke-ScSlowQuery -Name $queryName -Params $params }
      'adopt' { Invoke-ScAdoptQuery -Name $queryName -Params $params }
      'control' { Invoke-ScControlQuery -Name $queryName -Params $params }
      default { New-ScFailure -Code 'unknown_tier' -Message "未知的采样档位：$tier" }
    }
    if ($result.ok) {
      if ($result.data -is [hashtable]) {
        foreach ($pair in $result.data.GetEnumerator()) {
          $data[$pair.Key] = $pair.Value
        }
      }
    } else {
      $errors += @{ query = $queryName; code = $result.error.code; message = $result.error.message }
    }
  }
  $finished = Get-ScNowTicks

  $response = @{
    id       = $id
    ok       = ($errors.Count -eq 0)
    tier     = $tier
    duration = ($finished - $started) / 10000.0
    data     = $data
  }
  if ($errors.Count -gt 0) {
    $response['errors'] = $errors
  }
  return $response
}

function Start-ScHost {
  Initialize-ScConsole

  $utf8 = [System.Text.UTF8Encoding]::new($false, $true)
  $reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8, $false, 65536, $true)
  $writer = [System.IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8, 65536, $true)
  $writer.AutoFlush = $true

  $writer.WriteLine((ConvertTo-Json -InputObject @{ id = 'ready'; ok = $true; ready = $true; pid = $PID; version = 1 } -Compress))

  while ($null -ne ($line = $reader.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $request = $null
    try {
      $request = ConvertFrom-Json -InputObject $line
    } catch {
      $writer.WriteLine((ConvertTo-Json -InputObject @{ id = $null; ok = $false; errors = @(@{ query = $null; code = 'parse_error'; message = $_.Exception.Message }) } -Compress -Depth 6))
      continue
    }
    try {
      $response = Invoke-ScHostRequest -Request $request
    } catch {
      $response = @{
        id     = Get-ScMember $request 'id'
        ok     = $false
        tier   = [string](Get-ScMember $request 'tier')
        errors = @(@{ query = $null; code = 'query_failed'; message = $_.Exception.Message })
        data   = @{}
      }
    }
    $writer.WriteLine((ConvertTo-Json -InputObject $response -Compress -Depth 12))
  }
  $writer.Dispose()
  $reader.Dispose()
}
