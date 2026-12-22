// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.Win32;
using Microsoft.Windows.AppLifecycle;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>What Windows has to know about an application that is a plain folder: its links and whether it starts at sign-in.</summary>
internal static class Registration
{
    private const string Name = "Omnesis";
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    // Here the owner's choice in the settings of Windows is kept, whatever the first key says.
    private const string ApprovalKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    private static string Program => Environment.ProcessPath!;

    /// <summary>Points links and the taskbar at the place the application runs from now.</summary>
    public static void Refresh()
    {
        ActivationRegistrationManager.RegisterForProtocolActivation("omnesis", $"{Program},0", Name, Program);
        if (Registry.CurrentUser.OpenSubKey(RunKey)?.GetValue(Name) is not null) WriteRunKey();
        JumpList.Show();
    }

    public static bool OpensAtLogin()
    {
        using RegistryKey? run = Registry.CurrentUser.OpenSubKey(RunKey);
        if (run?.GetValue(Name) is null) return false;
        using RegistryKey? approval = Registry.CurrentUser.OpenSubKey(ApprovalKey);
        // An odd first byte means that the owner turned it off.
        return approval?.GetValue(Name) is not byte[] { Length: > 0 } state || (state[0] & 1) == 0;
    }

    public static void SetOpensAtLogin(bool enabled)
    {
        if (enabled)
        {
            WriteRunKey();
        }
        else
        {
            using RegistryKey run = Registry.CurrentUser.CreateSubKey(RunKey);
            run.DeleteValue(Name, throwOnMissingValue: false);
        }

        using RegistryKey approval = Registry.CurrentUser.CreateSubKey(ApprovalKey);
        approval.DeleteValue(Name, throwOnMissingValue: false);
    }

    private static void WriteRunKey()
    {
        using RegistryKey run = Registry.CurrentUser.CreateSubKey(RunKey);
        run.SetValue(Name, $"\"{Program}\" {WinUI.Program.BackgroundArgument}");
    }
}
