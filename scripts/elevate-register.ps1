Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$options = @{ PayloadPath = $null; ResultPath = $null }
for ($index = 0; $index -lt $args.Count; $index += 1) {
  switch ($args[$index]) {
    '-PayloadPath' { $index += 1; $options.PayloadPath = [string]$args[$index] }
    '-ResultPath' { $index += 1; $options.ResultPath = [string]$args[$index] }
    default { throw "Unknown argument: $($args[$index])" }
  }
}

$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'scripts\lib\BootTaskLib.ps1')
Enter-ScWindowsPowerShellModulePath

function Write-ScResult {
  param([Parameter(Mandatory = $true)]$Result)
  if ([string]::IsNullOrWhiteSpace($options.ResultPath)) {
    return
  }
  [System.IO.File]::WriteAllText($options.ResultPath, (ConvertTo-Json -InputObject $Result -Depth 4), [System.Text.UTF8Encoding]::new($false))
}

try {
  if ([string]::IsNullOrWhiteSpace($options.PayloadPath)) { throw 'PayloadPath is required' }
  $payload = Get-Content -LiteralPath $options.PayloadPath -Raw -Encoding utf8 | ConvertFrom-Json

  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not (Test-ScElevated)) {
    throw "elevated registration step is not running elevated (identity $($identity.Name))"
  }

  $xml = New-ScBootTaskXml -Execute $payload.Execute -Arguments $payload.Arguments -WorkingDirectory $payload.WorkingDirectory -Description $payload.Description -UserId $payload.UserId
  Invoke-ScRegisterTaskXml -Xml $xml
  Write-ScResult -Result @{ ok = $true; error = $null; elevated = $true }
  exit 0
} catch {
  $message = $_.Exception.Message
  $inner = $_.Exception.InnerException
  while ($null -ne $inner) {
    $message = "$message | inner: $($inner.Message)"
    $inner = $inner.InnerException
  }
  Write-ScResult -Result @{ ok = $false; error = $message; elevated = $false }
  exit 1
}
