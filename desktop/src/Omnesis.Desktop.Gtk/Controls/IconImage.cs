// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>Draws an icon of the protocol: a symbol of the theme or an image, optionally on a rounded square.</summary>
internal sealed class IconImage : IDisposable
{
    private readonly AssetStore assets;
    private readonly Appearance appearance;
    private readonly Gtk.Image image = Gtk.Image.New();
    private readonly Gtk.Label monogram = Gtk.Label.New(null);
    private readonly Gtk.Box frame = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly List<string> colorClasses = [];
    private Icon? icon;
    private bool drawnOnce;
    private int size;
    private int imageSize;
    private readonly bool alwaysBadge;
    private readonly bool badgesSymbols;

    /// <param name="size">The side of a symbol in logical pixels.</param>
    /// <param name="imageSize">The side of a picture or logo, and of the rounded square behind either.</param>
    /// <param name="alwaysBadge">Puts every icon on a rounded square, so different ones beside each other have one size.</param>
    /// <param name="badgesSymbols">Puts a symbol on a rounded square, so it is as large as the logos in other rows.</param>
    public IconImage(AssetStore assets, Appearance appearance, int size, int imageSize, bool alwaysBadge = false, bool badgesSymbols = false)
    {
        this.assets = assets;
        this.appearance = appearance;
        this.size = size;
        this.imageSize = imageSize;
        this.alwaysBadge = alwaysBadge;
        this.badgesSymbols = badgesSymbols;
        frame.Append(image);
        frame.Append(monogram);
        monogram.AddCssClass("omn-monogram");
        monogram.SetHexpand(true);
        monogram.SetAccessibleHidden();
        frame.SetHalign(Gtk.Align.Center);
        frame.SetValign(Gtk.Align.Center);
        frame.SetVisible(false);
        frame.SetHexpand(false);
        image.SetHexpand(true);
        image.SetHalign(Gtk.Align.Center);
        image.SetValign(Gtk.Align.Center);
        image.SetAccessibleHidden();
        appearance.Changed += Draw;
        frame.OnNotify += (_, change) =>
        {
            if (change.Pspec.GetName() == "scale-factor") Draw();
        };
    }

    public Gtk.Widget Widget => frame;

    public static IconImage ForRow(Views.Kit kit) => new(kit.Assets, kit.Appearance, 16, 28, badgesSymbols: true);

    /// <param name="next">Nothing hides the icon and leaves no gap.</param>
    public void Show(Icon? next)
    {
        if (icon == next && drawnOnce) return;
        drawnOnce = true;
        icon = next;
        Draw();
    }

    public void Show(SymbolName? symbol) => Show(symbol is { } name ? new Icon { Symbol = name } : null);

    public void Resize(int symbol, int image)
    {
        size = symbol;
        imageSize = image;
        Draw();
    }

    public void Dispose() => appearance.Changed -= Draw;

    private void Draw()
    {
        foreach (string name in colorClasses)
        {
            frame.RemoveCssClass(name);
            image.RemoveCssClass(name);
        }

        colorClasses.Clear();
        frame.SetVisible(icon is not null);
        bool numbered = icon is { Monogram: not null, Tint: not null };
        frame.SetClass("omn-avatar", icon?.Monogram is not null && !numbered);
        frame.SetClass("omn-number", numbered);
        frame.SetTint(numbered ? icon!.Tint : null);
        monogram.SetVisible(icon?.Monogram is not null);
        image.SetVisible(icon?.Monogram is null);
        LeaveNoGap();
        if (icon is null) return;

        image.SetTint(icon.Tint);
        bool badge = icon.Tint is null && icon.Tile != true && (alwaysBadge || icon.Badge == true || icon.Background is not null || (badgesSymbols && icon.Asset is null));
        frame.SetClass("omn-icon-badge", badge);
        frame.SetClass("omn-icon-tile", icon.Tile == true);
        frame.SetOverflow(icon.Tile == true ? Gtk.Overflow.Hidden : Gtk.Overflow.Visible);
        frame.SetClass("omn-icon-badge-large", (badge || icon.Tile == true) && imageSize >= 40 && icon.Monogram is null);
        // A logo without a square takes the same room as one with, so the titles beside them line up.
        int side = badge || numbered || icon.Asset is not null ? imageSize : -1;
        frame.SetSizeRequest(side, side);
        if (icon.Tile != true && (appearance.Dark ? icon.DarkBackground ?? icon.Background : icon.Background) is { } background) Paint(frame, "background-color", background);

        if (icon.Monogram is { } letters)
        {
            monogram.SetText(letters);
            monogram.SetClass("omn-monogram-large", imageSize >= 40);
            return;
        }

        int drawn = badge && icon.Tile != true ? imageSize * 7 / 10 : imageSize;
        if ((appearance.Dark ? icon.DarkAsset ?? icon.Asset : icon.Asset) is { } id && assets.Find(id) is { } asset
            && Textures.Load(asset, drawn * Math.Max(1, frame.GetScaleFactor()), icon.Template == true ? icon.Color ?? SurroundingColor() : null) is { } texture)
        {
            image.SetPixelSize(drawn);
            image.SetFromPaintable(texture);
            return;
        }

        image.SetPixelSize(badge ? imageSize / 2 : size);
        image.SetFromIconName(Symbols.NameOf(icon.Symbol ?? SymbolName.Source));
        // A symbol on a pale square of its own would disappear in the dark theme's white.
        if (icon.Color is { } color) Paint(image, "color", color);
        else if (icon.Background is not null) Paint(image, "color", $"#{Palette.Ink.Light:x6}");
    }

    /// <summary>A row keeps a gap for the place before its title even when nothing in it shows.</summary>
    private void LeaveNoGap()
    {
        if (frame.GetParent() is not { } place) return;
        // A row that opens keeps a box of its own inside the usual one.
        if (place.GetParent() is { } outer && outer.HasCssClass("prefixes"))
        {
            HideWhenEmpty(place);
            HideWhenEmpty(outer);
        }
        else if (place.HasCssClass("prefixes")) HideWhenEmpty(place);
    }

    private static void HideWhenEmpty(Gtk.Widget place)
    {
        bool shows = false;
        for (Gtk.Widget? child = place.GetFirstChild(); child is not null; child = child.GetNextSibling()) shows |= child.GetVisible();
        place.SetVisible(shows);
    }

    private void Paint(Gtk.Widget widget, string property, string color)
    {
        string name = appearance.ClassFor(property, color);
        widget.AddCssClass(name);
        colorClasses.Add(name);
    }

    private string SurroundingColor() => appearance.ColorOf("palette_ink");
}

/// <summary>A state: a capsule with an icon and words, or the icon alone. Never colour alone.</summary>
internal sealed class StatusMark
{
    private const int CapsuleIcon = 13;
    private static readonly string[] ToneClasses = ["success", "accent", "warning", "error", "dim-label"];
    private readonly Gtk.Image image = Gtk.Image.New();
    private readonly Gtk.Spinner spinner = Gtk.Spinner.New();
    private readonly Gtk.Label label = Gtk.Label.New(null);
    private readonly bool showsLabel;
    private readonly int size;

    public StatusMark(bool showsLabel = true, int size = 16)
    {
        this.showsLabel = showsLabel;
        Widget = Gtk.Box.New(Gtk.Orientation.Horizontal, 5);
        Widget.SetHalign(Gtk.Align.Center);
        Widget.SetValign(Gtk.Align.Center);
        Widget.Append(image);
        Widget.Append(spinner);
        Widget.Append(label);
        Widget.SetVisible(false);
        this.size = size;
        label.SetEllipsize(Pango.EllipsizeMode.End);
    }

    public Gtk.Box Widget { get; }

    /// <summary>Shows all of the words, whatever room that takes from what is beside them.</summary>
    public void KeepWhole(bool whole) =>
        label.SetEllipsize(whole ? Pango.EllipsizeMode.None : Pango.EllipsizeMode.End);

    /// <summary>Lets the words take a second line where one is too short for them.</summary>
    public void AllowTwoLines()
    {
        label.SetWrap(true);
        // A label that wraps otherwise asks for less room than its words need, and wraps beside empty space.
        label.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
        label.SetLines(2);
        label.SetXalign(0);
    }

    /// <summary>Shows a symbol in the accent colour in place of the sign of a state.</summary>
    public void Show(SymbolName symbol)
    {
        Widget.SetVisible(true);
        spinner.SetSpinning(false);
        spinner.SetVisible(false);
        label.SetVisible(false);
        image.SetVisible(true);
        image.SetFromIconName(Symbols.NameOf(symbol));
        image.SetPixelSize(size);
        image.SetOneClass(ToneClasses, "accent");
        image.SetAccessibleHidden();
    }

    /// <param name="signed">Draws the sign of the state beside its words.</param>
    public void Show(Status? status, bool signed = true)
    {
        Widget.SetVisible(status is not null);
        spinner.SetSpinning(status?.Kind == StatusKind.Working);
        if (status is null) return;
        string? name = Symbols.NameOf(status.Kind);
        image.SetVisible(name is not null && signed);
        if (name is not null) image.SetFromIconName(name);
        image.SetOneClass(ToneClasses, Symbols.ToneClass(status.Kind));
        spinner.SetVisible(name is null && signed);
        string words = status.Label ?? Symbols.Describe(status.Kind);
        bool written = showsLabel && status.Label is not null;
        label.SetVisible(written);
        label.SetText(words);
        Widget.SetClass("omn-capsule", written);
        Widget.SetGround(written ? status.Kind : null);
        int side = written ? CapsuleIcon : size;
        image.SetPixelSize(side);
        spinner.SetSizeRequest(side, side);
        Widget.SetTooltipText(written ? null : words);
        Gtk.Widget speaker = name is null ? spinner : image;
        speaker.SetAccessibleLabel(words);
    }
}

/// <summary>A small spinner that takes no room while nothing is under way.</summary>
internal sealed class BusyMark
{
    public BusyMark(int size = 16)
    {
        Widget = Gtk.Spinner.New();
        Widget.SetSizeRequest(size, size);
        Widget.SetValign(Gtk.Align.Center);
        Widget.SetVisible(false);
        Widget.SetAccessibleLabel("Working");
    }

    public Gtk.Spinner Widget { get; }

    public void Show(bool busy)
    {
        Widget.SetVisible(busy);
        Widget.SetSpinning(busy);
    }
}
