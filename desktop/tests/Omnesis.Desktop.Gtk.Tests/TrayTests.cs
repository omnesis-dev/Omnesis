// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text.Json.Nodes;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Gnome.Host;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

/// <summary>Talks to the tray over the session bus, as a panel does.</summary>
[Collection(Toolkit.Name)]
public sealed class TrayTests
{
    [Fact]
    public void AClickOnAMenuThatChangedReachesTheItemThatWasClicked()
    {
        Gio.DBusConnection bus = Gio.Functions.BusGetSync(Gio.BusType.Session, null);
        Adw.ApplicationWindow window = Adw.ApplicationWindow.New(Adw.Application.New(null, Gio.ApplicationFlags.NonUnique));
        Kit kit = new()
        {
            Window = window,
            Toasts = Adw.ToastOverlay.New(),
            Assets = new AssetStore(),
            Appearance = new Appearance(window),
            ScratchFolder = Path.GetTempPath(),
        };
        List<string> chosen = [];
        ViewTree tree = new(new GtkViewFactory(kit, new Tray(bus, "", _ => { })), (_, _, value) =>
        {
            chosen.Add(value!.GetValue<string>());
            return 0;
        });
        tree.Applied += kit.PatchApplied;
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"library"}},
              {"op":"create","node":2,"kind":"tray","parent":1,"slot":"overlays","index":0,"events":["choose"],
               "props":{"tooltip":"Omnesis","status":{"kind":"ready"},"items":[
                 {"id":"open","title":"Open"},{"id":"sync","title":"Sync"},{"id":"quit","title":"Quit","sectionStart":true}]}}
            ]
            """)!.AsArray(), 0);
        Click(bus, 2);
        Assert.Equal(["sync"], chosen);

        tree.Apply(JsonNode.Parse("""
            [{"op":"update","node":2,"props":{"items":[
              {"id":"status","title":"Needs you"},{"id":"sync","title":"Sync"},{"id":"quit","title":"Quit","sectionStart":true}]}}]
            """)!.AsArray(), 0);
        Click(bus, 1);
        Assert.Equal(["sync"], chosen);
        Click(bus, 2);
        Assert.Equal(["sync", "sync"], chosen);
        window.Destroy();
    }

    private static void Click(Gio.DBusConnection bus, int number)
    {
        Task<GLib.Variant> answer = bus.CallAsync(
            bus.GetUniqueName()!, "/MenuBar", "com.canonical.dbusmenu", "Event", Bus.Value($"({number}, 'clicked', <0>, uint32 0)"));
        for (DateTime end = DateTime.UtcNow.AddSeconds(10); !answer.IsCompleted && DateTime.UtcNow < end;)
        {
            if (!GLib.MainContext.Default().Iteration(false)) Thread.Sleep(5);
        }

        answer.GetAwaiter().GetResult();
    }
}
