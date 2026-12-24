// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.InteropServices;
using Omnesis.Desktop.Gnome.Application;
using Omnesis.Desktop.Gnome.Host;

namespace Omnesis.Desktop.Gnome;

internal static partial class Program
{
    public const string AppId = "dev.omnesis.Omnesis";
    public const string ObjectPath = "/dev/omnesis/Omnesis";

    /// <summary>Where this program is installed, whatever happens to the file while it runs.</summary>
    public static string Executable { get; private set; } = "";

    public static int Main(string[] arguments)
    {
        Executable = Environment.ProcessPath!;
        if (arguments.Contains(SearchProvider.Argument)) return SearchProvider.Run();
#if AUTOMATION
        Automation.ToolkitLog.Collect();
#endif
        Adw.Module.Initialize();
        bool hidden = arguments.Contains(HostCalls.AutostartArgument);
        DesktopApplication application = new(hidden);
        // GLib expects the program's name first.
        int result = application.Run([AppId, .. arguments.Where(argument => argument != HostCalls.AutostartArgument)]);
        if (application.NextStart is not { } next) return result;
        // The new program takes this one's place, so whatever started and watches Omnesis still does.
        _ = Execute(Executable, [Executable, .. next, null]);
        Console.Error.WriteLine($"Omnesis could not start again: {Marshal.GetLastPInvokeErrorMessage()}");
        return 1;
    }

    [LibraryImport("libc", EntryPoint = "execv", SetLastError = true, StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Execute(string path, string?[] arguments);
}
