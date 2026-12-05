Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-ScFastQuery {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][hashtable]$Params
  )

  switch ($Name) {
    'processes' {
      $items = [System.Collections.Generic.List[object]]::new()
      foreach ($process in [System.Diagnostics.Process]::GetProcesses()) {
        try {
          $id = $process.Id
          $name = $process.ProcessName
          $workingSet = $process.WorkingSet64
          $cpu = $null
          try { $cpu = $process.TotalProcessorTime.TotalSeconds } catch { $cpu = $null }
          $startTicks = $null
          try { $startTicks = $process.StartTime.ToUniversalTime().Ticks } catch { $startTicks = $null }
          $items.Add(@{
              id         = $id
              name       = $name
              cpu        = $cpu
              workingSet = $workingSet
              startTicks = $startTicks
            })
        } catch {
          continue
        } finally {
          $process.Dispose()
        }
      }
      return @{ ok = $true; data = @{ processes = $items.ToArray() } }
    }
    'listeners' {
      $ports = @()
      if ($Params.ContainsKey('ports') -and $null -ne $Params['ports']) {
        foreach ($port in $Params['ports']) {
          $ports += [int]$port
        }
      }
      $wanted = [System.Collections.Generic.HashSet[int]]::new()
      foreach ($port in $ports) { [void]$wanted.Add($port) }
      $found = [System.Collections.Generic.List[object]]::new()
      if ($wanted.Count -eq 0) {
        return @{ ok = $true; data = @{ listeners = $found.ToArray(); checkedPorts = $ports } }
      }
      $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
      $seen = @{}
      foreach ($endpoint in $listeners) {
        $port = $endpoint.Port
        if ($wanted.Count -gt 0 -and -not $wanted.Contains($port)) {
          continue
        }
        $key = "$port|$($endpoint.Address)"
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true
        $found.Add(@{ port = $port; address = $endpoint.Address.ToString() })
      }
      return @{ ok = $true; data = @{ listeners = $found.ToArray(); checkedPorts = $ports } }
    }
    default {
      return New-ScFailure -Code 'unknown_query' -Message "未知的 fast 查询：$Name"
    }
  }
}
