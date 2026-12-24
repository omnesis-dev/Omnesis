// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using System.Reflection;
using System.Text;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Application;

/// <summary>The style sheets, the icons and the toolkit's settings.</summary>
internal static class Look
{
    // The first release whose style sheets have variables; an older one warns about them.
    private const uint VariablesSince = 16;

    public static string IconFolder => Path.Combine(AppContext.BaseDirectory, "icons");

    /// <summary>Call this first: whatever else follows the theme then finds the colours already changed.</summary>
    public static void Load()
    {
        Gdk.Display display = Gdk.Display.GetDefault()!;
        Gtk.CssProvider style = Gtk.CssProvider.New();
        Adw.StyleManager manager = Adw.StyleManager.GetDefault();
        Draw();
        manager.OnNotify += (_, change) =>
        {
            if (change.Pspec.GetName() is "dark" or "high-contrast") Draw();
        };
        Gtk.StyleContext.AddProviderForDisplay(display, style, Gtk.Constants.STYLE_PROVIDER_PRIORITY_APPLICATION);
        Gtk.IconTheme.GetForDisplay(display).AddSearchPath(IconFolder);
        Gtk.Window.SetDefaultIconName(Program.AppId);
        // Text that can be selected would otherwise turn blue whenever Tab reaches it.
        Gtk.Settings.GetForDisplay(display).GtkLabelSelectOnFocus = false;

        void Draw() => style.LoadFromString(StyleSheet(manager.GetDark(), manager.GetHighContrast(), Gtk.Functions.GetMinorVersion() >= VariablesSince));
    }

    public static string StyleSheet(bool dark, bool highContrast, bool variables) => string.Concat(
        highContrast ? Read("contrast.css") : Colors(dark) + Read("palette.css") + (variables ? Read("variables.css") : ""),
        Read("style.css"));

    public static string Read(string name)
    {
        using StreamReader reader = new(typeof(Look).Assembly.GetManifestResourceStream(name)!);
        return reader.ReadToEnd();
    }

    /// <summary>The palette as named colours: WarningSurface is @palette_warning_surface.</summary>
    private static string Colors(bool dark)
    {
        StringBuilder colors = new();
        foreach (FieldInfo field in typeof(Palette).GetFields(BindingFlags.Public | BindingFlags.Static))
        {
            PaletteColor color = (PaletteColor)field.GetValue(null)!;
            colors.Append("@define-color palette");
            foreach (char letter in field.Name)
            {
                if (char.IsUpper(letter)) colors.Append('_');
                colors.Append(char.ToLowerInvariant(letter));
            }

            colors.Append(CultureInfo.InvariantCulture, $" #{(dark ? color.Dark : color.Light):x6};\n");
        }

        return colors.ToString();
    }
}
