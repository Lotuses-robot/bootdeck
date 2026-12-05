Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:ScJobHandle = [int64]0
$script:ScJobLimitFlags = [int64]0

function Initialize-ScJobNative {
  if ($null -ne ('ScJobNative' -as [type])) {
    return
  }
  $code = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class ScJobNative
{
	[StructLayout(LayoutKind.Sequential)]
	struct JOBOBJECT_BASIC_LIMIT_INFORMATION
	{
		public long PerProcessUserTimeLimit;
		public long PerJobUserTimeLimit;
		public uint LimitFlags;
		public UIntPtr MinimumWorkingSetSize;
		public UIntPtr MaximumWorkingSetSize;
		public uint ActiveProcessLimit;
		public UIntPtr Affinity;
		public uint PriorityClass;
		public uint SchedulingClass;
	}

	[StructLayout(LayoutKind.Sequential)]
	struct IO_COUNTERS
	{
		public ulong ReadOperationCount;
		public ulong WriteOperationCount;
		public ulong OtherOperationCount;
		public ulong ReadTransferCount;
		public ulong WriteTransferCount;
		public ulong OtherTransferCount;
	}

	[StructLayout(LayoutKind.Sequential)]
	struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	{
		public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
		public IO_COUNTERS IoInfo;
		public UIntPtr ProcessMemoryLimit;
		public UIntPtr JobMemoryLimit;
		public UIntPtr PeakProcessMemoryUsed;
		public UIntPtr PeakJobMemoryUsed;
	}

	const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
	const int JobObjectExtendedLimitInformation = 9;

	[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
	static extern IntPtr CreateJobObject(IntPtr securityAttributes, string name);

	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length);

	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool QueryInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length, out int returned);

	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool TerminateJobObject(IntPtr job, uint exitCode);

	[DllImport("kernel32.dll", SetLastError = true)]
	static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);

	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool CloseHandle(IntPtr handle);

	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);

	public static long CreateJob(out uint limitFlags)
	{
		IntPtr job = CreateJobObject(IntPtr.Zero, null);
		if (job == IntPtr.Zero)
		{
			throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObject 失败");
		}
		JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
		info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
		int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
		if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, size))
		{
			int error = Marshal.GetLastWin32Error();
			CloseHandle(job);
			throw new Win32Exception(error, "SetInformationJobObject 失败");
		}
		JOBOBJECT_EXTENDED_LIMIT_INFORMATION applied = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
		int returned;
		limitFlags = QueryInformationJobObject(job, JobObjectExtendedLimitInformation, ref applied, size, out returned)
			? applied.BasicLimitInformation.LimitFlags
			: 0;
		return job.ToInt64();
	}

	public static void Assign(long job, int processId)
	{
		IntPtr process = OpenProcess(0x001F0FFF, false, processId);
		if (process == IntPtr.Zero)
		{
			throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenProcess 失败，pid " + processId);
		}
		try
		{
			if (!AssignProcessToJobObject(new IntPtr(job), process))
			{
				throw new Win32Exception(Marshal.GetLastWin32Error(), "AssignProcessToJobObject 失败，pid " + processId);
			}
			bool inJob;
			if (IsProcessInJob(process, new IntPtr(job), out inJob) && !inJob)
			{
				throw new InvalidOperationException("加入 Job 后，pid " + processId + " 仍不在该 Job 中");
			}
		}
		finally
		{
			CloseHandle(process);
		}
	}

	public static void Terminate(long job, uint exitCode)
	{
		if (!TerminateJobObject(new IntPtr(job), exitCode))
		{
			throw new Win32Exception(Marshal.GetLastWin32Error(), "TerminateJobObject 失败");
		}
	}
}
'@
  Add-Type -TypeDefinition $code -ErrorAction Stop | Out-Null
}

function Write-ScJobResponse {
  param([Parameter(Mandatory = $true)]$Response)
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $Response -Compress -Depth 6))
  [Console]::Out.Flush()
}

function Invoke-ScJobCreate {
  if ($script:ScJobHandle -ne 0) {
    return @{ ok = $true; created = $false; limitFlags = [int64]$script:ScJobLimitFlags }
  }
  $limitFlags = [uint32]0
  try {
    $handle = [ScJobNative]::CreateJob([ref]$limitFlags)
  } catch {
    return @{ ok = $false; error = $_.Exception.Message }
  }
  $script:ScJobHandle = [int64]$handle
  $script:ScJobLimitFlags = [int64]$limitFlags
  return @{ ok = $true; created = $true; limitFlags = [int64]$limitFlags }
}

function Invoke-ScJobAssign {
  param([Parameter(Mandatory = $true)]$Call)
  if ($script:ScJobHandle -eq 0) {
    return @{ ok = $false; error = '本辅助进程中还没有 Job Object' }
  }
  $processId = 0
  try { $processId = [int]$Call.pid } catch { $processId = 0 }
  if ($processId -le 0) {
    return @{ ok = $false; error = 'pid 必须是正整数' }
  }
  try {
    [ScJobNative]::Assign([int64]$script:ScJobHandle, $processId)
    return @{ ok = $true; assigned = $processId }
  } catch {
    return @{ ok = $false; error = $_.Exception.Message }
  }
}

function Invoke-ScJobTerminate {
  if ($script:ScJobHandle -eq 0) {
    return @{ ok = $true; terminated = $false }
  }
  try {
    [ScJobNative]::Terminate([int64]$script:ScJobHandle, 1)
    return @{ ok = $true; terminated = $true }
  } catch {
    return @{ ok = $false; error = $_.Exception.Message }
  }
}

Initialize-ScJobNative
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8, $false, 4096, $true)
$writer = [System.IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8, 4096, $true)
$writer.AutoFlush = $true
$writer.WriteLine('{"ready":true}')

while ($null -ne ($line = $reader.ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $call = $null
  try {
    $call = ConvertFrom-Json -InputObject $line
  } catch {
    Write-ScJobResponse -Response @{ ok = $false; error = '请求行格式不正确' }
    continue
  }
  $op = [string]$call.op
  $result = switch ($op) {
    'create' { Invoke-ScJobCreate }
    'assign' { Invoke-ScJobAssign -Call $call }
    'terminate' { Invoke-ScJobTerminate }
    default { @{ ok = $false; error = "未知的操作：$op" } }
  }
  Write-ScJobResponse -Response $result
}
$writer.Dispose()
$reader.Dispose()
