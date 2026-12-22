// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if AUTOMATION
using Omnesis.Desktop.Gnome.Application;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.Shared.Client;

namespace Omnesis.Desktop.Gnome.Automation;

/// <summary>Tells the journey suite what the window shows.</summary>
internal sealed class Journeys(Adw.ApplicationWindow window) : IAutomationHost
{
    public static async void Serve(UiConnection connection, MainWindow window, CancellationToken cancellation)
    {
        if (Environment.GetEnvironmentVariable(AutomationServer.Variable) is not { Length: > 0 } path) return;
        AutomationServer server = new(connection.Tree, new Journeys(window.Kit.Window), MainLoop.Post);
        connection.EventSent += server.Record;
        try
        {
            await server.Listen(path, cancellation);
        }
        catch (OperationCanceledException)
        {
            // The shared code ended; the next one gets a server of its own.
        }
    }

    public AutomationWindow Window
    {
        get
        {
            Gdk.Surface? surface = window.GetSurface();
            Gdk.Rectangle screen = new();
            if (surface is not null) window.GetDisplay().GetMonitorAtSurface(surface)?.GetGeometry(out screen);
            return new AutomationWindow(
                window.IsMaximized() ? "maximized" : "normal",
                window.GetIsActive(),
                window.GetWidth(),
                window.GetHeight(),
                surface?.GetScale() ?? 1,
                screen.Width,
                screen.Height);
        }
    }

    public IReadOnlyList<string> Problems => ToolkitLog.Problems;

    public void Change(string? state, int? width, int? height)
    {
        if (state == "maximized") window.Maximize();
        if (state == "normal") window.Unmaximize();
        if (width is { } wide && height is { } high) window.SetDefaultSize(wide, high);
    }
}
#endif
