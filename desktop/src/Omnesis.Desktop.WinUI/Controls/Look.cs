// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Xaml.Markup;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>
/// Looks that name the resources of the system's theme. A style with a theme resource follows light,
/// dark and high contrast by itself; a brush read in code would stay as it was.
/// </summary>
internal static class Look
{
    private const string Namespaces =
        "xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'";

    private static readonly Dictionary<string, Style> Known = [];

    public static T Resource<T>(string key) => (T)Application.Current.Resources[key];

    public static Style Named(string key) => Resource<Style>(key);

    /// <summary>Gives an element one look, made of a named style and theme resources for single properties.</summary>
    public static void Wear(this FrameworkElement element, string? basedOn, params ReadOnlySpan<(string Property, string Resource)> parts)
    {
        Type known = element.GetType();
        while (known.Namespace?.StartsWith("Microsoft.UI.Xaml", StringComparison.Ordinal) != true) known = known.BaseType!;
        string type = known.Name;
        string key = $"{type} {basedOn} {string.Join(' ', parts.ToArray())}";
        if (!Known.TryGetValue(key, out Style? style))
        {
            string start = basedOn is null ? "" : $" BasedOn='{{StaticResource {basedOn}}}'";
            string setters = string.Concat(parts.ToArray().Select(part => $"<Setter Property='{part.Property}' Value='{{ThemeResource {part.Resource}}}' />"));
            style = (Style)XamlReader.Load($"<Style {Namespaces} TargetType='{type}'{start}>{setters}</Style>");
            Known[key] = style;
        }

        if (element.Style != style) element.Style = style;
    }

    /// <summary>A piece of text in the colour of a tone, inside other text.</summary>
    public static Docs.Run NewRun(TextTone? tone) => ColorOf(tone) is not { } resource
        ? new Docs.Run()
        : (Docs.Run)XamlReader.Load($"<Run {Namespaces} Foreground='{{ThemeResource {resource}}}' />");

    public static string? ColorOf(TextTone? tone) => (tone ?? TextTone.Normal) switch
    {
        TextTone.Normal => null,
        TextTone.Secondary => "TextFillColorSecondaryBrush",
        TextTone.Tertiary => "TextFillColorTertiaryBrush",
        TextTone.Accent => "AccentTextFillColorPrimaryBrush",
        TextTone.Success => "SystemFillColorSuccessBrush",
        TextTone.Warning => "SystemFillColorCautionBrush",
        TextTone.Danger => "SystemFillColorCriticalBrush",
    };

    /// <summary>The quiet surface behind something with a tone.</summary>
    public static string SurfaceOf(TextTone? tone) => (tone ?? TextTone.Normal) switch
    {
        TextTone.Normal => "CardBackgroundFillColorDefaultBrush",
        TextTone.Secondary or TextTone.Tertiary => "CardBackgroundFillColorSecondaryBrush",
        TextTone.Accent => "SystemFillColorAttentionBackgroundBrush",
        TextTone.Success => "SystemFillColorSuccessBackgroundBrush",
        TextTone.Warning => "SystemFillColorCautionBackgroundBrush",
        TextTone.Danger => "SystemFillColorCriticalBackgroundBrush",
    };

    /// <summary>The colour of words on the surface of a tone: a little darker than its sign, to be readable there.</summary>
    public static string WordsOf(TextTone tone) => tone switch
    {
        TextTone.Normal => "TextFillColorPrimaryBrush",
        TextTone.Secondary or TextTone.Tertiary => "TextFillColorSecondaryBrush",
        TextTone.Accent => "OmnesisAccentWordsBrush",
        TextTone.Success => "OmnesisSuccessWordsBrush",
        TextTone.Warning => "OmnesisWarningWordsBrush",
        TextTone.Danger => "OmnesisDangerWordsBrush",
    };

    /// <summary>A step of the Fluent type ramp in the colour of a tone.</summary>
    public static T Type<T>(this T text, string ramp, TextTone? tone = null)
        where T : FrameworkElement
    {
        if (ColorOf(tone) is { } resource) text.Wear(ramp, ("Foreground", resource));
        else text.Wear(ramp);
        return text;
    }

    public static TextBlock NewText(string ramp, TextTone? tone = null, bool wrap = true, int maxLines = 0)
    {
        TextBlock text = new()
        {
            TextWrapping = wrap ? TextWrapping.Wrap : TextWrapping.NoWrap,
            TextTrimming = wrap && maxLines == 0 ? TextTrimming.None : TextTrimming.CharacterEllipsis,
            MaxLines = maxLines,
        };
        return text.Type(ramp, tone);
    }

    public static void Show(this TextBlock text, string? words)
    {
        text.Visibility = Visible(!string.IsNullOrEmpty(words));
        text.Text = words ?? "";
    }

    public static Visibility Visible(bool visible) => visible ? Visibility.Visible : Visibility.Collapsed;

    public static void Show(this UIElement element, bool visible) => element.Visibility = Visible(visible);

    /// <summary>The colour the theme of this element gives a resource now, for the few places that take a brush only.</summary>
    public static Brush BrushOf(this FrameworkElement element, string key)
    {
        Border probe = new() { RequestedTheme = element.ActualTheme };
        probe.Wear(null, ("Background", key));
        return probe.Background;
    }

    /// <summary>Holds content that has to be turned off as a whole.</summary>
    public static ContentControl NewHolder(UIElement? content = null) => new()
    {
        Content = content,
        IsTabStop = false,
        HorizontalAlignment = HorizontalAlignment.Stretch,
        HorizontalContentAlignment = HorizontalAlignment.Stretch,
        VerticalContentAlignment = VerticalAlignment.Stretch,
    };

    /// <summary>The mark of Omnesis in its own blue.</summary>
    public static Viewbox NewMark(double size, string brush = "OmnesisBrandBrush")
    {
        PathIcon icon = (PathIcon)XamlReader.Load(
            $"<PathIcon {Namespaces} Width='1000' Height='1000' Data='{Resource<string>("OmnesisMark")}' Foreground='{{ThemeResource {brush}}}' />");
        return new Viewbox { Width = size, Height = size, Child = icon };
    }
}
