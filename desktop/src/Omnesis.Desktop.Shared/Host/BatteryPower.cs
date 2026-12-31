// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Shared.Host;

/// <summary>Whether a computer draws from its battery right now, from what its system reports.</summary>
public static class BatteryPower
{
    /// <summary>One entry of /sys/class/power_supply. A file it does not have is null.</summary>
    public readonly record struct Supply(string? Type, string? Scope, string? Status, string? Online)
    {
        /// <summary>A wireless mouse has a battery as well, which says so in its scope.</summary>
        public bool PowersTheComputer => Type == "Battery" && Scope != "Device";
    }

    /// <returns>Null when Linux does not say.</returns>
    public static bool? InUse(IReadOnlyCollection<Supply> supplies)
    {
        string?[] batteries = [.. supplies.Where(supply => supply.PowersTheComputer).Select(supply => supply.Status)];
        // A weak charger can leave the battery discharging while the computer is plugged in.
        if (batteries.Length == 0 || supplies.Any(supply => supply is { Type: not "Battery", Scope: not "Device", Online: "1" })) return false;
        if (batteries.Contains("Discharging")) return true;
        return batteries.Any(status => status is "Charging" or "Full" or "Not charging") ? false : null;
    }

    /// <param name="line">The ACLineStatus of SYSTEM_POWER_STATUS.</param>
    /// <returns>Null when Windows does not say.</returns>
    public static bool? InUse(byte line) => line switch
    {
        0 => true,
        1 => false,
        _ => null,
    };
}
