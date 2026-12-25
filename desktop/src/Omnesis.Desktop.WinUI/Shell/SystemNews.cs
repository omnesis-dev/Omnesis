// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.Windows.System.Power;
using Windows.Networking.Connectivity;

namespace Omnesis.Desktop.WinUI.Shell;

/// <summary>What the computer tells every application: it woke up, or the network came or went.</summary>
internal static class SystemNews
{
    /// <param name="post">Runs work on the interface thread, because this news arrives on others.</param>
    public static void Watch(Action resumed, Action<bool> network, Action<Action> post)
    {
        PowerManager.SystemSuspendStatusChanged += (_, _) =>
        {
            if (PowerManager.SystemSuspendStatus is SystemSuspendStatus.AutoResume or SystemSuspendStatus.ManualResume) post(resumed);
        };
        bool available = IsOnline();
        NetworkInformation.NetworkStatusChanged += _ =>
        {
            bool now = IsOnline();
            post(() =>
            {
                if (available == now) return;
                available = now;
                network(now);
            });
        };
    }

    private static bool IsOnline() =>
        NetworkInformation.GetInternetConnectionProfile()?.GetNetworkConnectivityLevel() is { } level and not NetworkConnectivityLevel.None;
}
