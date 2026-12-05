Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

foreach ($module in @('Common', 'Fast', 'Medium', 'Slow', 'Adopt', 'BootTask', 'Control', 'Host')) {
  . (Join-Path $PSScriptRoot "$module.ps1")
}

Start-ScHost
