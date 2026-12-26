// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Xaml.Automation;
using Omnesis.Desktop.WinUI.Views;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>A button that copies and says so with a check mark.</summary>
internal sealed class CopyButton
{
    private static readonly TimeSpan ConfirmationTime = TimeSpan.FromSeconds(1.5);
    private readonly FontIcon icon = Symbols.NewIcon(SymbolName.Copy, 14);

    public CopyButton(Action copy)
    {
        Action? forget = null;
        Element = new Button { Content = icon, Width = 32, Height = 32, Padding = new Thickness(0), VerticalAlignment = VerticalAlignment.Top };
        Element.Wear("SubtleButtonStyle");
        AutomationProperties.SetName(Element, "Copy");
        ToolTipService.SetToolTip(Element, "Copy");
        Element.Click += (_, _) =>
        {
            copy();
            icon.Glyph = Symbols.GlyphOf(SymbolName.Check);
            forget?.Invoke();
            forget = Kit.After(ConfirmationTime, () => icon.Glyph = Symbols.GlyphOf(SymbolName.Copy));
        };
    }

    public Button Element { get; }
}

/// <summary>Exact text on a surface of its own, with a button to copy it.</summary>
internal sealed class CodeCard
{
    private readonly TextBlock text = new() { IsTextSelectionEnabled = true, VerticalAlignment = VerticalAlignment.Center };
    private readonly TextBlock language = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly ScrollViewer scroller = new() { VerticalScrollMode = ScrollMode.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled };

    public CodeCard(Action<string> copy)
    {
        Copy = new CopyButton(() => copy(text.Text));
        text.Type("BodyTextBlockStyle");
        text.FontFamily = Look.Resource<FontFamily>("OmnesisMonospace");
        text.FontSize = 13;
        scroller.Content = text;
        StackPanel words = new() { Spacing = 4, Padding = new Thickness(0, 6, 0, 6), VerticalAlignment = VerticalAlignment.Center };
        words.Children.Add(language);
        words.Children.Add(scroller);
        Grid grid = new() { ColumnSpacing = 8 };
        grid.ColumnDefinitions.Add(new ColumnDefinition());
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(Copy.Element, 1);
        grid.Children.Add(words);
        grid.Children.Add(Copy.Element);
        Element.Child = grid;
        Element.Wear(null, ("Background", "CardBackgroundFillColorSecondaryBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));
    }

    public Border Element { get; } = new() { CornerRadius = new CornerRadius(4), BorderThickness = new Thickness(1), Padding = new Thickness(12, 4, 4, 4) };

    public CopyButton Copy { get; }

    /// <summary>Draws the text large and spaced, to be read next to another screen.</summary>
    public void Compare(bool compares)
    {
        text.FontSize = compares ? 24 : 13;
        text.CharacterSpacing = compares ? 120 : 0;
        text.TextAlignment = compares ? TextAlignment.Center : TextAlignment.Left;
    }

    public void Show(string next, string? name, bool copyable, bool wrap)
    {
        if (text.Text != next) text.Text = next;
        language.Show(name);
        Copy.Element.Show(copyable);
        text.TextWrapping = wrap ? TextWrapping.Wrap : TextWrapping.NoWrap;
        scroller.HorizontalScrollMode = wrap ? ScrollMode.Disabled : ScrollMode.Auto;
        scroller.HorizontalScrollBarVisibility = wrap ? ScrollBarVisibility.Disabled : ScrollBarVisibility.Auto;
    }
}
