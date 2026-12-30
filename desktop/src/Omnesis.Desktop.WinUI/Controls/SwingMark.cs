// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.InteropServices.WindowsRuntime;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Media.Imaging;
using Omnesis.Desktop.Shared.Client;
using Windows.Storage.Streams;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>Only the current tile enters the visual tree. Reuse it across answers and across loops.</summary>
internal sealed class SwingMark : IDisposable
{
    private static readonly Lazy<byte[]> Mask = new(LoadMask);
    private static readonly Dictionary<(int Column, int Row, bool Dark), WriteableBitmap> Frames = [];
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromMilliseconds(Swing.FrameMilliseconds) };
    private long start;
    private bool active;

    public SwingMark(double side = Swing.Side)
    {
        Element.Width = Element.Height = side;
        AutomationProperties.SetName(Element, "Working on an answer");
        Element.Loaded += (_, _) => Start();
        Element.Unloaded += (_, _) => Stop();
        Element.ActualThemeChanged += (_, _) => Draw();
        timer.Tick += (_, _) => Draw();
    }

    public Image Element { get; } = new()
    {
        HorizontalAlignment = HorizontalAlignment.Left,
        Visibility = Visibility.Collapsed,
    };

    public void Show(bool shown)
    {
        Element.Show(shown);
        if (shown) Start();
        else Stop();
    }

    public void Dispose() => Stop();

    private void Start()
    {
        if (active || !Element.IsLoaded || Element.Visibility != Visibility.Visible) return;
        active = true;
        start = Environment.TickCount64;
        Draw();
    }

    private void Stop()
    {
        active = false;
        timer.Stop();
    }

    private void Draw()
    {
        if (!active) return;
        bool animated = Motion.Enabled;
        if (animated && !timer.IsEnabled) timer.Start();
        if (!animated) timer.Stop();
        (int column, int row) = Swing.Cell(Environment.TickCount64 - start, animated);
        bool dark = Element.ActualTheme == ElementTheme.Dark;
        if (!Frames.TryGetValue((column, row, dark), out WriteableBitmap? frame))
        {
            frame = Tile(column, row, dark);
            Frames.Add((column, row, dark), frame);
        }

        Element.Source = frame;
    }

    private static byte[] LoadMask()
    {
        using MemoryStream data = new(Swing.Sheet.Data);
        using IRandomAccessStream stream = data.AsRandomAccessStream();
        WriteableBitmap sheet = new(Swing.Pixels * Swing.Columns, Swing.Pixels * Swing.Rows);
        sheet.SetSource(stream);
        return sheet.PixelBuffer.ToArray();
    }

    private static WriteableBitmap Tile(int column, int row, bool dark)
    {
        const int side = Swing.Pixels;
        byte[] source = Mask.Value;
        byte[] pixels = new byte[4 * side * side];
        Windows.UI.Color ink = Pictures.ColorFrom(Swing.Ink(dark));
        for (int y = 0; y < side; y++)
        {
            int first = ((row * side + y) * Swing.Columns + column) * side;
            for (int x = 0; x < side; x++)
            {
                byte alpha = source[4 * (first + x) + 3];
                int at = 4 * (y * side + x);
                pixels[at] = (byte)(ink.B * alpha / 255);
                pixels[at + 1] = (byte)(ink.G * alpha / 255);
                pixels[at + 2] = (byte)(ink.R * alpha / 255);
                pixels[at + 3] = alpha;
            }
        }

        WriteableBitmap bitmap = new(side, side);
        pixels.CopyTo(bitmap.PixelBuffer);
        return bitmap;
    }
}
