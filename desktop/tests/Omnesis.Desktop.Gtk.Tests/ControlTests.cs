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

    /// <remarks>
    /// An icon GTK looks up by name for an image can be freed on a worker thread while the main thread finds it in
    /// GTK's icon cache, which crashes the application (#2345). Kept paintables are never freed.
    /// </remarks>
    [Fact]
    public void ShowsIconsFromPaintablesItKeeps()
    {
        Gtk.Image first = ThemeIcons.Image("edit-copy-symbolic");
        Gtk.Image second = Gtk.Image.New();
        second.ShowIcon("edit-copy-symbolic");
        Assert.Equal(Gtk.ImageType.Paintable, first.GetStorageType());
        Assert.Same(first.GetPaintable(), second.GetPaintable());
        Assert.Equal(16, Icon(first).GetIntrinsicWidth());

        first.SetPixelSize(32);
        Assert.Equal(32, Icon(first).GetIntrinsicWidth());
        first.ShowIcon("edit-undo-symbolic");
        Assert.Equal(("edit-undo-symbolic", 32), (ThemeIcons.NameOn(first), Icon(first).GetIntrinsicWidth()));

        static Gtk.IconPaintable Icon(Gtk.Image image) => Assert.IsAssignableFrom<Gtk.IconPaintable>(image.GetPaintable());
    }

    [Fact]
    public void LeavesAPictureGivenToAnImageAfterItsIcon()
    {
        Gtk.Image image = ThemeIcons.Image("edit-copy-symbolic");
        Gtk.IconPaintable picture = Gtk.IconTheme.GetForDisplay(image.GetDisplay())
            .LookupByGicon(Gio.ThemedIcon.New("edit-cut-symbolic"), 40, 1, Gtk.TextDirection.None, 0);
        image.SetFromPaintable(picture);
        image.SetPixelSize(40);
        Assert.Same(picture, image.GetPaintable());
        Assert.Null(ThemeIcons.NameOn(image));
    }

    [Fact]
    public void MakesButtonsOfAKeptIcon()
    {
        Gtk.Button button = ThemeIcons.Button("window-close-symbolic");
        Assert.True(button.HasCssClass("image-button"));
        Assert.Equal("window-close-symbolic", ThemeIcons.NameOn(button));
        Assert.Equal(Gtk.ImageType.Paintable, ((Gtk.Image)button.GetChild()!).GetStorageType());

        Gtk.MenuButton menu = Gtk.MenuButton.New();
        menu.ShowIcon("view-more-symbolic");
        Gtk.Widget inner = menu.GetFirstChild()!;
        Assert.True(inner.HasCssClass("image-button"));
        Gtk.Image image = Assert.IsAssignableFrom<Gtk.Image>(((Gtk.Button)inner).GetChild()!.GetFirstChild());
        Assert.Equal("view-more-symbolic", ThemeIcons.NameOn(image));
        Assert.Equal(Gtk.ImageType.Paintable, image.GetStorageType());
    }

    /// <summary>Every icon of the application goes through <see cref="ThemeIcons"/>; see the remarks there.</summary>
    [Fact]
    public void NoIconOfTheApplicationIsLookedUpByGtk()
    {
        string sources = Path.GetFullPath(Path.Combine(Here(), "..", "..", "..", "src", "Omnesis.Desktop.Gtk"));
        string[] byName =
        [
            .. Directory.EnumerateFiles(sources, "*.cs", SearchOption.AllDirectories)
                .Where(file => Path.GetFileName(file) != "ThemeIcons.cs")
                .Where(file => System.Text.RegularExpressions.Regex.IsMatch(File.ReadAllText(file), @"FromIconName\(|\.SetIconName\("))
                .Select(file => Path.GetRelativePath(sources, file)),
        ];
        Assert.NotEmpty(Directory.EnumerateFiles(sources, "*.cs", SearchOption.AllDirectories));
        Assert.Equal([], byName);

        static string Here([System.Runtime.CompilerServices.CallerFilePath] string path = "") => path;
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
