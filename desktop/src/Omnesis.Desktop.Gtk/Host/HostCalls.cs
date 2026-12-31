// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Application;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Host;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>What the shared code asks of the desktop.</summary>
internal sealed class HostCalls(DesktopApplication application, Kit kit, Recorder recorder) : IHostCalls
{
    public const string AutostartArgument = "--background";

    public async Task OpenUrl(OpenUrlParams parameters)
    {
        string address = SafeLink.Check(parameters.Url) ?? throw new InvalidOperationException("Omnesis does not open this kind of address.");
        if (!await Gtk.UriLauncher.New(address).LaunchAsync(Parent)) throw new InvalidOperationException("No application opened the address.");
    }

    public async Task OpenPath(OpenPathParams parameters)
    {
        Gtk.FileLauncher launcher = Gtk.FileLauncher.New(Existing(parameters.Path));
        if (Directory.Exists(parameters.Path)) await launcher.LaunchAsync(Parent);
        else await launcher.OpenContainingFolderAsync(Parent);
    }

    /// <summary>The software installer asks for the password itself. This process never gets more rights.</summary>
    public async Task OpenInstaller(OpenInstallerParams parameters)
    {
        Gio.File file = Existing(parameters.Path);
        string type = Gio.Functions.ContentTypeGuess(parameters.Path, null, out _);
        if (Gio.Functions.AppInfoGetDefaultForType(type, false) is null)
        {
            throw new InvalidOperationException("No application on this computer opens this kind of package.");
        }

        if (!await Gtk.FileLauncher.New(file).LaunchAsync(Parent)) throw new InvalidOperationException("The installer did not open.");
    }

    public Task CopyText(CopyTextParams parameters)
    {
        Gdk.Clipboard clipboard = kit.Window.GetClipboard();
        if (parameters.Sensitive == true) Native.CopySecret(clipboard, parameters.Text);
        else clipboard.SetText(parameters.Text);
        return Task.CompletedTask;
    }

    public async Task<IReadOnlyList<string>> PickFolder(PickFolderParams parameters)
    {
        Gtk.FileDialog dialog = Gtk.FileDialog.New();
        dialog.SetTitle(parameters.Title);
        // Without a folder the chooser opens on recent files, where there is no folder to pick.
        string start = Directory.Exists(parameters.StartAt) ? parameters.StartAt! : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        dialog.SetInitialFolder(Gio.FileHelper.NewForPath(start));
        return await Chosen(async () => PathOf(await dialog.SelectFolderAsync(Parent)));
    }

    public async Task<IReadOnlyList<string>> PickFiles(PickFilesParams parameters)
    {
        Gtk.FileDialog dialog = Gtk.FileDialog.New();
        dialog.SetTitle(parameters.Title);
        if (parameters.Extensions is { Count: > 0 } extensions)
        {
            Gtk.FileFilter filter = Gtk.FileFilter.New();
            filter.SetName(string.Join(", ", extensions.Select(extension => $".{extension}")));
            foreach (string extension in extensions) filter.AddSuffix(extension);
            Gio.ListStore filters = Gio.ListStore.New(Gtk.FileFilter.GetGType());
            filters.Append(filter);
            dialog.SetFilters(filters);
            dialog.SetDefaultFilter(filter);
        }

        if (parameters.Multiple != true) return await Chosen(async () => PathOf(await dialog.OpenAsync(Parent)));
        return await Chosen(async () =>
        {
            List<string> paths = [];
            if (await dialog.OpenMultipleAsync(Parent) is not { } files) return paths;
            for (uint index = 0; index < files.GetNItems(); index++) paths.AddRange(PathOf(files.GetObject(index) as Gio.File));
            return paths;
        });
    }

    public async Task<IReadOnlyList<string>> SaveFile(SaveFileParams parameters)
    {
        Gtk.FileDialog dialog = Gtk.FileDialog.New();
        dialog.SetTitle(parameters.Title);
        dialog.SetInitialName(parameters.SuggestedName);
        return await Chosen(async () => PathOf(await dialog.SaveAsync(Parent)));
    }

    public Task Notify(NotifyParams parameters)
    {
        Notification wanted = parameters.Notification;
        Gio.Notification notification = Gio.Notification.New(wanted.Title);
        if (wanted.Body is not null) notification.SetBody(wanted.Body);
        notification.SetPriority(wanted.Urgent == true ? Gio.NotificationPriority.Urgent : Gio.NotificationPriority.Normal);
        notification.SetDefaultActionAndTarget("app.notification", GLib.Variant.NewString(wanted.Id));
        application.Toolkit.SendNotification(wanted.Id, notification);
        return Task.CompletedTask;
    }

    public Task WithdrawNotification(WithdrawNotificationParams parameters)
    {
        application.Toolkit.WithdrawNotification(parameters.Id);
        return Task.CompletedTask;
    }

    public Task Toast(ToastParams parameters)
    {
        Adw.Toast toast = Adw.Toast.New(Markup.Escape(parameters.Text));
        toast.SetTimeout(3);
        kit.Toasts.AddToast(toast);
        return Task.CompletedTask;
    }

    public Task Announce(AnnounceParams parameters)
    {
        kit.Say(parameters.Text);
        return Task.CompletedTask;
    }

    public Task PresentWindow()
    {
        application.Present();
        return Task.CompletedTask;
    }

    public Task SetTheme(SetThemeParams parameters)
    {
        kit.Appearance.Follow(parameters.Theme);
        return Task.CompletedTask;
    }

    public Task<ComputerState> ReadComputer() => Task.FromResult(new ComputerState
    {
        OpenAtLogin = OpensAtLogin(),
        Portable = Power.HasBattery(),
        OnBattery = Power.OnBattery(),
        Sleeps = Power.SleepsPluggedIn(),
        Notifications = Notices.Shown(),
    });

    public Task OpenSystemSettings(OpenSystemSettingsParams parameters)
    {
        (string, string[])[] programs = parameters.Page switch
        {
            SystemSettingsPage.Power => [("gnome-control-center", ["power"])],
            // Ubuntu has a list of what starts at sign-in; GNOME itself only shows each application.
            SystemSettingsPage.Startup => [("gnome-session-properties", []), ("gnome-control-center", ["applications", Program.AppId])],
            SystemSettingsPage.Notifications => [("gnome-control-center", ["notifications"])],
        };
        foreach ((string program, string[] arguments) in programs)
        {
            try
            {
                System.Diagnostics.Process.Start(program, arguments).Dispose();
                return Task.CompletedTask;
            }
            catch (System.ComponentModel.Win32Exception)
            {
                // Not installed.
            }
        }

        throw new InvalidOperationException("This desktop has no settings that Omnesis can open.");
    }

    public Task SetOpenAtLogin(SetOpenAtLoginParams parameters)
    {
        if (!parameters.Enabled)
        {
            // Deleting a file fails when its folder was never made, which a new account's was not.
            if (File.Exists(AutostartFile)) File.Delete(AutostartFile);
            return Task.CompletedTask;
        }

        // The file outlives a removed package. TryExec makes the session pass over it then.
        Directory.CreateDirectory(Path.GetDirectoryName(AutostartFile)!);
        File.WriteAllText(AutostartFile, $"""
            [Desktop Entry]
            Type=Application
            Name=Omnesis
            Icon={Program.AppId}
            Exec="{Program.Executable}" {AutostartArgument}
            TryExec={Program.Executable}
            NoDisplay=true
            X-GNOME-UsesNotifications=true

            """);
        return Task.CompletedTask;
    }

    public Task StartRecording() => recorder.Start(kit.ScratchFile("Recording", "wav"));

    public async Task<IReadOnlyList<string>> StopRecording(StopRecordingParams parameters)
    {
        if (parameters.Discard != true) return await recorder.Stop() is { } path ? [path] : [];
        await recorder.Discard();
        return [];
    }

    public Task Relaunch()
    {
        application.Leave(startAgain: true);
        return Task.CompletedTask;
    }

    public Task Quit()
    {
        application.Leave(startAgain: false);
        return Task.CompletedTask;
    }

    /// <summary>Tools such as GNOME Tweaks keep the file and mark it, in the ways a session passes over.</summary>
    private static bool OpensAtLogin() =>
        File.Exists(AutostartFile) &&
        !File.ReadLines(AutostartFile).Any(line => line.Replace(" ", "") is "Hidden=true" or "X-GNOME-Autostart-enabled=false");

    private static string AutostartFile => Path.Combine(Folders.Config, "autostart", $"{Program.AppId}.desktop");

    private Gtk.Window? Parent => kit.Window.GetVisible() ? kit.Window : null;

    private static Gio.File Existing(string path) =>
        Path.Exists(path) ? Gio.FileHelper.NewForPath(path) : throw new FileNotFoundException("The file is not there any more.");

    private static List<string> PathOf(Gio.File? file) => file?.GetPath() is { } path ? [path] : [];

    /// <summary>The chooser reports a cancelled choice as an error.</summary>
    private static async Task<IReadOnlyList<string>> Chosen(Func<Task<List<string>>> ask)
    {
        try
        {
            return await ask();
        }
        catch (GLib.GException error) when (error.Message.Contains("ismissed", StringComparison.Ordinal) || error.Message.Contains("ancelled", StringComparison.Ordinal))
        {
            return [];
        }
    }
}
