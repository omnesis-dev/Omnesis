// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Security.Cryptography;
using System.Text;
using Microsoft.Windows.AppNotifications;
using Microsoft.Windows.AppNotifications.Builder;
using Omnesis.Desktop.WinUI.Shell;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>Notifications in the notification centre of Windows. An administrator's session has none, so there the tray icon speaks.</summary>
internal sealed class Notifications : IDisposable
{
    private const string Argument = "notification";
    private const int LongestTag = 64;
    private readonly Tray tray;
    private readonly Action<string> answered;
    private readonly bool registered;

    public Notifications(Tray tray, Action<string> answered)
    {
        this.tray = tray;
        this.answered = answered;
        if (!AppNotificationManager.IsSupported()) return;
        try
        {
            AppNotificationManager.Default.NotificationInvoked += (_, notification) => Answer(notification);
            AppNotificationManager.Default.Register("Omnesis", new Uri(Path.Combine(Folders.Assets, "Omnesis.png")));
            registered = true;
        }
        catch (Exception error)
        {
            // The service of Windows behind this can be missing or turned off by a policy.
            Console.Error.WriteLine(error.Message);
        }
    }

    public void Answer(AppNotificationActivatedEventArgs notification)
    {
        if (notification.Arguments.TryGetValue(Argument, out string? id)) answered(id);
    }

    public void Show(Notification wanted)
    {
        if (!registered)
        {
            tray.Tell(wanted.Title, wanted.Body ?? "", () => answered(wanted.Id));
            return;
        }

        AppNotificationBuilder builder = new AppNotificationBuilder().AddArgument(Argument, wanted.Id).AddText(wanted.Title);
        if (wanted.Body is { Length: > 0 } body) builder.AddText(body);
        if (wanted.Urgent == true && AppNotificationBuilder.IsUrgentScenarioSupported()) builder.SetScenario(AppNotificationScenario.Urgent);
        AppNotification notification = builder.BuildNotification();
        notification.Tag = TagOf(wanted.Id);
        AppNotificationManager.Default.Show(notification);
    }

    public async Task Withdraw(string id)
    {
        if (registered) await AppNotificationManager.Default.RemoveByTagAsync(TagOf(id));
    }

    public void Dispose()
    {
        if (registered) AppNotificationManager.Default.Unregister();
    }

    private static string TagOf(string id) => id.Length <= LongestTag ? id : Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id)));
}
