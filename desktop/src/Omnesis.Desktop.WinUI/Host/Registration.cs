// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.Win32;
using Microsoft.Windows.AppLifecycle;
using Microsoft.Windows.AppNotifications;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>What Windows has to know about an application that is a plain folder: its links and whether it starts at sign-in.</summary>
internal static class Registration
{
    private const string Name = "Omnesis";
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    // Here Windows keeps what the owner chose on its page for apps at sign-in. Only the owner changes it.
    private const string ApprovalKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    private static string Program => Environment.ProcessPath!;

    /// <summary>Points links and the taskbar at the place the application runs from now.</summary>
    public static void Refresh()
    {
        ActivationRegistrationManager.RegisterForProtocolActivation("omnesis", $"{Program},0", Name, Program);
        if (Registry.CurrentUser.OpenSubKey(RunKey)?.GetValue(Name) is not null) WriteRunKey();
        JumpList.Show();
    }

    /// <summary>Forgets all of it, for an application about to be deleted. Entries of a copy in another folder stay.</summary>
    /// <returns>Whether everything is gone.</returns>
    public static bool Remove()
    {
        bool complete = true;
        Try(() => ActivationRegistrationManager.UnregisterForProtocolActivation("omnesis", Program));
        Try(RemoveRunKey);
        Try(JumpList.Remove);
        Try(() =>
        {
            if (AppNotificationManager.IsSupported()) AppNotificationManager.Default.UnregisterAll();
        });
        return complete;

        // One part Windows refuses must not keep the others.
        void Try(Action part)
        {
            try
            {
                part();
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error.Message);
                complete = false;
            }
        }
    }

    /// <summary>Whether Windows will start the application, which the owner can have turned off on Windows' own page.</summary>
    public static bool OpensAtLogin()
    {
        using RegistryKey? run = Registry.CurrentUser.OpenSubKey(RunKey);
        if (run?.GetValue(Name) is null) return false;
        using RegistryKey? approval = Registry.CurrentUser.OpenSubKey(ApprovalKey);
        // An odd first byte means that the owner turned it off.
        return approval?.GetValue(Name) is not byte[] { Length: > 0 } state || (state[0] & 1) == 0;
    }

    /// <summary>Asks Windows to start the application. An application the owner turned off there stays off.</summary>
    public static void SetOpensAtLogin(bool enabled)
    {
        if (enabled)
        {
            WriteRunKey();
            return;
        }

        using RegistryKey run = Registry.CurrentUser.CreateSubKey(RunKey);
        run.DeleteValue(Name, throwOnMissingValue: false);
    }

    private static void RemoveRunKey()
    {
        using RegistryKey? run = Registry.CurrentUser.OpenSubKey(RunKey, writable: true);
        if (run?.GetValue(Name) is not string line || !line.StartsWith($"\"{Program}\"", StringComparison.OrdinalIgnoreCase)) return;
        run.DeleteValue(Name);
        using RegistryKey? approval = Registry.CurrentUser.OpenSubKey(ApprovalKey, writable: true);
        approval?.DeleteValue(Name, throwOnMissingValue: false);
    }

    private static void WriteRunKey()
    {
        using RegistryKey run = Registry.CurrentUser.CreateSubKey(RunKey);
        run.SetValue(Name, $"\"{Program}\" {WinUI.Program.BackgroundArgument}");
    }
}
