// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Numerics;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>
/// The light behind the first page of a conversation: a lift, a halo behind the mark and darker
/// corners. The layers are put together here and drawn as one opaque picture, because the toolkit
/// rounds the colour and the transparency of each layer apart from each other, which shows as rings.
/// The whole ground spans a few shades only, so each pixel is rounded up or down in proportion to how
/// near it is to either shade: plain rounding would draw the edge between two shades.
/// </summary>
internal sealed class LandingGround : IDisposable
{
    // The light changes slowly, so it is worked out at one point for this many pixels each way.
    private const int Step = 4;
    private const float HaloRadius = 470;
    private readonly Appearance appearance;
    private readonly Gtk.Picture picture = Gtk.Picture.New();
    private (int Width, int Height) size;

    public LandingGround(Appearance appearance)
    {
        this.appearance = appearance;
        picture.SetContentFit(Gtk.ContentFit.Fill);
        picture.SetCanShrink(true);
        Gtk.DrawingArea ruler = Gtk.DrawingArea.New();
        ruler.OnResize += (_, room) =>
        {
            size = (room.Width, room.Height);
            Draw();
        };
        Widget.SetChild(ruler);
        Widget.AddOverlay(picture);
        appearance.Changed += Draw;
    }

    public Gtk.Overlay Widget { get; } = Gtk.Overlay.New();

    public void Dispose() => appearance.Changed -= Draw;

    /// <summary>The colour at one point, each channel from 0 to 1.</summary>
    /// <param name="across">From 0 at the left to 1 at the right.</param>
    /// <param name="down">From 0 at the top to 1 at the bottom.</param>
    public static Vector3 ColorAt(float across, float down, int width, int height, bool dark)
    {
        Vector3 ground = Of(Palette.LandingBase);
        Vector3 color = Vector3.Lerp(ground, Of(Palette.LandingLift), Between(down, [(0, 0), (0.4f, 1), (0.92f, 0)]));
        float fromMark = new Vector2((across - 0.5f) * width, (down - 0.42f) * height).Length() / HaloRadius;
        color = Vector3.Lerp(color, Of(Palette.LandingHalo), Between(fromMark, [(0, 0.34f), (0.34f, 0.1f), (0.62f, 0.018f), (1, 0)]));
        float fromMiddle = new Vector2(across - 0.5f, down - 0.5f).Length();
        // On white, corners as deep as the dark theme's would make the whole page look grey.
        return Vector3.Lerp(color, Of(Palette.LandingEdge), Between(fromMiddle, [(0.3744f, 0), (0.78f, dark ? 0.55f : 0.2f)]));

        Vector3 Of(PaletteColor shade)
        {
            uint value = dark ? shade.Dark : shade.Light;
            return new Vector3((value >> 16) & 255, (value >> 8) & 255, value & 255) / 255;
        }
    }

    private static float Between(float place, ReadOnlySpan<(float Place, float Value)> stops)
    {
        if (place <= stops[0].Place) return stops[0].Value;
        for (int index = 1; index < stops.Length; index++)
        {
            (float from, float first) = stops[index - 1];
            (float to, float last) = stops[index];
            if (place < to) return float.Lerp(first, last, (place - from) / (to - from));
        }

        return stops[^1].Value;
    }

    /// <summary>The ground of a page as rows of pixels, three bytes each.</summary>
    public static byte[] Pixels(int width, int height, bool dark)
    {
        int columns = ((width - 1) / Step) + 2;
        int rows = ((height - 1) / Step) + 2;
        Vector3[] points = new Vector3[columns * rows];
        for (int row = 0; row < rows; row++)
        {
            for (int column = 0; column < columns; column++)
            {
                points[(row * columns) + column] =
                    ColorAt((float)column * Step / width, (float)row * Step / height, width, height, dark) * 255;
            }
        }

        byte[] pixels = new byte[width * height * 3];
        for (int y = 0, at = 0; y < height; y++)
        {
            int above = y / Step * columns;
            float down = (float)(y % Step) / Step;
            for (int x = 0; x < width; x += Step)
            {
                int left = above + (x / Step);
                Vector3 color = Vector3.Lerp(points[left], points[left + columns], down);
                Vector3 change = (Vector3.Lerp(points[left + 1], points[left + columns + 1], down) - color) / Step;
                int end = Math.Min(x + Step, width);
                for (int across = x; across < end; across++, color += change)
                {
                    float grain = Grain(across, y);
                    pixels[at++] = (byte)(color.X + grain);
                    pixels[at++] = (byte)(color.Y + grain);
                    pixels[at++] = (byte)(color.Z + grain);
                }
            }
        }

        return pixels;
    }

    // Interleaved gradient noise: from 0 to 1, spread evenly over any few neighbouring pixels.
    private static float Grain(int x, int y)
    {
        float turn = (0.06711056f * x) + (0.00583715f * y);
        float spread = 52.9829189f * (turn - (int)turn);
        return spread - (int)spread;
    }

    private void Draw()
    {
        picture.SetVisible(!appearance.HighContrast);
        if (appearance.HighContrast || size.Width <= 0 || size.Height <= 0) return;
        using GLib.Bytes bytes = GLib.Bytes.New(Pixels(size.Width, size.Height, appearance.Dark));
        picture.SetPaintable(Gdk.MemoryTexture.New(size.Width, size.Height, Gdk.MemoryFormat.R8g8b8, bytes, (nuint)(size.Width * 3)));
    }
}
