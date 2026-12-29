// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;

// Windows lists a program that starts at sign-in under these names.
[assembly: AssemblyTitle("Omnesis library")]
[assembly: AssemblyProduct("Omnesis")]
[assembly: AssemblyCompany("Adrien Conrath")]

/// <summary>
/// Starts the library at sign-in: `node.exe` of this folder keeps it running, without a window. This
/// program ends at once.
/// </summary>
internal static class OmnesisBackground
{
    private static int Main()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        ProcessStartInfo start = new ProcessStartInfo(
            Path.Combine(folder, "node.exe"),
            "\"" + Path.Combine(folder, @"packages\cli\dist\index.js") + "\" desktop daemon --keep");
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        // Windows moves no folder that a running program works in, and an update moves this one.
        start.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        try
        {
            using (Process.Start(start)) return 0;
        }
        catch (Exception)
        {
            return 1;
        }
    }
}
