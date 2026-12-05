param(
    [Parameter(Mandatory = $true)][string]$JobId,
    [string]$StdoutPipe = '',
    [string]$StderrPipe = '',
    [Parameter(Mandatory = $true)][string]$Application,
    [string]$ChildArgumentsB64 = '',
    [string]$WorkingDirectory = '',
    [string]$EnvironmentJson = '{}',
    [Parameter(Mandatory = $true)][ValidateSet('user', 'restricted', 'low', 'elevated')][string]$Identity,
    [switch]$Detached
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'Native.cs') -Raw) -ErrorAction Stop | Out-Null
[ScSpawnNative]::HardenStandardHandles()

$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
$writer = [System.IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8, 8192, $true)
$writer.AutoFlush = $true

function Write-Event {
    param([Parameter(Mandatory = $true)][string]$Name, [hashtable]$Fields = @{})
    $payload = @{ ev = $Name; job = $JobId }
    foreach ($pair in $Fields.GetEnumerator()) { $payload[$pair.Key] = $pair.Value }
    $writer.WriteLine((ConvertTo-Json -InputObject $payload -Compress -Depth 8))
    $writer.Flush()
}

function Build-EnvironmentBlock {
    param([hashtable]$Values)
    $entries = @()
    $seen = @{}
    foreach ($pair in $Values.GetEnumerator()) {
        $name = [string]$pair.Key
        if ([string]::IsNullOrEmpty($name) -or $name -match '[=&]') { continue }
        $key = $name.ToUpperInvariant()
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true
        $entries += "$name=$($pair.Value)"
    }
    if (-not $seen.ContainsKey('PATH') -and -not [string]::IsNullOrEmpty($env:PATH)) {
        $entries += "PATH=$env:PATH"
    }
    return (($entries -join [char]0) + [char]0 + [char]0)
}

$environment = @{}
if (-not [string]::IsNullOrWhiteSpace($EnvironmentJson)) {
    try {
        $parsed = ConvertFrom-Json -InputObject $EnvironmentJson
        if ($null -ne $parsed) {
            foreach ($property in $parsed.PSObject.Properties) {
                $environment[[string]$property.Name] = [string]$property.Value
            }
        }
    } catch {
        Write-Event 'failed' @{ step = 'parse-environment'; message = $_.Exception.Message }
        exit 3
    }
}

$ChildArguments = ''
if (-not [string]::IsNullOrEmpty($ChildArgumentsB64)) {
    try {
        $ChildArguments = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ChildArgumentsB64))
    } catch {
        Write-Event 'spawnFailed' @{ step = 'parse-arguments'; message = $_.Exception.Message }
        exit 3
    }
}

$jobHandle = [int64]0
$stdoutPipeHandle = [int64]0
$stderrPipeHandle = [int64]0
$childHandle = [int64]0
$stdinHandle = [int64]0
$childPid = 0
$creationTime = [int64]0
$exitCode = $null

try {
    if (-not $Detached) {
        $limitFlags = [uint32]0
        $jobHandle = [int64][ScSpawnNative]::CreateJob([ref]$limitFlags)
        Write-Event 'job' @{ limitFlags = [int64]$limitFlags; killOnClose = (($limitFlags -band [uint32]0x2000) -eq 0x2000) }

        try {
            $stdoutPipeHandle = [int64][ScSpawnNative]::OpenOutputPipe($StdoutPipe)
            $stderrPipeHandle = [int64][ScSpawnNative]::OpenOutputPipe($StderrPipe)
        } catch {
            throw "output-channel: $($_.Exception.Message)"
        }
    } else {
        $stdoutPipeHandle = [int64][ScSpawnNative]::OpenNullOutput()
        $stderrPipeHandle = [int64][ScSpawnNative]::OpenNullOutput()
    }

    $spawnJob = [int64]0
    if (-not $Detached) { $spawnJob = $jobHandle }

    $block = Build-EnvironmentBlock -Values $environment
    try {
        $result = [ScSpawnNative]::Spawn($Application, $ChildArguments, $WorkingDirectory, $block, $Identity, $spawnJob, $stdoutPipeHandle, $stderrPipeHandle)
    } catch {
        throw "spawn: $($_.Exception.Message)"
    }
    $stdoutPipeHandle = [int64]0
    $stderrPipeHandle = [int64]0
    $childPid = [int]$result[0]
    $creationTime = [int64]$result[1]
    $childHandle = [int64]$result[2]
    $stdinHandle = [int64]$result[3]
    Write-Event 'spawned' @{ pid = $childPid; creationTime = [string]$creationTime; identity = $Identity }
} catch {
    $failMessage = $_.Exception.Message
    $separator = $failMessage.IndexOf(':')
    if ($separator -gt 0) {
        $failStep = $failMessage.Substring(0, $separator)
        $failMessage = $failMessage.Substring($separator + 1).Trim()
    } else {
        $failStep = 'launch'
    }
    Write-Event 'spawnFailed' @{ step = $failStep; message = $failMessage }
}

if ($Detached) {
    if ($stdoutPipeHandle -ne 0) { [ScSpawnNative]::CloseValue($stdoutPipeHandle) }
    if ($stderrPipeHandle -ne 0) { [ScSpawnNative]::CloseValue($stderrPipeHandle) }
    if ($childHandle -ne 0) { [ScSpawnNative]::CloseValue($childHandle) }
    if ($stdinHandle -ne 0) { [ScSpawnNative]::CloseValue($stdinHandle) }
    $writer.Flush()
    exit 0
}

if ($childPid -gt 0) {
    [ScStdinWatch]::Start()
    while ($true) {
        $exitCode = 0
        if ([ScSpawnNative]::ProcessExited($childHandle, [ref]$exitCode)) {
            Write-Event 'exited' @{ pid = $childPid; creationTime = [string]$creationTime; code = $exitCode }
            break
        }
        if ([ScStdinWatch]::StopRequested) {
            [void][ScSpawnNative]::TerminateJob($jobHandle, 0)
        }
        if ([ScStdinWatch]::Eof) {
            [void][ScSpawnNative]::TerminateJob($jobHandle, 0)
            Start-Sleep -Milliseconds 200
            break
        }
        Start-Sleep -Milliseconds 120
    }
}

if ($jobHandle -ne 0) { [ScSpawnNative]::CloseValue($jobHandle) }
if ($childHandle -ne 0) { [ScSpawnNative]::CloseValue($childHandle) }
if ($stdinHandle -ne 0) { [ScSpawnNative]::CloseValue($stdinHandle) }
if ($stdoutPipeHandle -ne 0) { [ScSpawnNative]::CloseValue($stdoutPipeHandle) }
if ($stderrPipeHandle -ne 0) { [ScSpawnNative]::CloseValue($stderrPipeHandle) }
$writer.Flush()
exit 0
