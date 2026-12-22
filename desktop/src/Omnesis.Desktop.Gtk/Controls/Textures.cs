// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Omnesis.Desktop.Shared.Client;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>Decodes assets, once for each size and colour they are drawn in.</summary>
internal static class Textures
{
    private static readonly ConditionalWeakTable<Asset, Dictionary<(int Size, string? Color), Gdk.Texture?>> Cache = [];

    /// <param name="size">The longest side in device pixels. Drawings are made at this size; photographs only shrink.</param>
    /// <param name="color">Draws the shape of the image in this colour, given as #RRGGBB.</param>
    /// <returns>Null when the image cannot be read.</returns>
    public static Gdk.Texture? Load(Asset asset, int size, string? color = null)
    {
        Dictionary<(int, string?), Gdk.Texture?> known = Cache.GetOrCreateValue(asset);
        lock (known)
        {
            if (known.TryGetValue((size, color), out Gdk.Texture? texture)) return texture;
            texture = Decode(asset, size, color);
            known[(size, color)] = texture;
            return texture;
        }
    }

    private static Gdk.Texture? Decode(Asset asset, int size, string? color)
    {
        bool drawing = asset.Mime.StartsWith("image/svg", StringComparison.Ordinal);
        try
        {
            using GdkPixbuf.PixbufLoader loader = GdkPixbuf.PixbufLoader.New();
            loader.OnSizePrepared += (sender, prepared) =>
            {
                double scale = (double)size / Math.Max(1, Math.Max(prepared.Width, prepared.Height));
                if (!drawing && scale >= 1) return;
                sender.SetSize(Math.Max(1, (int)Math.Round(prepared.Width * scale)), Math.Max(1, (int)Math.Round(prepared.Height * scale)));
            };
            using (GLib.Bytes bytes = GLib.Bytes.New(asset.Data)) loader.WriteBytes(bytes);
            loader.Close();
            if (loader.GetPixbuf() is not { } pixbuf) return null;
            return color is null || !pixbuf.GetHasAlpha() ? Gdk.Texture.NewForPixbuf(pixbuf) : Tint(pixbuf, color);
        }
        catch (GLib.GException)
        {
            return null;
        }
    }

    private static Gdk.MemoryTexture Tint(GdkPixbuf.Pixbuf pixbuf, string color)
    {
        int stride = pixbuf.GetRowstride();
        int height = pixbuf.GetHeight();
        int width = pixbuf.GetWidth();
        byte[] pixels = new byte[stride * height];
        // The last row can be shorter than the stride.
        Marshal.Copy(pixbuf.ReadPixels(), pixels, 0, (stride * (height - 1)) + (width * 4));
        byte red = Channel(color, 1);
        byte green = Channel(color, 3);
        byte blue = Channel(color, 5);
        for (int y = 0; y < height; y++)
        {
            for (int at = y * stride; at < (y * stride) + (width * 4); at += 4) (pixels[at], pixels[at + 1], pixels[at + 2]) = (red, green, blue);
        }

        using GLib.Bytes bytes = GLib.Bytes.New(pixels);
        return Gdk.MemoryTexture.New(width, height, Gdk.MemoryFormat.R8g8b8a8, bytes, (nuint)stride);
    }

    private static byte Channel(string color, int at) => byte.Parse(color.AsSpan(at, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
}
