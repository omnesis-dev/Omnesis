// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text.Json.Nodes;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Gnome.Host;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class WindowTests
{
    // Longer than an alert waits before it asks an answered question again.
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(1.6);

    [Fact]
    public void AQuestionThatIsWithdrawnUnansweredLeaves()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"setup"}},
              {"op":"create","node":2,"kind":"alert","parent":1,"slot":"overlays","index":0,"events":["choose"],
               "props":{"title":"Restore version 3?","actions":[{"id":"no","title":"Cancel","style":"cancel"},{"id":"yes","title":"Restore"}]}}
            ]
            """)!.AsArray(), 0);
        Run();
        Assert.NotNull(kit.Window.GetVisibleDialog());

        tree.Apply([new JsonObject { ["op"] = "remove", ["node"] = 2 }], 0);
        Run();
        Assert.Null(kit.Window.GetVisibleDialog());
        kit.Window.Destroy();
    }

    [Fact]
    public void TheStartingPageSaysWhatTheFirstPageOfSetupSays()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        using StartingPage page = new(kit, factory);
        kit.Window.SetContent(page.Widget);
        Run();
        Assert.True(page.Widget.GetMapped());
        string setup = File.ReadAllText(Path.Combine(Sources(), "packages/desktop-ui/src/screens/setup/setup.ts"));
        string[] words = [.. Words(page.Widget)];
        Assert.Contains("Omnesis is starting…", words);
        Assert.Contains("Opening your library…", words);
        Assert.Contains("title: \"Omnesis is starting…\"", setup, StringComparison.Ordinal);
        Assert.Contains("#starting(\"Opening your library…\")", setup, StringComparison.Ordinal);
        kit.Window.Destroy();
    }

    [Fact]
    public void EveryIconOfARowTakesTheSameWidth()
    {
        (Kit kit, _) = Open();
        int[] widths = [.. new[]
        {
            new Icon { Symbol = SymbolName.Computer },
            new Icon { Symbol = SymbolName.Phone, Asset = "logo" },
            new Icon { Symbol = SymbolName.Phone, Asset = "logo", Template = true },
            new Icon { Symbol = SymbolName.Phone, Badge = true },
        }.Select(icon =>
        {
            using IconImage image = IconImage.ForRow(kit);
            image.Show(icon);
            image.Widget.Measure(Gtk.Orientation.Horizontal, -1, out _, out int width, out _, out _);
            return width;
        })];
        Assert.Equal([28, 28, 28, 28], widths);
        kit.Window.Destroy();
    }

    private static (Kit Kit, GtkViewFactory Factory) Open()
    {
        Adw.ApplicationWindow window = Adw.ApplicationWindow.New(Adw.Application.New(null, Gio.ApplicationFlags.NonUnique));
        Adw.ToastOverlay toasts = Adw.ToastOverlay.New();
        window.SetContent(toasts);
        window.SetDefaultSize(900, 700);
        window.Present();
        Kit kit = new()
        {
            Window = window,
            Toasts = toasts,
            Assets = new AssetStore(),
            Appearance = new Appearance(window),
            ScratchFolder = Path.GetTempPath(),
        };
        return (kit, new GtkViewFactory(kit, new Tray(null, "")));
    }

    private static IEnumerable<string> Words(Gtk.Widget widget)
    {
        if (widget is Gtk.Label label) yield return label.GetText();
        for (Gtk.Widget? child = widget.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            foreach (string words in Words(child)) yield return words;
        }
    }

    private static string Sources()
    {
        string folder = AppContext.BaseDirectory;
        while (!Directory.Exists(Path.Combine(folder, "packages/desktop-ui"))) folder = Path.GetDirectoryName(folder)!;
        return folder;
    }

    private static void Run()
    {
        DateTime end = DateTime.UtcNow + Patience;
        while (DateTime.UtcNow < end)
        {
            if (!GLib.MainContext.Default().Iteration(false)) Thread.Sleep(5);
        }
    }
}
