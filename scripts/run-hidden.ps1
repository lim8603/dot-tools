<#
Run a command on a hidden Windows desktop, so the windows it opens (VS Code's Extension
Development Host for integration tests) never show on the desktop you work on.

  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/run-hidden.ps1 -Command "npx vscode-test" [-Cwd <dir>] [-Log <file>]
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/run-hidden.ps1 -Command 'npx vscode-test --label single-root --grep "R64-01"'

Run it from the repository root (or pass -Cwd). Compile first as usual (npm run compile, npm run
compile-tests) - the runner only hides the windows. Measured: the whole integration suite
(single-root and multi-root, the window-capture and headless-Chrome tests included) passes on
the hidden desktop.

The command runs under cmd.exe on a desktop created for it (same window station, not shown);
its output goes to -Log and is printed when it ends. The exit code is the command's.
#>
param(
  [Parameter(Mandatory = $true)][string]$Command,
  [string]$Cwd = (Get-Location).Path,
  [string]$Log = (Join-Path $env:TEMP ("run-hidden-{0}.log" -f [Guid]::NewGuid().ToString('N').Substring(0, 8))),
  [string]$Desktop = 'devswitcher-tests'
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class HiddenDesktop
{
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr devmode, int flags, uint access, IntPtr sa);

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool CloseDesktop(IntPtr desktop);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
        IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);

    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr handle, uint ms);

    [DllImport("kernel32.dll")]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);

    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    const uint GENERIC_ALL = 0x10000000;
    const uint CREATE_NO_WINDOW = 0x08000000;

    public static int Run(string desktop, string commandLine, string cwd)
    {
        IntPtr handle = CreateDesktop(desktop, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);
        if (handle == IntPtr.Zero)
            throw new InvalidOperationException("CreateDesktop failed: " + Marshal.GetLastWin32Error());
        try
        {
            var si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            si.lpDesktop = "WinSta0\\" + desktop;
            PROCESS_INFORMATION pi;
            if (!CreateProcess(null, commandLine, IntPtr.Zero, IntPtr.Zero, false, CREATE_NO_WINDOW, IntPtr.Zero, cwd, ref si, out pi))
                throw new InvalidOperationException("CreateProcess failed: " + Marshal.GetLastWin32Error());
            WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
            uint code;
            GetExitCodeProcess(pi.hProcess, out code);
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return (int)code;
        }
        finally
        {
            CloseDesktop(handle);
        }
    }
}
'@

# A relative -Log is the caller's, not -Cwd's: the child writes it from -Cwd, and this script
# reads it from where it was called - both must be the same file.
$Log = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine((Get-Location).Path, $Log))
# In parentheses, so a chained command (`a & b`) sends all of its output to the log, not
# only the last part's.
$commandLine = 'cmd.exe /d /s /c "({0}) > "{1}" 2>&1"' -f $Command, $Log
$code = [HiddenDesktop]::Run($Desktop, $commandLine, $Cwd)
if (Test-Path $Log) {
  Get-Content -Encoding UTF8 $Log
}
"[run-hidden] exit $code - log $Log"
exit $code
