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
    /// <summary>What Windows starts the application with when the owner clicks a notification of one that has ended.</summary>
    private const string StartArgument = "----AppNotificationActivated:";
    private const string Argument = "notification";
    private const int LongestTag = 64;
    private Tray? tray;
    private Action<string>? answered;
    private bool registered;
    /// <summary>What the tray icon said last, and nobody answered or took back.</summary>
    private Notification? told;

    /// <remarks>
    /// Windows hands over the clicked notification only to a registered application: one that asks what
    /// it was started for before that is ended on the spot.
    /// </remarks>
    public static Notifications ForStart(string[] arguments)
    {
        Notifications notifications = new();
        if (arguments.Any(argument => argument.StartsWith(StartArgument, StringComparison.Ordinal))) notifications.Register();
        return notifications;
    }

    /// <summary>Notifications can be shown from now on.</summary>
    public void Begin(Tray fallback, Action<string> onAnswer)
    {
        tray = fallback;
        answered = onAnswer;
        if (!registered) Register();
    }

    private void Register()
    {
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

    /// <returns>Null when Windows does not say.</returns>
    public bool? Allowed()
    {
        if (!registered) return null;
        return AppNotificationManager.Default.Setting switch
        {
            AppNotificationSetting.Enabled => true,
            AppNotificationSetting.Unsupported => null,
            _ => false,
        };
    }

    public void Answer(AppNotificationActivatedEventArgs notification)
    {
        if (notification.Arguments.TryGetValue(Argument, out string? id)) answered?.Invoke(id);
    }

    public void Show(Notification wanted)
    {
        if (!registered)
        {
            told = wanted;
            tray?.Tell(wanted.Title, wanted.Body ?? "", () =>
            {
                told = null;
                answered?.Invoke(wanted.Id);
            });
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
        if (registered)
        {
            await AppNotificationManager.Default.RemoveByTagAsync(TagOf(id));
        }
        else if (told?.Id == id)
        {
            told = null;
            tray?.Silence();
        }
    }

    public void Dispose()
    {
        if (!registered) return;
        registered = false;
        AppNotificationManager.Default.Unregister();
    }

#if AUTOMATION
    /// <summary>The icon shows one message at a time. A journey runs where there is no notification centre.</summary>
    public IReadOnlyList<Omnesis.Desktop.Shared.Automation.AutomationNotice> Shown =>
        told is { } notice ? [new(notice.Title, notice.Body ?? "")] : [];
#endif

    private static string TagOf(string id) => id.Length <= LongestTag ? id : Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id)));
}
