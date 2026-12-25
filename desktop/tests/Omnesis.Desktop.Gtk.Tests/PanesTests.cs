// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Diagnostics;
using Omnesis.Desktop.Gnome.Controls;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class PanesTests
{
    private const int SideWidth = 280;

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public void APaneOnScreenThatWasNotLaidOutTakesItsPlaceAtOnce(bool shown, bool collapsed)
    {
        Gtk.Window window = Open();
        Adw.OverlaySplitView panes = Split();
        panes.SetCollapsed(collapsed);
        panes.SetShowSidebar(!shown);
        window.SetChild(panes);
        Assert.True(panes.GetMapped());
        Assert.Equal(0, panes.GetWidth());

        Panes.ShowSide(panes, shown);

        Assert.Equal(shown, panes.GetShowSidebar());
        Assert.Equal(collapsed, panes.GetCollapsed());
        Assert.False(panes.GetPinSidebar());
        // Side by side, the least width counts as much of the pane as is shown.
        if (!collapsed) Assert.Equal(shown, LeastWidth(panes) >= SideWidth);
        window.Destroy();
    }

    [Fact]
    public void APaneThatWasLaidOutSlides()
    {
        Gtk.Window window = Open();
        Adw.OverlaySplitView panes = Split();
        window.SetChild(panes);
        Until(() => panes.GetWidth() > 0);

        Panes.ShowSide(panes, false);

        Assert.False(panes.GetShowSidebar());
        Assert.True(LeastWidth(panes) >= SideWidth);
        Until(() => LeastWidth(panes) < SideWidth);
        window.Destroy();
    }

    private static Gtk.Window Open()
    {
        Gtk.Window window = Gtk.Window.New();
        window.SetDefaultSize(900, 600);
        window.Present();
        Until(() => window.GetMapped() && window.GetWidth() > 0);
        return window;
    }

    private static Adw.OverlaySplitView Split()
    {
        Adw.OverlaySplitView panes = Adw.OverlaySplitView.New();
        panes.SetMinSidebarWidth(SideWidth);
        panes.SetContent(Gtk.Label.New("The race"));
        panes.SetSidebar(Gtk.Label.New("Details"));
        return panes;
    }

    private static int LeastWidth(Gtk.Widget widget)
    {
        widget.Measure(Gtk.Orientation.Horizontal, -1, out int minimum, out _, out _, out _);
        return minimum;
    }

    private static void Until(Func<bool> done)
    {
        for (Stopwatch waited = Stopwatch.StartNew(); !done();)
        {
            Assert.True(waited.Elapsed < TimeSpan.FromSeconds(10), "The window did not get there.");
            if (!GLib.MainContext.Default().Iteration(false)) Thread.Sleep(2);
        }
    }
}
