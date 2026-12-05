Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'NativeLoader.ps1')
Initialize-ScSpawnNative

$script:ScJob = $null
$script:ScJobLimitFlags = $null

function Initialize-ScNative {
  if ($null -ne ('ScNative' -as [type])) {
    return
  }
  $code = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class ScNative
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
	const int TokenIntegrityLevel = 25;
	const uint TOKEN_QUERY = 0x0008;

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

	[DllImport("kernel32.dll")]
	static extern IntPtr GetCurrentProcess();

	[DllImport("advapi32.dll", SetLastError = true)]
	static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

	[DllImport("advapi32.dll", SetLastError = true)]
	static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int returned);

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

	public static bool Terminate(long job, uint exitCode)
	{
		if (!TerminateJobObject(new IntPtr(job), exitCode))
		{
			throw new Win32Exception(Marshal.GetLastWin32Error(), "TerminateJobObject 失败");
		}
		return true;
	}

	public static void Close(long job)
	{
		if (job != 0)
		{
			CloseHandle(new IntPtr(job));
		}
	}

	public static int IntegrityRid()
	{
		IntPtr token;
		if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, out token))
		{
			throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenProcessToken 失败");
		}
		try
		{
			int needed;
			GetTokenInformation(token, TokenIntegrityLevel, IntPtr.Zero, 0, out needed);
			if (needed <= 0)
			{
				throw new Win32Exception(Marshal.GetLastWin32Error(), "GetTokenInformation 取缓冲区大小失败");
			}
			IntPtr buffer = Marshal.AllocHGlobal(needed);
			try
			{
				if (!GetTokenInformation(token, TokenIntegrityLevel, buffer, needed, out needed))
				{
					throw new Win32Exception(Marshal.GetLastWin32Error(), "GetTokenInformation 失败");
				}
				IntPtr sidPointer = Marshal.ReadIntPtr(buffer);
				string value = new SecurityIdentifier(sidPointer).Value;
				return int.Parse(value.Substring(value.LastIndexOf('-') + 1), System.Globalization.CultureInfo.InvariantCulture);
			}
			finally
			{
				Marshal.FreeHGlobal(buffer);
			}
		}
		finally
		{
			CloseHandle(token);
		}
	}
}
'@
  Add-Type -TypeDefinition $code -ErrorAction Stop | Out-Null
}

function Get-ScIntegrityLabel {
  param([Parameter(Mandatory = $true)][int]$Rid)
  switch ($Rid) {
    0x0000 { 'Untrusted' }
    0x1000 { 'Low' }
    0x2000 { 'Medium' }
    0x2100 { 'MediumPlus' }
    0x3000 { 'High' }
    0x4000 { 'System' }
    0x5000 { 'Protected' }
    default { "Unknown(0x$('{0:X}' -f $Rid))" }
  }
}

function Get-ScTokenSummary {
  Initialize-ScNative
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
  $rid = [ScNative]::IntegrityRid()
  $groups = @()
  foreach ($group in $identity.Groups) {
    try { $groups += $group.Translate([System.Security.Principal.NTAccount]).Value } catch { }
  }
  $isAdmin = $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
  return @{
    user            = $identity.Name
    userSid         = $identity.User.Value
    elevated        = ($rid -ge 0x3000)
    administrator   = $isAdmin
    integrityRid    = $rid
    integrityLevel  = Get-ScIntegrityLabel -Rid $rid
    authentication  = [string]$identity.AuthenticationType
    integrityGroups = $groups
    processId       = $PID
  }
}

function Get-ScBroadAceSids {
  return @(
    'S-1-1-0',
    'S-1-5-11',
    'S-1-5-32-545',
    'S-1-5-32-546',
    'S-1-5-32-562',
    'S-1-15-2-1'
  )
}

function Get-ScFileAclSummary {
  param([Parameter(Mandatory = $true)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) {
    return @{ path = $Path; exists = $false; aclReadable = $false; broadAces = @(); owner = $null; restrictive = $false }
  }
  try {
    $acl = Get-Acl -LiteralPath $Path -ErrorAction Stop
  } catch {
    return @{ path = $Path; exists = $true; aclReadable = $false; broadAces = @(); owner = $null; restrictive = $false }
  }
  $broad = Get-ScBroadAceSids
  $offenders = @()
  foreach ($entry in $acl.Access) {
    if ($entry.AccessControlType -ne 'Allow') { continue }
    $sid = $null
    try { $sid = $entry.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { $sid = $null }
    if ($null -eq $sid) { continue }
    if ($broad -contains $sid) {
      $offenders += @{ sid = $sid; rights = [string]$entry.FileSystemRights }
    }
  }
  $ownerSid = $null
  try { $ownerSid = ([System.Security.Principal.NTAccount]::new($acl.Owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { $ownerSid = $null }
  return @{
    path        = $Path
    exists      = $true
    aclReadable = $true
    broadAces   = $offenders
    owner       = $ownerSid
    restrictive = ($offenders.Count -eq 0)
  }
}

function Invoke-ScControlQuery {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][hashtable]$Params
  )

  switch ($Name) {
    'token' {
      return @{ ok = $true; data = @{ capability = (Get-ScTokenSummary) } }
    }
    'bootTask' {
      $taskPath = [string]$Params['taskPath']
      $taskName = [string]$Params['taskName']
      if ([string]::IsNullOrWhiteSpace($taskPath) -or [string]::IsNullOrWhiteSpace($taskName)) {
        return New-ScFailure -Code 'invalid_params' -Message 'taskPath 与 taskName 不能为空'
      }
      return @{ ok = $true; data = @{ bootTask = (Get-ScBootTaskObservation -TaskPath $taskPath -TaskName $taskName) } }
    }
    'fileAcl' {
      $path = [string]$Params['path']
      if ([string]::IsNullOrWhiteSpace($path)) {
        return New-ScFailure -Code 'invalid_params' -Message 'path 不能为空'
      }
      return @{ ok = $true; data = @{ fileAcl = (Get-ScFileAclSummary -Path $path) } }
    }
    'jobCreate' {
      Initialize-ScNative
      if ($null -ne $script:ScJob) {
        return @{ ok = $true; data = @{ job = @{ created = $false; limitFlags = [int64]$script:ScJobLimitFlags } } }
      }
      $handle = [int64]0
      $limitFlags = [uint32]0
      try {
        $handle = [ScNative]::CreateJob([ref]$limitFlags)
      } catch {
        return New-ScFailure -Code 'job_create_failed' -Message $_.Exception.Message
      }
      $script:ScJob = [int64]$handle
      $script:ScJobLimitFlags = [int64]$limitFlags
      return @{ ok = $true; data = @{ job = @{ created = $true; limitFlags = [int64]$limitFlags } } }
    }
    'jobAssign' {
      Initialize-ScNative
      if ($null -eq $script:ScJob) {
        return New-ScFailure -Code 'job_missing' -Message '本主机尚未创建 Job Object'
      }
      $pidValue = 0
      try { $pidValue = [int]$Params['pid'] } catch { $pidValue = 0 }
      if ($pidValue -le 0) {
        return New-ScFailure -Code 'invalid_params' -Message 'pid 必须是正整数'
      }
      try {
        [ScNative]::Assign([int64]$script:ScJob, $pidValue)
        return @{ ok = $true; data = @{ assigned = $pidValue } }
      } catch {
        return New-ScFailure -Code 'job_assign_failed' -Message $_.Exception.Message
      }
    }
    'jobTerminate' {
      Initialize-ScNative
      if ($null -eq $script:ScJob) {
        return New-ScFailure -Code 'job_missing' -Message '本主机尚未创建 Job Object'
      }
      try {
        [void][ScNative]::Terminate([int64]$script:ScJob, 1)
        return @{ ok = $true; data = @{ terminated = $true } }
      } catch {
        return New-ScFailure -Code 'job_terminate_failed' -Message $_.Exception.Message
      }
    }
    'jobClose' {
      Initialize-ScNative
      if ($null -eq $script:ScJob) {
        return @{ ok = $true; data = @{ closed = $false } }
      }
      [ScNative]::Close([int64]$script:ScJob)
      $script:ScJob = $null
      $script:ScJobLimitFlags = $null
      return @{ ok = $true; data = @{ closed = $true } }
    }
    'openTerminateHandle' {
      Initialize-ScSpawnNative
      $pidValue = 0
      try { $pidValue = [int]$Params['pid'] } catch { $pidValue = 0 }
      if ($pidValue -le 0) {
        return New-ScFailure -Code 'invalid_params' -Message 'pid 必须是正整数'
      }
      try {
        $handle = [int64][ScSpawnNative]::OpenTerminateHandle($pidValue)
      } catch {
        return New-ScFailure -Code 'handle_open_failed' -Message $_.Exception.Message
      }
      if ($handle -eq 0) {
        return New-ScFailure -Code 'handle_open_failed' -Message "OpenProcess 没有为 pid $pidValue 返回句柄"
      }
      return @{ ok = $true; data = @{ handle = $handle; pid = $pidValue } }
    }
    'terminateProcessHandle' {
      Initialize-ScSpawnNative
      $handle = [int64]0
      try { $handle = [int64]$Params['handle'] } catch { $handle = 0 }
      if ($handle -eq 0) {
        return New-ScFailure -Code 'invalid_params' -Message 'handle 必须是非零整数'
      }
      $terminated = [ScSpawnNative]::TerminateProcessValue($handle, 0)
      return @{ ok = $true; data = @{ terminated = $terminated } }
    }
    'closeHandle' {
      Initialize-ScSpawnNative
      $handle = [int64]0
      try { $handle = [int64]$Params['handle'] } catch { $handle = 0 }
      if ($handle -eq 0) {
        return New-ScFailure -Code 'invalid_params' -Message 'handle 必须是非零整数'
      }
      [ScSpawnNative]::CloseValue($handle)
      return @{ ok = $true; data = @{ closed = $true } }
    }
    'processIdentity' {
      Initialize-ScSpawnNative
      $pidValue = 0
      try { $pidValue = [int]$Params['pid'] } catch { $pidValue = 0 }
      if ($pidValue -le 0) {
        return New-ScFailure -Code 'invalid_params' -Message 'pid 必须是正整数'
      }
      $creation = [ScSpawnNative]::ProcessCreationTimeOf($pidValue)
      $alive = $true
      if ($creation.StartsWith('0:')) {
        $alive = $false
      }
      $commandLine = $null
      if ($alive) {
        $commandLine = [ScSpawnNative]::ProcessCommandFingerprint($pidValue)
      }
      return @{ ok = $true; data = @{ identity = @{ pid = $pidValue; alive = $alive; creationTime = $creation; commandLine = $commandLine } } }
    }
    default {
      return New-ScFailure -Code 'unknown_query' -Message "未知的 control 查询：$Name"
    }
  }
}
