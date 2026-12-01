using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace OCEditor.Launcher;

internal static class Program
{
    private const string SingleInstanceName = @"Local\OCEditor.SingleInstance";
    private const int SwRestore = 9;
    private const uint JobObjectLimitKillOnJobClose = 0x2000;
    private const int JobObjectExtendedLimitInformation = 9;

    private static IntPtr _jobHandle;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string? lpClassName, string lpWindowName);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr securityAttributes, string? name);

    [DllImport("kernel32.dll")]
    private static extern bool SetInformationJobObject(
        IntPtr job,
        int infoClass,
        ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info,
        uint length);

    [DllImport("kernel32.dll")]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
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
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    /// <summary>
    /// 启动器崩溃时，WebView2 子进程如果继续存活，会锁住 profile，
    /// 下次启动就会出现 IndexedDB backing store 打不开。
    /// 把启动器放进 KILL_ON_JOB_CLOSE 的 Job，进程树退出时系统一并结束子进程。
    /// </summary>
    private static void InstallKillOnCloseJob()
    {
        try
        {
            _jobHandle = CreateJobObject(IntPtr.Zero, null);
            if (_jobHandle == IntPtr.Zero)
            {
                LauncherLog.Write("job object create failed");
                return;
            }
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION
            {
                BasicLimitInformation = new JOBOBJECT_BASIC_LIMIT_INFORMATION
                {
                    LimitFlags = JobObjectLimitKillOnJobClose,
                },
            };
            if (!SetInformationJobObject(
                    _jobHandle,
                    JobObjectExtendedLimitInformation,
                    ref info,
                    (uint)Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()))
            {
                LauncherLog.Write("job object limit failed");
                return;
            }
            if (!AssignProcessToJobObject(_jobHandle, GetCurrentProcess()))
            {
                LauncherLog.Write("job object assign failed (process may already be in a job)");
                return;
            }
            LauncherLog.Write("job object installed");
        }
        catch (Exception ex)
        {
            LauncherLog.Write($"job object setup failed: {ex.Message}");
        }
    }

    [STAThread]
    private static void Main()
    {
        LauncherLog.Write($"launcher starting; os={Environment.OSVersion.VersionString}");

        // Windows 10 1809 (build 17763) 是 WebView2 与 PerMonitorV2 DPI 的稳定基线。
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 17763))
        {
            MessageBox.Show(
                "OC editor 需要 64 位 Windows 10（1809 或更高版本）。\n\n" +
                "当前系统版本过低，请先升级 Windows 再运行。",
                "OC editor",
                MessageBoxButtons.OK,
                MessageBoxIcon.Warning);
            return;
        }

        // 同一时间只允许一个实例：WebView2 的用户数据目录不能被两个进程同时占用。
        using var instanceMutex = new Mutex(
            initiallyOwned: true,
            SingleInstanceName,
            out var createdNew);
        if (!createdNew)
        {
            var existing = FindWindow(null, "OC editor");
            if (existing != IntPtr.Zero)
            {
                ShowWindow(existing, SwRestore);
                SetForegroundWindow(existing);
            }
            else
            {
                MessageBox.Show(
                    "OC editor 已经在运行，请查看任务栏或已打开的窗口。",
                    "OC editor",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
            }
            return;
        }

        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
        {
            LauncherLog.Write($"unhandled: {args.ExceptionObject}");
            MessageBox.Show(
                "OC editor 发生未处理异常。请重新启动；如仍失败，请把 %TEMP%\\OCEditor-launcher.log 发给开发者。\n\n" +
                args.ExceptionObject,
                "OC editor",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        };
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (_, args) =>
        {
            LauncherLog.Write($"thread exception: {args.Exception}");
            MessageBox.Show(
                "OC editor 界面线程异常。请重新启动；如仍失败，请把 %TEMP%\\OCEditor-launcher.log 发给开发者。\n\n" +
                args.Exception.Message,
                "OC editor",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        };
        try
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
            LauncherLog.Write("launcher exited normally");
        }
        catch (Exception ex)
        {
            LauncherLog.Write($"fatal: {ex}");
            MessageBox.Show(
                "OC editor 启动失败。请重新启动；如仍失败，请把 %TEMP%\\OCEditor-launcher.log 发给开发者。\n\n" +
                ex.Message,
                "OC editor",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
    }
}
