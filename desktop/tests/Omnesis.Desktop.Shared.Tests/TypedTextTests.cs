// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Protocol;
using Xunit;

namespace Omnesis.Desktop.Shared.Tests;

public sealed class TypedTextTests
{
    [Fact]
    public void AnAnswerToAnEarlierKeyLeavesALaterUnreportedKeyInTheBox()
    {
        TypedText typed = new();
        Assert.Equal("25m", typed.Show("25m", ""));

        // "5" replaced the selection and was reported; "m" is in the box but not reported yet.
        Assert.True(typed.Take("5"));
        Assert.Null(typed.Show("5", "5m"));

        // The box reports "m", and the answer to it agrees with what the box shows.
        Assert.True(typed.Take("5m"));
        Assert.Equal("5m", typed.Agreed);
        Assert.Null(typed.Show("5m", "5m"));
    }

    [Fact]
    public void AnAnswerThatOnlyChangesSomethingElseLeavesTheBoxAlone()
    {
        TypedText typed = new();
        Assert.True(typed.Take("5"));
        // The answer to "5" adds an error under the field and repeats the value.
        Assert.Null(typed.Show("5", "5m"));
        Assert.Null(typed.Show("5", "5m"));
    }

    [Fact]
    public void ARefusedEditIsPutBack()
    {
        TypedText typed = new();
        Assert.Null(typed.Show("", ""));
        Assert.True(typed.Take("x"));
        Assert.Equal("", typed.Show("", "x"));
        Assert.False(typed.Take(""));
    }

    [Fact]
    public void TextTheSharedCodeSetsIsNotReportedBack()
    {
        TypedText typed = new();
        Assert.True(typed.Take("hello"));
        // Sending clears the composer.
        Assert.Equal("", typed.Show("", "hello"));
        Assert.False(typed.Take(""));
        Assert.Equal("draft", typed.Show("draft", ""));
        Assert.False(typed.Take("draft"));
    }

    [Fact]
    public void TheSameKeyIsReportedOnce()
    {
        TypedText typed = new();
        Assert.True(typed.Take("a"));
        Assert.False(typed.Take("a"));
    }
}
