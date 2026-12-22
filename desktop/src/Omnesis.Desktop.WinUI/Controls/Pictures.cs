// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.UI.Xaml.Media.Imaging;
using Omnesis.Desktop.Shared.Client;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>Decodes assets, once for each size and colour they are drawn in.</summary>
internal static partial class Pictures
{
    private static readonly ConditionalWeakTable<Asset, Dictionary<(int Size, string? Color), ImageSource>> Cache = [];

    /// <param name="size">The longest side in device pixels. Drawings are made at this size; photographs only shrink.</param>
    /// <param name="color">Draws the shape of the image in this colour, given as #RRGGBB.</param>
    public static ImageSource Load(Asset asset, int size, string? color = null)
    {
        Dictionary<(int, string?), ImageSource> known = Cache.GetOrCreateValue(asset);
        if (known.TryGetValue((size, color), out ImageSource? source)) return source;
        source = asset.Mime.StartsWith("image/svg", StringComparison.Ordinal) ? Drawing(asset, size, color)
            : color is null ? Photograph(asset, size) : Shape(asset, color);
        known[(size, color)] = source;
        return source;
    }

    public static bool IsColor(string value) =>
        value.Length == 7 && value[0] == '#' && value.AsSpan(1).IndexOfAnyExcept("0123456789abcdefABCDEF") < 0;

    public static Windows.UI.Color ColorFrom(string value)
    {
        if (!IsColor(value)) throw new ProtocolException($"{value} is not a colour.");
        byte Channel(int at) => byte.Parse(value.AsSpan(at, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        return Windows.UI.Color.FromArgb(255, Channel(1), Channel(3), Channel(5));
    }

    private static SvgImageSource Drawing(Asset asset, int size, string? color)
    {
        SvgImageSource source = new() { RasterizePixelWidth = size, RasterizePixelHeight = size };
        byte[] data = asset.Data;
        if (color is not null) data = Encoding.UTF8.GetBytes(Tint(Encoding.UTF8.GetString(data), color));
        Read(data, async stream => await source.SetSourceAsync(stream));
        return source;
    }

    private static BitmapImage Photograph(Asset asset, int size)
    {
        BitmapImage source = new() { DecodePixelType = DecodePixelType.Physical, DecodePixelWidth = size };
        Read(asset.Data, async stream => await source.SetSourceAsync(stream));
        return source;
    }

    private static SoftwareBitmapSource Shape(Asset asset, string color)
    {
        SoftwareBitmapSource source = new();
        Windows.UI.Color ink = ColorFrom(color);
        Read(asset.Data, async stream =>
        {
            BitmapDecoder decoder = await BitmapDecoder.CreateAsync(stream);
            using SoftwareBitmap bitmap = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
            byte[] pixels = new byte[4 * bitmap.PixelWidth * bitmap.PixelHeight];
            bitmap.CopyToBuffer(pixels.AsBuffer());
            for (int at = 0; at < pixels.Length; at += 4)
            {
                byte alpha = pixels[at + 3];
                pixels[at] = (byte)(ink.B * alpha / 255);
                pixels[at + 1] = (byte)(ink.G * alpha / 255);
                pixels[at + 2] = (byte)(ink.R * alpha / 255);
            }

            bitmap.CopyFromBuffer(pixels.AsBuffer());
            await source.SetBitmapAsync(bitmap);
        });
        return source;
    }

    /// <summary>A picture that cannot be read stays empty; the rest of the page does not depend on it.</summary>
    private static async void Read(byte[] data, Func<IRandomAccessStream, Task> decode)
    {
        try
        {
            using InMemoryRandomAccessStream stream = new();
            await stream.WriteAsync(data.AsBuffer());
            stream.Seek(0);
            await decode(stream);
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or ArgumentException)
        {
            Console.Error.WriteLine($"A picture could not be read: {error.Message}");
        }
    }

    private static string Tint(string svg, string color)
    {
        string painted = Paint().Replace(svg, match => match.Groups[2].Value is "none" or "transparent" ? match.Value : $"{match.Groups[1].Value}{color}");
        // A shape without a fill of its own takes the one of the root.
        return Root().Replace(painted, match => match.Value.Contains("fill=", StringComparison.Ordinal) ? match.Value : $"<svg fill=\"{color}\"", 1);
    }

    [GeneratedRegex("((?:fill|stroke|stop-color)\\s*(?:=\\s*[\"']|:)\\s*)([^\"';}]+)")]
    private static partial Regex Paint();

    [GeneratedRegex("<svg(?=[^>]*>)[^>]*?(?=\\s)", RegexOptions.Singleline)]
    private static partial Regex Root();
}
