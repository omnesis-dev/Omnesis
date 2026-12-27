// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml.Automation;
using Omnesis.Desktop.Shared.Client;
using Windows.Foundation;
using Windows.UI.ViewManagement;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>Clip a translated sheet so each frame leaves the transcript's layout alone.</summary>
internal sealed class SwingMark : IDisposable
{
    private readonly Canvas viewport = new()
    {
        Width = Swing.Side,
        Height = Swing.Side,
        HorizontalAlignment = HorizontalAlignment.Left,
        Clip = new RectangleGeometry { Rect = new Rect(0, 0, Swing.Side, Swing.Side) },
        Visibility = Visibility.Collapsed,
    };

    private readonly Image sheet = new() { Width = Swing.Side * Swing.Columns, Height = Swing.Side * Swing.Rows };
    private readonly TranslateTransform offset = new();
    private readonly DispatcherQueue queue = DispatcherQueue.GetForCurrentThread();
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromMilliseconds(Swing.FrameMilliseconds) };
    private long start;
    private bool active;

    public SwingMark()
    {
        AutomationProperties.SetName(viewport, "Working on an answer");
        viewport.Children.Add(sheet);
        sheet.RenderTransform = offset;
        viewport.Loaded += (_, _) => Start();
        viewport.Unloaded += (_, _) => Stop();
        viewport.ActualThemeChanged += (_, _) => Tint();
        timer.Tick += (_, _) => Draw();
    }

    public FrameworkElement Element => viewport;

    public void Show(bool shown)
    {
        viewport.Show(shown);
        if (shown) Start();
        else Stop();
    }

    public void Dispose() => Show(false);

    private void Start()
    {
        if (active || !viewport.IsLoaded || viewport.Visibility != Visibility.Visible) return;
        active = true;
        Motion.Settings.AnimationsEnabledChanged += FollowMotion;
        Tint();
        Animate();
    }

    private void Stop()
    {
        if (!active) return;
        active = false;
        Motion.Settings.AnimationsEnabledChanged -= FollowMotion;
        timer.Stop();
    }

    private void Tint()
    {
        if (active) sheet.Source = Pictures.Load(Swing.Sheet, Swing.Pixels * Swing.Rows, Swing.Ink(viewport.ActualTheme == ElementTheme.Dark));
    }

    private void FollowMotion(UISettings sender, UISettingsAnimationsEnabledChangedEventArgs change) =>
        queue.TryEnqueue(Animate);

    private void Animate()
    {
        if (!active) return;
        start = Environment.TickCount64;
        if (Motion.Enabled) timer.Start();
        else timer.Stop();
        Draw();
    }

    private void Draw()
    {
        (int column, int row) = Swing.Cell(Environment.TickCount64 - start, timer.IsEnabled);
        offset.X = -column * Swing.Side;
        offset.Y = -row * Swing.Side;
    }
}
