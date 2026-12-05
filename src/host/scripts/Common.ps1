Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:ScUtf8 = [System.Text.Encoding]::UTF8
$script:ScPortCache = $null
$script:ScIndirectStringApi = $null
$script:ScCommandLineApi = $null

function Get-ScIndirectStringApi {
  if ($null -ne $script:ScIndirectStringApi) {
    return $script:ScIndirectStringApi
  }
  $code = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ScIndirectString {
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, SetLastError = false)]
  public static extern int SHLoadIndirectString(string pszSource, StringBuilder pszOutBuf, int cchOutBuf, IntPtr ppvReserved);
}
'@
  Add-Type -TypeDefinition $code -ErrorAction Stop
  $script:ScIndirectStringApi = [ScIndirectString]
  return $script:ScIndirectStringApi
}

function Get-ScCommandLineApi {
  if ($null -ne $script:ScCommandLineApi) {
    return $script:ScCommandLineApi
  }
  $code = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ScCommandLine {
  const int ProcessCommandLineInformation = 60;
  const uint ProcessQueryLimitedInformation = 0x1000;
  [DllImport("ntdll.dll")]
  static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, byte[] buffer, int length, out int returned);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);
  public static string Read(int processId) {
    IntPtr handle = OpenProcess(ProcessQueryLimitedInformation, false, processId);
    if (handle == IntPtr.Zero) { return null; }
    try {
      int needed;
      NtQueryInformationProcess(handle, ProcessCommandLineInformation, null, 0, out needed);
      if (needed <= 18) { return null; }
      byte[] buffer = new byte[needed];
      int written;
      if (NtQueryInformationProcess(handle, ProcessCommandLineInformation, buffer, buffer.Length, out written) != 0) { return null; }
      if (buffer.Length < 18) { return null; }
      int length = BitConverter.ToUInt16(buffer, 0);
      if (length < 2 || (length % 2) != 0 || length > buffer.Length - 16) { return null; }
      return Encoding.Unicode.GetString(buffer, 16, length);
    } finally {
      CloseHandle(handle);
    }
  }
}
'@
  Add-Type -TypeDefinition $code -ErrorAction Stop
  $script:ScCommandLineApi = [ScCommandLine]
  return $script:ScCommandLineApi
}

function Get-ScCommandLine {
  param([Parameter(Mandatory = $true)][int]$ProcessId)
  try {
    $api = Get-ScCommandLineApi
    $text = $api::Read($ProcessId)
    if ([string]::IsNullOrEmpty($text)) { return $null }
    return $text
  } catch {
    return $null
  }
}

function Resolve-ScIndirectString {
  param([AllowNull()][string]$Reference, [string]$Fallback)
  if ([string]::IsNullOrEmpty($Reference)) {
    return $Fallback
  }
  if (-not $Reference.StartsWith('@')) {
    return $Reference
  }
  try {
    $api = Get-ScIndirectStringApi
    $buffer = [System.Text.StringBuilder]::new(1024)
    $hr = $api::SHLoadIndirectString($Reference, $buffer, 1024, [IntPtr]::Zero)
    if ($hr -eq 0 -and $buffer.Length -gt 0) {
      return $buffer.ToString()
    }
  } catch {
    return $Fallback
  }
  return $Fallback
}

function Initialize-ScConsole {
  [Console]::InputEncoding = $script:ScUtf8
  [Console]::OutputEncoding = $script:ScUtf8
  $global:OutputEncoding = $script:ScUtf8
  $PSStyle.OutputRendering = 'PlainText'
}

function Write-ScResponse {
  param([Parameter(Mandatory = $true)]$Response)
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $Response -Compress -Depth 12))
  [Console]::Out.Flush()
}

function ConvertTo-ScTicks {
  param([AllowNull()][object]$Value)
  if ($null -eq $Value) {
    return $null
  }
  try {
    return ([datetimeoffset]$Value).UtcTicks
  } catch {
    return $null
  }
}

function Get-ScNowTicks {
  return [DateTime]::UtcNow.Ticks
}

function New-ScFailure {
  param(
    [Parameter(Mandatory = $true)][string]$Code,
    [Parameter(Mandatory = $true)][string]$Message
  )
  return @{
    ok    = $false
    error = @{ code = $Code; message = $Message }
  }
}

function Get-ScText {
  param([AllowNull()][object]$Value)
  if ($null -eq $Value) {
    return $null
  }
  return [string]$Value
}

function Get-ScRegistryValueNames {
  param(
    [Parameter(Mandatory = $true)][Microsoft.Win32.RegistryHive]$Hive,
    [Parameter(Mandatory = $true)][Microsoft.Win32.RegistryView]$View,
    [Parameter(Mandatory = $true)][string]$SubKey
  )
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($Hive, $View)
  try {
    $key = $base.OpenSubKey($SubKey)
    if ($null -eq $key) {
      return @()
    }
    try {
      $entries = @()
      foreach ($name in $key.GetValueNames()) {
        $entries += @{
          name  = $name
          value = [string]$key.GetValue($name)
        }
      }
      return $entries
    } finally {
      $key.Dispose()
    }
  } finally {
    $base.Dispose()
  }
}

function Get-ScRegistryBlobNames {
  param(
    [Parameter(Mandatory = $true)][Microsoft.Win32.RegistryHive]$Hive,
    [Parameter(Mandatory = $true)][Microsoft.Win32.RegistryView]$View,
    [Parameter(Mandatory = $true)][string]$SubKey
  )
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($Hive, $View)
  try {
    $key = $base.OpenSubKey($SubKey)
    if ($null -eq $key) {
      return @()
    }
    try {
      $entries = @()
      foreach ($name in $key.GetValueNames()) {
        $raw = $key.GetValue($name)
        $bytes = $null
        if ($raw -is [byte[]]) {
          $bytes = [Convert]::ToBase64String($raw)
        }
        $entries += @{
          name  = $name
          bytes = $bytes
        }
      }
      return $entries
    } finally {
      $key.Dispose()
    }
  } finally {
    $base.Dispose()
  }
}
