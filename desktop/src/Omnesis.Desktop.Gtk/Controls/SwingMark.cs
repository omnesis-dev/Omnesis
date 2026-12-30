// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Client;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>Only mapped answers need a frame clock. A theme change repaints the same frame.</summary>
internal sealed class SwingMark : IDisposable
{
    private static readonly Lazy<Cairo.ImageSurface> Mask = new(LoadMask);
    private readonly Gtk.Settings settings = Gtk.Settings.GetDefault()!;
    private readonly Appearance appearance;
    private uint tick;
    private (int Column, int Row) cell;

    public SwingMark(Appearance appearance, int side = Swing.Side)
    {
        this.appearance = appearance;
        Widget.SetHalign(Gtk.Align.Start);
        Widget.SetValign(Gtk.Align.Center);
        Widget.SetContentWidth(side);
        Widget.SetContentHeight(side);
        Widget.SetAccessibleLabel("Working on an answer");
        Widget.SetDrawFunc((_, cairo, _, _) =>
        {
            cairo.Scale((double)side / Swing.Side, (double)side / Swing.Side);
            Draw(cairo, cell, appearance.Dark);
        });
        Widget.OnMap += (_, _) =>
        {
            appearance.Changed += Widget.QueueDraw;
            settings.OnNotify += FollowMotion;
            Start();
        };
        Widget.OnUnmap += (_, _) => Stop();
    }

    public Gtk.DrawingArea Widget { get; } = Gtk.DrawingArea.New();

    public void Dispose() => Stop();

    internal static void Draw(Cairo.Context cairo, (int Column, int Row) cell, bool dark)
    {
        Gdk.RGBA ink = new();
        ink.Parse(Swing.Ink(dark));
        cairo.SetSourceRgb(ink.Red, ink.Green, ink.Blue);
        const double scale = (double)Swing.Side / Swing.Pixels;
        cairo.Rectangle(0, 0, Swing.Side, Swing.Side);
        cairo.Clip();
        cairo.Scale(scale, scale);
        cairo.MaskSurface(Mask.Value, -cell.Column * Swing.Pixels, -cell.Row * Swing.Pixels);
    }

    private static Cairo.ImageSurface LoadMask()
    {
        using GLib.Bytes bytes = GLib.Bytes.New(Swing.Sheet.Data);
        using Gdk.Texture texture = Gdk.Texture.NewFromBytes(bytes);
        using GdkPixbuf.Pixbuf image = Gdk.Functions.PixbufGetFromTexture(texture)!;
        Cairo.ImageSurface mask = new(Cairo.Format.A8, image.GetWidth(), image.GetHeight());
        using Cairo.Context canvas = new(mask);
        Gdk.Functions.CairoSetSourcePixbuf(canvas, image, 0, 0);
        canvas.Paint();
        return mask;
    }

    private void FollowMotion(GObject.Object sender, GObject.Object.NotifySignalArgs change)
    {
        if (change.Pspec.GetName() == "gtk-enable-animations") Start();
    }

    private void Start()
    {
        if (tick != 0) Widget.RemoveTickCallback(tick);
        bool animated = settings.GtkEnableAnimations;
        cell = Swing.Cell(0, animated);
        Widget.QueueDraw();
        long start = Environment.TickCount64;
        tick = !animated ? 0 : Widget.AddTickCallback((_, _) =>
        {
            var next = Swing.Cell(Environment.TickCount64 - start, animated: true);
            if (next == cell) return true;
            cell = next;
            Widget.QueueDraw();
            return true;
        });
    }

    private void Stop()
    {
        appearance.Changed -= Widget.QueueDraw;
        settings.OnNotify -= FollowMotion;
        if (tick != 0) Widget.RemoveTickCallback(tick);
        tick = 0;
    }
}
