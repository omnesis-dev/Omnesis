// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>How the clock of the desktop tells the time.</summary>
internal static class SystemClock
{
    private const string Schema = "org.gnome.desktop.interface";
    private const string Key = "clock-format";

    /// <returns>Null on a desktop that keeps this setting somewhere else.</returns>
    public static bool? CountsTo24()
    {
        if (Gio.Functions.SettingsSchemaSourceGetDefault()?.Lookup(Schema, true) is not { } schema || !schema.HasKey(Key)) return null;
        return Gio.Settings.New(Schema).GetString(Key) == "24h";
    }
}
