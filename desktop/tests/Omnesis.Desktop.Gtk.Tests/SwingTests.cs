// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class SwingTests
{
    [Theory]
    [InlineData(false, 0x1F6FEB)]
    [InlineData(true, 0x58A6FF)]
    public void TheDotsBecomeTheMarkAndLoopInTheCurrentTheme(bool dark, int expected)
    {
        int[] Frame(long elapsed, bool animated = true)
        {
            using Cairo.ImageSurface image = new(Cairo.Format.Argb32, Swing.Side, 2 * Swing.Side);
            using Cairo.Context canvas = new(image);
            SwingMark.Draw(canvas, Swing.Cell(elapsed, animated), dark);
            image.Flush();
            return System.Runtime.InteropServices.MemoryMarshal.Cast<byte, int>(image.GetData()).ToArray();
        }

        int[] dots = Frame(0);
        int[] mark = Frame(3840);
        Assert.Contains(unchecked((int)0xFF000000) | expected, mark);
        Assert.Contains(0, mark);
        Assert.All(mark.Skip(Swing.Side * Swing.Side), pixel => Assert.Equal(0, pixel));
        Assert.True(mark.Count(pixel => pixel != 0) > dots.Count(pixel => pixel != 0));
        Assert.Equal(mark, Frame(0, animated: false));
        Assert.Equal(mark, Frame(4999, animated: false));
        Assert.Equal(dots, Frame(5000));
        Assert.Contains(Frame(4999), pixel => pixel != 0);
    }
}
