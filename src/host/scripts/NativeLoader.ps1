Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Initialize-ScSpawnNative {
    if ($null -ne ('ScSpawnNative' -as [type])) {
        return
    }
    $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'Native.cs') -Raw
    Add-Type -TypeDefinition $source -ErrorAction Stop | Out-Null
}
