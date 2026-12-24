// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Views;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class ListSlotTests
{
    private sealed class FakeRow : GtkView
    {
        public override Gtk.Widget Widget { get; } = Gtk.ListBoxRow.New();

        public override bool IsRow => true;
    }

    private sealed class FakeText : GtkView
    {
        public override Gtk.Widget Widget { get; } = Gtk.Label.New("text");
    }

    private readonly ListSlot slot = new(0);

    /// <summary>`rr t r` is a list of two rows, a text and a list of one row.</summary>
    private string Shape()
    {
        List<string> parts = [];
        for (Gtk.Widget? part = slot.Box.GetFirstChild(); part is not null; part = part.GetNextSibling())
        {
            if (part is not Gtk.ListBox)
            {
                parts.Add("t");
                continue;
            }

            int rows = 0;
            for (Gtk.Widget? row = part.GetFirstChild(); row is not null; row = row.GetNextSibling()) rows++;
            parts.Add(new string('r', rows));
        }

        return string.Join(' ', parts);
    }

    private GtkView[] Fill(string kinds)
    {
        GtkView[] views = [.. kinds.Select(kind => kind == 'r' ? (GtkView)new FakeRow() : new FakeText())];
        for (int index = 0; index < views.Length; index++) slot.Insert(index, views[index]);
        return views;
    }

    [Fact]
    public void PutsNeighbouringRowsInOneList()
    {
        Fill("rrtrt");
        Assert.Equal("rr t r t", Shape());
    }

    [Fact]
    public void SplitsAListAroundATextAndJoinsItAgain()
    {
        Fill("rrr");
        FakeText text = new();
        slot.Insert(1, text);
        Assert.Equal("r t rr", Shape());
        slot.Remove(1, text);
        Assert.Equal("rrr", Shape());
    }

    [Fact]
    public void MovesARowBetweenLists()
    {
        GtkView[] views = Fill("rtr");
        slot.Move(0, 2, views[0]);
        Assert.Equal("t rr", Shape());
        Assert.Equal([views[1], views[2], views[0]], slot.Children);
    }

    [Fact]
    public void RemovesAListWithItsLastRow()
    {
        GtkView[] views = Fill("tr");
        slot.Remove(1, views[1]);
        Assert.Equal("t", Shape());
    }
}
