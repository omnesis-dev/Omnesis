# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Prints the working folder of a 64-bit process of this account, which Windows gives no command for.
param([Parameter(Mandatory)][int]$Id)
$ErrorActionPreference = "Stop"

Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class WorkingFolder
{
    const uint QueryInformation = 0x400, ReadMemory = 0x10;
    // Offsets in PEB, RTL_USER_PROCESS_PARAMETERS and UNICODE_STRING.
    const int Parameters = 0x20, CurrentDirectory = 0x38, Text = 8;

    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, byte[] buffer, int size, out int length);

    static byte[] Read(IntPtr process, long address, int size)
    {
        byte[] buffer = new byte[size];
        IntPtr read;
        if (!ReadProcessMemory(process, (IntPtr)address, buffer, (IntPtr)size, out read)) throw new Win32Exception();
        return buffer;
    }

    public static string Of(int id)
    {
        IntPtr process = OpenProcess(QueryInformation | ReadMemory, false, id);
        if (process == IntPtr.Zero) throw new Win32Exception();
        try
        {
            byte[] basic = new byte[48];
            int length;
            if (NtQueryInformationProcess(process, 0, basic, basic.Length, out length) != 0) throw new InvalidOperationException("The process says nothing about itself.");
            long parameters = BitConverter.ToInt64(Read(process, BitConverter.ToInt64(basic, 8) + Parameters, 8), 0);
            byte[] folder = Read(process, parameters + CurrentDirectory, 16);
            return Encoding.Unicode.GetString(Read(process, BitConverter.ToInt64(folder, Text), BitConverter.ToUInt16(folder, 0)));
        }
        finally
        {
            CloseHandle(process);
        }
    }
}
'@

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[WorkingFolder]::Of($Id)
