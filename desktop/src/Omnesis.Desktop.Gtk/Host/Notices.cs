// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>Whether GNOME shows the notifications of this application.</summary>
internal static class Notices
{
    private const string Schema = "org.gnome.desktop.notifications.application";

    /// <summary>GNOME keeps the settings of dev.omnesis.Omnesis under a name of letters, digits and hyphens.</summary>
    private static readonly string SettingsPath =
        $"/org/gnome/desktop/notifications/application/{Program.AppId.ToLowerInvariant().Replace('.', '-')}/";

    /// <returns>Null on a desktop that keeps this setting somewhere else.</returns>
    public static bool? Shown()
    {
        if (Gio.Functions.SettingsSchemaSourceGetDefault()?.Lookup(Schema, true) is not { } schema || !schema.HasKey("enable")) return null;
        return Gio.Settings.NewWithPath(Schema, SettingsPath).GetBoolean("enable");
    }
}
