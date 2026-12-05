using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class ScStdinWatch
{
    static volatile bool stopRequested;
    static volatile bool eofSeen;

    public static void Start()
    {
        System.Threading.Thread thread = new System.Threading.Thread(Listen);
        thread.IsBackground = true;
        thread.Name = "sc-stdin-watch";
        thread.Start();
    }

    static void Listen()
    {
        try
        {
            System.IO.StreamReader reader = new System.IO.StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false), false, 4096, true);
            while (true)
            {
                string line = reader.ReadLine();
                if (line == null)
                {
                    eofSeen = true;
                    return;
                }
                if (string.Equals(line.Trim(), "stop", StringComparison.OrdinalIgnoreCase))
                {
                    stopRequested = true;
                }
            }
        }
        catch (Exception)
        {
            eofSeen = true;
        }
    }

    public static bool StopRequested
    {
        get { return stopRequested; }
    }

    public static bool Eof
    {
        get { return eofSeen; }
    }
}

public static class ScSpawnNative
{
    public const uint KILL_ON_JOB_CLOSE = 0x2000;

    const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
    const uint TOKEN_DUPLICATE = 0x0002;
    const uint TOKEN_QUERY = 0x0008;
    const uint TOKEN_ADJUST_DEFAULT = 0x0080;
    const uint TOKEN_ADJUST_SESSIONID = 0x0100;
    const int SecurityImpersonation = 2;
    const int TokenPrimary = 1;
    const int TokenUser = 1;
    const int TokenGroups = 2;
    const int TokenDefaultDacl = 6;
    const int TokenElevationType = 18;
    const int TokenElevation = 20;
    const int TokenElevationTypeLimited = 3;
    const uint SE_GROUP_USE_FOR_DENY_ONLY = 0x10;
    const uint GENERIC_ALL = 0x10000000;
    const int ACL_REVISION = 2;
    const uint DISABLE_MAX_PRIVILEGE = 0x1;
    const int TokenIntegrityLevel = 25;
    const uint SE_GROUP_INTEGRITY = 0x20;
    const uint STARTF_USESTDHANDLES = 0x100;
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    const uint CREATE_NEW_PROCESS_GROUP = 0x00000200;
    const uint CREATE_EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const uint HANDLE_FLAG_INHERIT = 0x1;
    const uint GENERIC_WRITE = 0x40000000;
    const uint OPEN_EXISTING = 3;
    const uint FILE_SHARE_READ = 0x00000001;
    const uint FILE_SHARE_WRITE = 0x00000002;
    const int JobObjectExtendedLimitInformation = 9;
    const long InvalidHandle = -1;
    const uint PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002;
    const uint PROCESS_TERMINATE = 0x0001;
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const uint PROCESS_SET_QUOTA = 0x0100;
    const uint LOGON_WITH_PROFILE = 0x00000001;
    const uint TH32CS_SNAPPROCESS = 0x00000002;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32W
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_ATTRIBUTES
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public bool bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFO
    {
        public int cb;
        public IntPtr lpReserved;
        public IntPtr lpDesktop;
        public IntPtr lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES
    {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TOKEN_DEFAULT_DACL
    {
        public IntPtr DefaultDacl;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ACCESS_ALLOWED_ACE
    {
        public byte AceType;
        public byte AceFlags;
        public ushort AceSize;
        public uint Mask;
        public int SidStart;
    }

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

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref SECURITY_ATTRIBUTES attributes, int size);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, ref SECURITY_ATTRIBUTES attributes, uint creation, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool WaitNamedPipeW(string name, uint timeout);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr security, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length, out int returned);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr job, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string application, string commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string currentDirectory, IntPtr startupInfo, out PROCESS_INFORMATION processInformation);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUserW(IntPtr token, string application, string commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string currentDirectory, IntPtr startupInfo, out PROCESS_INFORMATION processInformation);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessWithTokenW(IntPtr token, uint logonFlags, string application, string commandLine, uint flags, IntPtr environment, string currentDirectory, IntPtr startupInfo, out PROCESS_INFORMATION processInformation);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disableCount, IntPtr disableSids, uint deleteCount, IntPtr deleteSids, uint restrictCount, IntPtr restrictSids, out IntPtr newToken);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int returned);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool DuplicateTokenEx(IntPtr existingToken, uint access, IntPtr tokenAttributes, int impersonationLevel, int tokenType, out IntPtr newToken);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertStringSidToSid(string stringSid, out IntPtr sid);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr text);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern int GetLengthSid(IntPtr sid);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool InitializeAcl(IntPtr acl, int length, int revision);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AddAccessAllowedAce(IntPtr acl, int revision, uint accessMask, IntPtr sid);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ProcessIdToSessionId(int processId, out int sessionId);

    [DllImport("user32.dll", SetLastError = true)]
    static extern IntPtr GetShellWindow();

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32W entry);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32W entry);

    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    static extern int GetCurrentProcessId();

    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int processId);

    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, byte[] buffer, int length, out int returned);

    public static void HardenStandardHandles()
    {
        SetHandleInformation(new IntPtr(-10), HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(new IntPtr(-11), HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(new IntPtr(-12), HANDLE_FLAG_INHERIT, 0);
    }

    public static long CreateJob(out uint limitFlags)
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObject 失败");
        }
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = KILL_ON_JOB_CLOSE;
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

    public static bool TerminateJob(long job, uint exitCode)
    {
        if (job == 0)
        {
            return true;
        }
        return TerminateJobObject(new IntPtr(job), exitCode);
    }

    public static bool TerminateProcessValue(long processHandle, uint exitCode)
    {
        if (processHandle == 0 || processHandle == InvalidHandle)
        {
            return false;
        }
        return TerminateProcess(new IntPtr(processHandle), exitCode);
    }

    public static void CloseValue(long handle)
    {
        if (handle != 0 && handle != InvalidHandle)
        {
            CloseHandle(new IntPtr(handle));
        }
    }

    public static long CreationTimeValue(long processHandle)
    {
        long creation, exit, kernel, user;
        if (!GetProcessTimes(new IntPtr(processHandle), out creation, out exit, out kernel, out user))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "GetProcessTimes 失败");
        }
        return creation;
    }

    const uint WAIT_OBJECT_0 = 0;

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    public static bool ProcessExited(long processHandle, out int exitCode)
    {
        exitCode = -1;
        if (processHandle == 0 || processHandle == InvalidHandle)
        {
            return true;
        }
        if (WaitForSingleObject(new IntPtr(processHandle), 0) != WAIT_OBJECT_0)
        {
            return false;
        }
        uint code;
        if (GetExitCodeProcess(new IntPtr(processHandle), out code))
        {
            exitCode = unchecked((int)code);
        }
        return true;
    }

    public static long OpenTerminateHandle(int processId)
    {
        IntPtr handle = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA, false, processId);
        return handle.ToInt64();
    }

    public static string ProcessCommandFingerprint(int processId)
    {
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
        if (handle == IntPtr.Zero)
        {
            return "";
        }
        try
        {
            int needed;
            NtQueryInformationProcess(handle, 60, null, 0, out needed);
            if (needed <= 18)
            {
                return "";
            }
            byte[] buffer = new byte[needed];
            int written;
            if (NtQueryInformationProcess(handle, 60, buffer, buffer.Length, out written) != 0)
            {
                return "";
            }
            int length = BitConverter.ToUInt16(buffer, 0);
            if (length < 2 || (length % 2) != 0 || length > buffer.Length - 16)
            {
                return "";
            }
            return System.Text.Encoding.Unicode.GetString(buffer, 16, length);
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    public static string ProcessCreationTimeOf(int processId)
    {
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
        if (handle == IntPtr.Zero)
        {
            return "0:" + Marshal.GetLastWin32Error();
        }
        try
        {
            long creation, exit, kernel, user;
            if (!GetProcessTimes(handle, out creation, out exit, out kernel, out user))
            {
                return "0:" + Marshal.GetLastWin32Error();
            }
            return creation.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    public static long OpenOutputPipe(string pipeName)
    {
        SECURITY_ATTRIBUTES inheritable = new SECURITY_ATTRIBUTES();
        inheritable.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
        inheritable.bInheritHandle = true;
        for (int attempt = 0; attempt < 100; attempt += 1)
        {
            IntPtr handle = CreateFileW(pipeName, GENERIC_WRITE, 0, ref inheritable, OPEN_EXISTING, 0, IntPtr.Zero);
            if (handle.ToInt64() != InvalidHandle)
            {
                return handle.ToInt64();
            }
            if (Marshal.GetLastWin32Error() != 2)
            {
                WaitNamedPipeW(pipeName, 100);
            }
            System.Threading.Thread.Sleep(50);
        }
        throw new Win32Exception(Marshal.GetLastWin32Error(), "open-output-pipe");
    }

    public static long OpenNullOutput()
    {
        SECURITY_ATTRIBUTES inheritable = new SECURITY_ATTRIBUTES();
        inheritable.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
        inheritable.bInheritHandle = true;
        IntPtr handle = CreateFileW("NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, ref inheritable, OPEN_EXISTING, 0, IntPtr.Zero);
        if (handle.ToInt64() == InvalidHandle)
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "open-null-output");
        }
        return handle.ToInt64();
    }

    static IntPtr OpenOwnToken(uint access)
    {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), access, out token))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "open-own-token");
        }
        return token;
    }

    static int SessionOf(int processId)
    {
        int sessionId;
        return ProcessIdToSessionId(processId, out sessionId) ? sessionId : -1;
    }

    static int TokenInt32Value(IntPtr token, int infoClass, string subject)
    {
        IntPtr buffer = Marshal.AllocHGlobal(4);
        try
        {
            int returned;
            if (!GetTokenInformation(token, infoClass, buffer, 4, out returned))
            {
                int error = Marshal.GetLastWin32Error();
                throw new Win32Exception(error, "user-token-unavailable: 无法查询" + subject + "（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
            }
            return Marshal.ReadInt32(buffer);
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    static void RequireFilteredToken(IntPtr token, string subject)
    {
        int elevationType = TokenInt32Value(token, TokenElevationType, subject + "的令牌提升类型");
        if (elevationType != TokenElevationTypeLimited)
        {
            throw new Win32Exception(0, "user-token-unavailable: " + subject + "不是 UAC 过滤后的令牌（TokenElevationType=" + elevationType + "，期望 " + TokenElevationTypeLimited + "）；关闭 UAC 或使用内置 Administrator 账户时不存在过滤后的用户身份");
        }
        IntPtr administratorsSid;
        if (!ConvertStringSidToSid("S-1-5-32-544", out administratorsSid))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "resolve-administrators-sid");
        }
        try
        {
            int needed;
            GetTokenInformation(token, TokenGroups, IntPtr.Zero, 0, out needed);
            if (needed <= 0)
            {
                int error = Marshal.GetLastWin32Error();
                throw new Win32Exception(error, "user-token-unavailable: 无法取得" + subject + "的令牌组缓冲区大小（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
            }
            IntPtr buffer = Marshal.AllocHGlobal(needed);
            try
            {
                int returned;
                if (!GetTokenInformation(token, TokenGroups, buffer, needed, out returned))
                {
                    int error = Marshal.GetLastWin32Error();
                    throw new Win32Exception(error, "user-token-unavailable: 无法读取" + subject + "的令牌组（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
                }
                int count = Marshal.ReadInt32(buffer);
                int stride = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
                for (int index = 0; index < count; index += 1)
                {
                    IntPtr entry = new IntPtr(buffer.ToInt64() + IntPtr.Size + (long)index * stride);
                    SID_AND_ATTRIBUTES group = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(entry, typeof(SID_AND_ATTRIBUTES));
                    IntPtr text;
                    if (!ConvertSidToStringSid(group.Sid, out text))
                    {
                        continue;
                    }
                    string sid = Marshal.PtrToStringUni(text);
                    LocalFree(text);
                    if (sid != "S-1-5-32-544")
                    {
                        continue;
                    }
                    if ((group.Attributes & SE_GROUP_USE_FOR_DENY_ONLY) == 0)
                    {
                        throw new Win32Exception(0, "user-token-unavailable: " + subject + "仍启用着 Administrators 组（attributes " + group.Attributes + "），因此不是用户双击程序时得到的过滤令牌");
                    }
                    return;
                }
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
        finally
        {
            LocalFree(administratorsSid);
        }
    }

    static int SameSessionShellByName(int controllerSession)
    {
        IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snapshot.ToInt64() == InvalidHandle)
        {
            return 0;
        }
        int found = 0;
        try
        {
            PROCESSENTRY32W entry = new PROCESSENTRY32W();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
            if (!Process32FirstW(snapshot, ref entry))
            {
                return 0;
            }
            do
            {
                if (!string.Equals(entry.szExeFile, "explorer.exe", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
                int candidate = (int)entry.th32ProcessID;
                if (SessionOf(candidate) != controllerSession)
                {
                    continue;
                }
                if (found == 0 || candidate < found)
                {
                    found = candidate;
                }
            } while (Process32NextW(snapshot, ref entry));
        }
        finally
        {
            CloseHandle(snapshot);
        }
        return found;
    }

    static int InteractiveShellProcessId()
    {
        int controllerSession = SessionOf(GetCurrentProcessId());
        IntPtr shellWindow = GetShellWindow();
        if (shellWindow != IntPtr.Zero)
        {
            uint windowProcessId;
            GetWindowThreadProcessId(shellWindow, out windowProcessId);
            int candidate = (int)windowProcessId;
            if (candidate > 0 && SessionOf(candidate) == controllerSession)
            {
                return candidate;
            }
        }
        int enumerated = SameSessionShellByName(controllerSession);
        if (enumerated > 0)
        {
            return enumerated;
        }
        throw new Win32Exception(0, "user-token-unavailable: 在控制器会话 " + controllerSession + " 中找不到交互式外壳进程（GetShellWindow 返回 " + shellWindow.ToInt64() + "，进程快照中也没有同会话的 explorer.exe），因此不存在过滤后的用户令牌");
    }

    static IntPtr ShellPrimaryToken(int shellProcessId)
    {
        int controllerSession;
        if (!ProcessIdToSessionId(GetCurrentProcessId(), out controllerSession))
        {
            int error = Marshal.GetLastWin32Error();
            throw new Win32Exception(error, "user-token-unavailable: 无法解析控制器所在的会话（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
        }
        int shellSession;
        if (!ProcessIdToSessionId(shellProcessId, out shellSession))
        {
            int error = Marshal.GetLastWin32Error();
            throw new Win32Exception(error, "user-token-unavailable: 无法解析外壳进程 " + shellProcessId + " 所在的会话（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
        }
        if (shellSession != controllerSession)
        {
            throw new Win32Exception(0, "user-token-unavailable: 外壳进程 " + shellProcessId + " 运行在会话 " + shellSession + "，而控制器运行在会话 " + controllerSession);
        }
        IntPtr shellProcess = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, shellProcessId);
        if (shellProcess == IntPtr.Zero)
        {
            int error = Marshal.GetLastWin32Error();
            throw new Win32Exception(error, "user-token-unavailable: 无法打开外壳进程 " + shellProcessId + "（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
        }
        IntPtr shellToken = IntPtr.Zero;
        IntPtr primaryToken = IntPtr.Zero;
        try
        {
            if (!OpenProcessToken(shellProcess, TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY, out shellToken))
            {
                int error = Marshal.GetLastWin32Error();
                throw new Win32Exception(error, "user-token-unavailable: 无法打开外壳进程 " + shellProcessId + " 的令牌（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
            }
            RequireFilteredToken(shellToken, "交互式外壳进程 " + shellProcessId + " 的令牌");
            if (!DuplicateTokenEx(shellToken, TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out primaryToken))
            {
                int error = Marshal.GetLastWin32Error();
                throw new Win32Exception(error, "user-token-unavailable: 无法把外壳进程 " + shellProcessId + " 的令牌复制为主令牌（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
            }
            IntPtr result = primaryToken;
            primaryToken = IntPtr.Zero;
            return result;
        }
        finally
        {
            if (primaryToken != IntPtr.Zero) { CloseHandle(primaryToken); }
            if (shellToken != IntPtr.Zero) { CloseHandle(shellToken); }
            CloseHandle(shellProcess);
        }
    }

    static void ApplyRestrictedDefaultDacl(IntPtr token, IntPtr sourceToken)
    {
        IntPtr userBuffer = IntPtr.Zero;
        IntPtr systemSid = IntPtr.Zero;
        IntPtr administratorsSid = IntPtr.Zero;
        IntPtr aclMemory = IntPtr.Zero;
        IntPtr daclMemory = IntPtr.Zero;
        try
        {
            int needed;
            GetTokenInformation(sourceToken, TokenUser, IntPtr.Zero, 0, out needed);
            if (needed <= 0)
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "default-dacl: 无法取得令牌用户缓冲区大小");
            }
            userBuffer = Marshal.AllocHGlobal(needed);
            int returned;
            if (!GetTokenInformation(sourceToken, TokenUser, userBuffer, needed, out returned))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "default-dacl: 无法读取当前用户 SID");
            }
            SID_AND_ATTRIBUTES user = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(userBuffer, typeof(SID_AND_ATTRIBUTES));
            if (!ConvertStringSidToSid("S-1-5-18", out systemSid))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "default-dacl: 无法解析 SYSTEM SID");
            }
            if (!ConvertStringSidToSid("S-1-5-32-544", out administratorsSid))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "default-dacl: 无法解析 Administrators SID");
            }
            int aceBytes = Marshal.SizeOf(typeof(ACCESS_ALLOWED_ACE)) - 4;
            int aclBytes = 8 + aceBytes * 3 + GetLengthSid(user.Sid) + GetLengthSid(systemSid) + GetLengthSid(administratorsSid);
            aclMemory = Marshal.AllocHGlobal(aclBytes);
            if (!InitializeAcl(aclMemory, aclBytes, ACL_REVISION))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "default-dacl: InitializeAcl 失败");
            }
            if (!AddAccessAllowedAce(aclMemory, ACL_REVISION, GENERIC_ALL, user.Sid)
                || !AddAccessAllowedAce(aclMemory, ACL_REVISION, GENERIC_ALL, systemSid)
                || !AddAccessAllowedAce(aclMemory, ACL_REVISION, GENERIC_ALL, administratorsSid))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "default-dacl: AddAccessAllowedAce 失败");
            }
            TOKEN_DEFAULT_DACL dacl = new TOKEN_DEFAULT_DACL();
            dacl.DefaultDacl = aclMemory;
            daclMemory = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(TOKEN_DEFAULT_DACL)));
            Marshal.StructureToPtr(dacl, daclMemory, false);
            if (!SetTokenInformation(token, TokenDefaultDacl, daclMemory, Marshal.SizeOf(typeof(TOKEN_DEFAULT_DACL))))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "default-dacl: 无法设置受限令牌的默认 DACL");
            }
        }
        finally
        {
            if (daclMemory != IntPtr.Zero) { Marshal.FreeHGlobal(daclMemory); }
            if (aclMemory != IntPtr.Zero) { Marshal.FreeHGlobal(aclMemory); }
            if (administratorsSid != IntPtr.Zero) { LocalFree(administratorsSid); }
            if (systemSid != IntPtr.Zero) { LocalFree(systemSid); }
            if (userBuffer != IntPtr.Zero) { Marshal.FreeHGlobal(userBuffer); }
        }
    }

    public static long[] Spawn(string application, string arguments, string workingDirectory, string environmentBlock, string identity, long job, long stdoutHandle, long stderrHandle)
    {
        IntPtr ownToken = IntPtr.Zero;
        IntPtr restrictedToken = IntPtr.Zero;
        IntPtr primaryToken = IntPtr.Zero;
        IntPtr administratorsSid = IntPtr.Zero;
        IntPtr denyOnlyArray = IntPtr.Zero;
        IntPtr labelMemory = IntPtr.Zero;
        IntPtr environmentMemory = IntPtr.Zero;
        IntPtr attributeList = IntPtr.Zero;
        IntPtr handleList = IntPtr.Zero;
        IntPtr startupPointer = IntPtr.Zero;
        IntPtr inputRead = IntPtr.Zero;
        IntPtr inputWrite = IntPtr.Zero;

        PROCESS_INFORMATION info = new PROCESS_INFORMATION();
        STARTUPINFOEX startup = new STARTUPINFOEX();
        STARTUPINFO plainStartup = new STARTUPINFO();
        IntPtr desktopMemory = IntPtr.Zero;

        bool restrictedMode = identity == "restricted" || identity == "low";
        bool userMode = identity == "user";
        bool elevatedMode = identity == "elevated";
        if (!restrictedMode && !userMode && !elevatedMode)
        {
            throw new ArgumentException("invalid-identity: " + identity + " 不是 user、restricted、low、elevated 之一");
        }
        int integrityRid = identity == "low" ? 0x1000 : 0x2000;

        if (stdoutHandle == 0 || stdoutHandle == InvalidHandle)
        {
            throw new InvalidOperationException("没有提供 stdout 管道句柄");
        }
        if (stderrHandle == 0 || stderrHandle == InvalidHandle)
        {
            throw new InvalidOperationException("没有提供 stderr 管道句柄");
        }

        try
        {
            SECURITY_ATTRIBUTES inheritable = new SECURITY_ATTRIBUTES();
            inheritable.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
            inheritable.bInheritHandle = true;

            if (!CreatePipe(out inputRead, out inputWrite, ref inheritable, 0))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "create-stdin-pipe");
            }
            if (!SetHandleInformation(inputWrite, HANDLE_FLAG_INHERIT, 0))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "mark-stdin-write");
            }

            IntPtr listSize = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref listSize);
            attributeList = Marshal.AllocHGlobal(listSize);
            if (!InitializeProcThreadAttributeList(attributeList, 2, 0, ref listSize))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "init-attribute-list");
            }

            IntPtr[] inherited = new IntPtr[] { new IntPtr(stdoutHandle), new IntPtr(stderrHandle) };
            handleList = Marshal.AllocHGlobal(IntPtr.Size * inherited.Length);
            for (int index = 0; index < inherited.Length; index += 1)
            {
                Marshal.WriteIntPtr(handleList, index * IntPtr.Size, inherited[index]);
            }
            if (!UpdateProcThreadAttribute(attributeList, 0, new IntPtr(unchecked((int)PROC_THREAD_ATTRIBUTE_HANDLE_LIST)), handleList, new IntPtr(IntPtr.Size * inherited.Length), IntPtr.Zero, IntPtr.Zero))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "attach-handle-list");
            }

            startup.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
            startup.StartupInfo.dwFlags = (int)STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = inputRead;
            startup.StartupInfo.hStdOutput = new IntPtr(stdoutHandle);
            startup.StartupInfo.hStdError = new IntPtr(stderrHandle);
            startup.lpAttributeList = attributeList;

            if (!string.IsNullOrEmpty(environmentBlock))
            {
                environmentMemory = Marshal.StringToHGlobalUni(environmentBlock);
            }

            string commandLine = "\"" + application + "\"";
            if (!string.IsNullOrEmpty(arguments))
            {
                commandLine = commandLine + " " + arguments;
            }

            uint flags = CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP | CREATE_EXTENDED_STARTUPINFO_PRESENT;
            if (environmentMemory != IntPtr.Zero)
            {
                flags |= CREATE_UNICODE_ENVIRONMENT;
            }

            startupPointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(STARTUPINFOEX)));
            Marshal.StructureToPtr(startup, startupPointer, false);

            IntPtr creationToken;
            bool withTokenMode = false;
            if (restrictedMode)
            {
                ownToken = OpenOwnToken(TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT);
                if (!ConvertStringSidToSid("S-1-5-32-544", out administratorsSid))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "resolve-administrators-sid");
                }
                denyOnlyArray = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES)));
                SID_AND_ATTRIBUTES denyOnly = new SID_AND_ATTRIBUTES();
                denyOnly.Sid = administratorsSid;
                denyOnly.Attributes = 0;
                Marshal.StructureToPtr(denyOnly, denyOnlyArray, false);
                if (!CreateRestrictedToken(ownToken, DISABLE_MAX_PRIVILEGE, 1, denyOnlyArray, 0, IntPtr.Zero, 0, IntPtr.Zero, out restrictedToken))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "create-restricted-token");
                }
                ApplyRestrictedDefaultDacl(restrictedToken, ownToken);
                IntPtr integritySid;
                if (!ConvertStringSidToSid("S-1-16-" + integrityRid.ToString(System.Globalization.CultureInfo.InvariantCulture), out integritySid))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "resolve-integrity-sid");
                }
                try
                {
                    labelMemory = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES)));
                    SID_AND_ATTRIBUTES label = new SID_AND_ATTRIBUTES();
                    label.Sid = integritySid;
                    label.Attributes = SE_GROUP_INTEGRITY;
                    Marshal.StructureToPtr(label, labelMemory, false);
                    if (!SetTokenInformation(restrictedToken, TokenIntegrityLevel, labelMemory, Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES))))
                    {
                        throw new Win32Exception(Marshal.GetLastWin32Error(), "set-integrity-level");
                    }
                }
                finally
                {
                    LocalFree(integritySid);
                }
                creationToken = restrictedToken;
            }
            else if (userMode)
            {
                ownToken = OpenOwnToken(TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_QUERY);
                if (TokenInt32Value(ownToken, TokenElevation, "控制器令牌的提升状态") == 0)
                {
                    RequireFilteredToken(ownToken, "未提权的控制器令牌");
                    creationToken = ownToken;
                }
                else
                {
                    primaryToken = ShellPrimaryToken(InteractiveShellProcessId());
                    creationToken = primaryToken;
                    withTokenMode = true;
                }
            }
            else
            {
                ownToken = OpenOwnToken(TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_QUERY);
                creationToken = ownToken;
            }

            string currentDirectory = string.IsNullOrEmpty(workingDirectory) ? null : workingDirectory;
            if (withTokenMode)
            {
                uint withTokenFlags = (flags & ~CREATE_EXTENDED_STARTUPINFO_PRESENT) | CREATE_NO_WINDOW;
                if (!SetHandleInformation(inputRead, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "mark-stdin-read");
                }
                if (!SetHandleInformation(new IntPtr(stdoutHandle), HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) || !SetHandleInformation(new IntPtr(stderrHandle), HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "mark-output-handles");
                }
                desktopMemory = Marshal.StringToHGlobalUni("WinSta0\\Default");
                plainStartup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
                plainStartup.lpDesktop = desktopMemory;
                plainStartup.dwFlags = (int)STARTF_USESTDHANDLES;
                plainStartup.hStdInput = inputRead;
                plainStartup.hStdOutput = new IntPtr(stdoutHandle);
                plainStartup.hStdError = new IntPtr(stderrHandle);
                Marshal.StructureToPtr(plainStartup, startupPointer, false);
                if (!CreateProcessWithTokenW(creationToken, LOGON_WITH_PROFILE, application, commandLine, withTokenFlags, environmentMemory, currentDirectory, startupPointer, out info))
                {
                    int errorCode = Marshal.GetLastWin32Error();
                    throw new Win32Exception(errorCode, "create-process-with-token|" + errorCode);
                }
            }
            else if (!CreateProcessAsUserW(creationToken, application, commandLine, IntPtr.Zero, IntPtr.Zero, true, flags, environmentMemory, currentDirectory, startupPointer, out info))
            {
                int errorCode = Marshal.GetLastWin32Error();
                throw new Win32Exception(errorCode, "create-process-as-user|" + errorCode);
            }

            long creationTime = CreationTimeValue(info.hProcess);
            long processHandle = info.hProcess.ToInt64();
            long processId = info.dwProcessId;

            if (job != 0 && !AssignProcessToJobObject(new IntPtr(job), info.hProcess))
            {
                int error = Marshal.GetLastWin32Error();
                TerminateProcess(info.hProcess, 1);
                throw new Win32Exception(error, "assign-process-to-job");
            }
            if (job != 0)
            {
                bool inJob;
                if (!IsProcessInJob(info.hProcess, new IntPtr(job), out inJob))
                {
                    int error = Marshal.GetLastWin32Error();
                    TerminateProcess(info.hProcess, 1);
                    throw new Win32Exception(error, "assign-process-to-job: 无法确认子进程的 Job 归属（Win32 错误 " + error + "：" + new Win32Exception(error).Message + "）");
                }
                if (!inJob)
                {
                    TerminateProcess(info.hProcess, 1);
                    throw new InvalidOperationException("assign-process-to-job: 加入 Job 后子进程仍不在该 Job 中");
                }
            }

            ResumeThread(info.hThread);
            CloseHandle(info.hThread);
            info.hThread = IntPtr.Zero;
            info.hProcess = IntPtr.Zero;

            CloseHandle(inputRead);
            inputRead = IntPtr.Zero;

            return new long[] { processId, creationTime, processHandle, inputWrite.ToInt64() };
        }
        finally
        {
            if (startupPointer != IntPtr.Zero) { Marshal.FreeHGlobal(startupPointer); }
            if (desktopMemory != IntPtr.Zero) { Marshal.FreeHGlobal(desktopMemory); }
            if (attributeList != IntPtr.Zero)
            {
                DeleteProcThreadAttributeList(attributeList);
                Marshal.FreeHGlobal(attributeList);
            }
            if (handleList != IntPtr.Zero) { Marshal.FreeHGlobal(handleList); }
            if (environmentMemory != IntPtr.Zero) { Marshal.FreeHGlobal(environmentMemory); }
            if (labelMemory != IntPtr.Zero) { Marshal.FreeHGlobal(labelMemory); }
            if (denyOnlyArray != IntPtr.Zero) { Marshal.FreeHGlobal(denyOnlyArray); }
            if (administratorsSid != IntPtr.Zero) { LocalFree(administratorsSid); }
            if (primaryToken != IntPtr.Zero) { CloseHandle(primaryToken); }
            if (restrictedToken != IntPtr.Zero) { CloseHandle(restrictedToken); }
            if (ownToken != IntPtr.Zero) { CloseHandle(ownToken); }
            if (inputRead != IntPtr.Zero) { CloseHandle(inputRead); }
            if (inputWrite != IntPtr.Zero) { CloseHandle(inputWrite); }
            if (info.hThread != IntPtr.Zero) { CloseHandle(info.hThread); }
            if (info.hProcess != IntPtr.Zero) { CloseHandle(info.hProcess); }
        }
    }
}
