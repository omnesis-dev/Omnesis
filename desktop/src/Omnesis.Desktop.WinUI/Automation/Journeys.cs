// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if AUTOMATION
using Microsoft.UI.Windowing;
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.WinUI.Shell;
using Windows.Graphics;

namespace Omnesis.Desktop.WinUI.Automation;

/// <summary>Tells the journey suite what the window shows.</summary>
internal sealed class Journeys(MainWindow window, Host.Notifications notifications) : IAutomationHost
{
    private AppWindow Native => window.Window.AppWindow;

    private double Scale => window.Window.Content.XamlRoot?.RasterizationScale ?? 1;

    public AutomationWindow Window
    {
        get
        {
            RectInt32 screen = DisplayArea.GetFromWindowId(Native.Id, DisplayAreaFallback.Nearest).OuterBounds;
            PointInt32 corner = Host.Native.ContentOrigin(window.Handle);
            return new AutomationWindow(
                !window.IsShown ? "hidden" : Native.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Maximized } ? "maximized" : "normal",
                Host.Native.GetForegroundWindow() == window.Handle,
                Native.ClientSize.Width / Scale,
                Native.ClientSize.Height / Scale,
                Scale,
                screen.Width / Scale,
                screen.Height / Scale,
                corner.X / Scale,
                corner.Y / Scale);
        }
    }

    public IReadOnlyList<string> Problems => Trouble.Problems;

    public IReadOnlyList<AutomationNotice> Notices => notifications.Shown;

    public bool IsMoving => Stage.IsMoving(window.Window.Content);

    public static async void Serve(
        UiConnection connection, MainWindow window, Host.Notifications notifications, Action<Action> post, CancellationToken cancellation)
    {
        if (Environment.GetEnvironmentVariable(AutomationServer.Variable) is not { Length: > 0 } place) return;
        AutomationServer server = new(connection.Tree, new Journeys(window, notifications), post);
        connection.EventSent += server.Record;
        try
        {
            await server.Listen(place, cancellation);
        }
        catch (OperationCanceledException)
        {
            // The shared code ended; the next one gets a server of its own.
        }
    }

    public void Change(string? state, int? width, int? height)
    {
        if (Native.Presenter is not OverlappedPresenter presenter) return;
        if (state == "maximized") presenter.Maximize();
        if (state == "normal") presenter.Restore();
        if (width is { } wide && height is { } high) Native.ResizeClient(new SizeInt32((int)(wide * Scale), (int)(high * Scale)));
    }
}
#endif
