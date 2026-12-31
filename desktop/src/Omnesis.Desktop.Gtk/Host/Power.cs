// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Host;

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>Whether this computer stays awake while its owner is away.</summary>
internal static class Power
{
    private const string Supplies = "/sys/class/power_supply";
    private const string Schema = "org.gnome.settings-daemon.plugins.power";
    private const string PluggedInAction = "sleep-inactive-ac-type";
    private const string PluggedInDelay = "sleep-inactive-ac-timeout";

    public static bool HasBattery() => Read().Any(supply => supply.PowersTheComputer);

    /// <returns>Null when Linux does not say.</returns>
    public static bool? OnBattery() => BatteryPower.InUse(Read());

    /// <returns>Null on a desktop that keeps this setting somewhere else.</returns>
    public static bool? SleepsPluggedIn()
    {
        if (Gio.Functions.SettingsSchemaSourceGetDefault()?.Lookup(Schema, true) is not { } schema || !schema.HasKey(PluggedInAction)) return null;
        Gio.Settings settings = Gio.Settings.New(Schema);
        return settings.GetString(PluggedInAction) != "nothing" && settings.GetInt(PluggedInDelay) > 0;
    }

    private static BatteryPower.Supply[] Read() => !Directory.Exists(Supplies)
        ? []
        : [.. Directory.EnumerateDirectories(Supplies).Select(supply => new BatteryPower.Supply(
            ReadLine(supply, "type"), ReadLine(supply, "scope"), ReadLine(supply, "status"), ReadLine(supply, "online")))];

    private static string? ReadLine(string supply, string name)
    {
        try
        {
            return File.ReadAllText(Path.Combine(supply, name)).Trim();
        }
        catch (IOException)
        {
            // Not every supply has every file, and a driver can refuse to answer.
            return null;
        }
    }
}
