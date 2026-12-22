// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Host;

namespace Omnesis.Desktop.Gnome.Application;

/// <summary>What the computer reports: it woke up, or its network came or went.</summary>
internal static class SystemNews
{
    public static void Watch(Action resumed, Action<bool> network)
    {
        Gio.NetworkMonitor monitor = Gio.Functions.NetworkMonitorGetDefault();
        bool available = monitor.GetNetworkAvailable();
        Gio.NetworkMonitorHelper.NetworkChangedSignal.Connect(monitor, (_, _) =>
        {
            // The monitor also reports every new address and route.
            if (monitor.GetNetworkAvailable() == available) return;
            available = !available;
            network(available);
        });

        try
        {
            Bus.Listen(
                Gio.Functions.BusGetSync(Gio.BusType.System, null),
                "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "PrepareForSleep",
                values =>
                {
                    bool goingToSleep = values.GetChildValue(0).GetBoolean();
                    if (!goingToSleep) resumed();
                });
        }
        catch (GLib.GException)
        {
            // A computer without a system bus, such as a container, does not sleep either.
        }
    }
}
