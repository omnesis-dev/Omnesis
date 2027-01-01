// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Diagnostics;
using Microsoft.Windows.Storage.Pickers;
using Omnesis.Desktop.Shared.Host;
using Omnesis.Desktop.WinUI.Shell;
using Omnesis.Desktop.WinUI.Views;
using Windows.System;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>What the shared code asks of Windows.</summary>
internal sealed class HostCalls(DesktopApplication application, MainWindow window, Notifications notifications, Recorder recorder) : IHostCalls
{
    private static readonly string[] Installers = [".exe", ".msi", ".msix", ".msixbundle"];

    private Kit Kit => window.Kit;

    public Task OpenUrl(OpenUrlParams parameters) => SafeLink.Check(parameters.Url) is { } address
        ? Launch(new Uri(address), "No application opened the address.")
        : throw new InvalidOperationException("Omnesis does not open addresses of this kind.");

    public Task OpenPath(OpenPathParams parameters)
    {
        string path = Existing(parameters.Path);
        Start(Directory.Exists(path) ? new ProcessStartInfo(path) : new ProcessStartInfo("explorer.exe", $"/select,\"{path}\""));
        return Task.CompletedTask;
    }

    /// <summary>The installer asks for more rights itself. This process never gets them.</summary>
    public Task OpenInstaller(OpenInstallerParams parameters)
    {
        string path = Existing(parameters.Path);
        if (!Installers.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase)) throw new InvalidOperationException("The file is not an installer.");
        Start(new ProcessStartInfo(path));
        return Task.CompletedTask;
    }

    public Task CopyText(CopyTextParams parameters)
    {
        Kit.Copy(parameters.Text, parameters.Sensitive == true);
        return Task.CompletedTask;
    }

    public async Task<IReadOnlyList<string>> PickFolder(PickFolderParams parameters)
    {
        FolderPicker picker = new(window.Window.AppWindow.Id) { Title = parameters.Title };
        if (parameters.StartAt is { } start && Directory.Exists(start)) picker.SuggestedFolder = start;
        return await picker.PickSingleFolderAsync() is { } chosen ? [chosen.Path] : [];
    }

    public async Task<IReadOnlyList<string>> PickFiles(PickFilesParams parameters)
    {
        FileOpenPicker picker = new(window.Window.AppWindow.Id) { Title = parameters.Title };
        foreach (string extension in parameters.Extensions ?? []) picker.FileTypeFilter.Add($".{extension}");
        if (parameters.Multiple == true) return [.. (await picker.PickMultipleFilesAsync()).Select(chosen => chosen.Path)];
        return await picker.PickSingleFileAsync() is { } file ? [file.Path] : [];
    }

    public async Task<IReadOnlyList<string>> SaveFile(SaveFileParams parameters)
    {
        string extension = Path.GetExtension(parameters.SuggestedName);
        FileSavePicker picker = new(window.Window.AppWindow.Id) { Title = parameters.Title, SuggestedFileName = Path.GetFileNameWithoutExtension(parameters.SuggestedName) };
        // Without this the first one opens where the application was started, which can be its own folder.
        picker.SuggestedStartFolder = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        if (extension.Length > 1)
        {
            picker.FileTypeChoices.Add($"{extension[1..].ToUpperInvariant()} file", [extension]);
            picker.DefaultFileExtension = extension;
        }

        return await picker.PickSaveFileAsync() is { } chosen ? [chosen.Path] : [];
    }

    public Task Notify(NotifyParams parameters)
    {
        notifications.Show(parameters.Notification);
        return Task.CompletedTask;
    }

    public Task WithdrawNotification(WithdrawNotificationParams parameters) => notifications.Withdraw(parameters.Id);

    public Task Toast(ToastParams parameters)
    {
        Kit.Overlays.Toast(parameters.Text);
        Kit.Say(parameters.Text);
        return Task.CompletedTask;
    }

    public Task Announce(AnnounceParams parameters)
    {
        Kit.Say(parameters.Text);
        return Task.CompletedTask;
    }

    public Task PresentWindow()
    {
        application.Present();
        return Task.CompletedTask;
    }

    public Task SetTheme(SetThemeParams parameters)
    {
        window.Follow(parameters.Theme);
        return Task.CompletedTask;
    }

    public Task<ComputerState> ReadComputer() => Task.FromResult(new ComputerState
    {
        OpenAtLogin = Registration.OpensAtLogin(),
        BackgroundAtLogin = Registration.BackgroundStartsAtLogin(),
        Portable = Power.HasBattery(),
        OnBattery = Power.OnBattery(),
        Sleeps = Power.SleepsPluggedIn(),
        Notifications = notifications.Allowed(),
    });

    public Task OpenSystemSettings(OpenSystemSettingsParams parameters) => Launch(
        new Uri(parameters.Page switch
        {
            SystemSettingsPage.Power => "ms-settings:powersleep",
            SystemSettingsPage.Startup => "ms-settings:startupapps",
            SystemSettingsPage.Notifications => "ms-settings:notifications",
        }),
        "The settings of Windows did not open.");

    public Task SetOpenAtLogin(SetOpenAtLoginParams parameters)
    {
        Registration.SetOpensAtLogin(parameters.Enabled);
        return Task.CompletedTask;
    }

    public Task StartRecording()
    {
        recorder.Start(Kit.ScratchFile("Recording", "wav"));
        return Task.CompletedTask;
    }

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

    private static string Existing(string path) =>
        Path.Exists(path) ? Path.GetFullPath(path) : throw new FileNotFoundException("The file is not there any more.");

    private static async Task Launch(Uri address, string problem)
    {
        if (!await Launcher.LaunchUriAsync(address)) throw new InvalidOperationException(problem);
    }

    private static void Start(ProcessStartInfo start)
    {
        start.UseShellExecute = true;
        Process.Start(start)?.Dispose();
    }
}
