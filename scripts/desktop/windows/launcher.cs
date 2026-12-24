// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

/// <summary>
/// Starts the bundled command line: `node.exe` of this folder with the arguments, streams and
/// environment this program got. The runtime takes its identity from the folder of its Node binary.
/// </summary>
internal static class OmnesisLauncher
{
    private const uint CreateSuspended = 0x4;
    private const uint UseStandardHandles = 0x100;
    private const uint HandleInherit = 0x1;
    private const uint SilentBreakaway = 0x1000;
    private const uint KillOnClose = 0x2000;
    private const int ExtendedLimitInformation = 9;
    private const uint Infinite = 0xFFFFFFFF;

    private static int Main()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(folder, "node.exe");
        string entry = Path.Combine(folder, @"packages\cli\dist\index.js");
        StringBuilder line = new StringBuilder("\"" + node + "\" \"" + entry + "\"" + Arguments());

        // Node ends with this program. What Node starts leaves the job at once, so the library's
        // background service outlives both.
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        ExtendedLimits limits = new ExtendedLimits();
        limits.Basic.LimitFlags = KillOnClose | SilentBreakaway;
        if (job == IntPtr.Zero || !SetInformationJobObject(job, ExtendedLimitInformation, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))))
            return Failed();

        StartupInfo start = new StartupInfo();
        start.Size = Marshal.SizeOf(typeof(StartupInfo));
        start.Flags = UseStandardHandles;
        start.Input = Inherited(-10);
        start.Output = Inherited(-11);
        start.Error = Inherited(-12);

        // Ctrl+C reaches Node through the console as well, and Node decides what it means.
        Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs pressed) { pressed.Cancel = true; };

        ProcessInformation child;
        if (!CreateProcess(node, line, IntPtr.Zero, IntPtr.Zero, true, CreateSuspended, IntPtr.Zero, null, ref start, out child))
            return Failed();
        if (!AssignProcessToJobObject(job, child.Process))
        {
            int status = Failed();
            TerminateProcess(child.Process, 1);
            return status;
        }

        ResumeThread(child.Thread);
        WaitForSingleObject(child.Process, Infinite);
        uint code;
        return GetExitCodeProcess(child.Process, out code) ? unchecked((int)code) : Failed();
    }

    private static int Failed()
    {
        Console.Error.WriteLine("Omnesis did not start: " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
        return 1;
    }

    /// <summary>The command line after this program's own name, exactly as it was written.</summary>
    private static string Arguments()
    {
        string all = Marshal.PtrToStringUni(GetCommandLine());
        int end = 0;
        for (bool quoted = false; end < all.Length && (quoted || (all[end] != ' ' && all[end] != '\t')); end++)
            if (all[end] == '"') quoted = !quoted;
        return all.Substring(end);
    }

    private static IntPtr Inherited(int stream)
    {
        IntPtr handle = GetStdHandle(stream);
        SetHandleInformation(handle, HandleInherit, HandleInherit);
        return handle;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int Size;
        public string Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill;
        public uint Flags;
        public short Show, Reserved2Size;
        public IntPtr Reserved2, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        public IntPtr Process, Thread;
        public int ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadCount, WriteCount, OtherCount, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetCommandLine();

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr security, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string program, StringBuilder line, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo start, out ProcessInformation process);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int stream);

    [DllImport("kernel32.dll")]
    private static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

    [DllImport("kernel32.dll")]
    private static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll")]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint code);

    [DllImport("kernel32.dll")]
    private static extern bool TerminateProcess(IntPtr process, uint code);
}
