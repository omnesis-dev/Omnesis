// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>The colours in force. Widgets follow the style sheet; formatted text and pictures ask here.</summary>
internal sealed class Appearance
{
    private readonly Adw.StyleManager manager;
    private readonly Gtk.CssProvider colors = Gtk.CssProvider.New();
    private readonly HashSet<string> knownColors = [];
    private readonly Gtk.Widget probe;

    /// <param name="probe">Any widget of the window; the theme's colours are looked up through it.</param>
    public Appearance(Gtk.Widget probe)
    {
        this.probe = probe;
        manager = Adw.StyleManager.GetDefault();
        Gtk.StyleContext.AddProviderForDisplay(probe.GetDisplay(), colors, 700);
        manager.OnNotify += (_, change) =>
        {
            if (change.Pspec.GetName() is "dark" or "high-contrast" or "accent-color") Changed?.Invoke();
        };
    }

    /// <summary>Light became dark, contrast changed, or the owner chose another accent colour.</summary>
    public event Action? Changed;

    public bool Dark => manager.GetDark();

    public void Follow(Theme theme) => manager.SetColorScheme(theme switch
    {
        Theme.System => Adw.ColorScheme.Default,
        Theme.Light => Adw.ColorScheme.ForceLight,
        Theme.Dark => Adw.ColorScheme.ForceDark,
    });

    /// <summary>The colour of a tone as #RRGGBB, or null for the surrounding text colour.</summary>
    public string? ColorOf(TextTone tone) => tone switch
    {
        TextTone.Normal or TextTone.Secondary or TextTone.Tertiary => null,
        TextTone.Accent => Lookup("accent_color"),
        TextTone.Success => Lookup("success_color"),
        TextTone.Warning => Lookup("warning_color"),
        TextTone.Danger => Lookup("error_color"),
    };

    /// <summary>A style class that sets one property to a colour chosen by the shared code.</summary>
    public string ClassFor(string property, string color)
    {
        if (!IsColor(color)) throw new ProtocolException($"{color} is not a colour.");
        string name = $"omn-{property}-{color[1..].ToLowerInvariant()}";
        if (knownColors.Add($".{name} {{ {property}: {color}; }}")) colors.LoadFromString(string.Join('\n', knownColors));
        return name;
    }

    public static bool IsColor(string value) =>
        value.Length == 7 && value[0] == '#' && value.AsSpan(1).IndexOfAnyExcept("0123456789abcdefABCDEF") < 0;

    private string? Lookup(string name)
    {
#pragma warning disable CS0612, CS0618 // GTK offers no other way to read a named colour of the theme.
        return probe.GetStyleContext().LookupColor(name, out Gdk.RGBA color)
#pragma warning restore CS0612, CS0618
            ? $"#{Channel(color.Red)}{Channel(color.Green)}{Channel(color.Blue)}"
            : null;
    }

    private static string Channel(float value) => ((int)Math.Round(Math.Clamp(value, 0, 1) * 255)).ToString("x2");
}
