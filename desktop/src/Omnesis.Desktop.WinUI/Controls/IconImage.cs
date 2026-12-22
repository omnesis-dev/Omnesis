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
    private readonly Border frame = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly FontIcon symbol = new();
    private readonly Image image = new() { Stretch = Stretch.Uniform };
    private Icon? icon;
    private int size;
    private int imageSize;

    /// <param name="size">The side of a symbol in logical pixels.</param>
    /// <param name="imageSize">The side of a picture or logo, and of the rounded square behind either.</param>
    public IconImage(AssetStore assets, int size, int imageSize)
    {
        this.assets = assets;
        this.size = size;
        this.imageSize = imageSize;
        frame.Show(false);
        AutomationProperties.SetAccessibilityView(frame, AccessibilityView.Raw);
        frame.ActualThemeChanged += (_, _) => Draw();
        frame.Loaded += (_, _) =>
        {
            // Only now are the theme and the scale of the window known.
            if (icon?.Asset is not null) Draw();
        };
    }

    public FrameworkElement Element => frame;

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

    private static string InkOf(bool dark) => $"#{(dark ? Palette.Ink.Dark : Palette.Ink.Light):x6}";

    private void Draw()
    {
        frame.Show(icon is not null);
        if (icon is null) return;
        bool dark = frame.ActualTheme == ElementTheme.Dark;
        // At the size of a row's icon, a square of its own would only shrink the symbol in it.
        bool badge = icon.Background is not null || (icon.Badge == true && imageSize >= SmallestBadge);
        frame.Width = badge ? imageSize : double.NaN;
        frame.Height = badge ? imageSize : double.NaN;
        frame.CornerRadius = new CornerRadius(badge ? Math.Max(4, imageSize / 5.0) : 0);
        frame.ClearValue(Border.BackgroundProperty);
        if (icon.Background is { } background) frame.Background = new SolidColorBrush(Pictures.ColorFrom(background));
        else if (badge) frame.Wear(null, ("Background", "SystemFillColorAttentionBackgroundBrush"));
        else frame.ClearValue(FrameworkElement.StyleProperty);

        int drawn = badge ? imageSize * 5 / 8 : imageSize;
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
        if (color is null) symbol.ClearValue(IconElement.ForegroundProperty);
        else symbol.Foreground = new SolidColorBrush(Pictures.ColorFrom(color));
        frame.Child = symbol;
    }
}
