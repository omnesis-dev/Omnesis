// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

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
            Gio.Functions.BusGetSync(Gio.BusType.System, null).SignalSubscribe(
                "org.freedesktop.login1", "org.freedesktop.login1.Manager", "PrepareForSleep", "/org/freedesktop/login1", null, Gio.DBusSignalFlags.None,
                (_, _, _, _, _, parameters) =>
                {
                    bool goingToSleep = parameters.GetChildValue(0).GetBoolean();
                    if (!goingToSleep) resumed();
                });
        }
        catch (GLib.GException)
        {
            // A computer without a system bus, such as a container, does not sleep either.
        }
    }
}
