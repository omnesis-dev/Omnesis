// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Dispatching;
using Microsoft.Windows.AppLifecycle;
using Omnesis.Desktop.WinUI.Shell;
using Omnesis.Desktop.WinUI.Host;

namespace Omnesis.Desktop.WinUI;

internal static class Program
{
    /// <summary>Starts without a window, as at sign-in.</summary>
    public const string BackgroundArgument = "--background";

    /// <summary>Tells the notification centre, the taskbar and the shortcuts of an installer that they mean the same application.</summary>
    public const string AppId = "Omnesis.Desktop";

    [STAThread]
    private static int Main(string[] arguments)
    {
        WinRT.ComWrappersSupport.InitializeComWrappers();
        Native.SetCurrentProcessExplicitAppUserModelID(AppId);
        AppActivationArguments activation = AppInstance.GetCurrent().GetActivatedEventArgs();
        AppInstance first = AppInstance.FindOrRegisterForKey(AppId);
        if (!first.IsCurrent)
        {
            Native.AllowSetForegroundWindow(first.ProcessId);
            Task.Run(async () => await first.RedirectActivationToAsync(activation)).Wait();
            return 0;
        }

        DesktopApplication application = new(arguments.Contains(BackgroundArgument));
        Microsoft.UI.Xaml.Application.Start(start =>
        {
            DispatcherQueue queue = DispatcherQueue.GetForCurrentThread();
            SynchronizationContext.SetSynchronizationContext(new DispatcherQueueSynchronizationContext(queue));
            new App(application);
        });
        if (application.StartsAgain)
        {
            // The next process must find no first instance.
            first.UnregisterKey();
            // The program at this path is the installed one, even when an installer replaced it since this one started.
            System.Diagnostics.Process.Start(Environment.ProcessPath!, application.StaysHidden ? [BackgroundArgument] : []).Dispose();
        }

        return 0;
    }
}
