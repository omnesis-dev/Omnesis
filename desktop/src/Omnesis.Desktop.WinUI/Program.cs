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

    /// <summary>Asks the running application to quit and waits for its end. An installer does so before it replaces files.</summary>
    public const string QuitArgument = "--quit";

    /// <summary>Takes back what Windows was told about the application. An uninstaller does so before it deletes the files.</summary>
    public const string UnregisterArgument = "--unregister";

    /// <summary>Tells the notification centre, the taskbar and the shortcuts of an installer that they mean the same application.</summary>
    public const string AppId = "Omnesis.Desktop";

    private static readonly TimeSpan LongestQuit = TimeSpan.FromSeconds(20);

    [STAThread]
    private static int Main(string[] arguments)
    {
        // The shortcut starts this program in its own folder, and every program it opens inherits that.
        // Windows moves no folder that a running program works in, so the installer of an update, or a
        // browser that stays open, would keep the update from replacing this version.
        Environment.CurrentDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        WinRT.ComWrappersSupport.InitializeComWrappers();
        Native.SetCurrentProcessExplicitAppUserModelID(AppId);
        if (arguments.Contains(UnregisterArgument)) return Registration.Remove() ? 0 : 1;
        if (arguments.Contains(QuitArgument)) return (int)Quit();
        using Notifications notifications = Notifications.ForStart(arguments);
        AppActivationArguments activation = AppInstance.GetCurrent().GetActivatedEventArgs();
        AppInstance first = AppInstance.FindOrRegisterForKey(AppId);
        if (!first.IsCurrent)
        {
            Native.AllowSetForegroundWindow(first.ProcessId);
            PassOn(activation, first);
            return 0;
        }

        DesktopApplication application = new(notifications, arguments.Contains(BackgroundArgument));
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

    /// <summary>What an installer learns from the exit code of <see cref="QuitArgument"/>, so that it can start the application again as it was.</summary>
    private enum QuitResult
    {
        NothingRan = 0,
        StillRuns = 1,
        EndedWithWindow = 10,
        EndedHidden = 11,
    }

    private static QuitResult Quit()
    {
        if (AppInstance.GetInstances().FirstOrDefault(instance => instance.Key == AppId) is not { } running) return QuitResult.NothingRan;
        try
        {
            using System.Diagnostics.Process process = System.Diagnostics.Process.GetProcessById((int)running.ProcessId);
            // Windows names no main window for a process whose windows are all hidden.
            bool shown = process.MainWindowHandle != 0;
            PassOn(AppInstance.GetCurrent().GetActivatedEventArgs(), running);
            if (!process.WaitForExit(LongestQuit)) return QuitResult.StillRuns;
            return shown ? QuitResult.EndedWithWindow : QuitResult.EndedHidden;
        }
        catch (ArgumentException)
        {
            // It ended in the meantime.
            return QuitResult.NothingRan;
        }
    }

    private static void PassOn(AppActivationArguments activation, AppInstance running) =>
        Task.Run(async () => await running.RedirectActivationToAsync(activation)).Wait();
}
