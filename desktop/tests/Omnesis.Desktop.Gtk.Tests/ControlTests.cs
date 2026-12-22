// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Protocol;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class ControlTests
{
    private static readonly string Icons = Path.Combine(AppContext.BaseDirectory, "icons");

    [Fact]
    public void HasAnIconForEverySymbol()
    {
        Gtk.IconTheme theme = Gtk.IconTheme.New();
        theme.SetThemeName("Adwaita");
        theme.AddSearchPath(Icons);
        string[] missing = [.. Enum.GetValues<SymbolName>().Select(Symbols.NameOf).Where(name => !theme.HasIcon(name))];
        Assert.Equal([], missing);
    }

    [Theory]
    [InlineData("", "new")]
    [InlineData("The race starts", "The race started")]
    [InlineData("aaaa", "aa")]
    [InlineData("aa", "aaaa")]
    [InlineData("go 🏃🏽 now", "go 🏃🏿 now")]
    [InlineData("🏃🚴", "🏃🏊🚴")]
    [InlineData("all of it", "")]
    public void ChangesATextToTheNext(string old, string next)
    {
        Gtk.TextBuffer buffer = Gtk.TextBuffer.New(null);
        buffer.Replace(old);
        buffer.Replace(next);
        Assert.Equal(next, buffer.Read());
    }

    [Fact]
    public void KeepsTheCaretWhereTheOwnerTypes()
    {
        Gtk.TextBuffer buffer = Gtk.TextBuffer.New(null);
        buffer.Replace("Which gate opens");
        buffer.GetIterAtOffset(out Gtk.TextIter caret, 6);
        buffer.PlaceCursor(caret);
        buffer.Replace("Which gate opens first?");
        Assert.Equal(6, buffer.CursorPosition);
    }

    [Theory]
    [InlineData(700, 3)]
    [InlineData(330, 2)]
    [InlineData(150, 1)]
    public void LeavesOutTheLeastImportantColumns(int width, int shown)
    {
        TableColumns table = new();
        table.Reshape(
        [
                new Column { Id = "name", Title = "Source", Weight = 2, Priority = 0 },
                        new Column { Id = "state", Title = "State", Weight = 1, Priority = 1 },
                        new Column { Id = "count", Title = "Items", Weight = 0, Priority = 2 },
                ]);
        Gtk.Box row = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        foreach (int natural in new[] { 180, 120, 60 })
        {
            Gtk.Box cell = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
            cell.SetSizeRequest(natural, 10);
            row.Append(cell);
        }

        table.AddRow(row);
        table.Measure();
        int?[] widths = table.Widths(width);
        Assert.Equal(Enumerable.Range(0, 3).Select(index => index < shown), widths.Select(column => column is not null));
        Assert.InRange(widths.Sum() ?? 0, 1, width);
    }
}
