// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using System.Reflection;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Gnome.Host;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Application;

/// <summary>
/// The one running application: it starts the shared code, keeps it running while the window is
/// closed, and passes on what the desktop says.
/// </summary>
internal sealed class DesktopApplication
{
    private const int ProtocolVersion = 1;

    // Shared code that worked for a while and then ended is worth one more start without asking.
    private static readonly TimeSpan Settled = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan QuitPatience = TimeSpan.FromSeconds(2);

    // The shared code gives its own helpers ten seconds to finish, and nothing it does may be cut short.
    private static readonly TimeSpan StopPatience = TimeSpan.FromSeconds(15);
    private readonly bool startsHidden;
    private readonly string scratch = Folders.NewScratch();
    private readonly List<Gio.SimpleAction> libraryActions = [];
    private MainWindow? window;
    private Tray? tray;
    private UiProcess? process;
    private UiConnection? connection;
    private AssetStore assets = new();
    private bool shownBefore;
    private bool leaving;

    // Set from the moment the owner asks to quit, which nothing takes back.
    private bool quitting;

    public DesktopApplication(bool startsHidden)
    {
        this.startsHidden = startsHidden;
        Toolkit = Adw.Application.New(Program.AppId, Gio.ApplicationFlags.DefaultFlags);
        Toolkit.OnStartup += (_, _) => Prepare();
        Toolkit.OnActivate += (_, _) =>
        {
            bool hidden = this.startsHidden && !shownBefore;
            shownBefore = true;
            if (hidden) Begin(hidden: true);
            else Open();
        };
    }

    public Adw.Application Toolkit { get; }

    /// <summary>The arguments to start again with once this one has ended, if it should.</summary>
    public IReadOnlyList<string>? NextStart { get; private set; }

    public static string Version =>
        typeof(DesktopApplication).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];

    public int Run(string[] arguments)
    {
        GLib.UnhandledException.SetHandler(error =>
        {
            Console.Error.WriteLine(error);
#if AUTOMATION
            Automation.ToolkitLog.Add(error.ToString());
#endif
        });
        try
        {
            Toolkit.Register(null);
            // An application that starts in the background and is already there has nothing to do.
            if (startsHidden && Toolkit.GetIsRemote()) return 0;
            ReleaseGuard.Start();
            return Toolkit.RunWithSynchronizationContext(arguments);
        }
        finally
        {
            Folders.Remove(scratch);
        }
    }

    /// <summary>Shows the window and starts what it needs.</summary>
    public void Present()
    {
        if (leaving) return;
        shownBefore = true;
        Begin(hidden: false);
        window!.Show();
    }

    /// <summary>Ends the shared code, then the application.</summary>
    public async void Leave(bool startAgain)
    {
        if (leaving) return;
        leaving = quitting = true;
        if (startAgain) NextStart ??= window is { IsShown: true } ? [] : [HostCalls.AutostartArgument];
        window?.Leave();
        if (process is { } running) await running.Stop(StopPatience);
        Toolkit.Quit();
    }

    public void TryAgain()
    {
        if (process is null) Converse(hidden: false);
    }

    public void Send(Action<AppEvents> report)
    {
        if (connection is { } current) report(current.App);
    }

    /// <summary>The owner opened the application, also while it was still finishing.</summary>
    private void Open()
    {
        if (quitting) NextStart = [];
        else Present();
    }

    private void Prepare()
    {
        Look.Load();
        AddActions();
    }

    private void Begin(bool hidden)
    {
        if (window is not null) return;
        // The window may be closed for days while Omnesis keeps working.
        Toolkit.Hold();
        tray = new Tray(Toolkit.GetDbusConnection(), Look.IconFolder, shows => Send(app => app.Tray(shows)));
        window = new MainWindow(this, assets, scratch);
        window.Kit.ShapeChanged += EnableActions;
        EnableActions();
        SystemNews.Watch(
            resumed: () => Send(app => app.Resume()),
            network: available => Send(app => app.Network(available)));
        Converse(hidden);
    }

    /// <summary>Starts the shared code and talks to it until it ends.</summary>
    private async void Converse(bool hidden)
    {
        Kit kit = window!.Kit;
        GtkViewFactory factory = new(kit, tray!);
        window.ShowStarting(factory);
        DateTime started = DateTime.UtcNow;
        string? problem = null;
        try
        {
            UiCommand command = UiCommand.Find(AppContext.BaseDirectory, Environment.GetEnvironmentVariable(UiCommand.Override));
            process = UiProcess.Start(command);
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
            checks: TimeSpan.FromSeconds(1));
        UiConnection current = new(
            process.Output, process.Input, factory, new HostCalls(this, kit, recorder), assets, MainLoop.Post);
        connection = current;
        current.Tree.RootChanged += view => window.ShowRoot(((GtkView?)view)?.Widget);
        current.Tree.Applied += kit.PatchApplied;
#if AUTOMATION
        using CancellationTokenSource listening = new();
        Automation.Journeys.Serve(current, window, listening.Token);
#endif
        try
        {
            await current.Run(NewHello(hidden), CancellationToken.None);
        }
        catch (Exception) when (leaving)
        {
            // The shared code went first, as it was told to.
        }
        catch (Exception error)
        {
            // Whatever the reason, the views and the shared code no longer agree.
            Console.Error.WriteLine(error);
            problem = error.Message;
        }

#if AUTOMATION
        await listening.CancelAsync();
#endif
        connection = null;
        // Nobody is left to stop the microphone.
        await recorder.Discard();
        if (leaving) return;
        window.ShowStarting(factory);
        UiProcess ended = process;
        await ended.Stop(StopPatience);
        process = null;
        current.Tree.Clear();
        problem ??= ended.RecentErrors;
        ended.Dispose();
        if (DateTime.UtcNow - started > Settled) Converse(hidden: !window.IsShown);
        else window.ShowFailure(problem);
    }

    private Hello NewHello(bool hidden)
    {
        string locale = CultureInfo.CurrentCulture.Name;
        return new Hello
        {
            Protocol = ProtocolVersion,
            Platform = Platform.Linux,
            AppVersion = Version,
            Locale = locale.Length > 0 ? locale : "en-US",
            TimeZone = TimeZoneInfo.Local.Id,
            Clock24 = SystemClock.CountsTo24(),
            Hidden = hidden,
            HasTray = tray!.IsAvailable,
        };
    }

    private void AddActions()
    {
        AddCommand("new-conversation", AppCommand.NewConversation, "<Control>n");
        AddCommand("find", AppCommand.Find, "<Control>f");
        AddCommand("settings", AppCommand.Settings, "<Control>comma");
        AddCommand("tell", AppCommand.TellOmnesis, "<Control><Shift>n");
        AddCommand("refresh", AppCommand.Refresh, "F5", "<Control>r");
        for (int number = 1; number <= 9; number++)
        {
            int index = number - 1;
            libraryActions.Add(Add($"place-{number}", null, _ => Visit(index), $"<Alt>{number}"));
        }

        Add("quit", null, _ => AskToQuit(), "<Control>q");
        Add("about", null, _ => window?.ShowAbout());
        Add("ask", "s", question =>
        {
            Open();
            string text = question!.GetString(out _);
            Send(app => app.Ask(text));
        });
        Add("notification", "s", id =>
        {
            Open();
            string text = id!.GetString(out _);
            Send(app => app.Notification(text));
        });
        Toolkit.SetAccelsForAction("win.close", ["<Control>w"]);
        Toolkit.SetAccelsForAction("win.show-help-overlay", ["<Control>question", "F1"]);
    }

    private void Visit(int index)
    {
        if (window is { } open && index < open.Kit.Destinations.Count) open.Kit.Destinations[index]();
    }

    private void AddCommand(string name, AppCommand command, params string[] keys) =>
        libraryActions.Add(Add(name, null, _ =>
        {
            Open();
            Send(app => app.Command(command));
        }, keys));

    private Gio.SimpleAction Add(string name, string? parameter, Action<GLib.Variant?> work, params string[] keys)
    {
        Gio.SimpleAction action = Gio.SimpleAction.New(name, parameter is null ? null : GLib.VariantType.New(parameter));
        action.OnActivate += (_, activated) => work(activated.Parameter);
        Toolkit.AddAction(action);
        if (keys.Length > 0) Toolkit.SetAccelsForAction($"app.{name}", keys);
        return action;
    }

    /// <summary>During setup there is no library these actions could act on.</summary>
    private void EnableActions()
    {
        foreach (Gio.SimpleAction action in libraryActions) action.SetEnabled(window!.Kit.Layout == WindowLayout.Library);
    }

    private void AskToQuit()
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
        MainLoop.After(QuitPatience, () => Leave(startAgain: false));
    }
}
