// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Shared.Client;

/// <summary>The waiting mark in an answer. Its sheet has five seconds of frames and five unused cells.</summary>
public static class Swing
{
    public const int Side = 24;
    public const int Pixels = 72;
    public const int Columns = 10;
    public const int Rows = 13;
    public const int FrameMilliseconds = 40;

    public static Asset Sheet { get; } = Load();

    public static string Ink(bool dark) => $"#{(dark ? Palette.BrandLogo.Dark : Palette.BrandLogo.Light):X6}";

    /// <summary>Follow elapsed time even when drawing fell behind. With motion off, hold the full mark.</summary>
    public static (int Column, int Row) Cell(long milliseconds, bool animated)
    {
        int frame = animated ? (int)(milliseconds / FrameMilliseconds % 125) : 96;
        return (frame % Columns, frame / Columns);
    }

    private static Asset Load()
    {
        using Stream stream = typeof(Swing).Assembly.GetManifestResourceStream("omnesis-swing.png")!;
        byte[] bytes = new byte[stream.Length];
        stream.ReadExactly(bytes);
        return new Asset("image/png", bytes);
    }
}
