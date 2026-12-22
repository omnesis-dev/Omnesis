// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Application;

/// <summary>The style sheet, the icons and the toolkit's settings.</summary>
internal static class Look
{
    public static string IconFolder => Path.Combine(AppContext.BaseDirectory, "icons");

    public static void Load()
    {
        Gdk.Display display = Gdk.Display.GetDefault()!;
        Gtk.CssProvider style = Gtk.CssProvider.New();
        style.LoadFromString(Read("style.css"));
        Gtk.StyleContext.AddProviderForDisplay(display, style, Gtk.Constants.STYLE_PROVIDER_PRIORITY_APPLICATION);
        Gtk.IconTheme.GetForDisplay(display).AddSearchPath(IconFolder);
        Gtk.Window.SetDefaultIconName(Program.AppId);
        // Text that can be selected would otherwise turn blue whenever Tab reaches it.
        Gtk.Settings.GetForDisplay(display).GtkLabelSelectOnFocus = false;
    }

    public static string Read(string name)
    {
        using StreamReader reader = new(typeof(Look).Assembly.GetManifestResourceStream(name)!);
        return reader.ReadToEnd();
    }
}
