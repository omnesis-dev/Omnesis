// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Application;
using Omnesis.Desktop.Gnome.Host;

namespace Omnesis.Desktop.Gnome;

internal static class Program
{
    public const string AppId = "dev.omnesis.Omnesis";
    public const string ObjectPath = "/dev/omnesis/Omnesis";

    public static int Main(string[] arguments)
    {
        if (arguments.Contains(SearchProvider.Argument)) return SearchProvider.Run();
#if AUTOMATION
        Automation.ToolkitLog.Collect();
#endif
        Adw.Module.Initialize();
        bool hidden = arguments.Contains(HostCalls.AutostartArgument);
        DesktopApplication application = new(hidden);
        // GLib expects the program's name first.
        int result = application.Run([AppId, .. arguments.Where(argument => argument != HostCalls.AutostartArgument)]);
        if (application.StartAgain) System.Diagnostics.Process.Start(Environment.ProcessPath!);
        return result;
    }
}
