// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.WinUI.Shell;

namespace Omnesis.Desktop.WinUI;

public sealed partial class App : Microsoft.UI.Xaml.Application
{
    private readonly DesktopApplication application;

    internal App(DesktopApplication application)
    {
        this.application = application;
        InitializeComponent();
        // Omnesis keeps collecting while its window is closed.
        DispatcherShutdownMode = DispatcherShutdownMode.OnExplicitShutdown;
        Trouble.Watch(this);
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args) => application.Begin();
}
