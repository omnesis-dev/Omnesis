// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.InteropServices;
using Omnesis.Desktop.Shared.Host;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>How this computer deals with power.</summary>
internal static partial class Power
{
    private const byte NoBattery = 128;
    private static readonly Guid SleepSettings = new("238C9FA8-0AAD-41ED-83F4-97BE242C8F20");
    private static readonly Guid SleepAfter = new("29F6C1DB-86DA-48C5-9FDB-F2B67B1F44DA");

    public static bool HasBattery() => GetSystemPowerStatus(out Supply supply) && (supply.Battery & NoBattery) == 0;

    /// <returns>Null when Windows does not say.</returns>
    public static bool? OnBattery() => GetSystemPowerStatus(out Supply supply) ? BatteryPower.InUse(supply.Line) : null;

    /// <summary>Whether the computer goes to sleep by itself while it is plugged in.</summary>
    /// <returns>Null when Windows does not say.</returns>
    public static bool? SleepsPluggedIn()
    {
        if (PowerGetActiveScheme(0, out nint scheme) != 0) return null;
        try
        {
            return PowerReadACValueIndex(0, scheme, SleepSettings, SleepAfter, out uint seconds) == 0 ? seconds > 0 : null;
        }
        finally
        {
            Marshal.FreeHGlobal(scheme);
        }
    }

    [LibraryImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetSystemPowerStatus(out Supply supply);

    [LibraryImport("powrprof.dll")]
    private static partial uint PowerGetActiveScheme(nint root, out nint scheme);

    [LibraryImport("powrprof.dll")]
    private static partial uint PowerReadACValueIndex(nint root, nint scheme, in Guid group, in Guid setting, out uint value);

    [StructLayout(LayoutKind.Sequential)]
    private struct Supply
    {
        public byte Line;
        public byte Battery;
        public byte Percent;
        public byte Saver;
        public uint Left;
        public uint Full;
    }
}
