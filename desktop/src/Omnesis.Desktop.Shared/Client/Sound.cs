// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Buffers.Binary;

namespace Omnesis.Desktop.Shared.Client;

/// <summary>16 kHz mono sound in 16 bits, which speech recognition takes as it is.</summary>
public static class Sound
{
    public const int SampleRate = 16_000;
    public const int HeaderLength = 44;
    private const double Quietest = -50;

    public static byte[] Header(int dataLength)
    {
        byte[] header = new byte[HeaderLength];
        Span<byte> bytes = header;
        "RIFF"u8.CopyTo(bytes);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[4..], dataLength + HeaderLength - 8);
        "WAVEfmt "u8.CopyTo(bytes[8..]);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[16..], 16);
        BinaryPrimitives.WriteInt16LittleEndian(bytes[20..], 1);
        BinaryPrimitives.WriteInt16LittleEndian(bytes[22..], 1);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[24..], SampleRate);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[28..], SampleRate * 2);
        BinaryPrimitives.WriteInt16LittleEndian(bytes[32..], 2);
        BinaryPrimitives.WriteInt16LittleEndian(bytes[34..], 16);
        "data"u8.CopyTo(bytes[36..]);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[40..], dataLength);
        return header;
    }

    /// <summary>Loudness from 0 to 1 on the scale of the ear, where quiet speech is already visible.</summary>
    public static double Level(ReadOnlySpan<byte> samples)
    {
        int count = samples.Length / 2;
        if (count == 0) return 0;
        double sum = 0;
        for (int index = 0; index < count; index++)
        {
            double sample = BinaryPrimitives.ReadInt16LittleEndian(samples[(index * 2)..]) / 32768.0;
            sum += sample * sample;
        }

        double decibels = 10 * Math.Log10(Math.Max(sum / count, 1e-10));
        return Math.Clamp((decibels - Quietest) / -Quietest, 0, 1);
    }
}
