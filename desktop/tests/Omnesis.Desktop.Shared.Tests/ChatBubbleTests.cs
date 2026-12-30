// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Shared.Tests;

public class ChatBubbleTests
{
    [Theory]
    [InlineData(200, 60)]
    [InlineData(40, 16)]
    public void ItIsClosedAndStaysInItsRoom(double width, double height)
    {
        ChatBubble.Outline outline = new(width, height, own: false);
        Assert.Equal(outline.Start, outline.Curves[^1].End);
        Assert.All(outline.Curves.Select(curve => curve.End), point =>
        {
            Assert.InRange(point.X, 0, width);
            Assert.InRange(point.Y, 0, height);
        });
        Assert.Contains(outline.Curves, curve => curve.End.X == 0);
    }

    [Fact]
    public void TheOwnersTailIsOnTheOtherSide()
    {
        ChatBubble.Outline theirs = new(200, 60, own: false);
        ChatBubble.Outline own = new(200, 60, own: true);
        Assert.Equal(theirs.Curves.Select(curve => 200 - curve.End.X), own.Curves.Select(curve => curve.End.X));
        Assert.Contains(own.Curves, curve => curve.End.X == 200);
    }
}
