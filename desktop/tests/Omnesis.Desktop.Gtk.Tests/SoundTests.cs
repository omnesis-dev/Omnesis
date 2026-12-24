// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Buffers.Binary;
using Omnesis.Desktop.Gnome.Host;
using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

public sealed class SoundTests
{
    private static byte[] Constant(short sample, int count)
    {
        byte[] samples = new byte[count * 2];
        for (int index = 0; index < count; index++) BinaryPrimitives.WriteInt16LittleEndian(samples.AsSpan(index * 2), sample);
        return samples;
    }

    [Fact]
    public void DescribesARecordingAsWav()
    {
        byte[] header = Sound.Header(32_000);
        Assert.Equal(Sound.HeaderLength, header.Length);
        Assert.Equal("RIFF"u8.ToArray(), header[..4]);
        Assert.Equal(32_036, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(4)));
        Assert.Equal("WAVEfmt "u8.ToArray(), header[8..16]);
        Assert.Equal(16_000, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(24)));
        Assert.Equal(32_000, BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(40)));
    }

    [Fact]
    public void ShowsSilenceAsNothingAndTheLoudestAsAll()
    {
        Assert.Equal(0, Sound.Level([]));
        Assert.Equal(0, Sound.Level(Constant(0, 100)));
        Assert.Equal(1, Sound.Level(Constant(short.MinValue, 100)), 3);
    }

    [Fact]
    public void ShowsQuietSpeech() => Assert.InRange(Sound.Level(Constant(328, 100)), 0.15, 0.25);
}
