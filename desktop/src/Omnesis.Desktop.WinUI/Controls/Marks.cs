// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Xaml.Automation;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>A small ring that takes no room while nothing is under way.</summary>
internal sealed class BusyMark
{
    public BusyMark(double size = 16)
    {
        Element = new ProgressRing { Width = size, Height = size, MinWidth = 0, MinHeight = 0, IsActive = false, VerticalAlignment = VerticalAlignment.Center };
        AutomationProperties.SetName(Element, "Working");
        Element.Show(false);
    }

    public ProgressRing Element { get; }

    public void Show(bool busy)
    {
        Element.IsActive = busy;
        Element.Show(busy);
    }
}

/// <summary>A state as an icon, or as a tinted capsule with an icon and a word. Never colour alone.</summary>
internal sealed class StatusMark
{
    private readonly FontIcon icon;
    private readonly FontIcon sign;
    private readonly double size;
    private readonly BusyMark busy;
    private readonly TextBlock label = Look.NewText("CaptionTextBlockStyle", wrap: false);
    private readonly bool showsLabel;

    /// <param name="size">The side of a sign that stands without words.</param>
    public StatusMark(bool showsLabel = true, double size = 16)
    {
        if (showsLabel) size = 14;
        this.size = size;
        this.showsLabel = showsLabel;
        icon = Symbols.NewIcon("", size);
        sign = Symbols.NewIcon("", size);
        AutomationProperties.SetAccessibilityView(sign, Microsoft.UI.Xaml.Automation.Peers.AccessibilityView.Raw);
        sign.HorizontalAlignment = HorizontalAlignment.Center;
        sign.VerticalAlignment = VerticalAlignment.Center;
        sign.Wear(null, ("Foreground", "CardBackgroundFillColorDefaultBrush"));
        Grid mark = new();
        mark.Children.Add(icon);
        mark.Children.Add(sign);
        busy = new BusyMark(size);
        label.VerticalAlignment = VerticalAlignment.Center;
        StackPanel content = new() { Orientation = Orientation.Horizontal, Spacing = 6 };
        content.Children.Add(mark);
        content.Children.Add(busy.Element);
        content.Children.Add(label);
        Element.Child = content;
        Element.Show(false);
    }

    public Border Element { get; } = new() { HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center };

    /// <summary>Shows a symbol in the accent colour in place of the sign of a state.</summary>
    public void Show(SymbolName symbol)
    {
        Element.Show(true);
        busy.Show(false);
        label.Show(false);
        icon.Show(true);
        sign.Show(false);
        icon.Glyph = Symbols.GlyphOf(symbol);
        icon.Wear(null, ("Foreground", Look.ColorOf(TextTone.Accent)!));
        AutomationProperties.SetName(icon, "");
    }

    /// <param name="signed">Draws the sign of the state beside its words.</param>
    public void Show(Status? status, bool signed = true)
    {
        Element.Show(status is not null);
        if (status is null)
        {
            busy.Show(false);
            return;
        }

        (string Glyph, string? Sign)? drawn = Symbols.GlyphOf(status.Kind);
        string? glyph = drawn?.Glyph;
        icon.Show(glyph is not null && signed);
        if (glyph is not null) icon.Glyph = glyph;
        sign.Show(drawn?.Sign is not null && signed);
        sign.Glyph = drawn?.Sign ?? "";
        sign.FontSize = size * Symbols.ScaleOf(status.Kind);
        icon.Wear(null, ("Foreground", Look.ColorOf(Symbols.ToneOf(status.Kind))!));
        busy.Show(glyph is null && signed);
        string words = status.Label ?? Symbols.Describe(status.Kind);
        bool written = showsLabel && status.Label is not null;
        label.Show(written ? words : null);
        label.Wear("CaptionTextBlockStyle", ("Foreground", Symbols.WordsOf(status.Kind)));
        label.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
        if (written) Element.Wear(null, ("Background", Symbols.TileOf(status.Kind)));
        else Element.ClearValue(FrameworkElement.StyleProperty);
        Element.CornerRadius = new CornerRadius(written ? 12 : 0);
        Element.Padding = written ? new Thickness(signed ? 6 : 10, 3, 10, 4) : default;
        ToolTipService.SetToolTip(Element, written ? null : words);
        AutomationProperties.SetName(glyph is null ? busy.Element : icon, words);
    }
}

/// <summary>A short label in a small capsule. Hidden while it has no text.</summary>
internal sealed class BadgeLabel
{
    private readonly TextBlock label = Look.NewText("CaptionTextBlockStyle", wrap: false);

    public BadgeLabel(IconImage? icon = null)
    {
        StackPanel content = new() { Orientation = Orientation.Horizontal, Spacing = 4 };
        if (icon is not null) content.Children.Add(icon.Element);
        content.Children.Add(label);
        Element.Child = content;
        Element.Show(false);
    }

    public Border Element { get; } = new()
    {
        CornerRadius = new CornerRadius(10),
        Padding = new Thickness(8, 1, 8, 2),
        HorizontalAlignment = HorizontalAlignment.Left,
        VerticalAlignment = VerticalAlignment.Center,
        BorderThickness = new Thickness(1),
    };

    public void Show(string? text, TextTone? tone = null)
    {
        Element.Show(text is not null);
        label.Text = text ?? "";
        label.Wear("CaptionTextBlockStyle", ("Foreground", Look.WordsOf(tone ?? TextTone.Normal)));
        Element.Wear(null, ("Background", tone is null or TextTone.Normal or TextTone.Secondary or TextTone.Tertiary ? "SystemFillColorNeutralBackgroundBrush" : Look.SurfaceOf(tone)), ("BorderBrush", "CardStrokeColorDefaultBrush"));
    }
}
