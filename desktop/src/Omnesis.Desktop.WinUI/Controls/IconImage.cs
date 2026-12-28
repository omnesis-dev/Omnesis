// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Omnesis.Desktop.Shared.Client;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>Draws an icon of the protocol: a symbol of the system or an image, optionally on a rounded square.</summary>
internal sealed class IconImage
{
    private const int SmallestBadge = 28;
    private readonly AssetStore assets;
    private readonly bool tile;
    private readonly bool accent;
    private readonly bool bare;
    private readonly Border frame = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly FontIcon symbol = new();
    private readonly Image image = new() { Stretch = Stretch.Uniform };
    private readonly TextBlock monogram = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold };
    private Icon? icon;
    private int size;
    private int imageSize;
    private bool warns;

    /// <param name="size">The side of a symbol in logical pixels.</param>
    /// <param name="imageSize">The side of a picture or logo, and of the rounded square behind either.</param>
    /// <param name="tile">Every icon takes the room of the rounded square, and a plain symbol stands on a tinted one.</param>
    /// <param name="accent">A plain symbol has the accent colour or its tint, and no square.</param>
    /// <param name="bare">A symbol with a tint has no square, unless the icon asks for one.</param>
    public IconImage(AssetStore assets, int size, int imageSize, bool tile = false, bool accent = false, bool bare = false)
    {
        this.bare = bare;
        this.accent = accent;
        this.tile = tile;
        this.assets = assets;
        this.size = size;
        this.imageSize = imageSize;
        frame.Show(false);
        // The words beside an icon say what it means.
        foreach (UIElement part in new UIElement[] { frame, symbol, image, monogram }) AutomationProperties.SetAccessibilityView(part, AccessibilityView.Raw);
        frame.ActualThemeChanged += (_, _) => Draw();
        frame.Loaded += (_, _) =>
        {
            // Only now are the theme and the scale of the window known.
            if (icon?.Asset is not null || icon?.DarkBackground is not null) Draw();
        };
    }

    public FrameworkElement Element => frame;

    /// <summary>A plain symbol takes the colour of what cannot be taken back.</summary>
    public bool Warns
    {
        get => warns;
        set
        {
            if (warns == value) return;
            warns = value;
            Draw();
        }
    }

    /// <param name="next">Nothing hides the icon and leaves no gap.</param>
    public void Show(Icon? next)
    {
        if (icon == next && next is not null) return;
        icon = next;
        Draw();
    }

    public void Show(SymbolName? name) => Show(name is { } known ? new Icon { Symbol = known } : null);

    public void Resize(int symbolSide, int imageSide)
    {
        size = symbolSide;
        imageSize = imageSide;
        Draw();
    }

    private (string Ink, string Tile) Brushes => warns ? ("SystemFillColorCriticalBrush", "OmnesisDangerTileBrush") : Symbols.BrushesOf(icon?.Tint ?? IconTint.Accent);

    private static string InkOf(bool dark) => $"#{(dark ? Palette.Ink.Dark : Palette.Ink.Light):x6}";

    private void Draw()
    {
        frame.Show(icon is not null);
        if (icon is null) return;
        bool dark = frame.ActualTheme == ElementTheme.Dark;
        // At the size of a row's icon, a square of its own would only shrink the symbol in it.
        bool filled = icon.Tile == true;
        bool tinted = icon.Tint is not null || (tile && icon.Asset is null && icon.Background is null);
        bool coloured = tinted || (accent && icon.Asset is null && icon.Background is null);
        bool badge = filled || icon.Background is not null || (tinted && !accent && !(bare && icon.Monogram is null)) || (icon.Badge == true && !accent && imageSize >= SmallestBadge);
        frame.Width = badge || tile ? imageSize : double.NaN;
        frame.Height = badge || tile ? imageSize : double.NaN;
        frame.CornerRadius = new CornerRadius(icon.Monogram is not null ? imageSize / 2.0 : badge ? Math.Max(4, imageSize / 5.0) : 0);
        frame.ClearValue(Border.BackgroundProperty);
        if (filled) frame.ClearValue(FrameworkElement.StyleProperty);
        else if ((dark ? icon.DarkBackground ?? icon.Background : icon.Background) is { } background) frame.Background = new SolidColorBrush(Pictures.ColorFrom(background));
        else if (badge) frame.Wear(null, ("Background", tinted ? Brushes.Tile : "SystemFillColorAttentionBackgroundBrush"));
        else frame.ClearValue(FrameworkElement.StyleProperty);

        if (icon.Monogram is { } letters)
        {
            monogram.Text = letters;
            monogram.FontSize = Math.Max(10, imageSize * 0.38);
            if (icon.Tint is not null)
            {
                monogram.ClearValue(TextBlock.ForegroundProperty);
                monogram.Wear(null, ("Foreground", Brushes.Ink));
            }
            else
            {
                monogram.ClearValue(FrameworkElement.StyleProperty);
                monogram.Foreground = new SolidColorBrush(Microsoft.UI.Colors.White);
            }

            frame.Child = monogram;
            return;
        }

        int drawn = filled ? imageSize : badge ? imageSize * 7 / 10 : tile ? imageSize * 6 / 7 : imageSize;
        if (assets.Find(dark ? icon.DarkAsset ?? icon.Asset : icon.Asset) is { } asset)
        {
            double scale = frame.XamlRoot?.RasterizationScale ?? 1;
            string? ink = icon.Template == true ? icon.Color ?? InkOf(dark) : null;
            image.Width = image.Height = drawn;
            image.Source = Pictures.Load(asset, (int)Math.Ceiling(drawn * scale), ink);
            frame.Child = image;
            return;
        }

        symbol.Glyph = Symbols.GlyphOf(icon.Symbol ?? SymbolName.Source);
        symbol.FontSize = badge ? imageSize / 2.0 : size;
        // A symbol on a pale square of its own would disappear in the dark theme's white.
        string? color = icon.Color ?? (icon.Background is null ? null : InkOf(dark: false));
        symbol.ClearValue(IconElement.ForegroundProperty);
        symbol.ClearValue(FrameworkElement.StyleProperty);
        if (coloured && color is null) symbol.Wear(null, ("Foreground", Brushes.Ink));
        else if (color is not null) symbol.Foreground = new SolidColorBrush(Pictures.ColorFrom(color));
        frame.Child = symbol;
    }
}
