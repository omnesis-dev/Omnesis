// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>Whether this computer stays awake while its owner is away.</summary>
internal static class Power
{
    private const string Supplies = "/sys/class/power_supply";
    private const string Schema = "org.gnome.settings-daemon.plugins.power";
    private const string PluggedInAction = "sleep-inactive-ac-type";
    private const string PluggedInDelay = "sleep-inactive-ac-timeout";

    public static bool HasBattery() =>
        Directory.Exists(Supplies) && Directory.EnumerateDirectories(Supplies).Any(supply =>
            // A wireless mouse has a battery as well, which says so in its scope.
            ReadLine(supply, "type") == "Battery" && ReadLine(supply, "scope") != "Device");

    /// <returns>Null on a desktop that keeps this setting somewhere else.</returns>
    public static bool? SleepsPluggedIn()
    {
        if (Gio.Functions.SettingsSchemaSourceGetDefault()?.Lookup(Schema, true) is not { } schema || !schema.HasKey(PluggedInAction)) return null;
        Gio.Settings settings = Gio.Settings.New(Schema);
        return settings.GetString(PluggedInAction) != "nothing" && settings.GetInt(PluggedInDelay) > 0;
    }

    private static string? ReadLine(string supply, string name)
    {
        string file = Path.Combine(supply, name);
        return File.Exists(file) ? File.ReadAllText(file).Trim() : null;
    }
}
