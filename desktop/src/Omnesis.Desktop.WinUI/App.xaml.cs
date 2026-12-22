// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.WinUI.Controls;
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

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        IList<ResourceDictionary> resources = Resources.MergedDictionaries;
        ResourceDictionary colors = Load("Theme");
        PaletteTheme.Paint(resources[0], colors);
        resources.Add(colors);
        // The styles name the colors, so they come after them.
        resources.Add(Load("Controls"));
        application.Begin();
    }

    private static ResourceDictionary Load(string name) => new() { Source = new Uri($"ms-appx:///Styles/{name}.xaml") };
}
