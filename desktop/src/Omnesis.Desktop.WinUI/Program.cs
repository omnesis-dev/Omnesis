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

    /// <summary>Set by the running application once it follows another start.</summary>
    private const string HeardEvent = @"Local\Omnesis.Desktop.Heard";

    private static readonly TimeSpan LongestQuit = TimeSpan.FromSeconds(20);

    // An application that no longer reads what it is told has little left to do before its process ends.
    private static readonly TimeSpan LongestEnd = TimeSpan.FromSeconds(2);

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
        for (System.Diagnostics.Stopwatch waited = System.Diagnostics.Stopwatch.StartNew(); !first.IsCurrent; first = AppInstance.FindOrRegisterForKey(AppId))
        {
            Native.AllowSetForegroundWindow(first.ProcessId);
            if (TakenOver(activation, first)) return 0;
            if (waited.Elapsed > LongestQuit) return 1;
            // Windows may still name the one that just ended.
            Thread.Sleep(100);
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
            PassOn(AppInstance.GetCurrent().GetActivatedEventArgs(), running).Wait();
            if (!process.WaitForExit(LongestQuit)) return QuitResult.StillRuns;
            return shown ? QuitResult.EndedWithWindow : QuitResult.EndedHidden;
        }
        catch (ArgumentException)
        {
            // It ended in the meantime.
            return QuitResult.NothingRan;
        }
    }

    /// <summary>
    /// Whether the running application does what this start asked for. One that is about to end can
    /// be told and never read it, and then this start has to open the application itself.
    /// </summary>
    private static bool TakenOver(AppActivationArguments activation, AppInstance running)
    {
        int id = (int)running.ProcessId;
        using EventWaitHandle heard = new(false, EventResetMode.AutoReset, HeardEvent);
        Task told = PassOn(activation, running);
        for (System.Diagnostics.Stopwatch waited = System.Diagnostics.Stopwatch.StartNew(); waited.Elapsed < LongestEnd;)
        {
            if (heard.WaitOne(TimeSpan.FromMilliseconds(50))) return true;
            if (!Runs(id)) return false;
        }

        try
        {
            // It runs and says nothing, as a busy one does and one that an update is about to replace.
            return told.Wait(LongestQuit);
        }
        catch (AggregateException)
        {
            // It ended in the meantime.
            return false;
        }
    }

    /// <summary>Tells the start that waits in <see cref="TakenOver"/> that the application does what it asked for.</summary>
    public static void SayHeard()
    {
        try
        {
            if (!EventWaitHandle.TryOpenExisting(HeardEvent, out EventWaitHandle? waiting)) return;
            using (waiting) waiting.Set();
        }
        catch (UnauthorizedAccessException)
        {
            // One of the two runs as an administrator. The other start waits a little longer.
        }
    }

    /// <summary>Asks without a handle to the process, which Windows can refuse for one that is ending or runs as an administrator.</summary>
    private static bool Runs(int id)
    {
        try
        {
            System.Diagnostics.Process.GetProcessById(id).Dispose();
            return true;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    private static Task PassOn(AppActivationArguments activation, AppInstance running) =>
        Task.Run(async () => await running.RedirectActivationToAsync(activation));
}
