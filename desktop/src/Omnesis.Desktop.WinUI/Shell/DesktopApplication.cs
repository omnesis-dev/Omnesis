// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using System.Reflection;
using Microsoft.UI.Dispatching;
using Microsoft.Windows.AppLifecycle;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.WinUI.Host;
using Omnesis.Desktop.WinUI.Views;
using Windows.ApplicationModel.Activation;

namespace Omnesis.Desktop.WinUI.Shell;

/// <summary>
/// The one running application: it starts the shared code, keeps it running while the window is
/// closed, and passes on what Windows says.
/// </summary>
internal sealed class DesktopApplication(Notifications notifications, bool startsHidden)
{
    // Shared code that worked for a while and then ended is worth one more start without asking.
    private static readonly TimeSpan Settled = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan QuitPatience = TimeSpan.FromSeconds(2);

    // The shared code gives its own helpers ten seconds to finish, and nothing it does may be cut short.
    private static readonly TimeSpan StopPatience = TimeSpan.FromSeconds(15);
    private readonly string scratch = Folders.NewScratch();
    private readonly AssetStore assets = new();
    private DispatcherQueue queue = null!;
    private MainWindow window = null!;
    private Tray tray = null!;
    private UiProcess? process;
    private UiConnection? connection;
    private bool leaving;

    // Set from the moment the owner asks to quit, which nothing takes back.
    private bool quitting;

    /// <summary>Whether to start the application again once this one has ended.</summary>
    public bool StartsAgain { get; private set; }

    /// <summary>The next start stays in the notification area, as this one was when it ended.</summary>
    public bool StaysHidden { get; private set; }

    public static string Version =>
        typeof(DesktopApplication).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];

    public void Begin()
    {
        queue = DispatcherQueue.GetForCurrentThread();
        AppInstance instance = AppInstance.GetCurrent();
        tray = new Tray(Present);
        window = new MainWindow(this, assets, scratch);
        notifications.Begin(tray, id => Post(() => Answer(id)));
        SystemNews.Watch(
            resumed: () => Send(app => app.Resume()),
            network: available => Send(app => app.Network(available)),
            Post);
        Registration.Refresh();
        instance.Activated += (_, activation) => Post(() => Follow(activation, again: true));

        AppActivationArguments start = instance.GetActivatedEventArgs();
        if (!startsHidden) window.Show();
        Converse(startsHidden);
        // The shared code reads what it is sent in order, so a task of the taskbar that started the application is not lost.
        Follow(start, again: false);
    }

    /// <summary>Shows the window in front of the others.</summary>
    public void Present()
    {
        if (!leaving) window.Show();
    }

    /// <summary>Ends the shared code, then the application.</summary>
    public async void Leave(bool startAgain)
    {
        if (leaving) return;
        leaving = quitting = true;
        if (!StartsAgain) (StartsAgain, StaysHidden) = (startAgain, !window.IsShown);
        window.Leave();
        tray.Dispose();
        if (process is { } running) await running.Stop(StopPatience);
        notifications.Dispose();
        Folders.Remove(scratch);
        Microsoft.UI.Xaml.Application.Current.Exit();
    }

    public void AskToQuit()
    {
        if (connection is null)
        {
            Leave(startAgain: false);
            return;
        }

        if (quitting) return;
        quitting = true;
        // The shared code may have something to finish. One that does not answer cannot stop the owner.
        Send(app => app.Command(AppCommand.Quit));
        Kit.After(QuitPatience, () => Leave(startAgain: false));
    }

    public void TryAgain()
    {
        if (process is null) Converse(hidden: false);
    }

    public void Command(AppCommand command)
    {
        Present();
        Send(app => app.Command(command));
    }

    public void Send(Action<AppEvents> report)
    {
        if (connection is { } current) report(current.App);
    }

    private void Post(Action work) => queue.TryEnqueue(() => work());

    /// <summary>Does what another start of the application asked for: a task of the taskbar, or just the window.</summary>
    private void Follow(AppActivationArguments activation, bool again)
    {
        bool quits = again && activation.Data is ILaunchActivatedEventArgs { Arguments: var words } && words.Contains(Program.QuitArgument, StringComparison.Ordinal);
        // The owner opened the application while it was still finishing.
        if (quitting && !quits) (StartsAgain, StaysHidden) = (true, false);

        // The start that asked to quit waits for the end instead.
        if (again && !quits) Program.SayHeard();
        if (quitting) return;

        switch (activation.Data)
        {
            case Microsoft.Windows.AppNotifications.AppNotificationActivatedEventArgs notification:
                notifications.Answer(notification);
                break;
            case ILaunchActivatedEventArgs when quits:
                AskToQuit();
                break;
            case ILaunchActivatedEventArgs launch when JumpList.CommandOf(launch.Arguments) is { } command:
                Present();
                Send(app => app.Command(command));
                break;
            case ILaunchActivatedEventArgs launch when again && !launch.Arguments.Contains(Program.BackgroundArgument, StringComparison.Ordinal):
                Present();
                break;
        }
    }

    private void Answer(string notification)
    {
        Present();
        Send(app => app.Notification(notification));
    }

    /// <summary>Starts the shared code and talks to it until it ends.</summary>
    private async void Converse(bool hidden)
    {
        Kit kit = window.Kit;
        WinViewFactory factory = new(kit, tray);
        window.ShowStarting(factory);
        DateTime started = DateTime.UtcNow;
        string? problem = null;
        try
        {
            process = UiProcess.Start(UiCommand.Find(AppContext.BaseDirectory, Environment.GetEnvironmentVariable(UiCommand.Override)));
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException or System.Text.Json.JsonException)
        {
            window.ShowFailure(error.Message);
            return;
        }

        Recorder recorder = new(
            level =>
            {
                kit.ReportRecordingLevel(level);
                Send(app => app.RecordingLevel(level));
            },
            reason => Send(app => app.RecordingFailed(reason)),
            Post);
        UiConnection current = new(
            process.Output, process.Input, factory, new HostCalls(this, window, notifications, recorder), assets, Post);
        connection = current;
        current.Tree.RootChanged += view => window.ShowRoot(((WinView?)view)?.Element);
        current.Tree.Applied += kit.PatchApplied;
#if AUTOMATION
        using CancellationTokenSource listening = new();
        Automation.Journeys.Serve(current, window, notifications, Post, listening.Token);
#endif
        try
        {
            await current.Run(NewHello(hidden), CancellationToken.None);
        }
        catch (Exception error)
        {
            // Whatever the reason, the views and the shared code no longer agree.
            Trouble.Report(error.ToString());
            problem = error.Message;
        }

#if AUTOMATION
        await listening.CancelAsync();
#endif
        connection = null;
        // Nobody is left to stop the microphone.
        await recorder.Discard();
        if (leaving) return;
        UiProcess ended = process;
        await ended.Stop(StopPatience);
        process = null;
        current.Tree.Clear();
        problem ??= ended.RecentErrors;
        ended.Dispose();
        if (DateTime.UtcNow - started > Settled) Converse(hidden: !window.IsShown);
        else window.ShowFailure(problem);
    }

    private static Hello NewHello(bool hidden)
    {
        string locale = CultureInfo.CurrentCulture.Name;
        string zone = TimeZoneInfo.Local.Id;
        return new Hello
        {
            Protocol = ProtocolVersion.Current,
            Platform = Platform.Windows,
            AppVersion = Version,
            Locale = locale.Length > 0 ? locale : "en-US",
            TimeZone = TimeZoneInfo.TryConvertWindowsIdToIanaId(zone, out string? known) ? known : zone,
            // The format the owner chose in the Windows settings, which can differ from the region's own.
            Clock24 = CultureInfo.CurrentCulture.DateTimeFormat.ShortTimePattern.Contains('H'),
            Hidden = hidden,
            HasTray = true,
        };
    }
}
