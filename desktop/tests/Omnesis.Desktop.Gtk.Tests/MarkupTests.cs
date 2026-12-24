// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class MarkupTests
{
    private static string From(params Span[] spans) => Markup.From(spans, name => name == "palette_danger" ? "#c01c28" : "#0f62fe");

    /// <summary>What a label shows, which fails when Pango cannot read the markup.</summary>
    private static string Shown(string markup)
    {
        Assert.True(Pango.Functions.ParseMarkup(markup, -1, 0, out _, out string text, out _));
        return text;
    }

    [Theory]
    [InlineData("Salt & pepper <b>\"mill\"</b> isn't")]
    [InlineData("Two\nlines\tand a tab")]
    [InlineData("🏃🏽 Zürich → 東京")]
    public void ShowsTextAsItIs(string text) => Assert.Equal(text, Shown(From(new Span { Text = text })));

    [Fact]
    public void LeavesOutWhatNoLabelCanShow() => Assert.Equal("ab", Shown(From(new Span { Text = "a\u0001\u001bb" })));

    [Fact]
    public void CombinesEveryStyle()
    {
        string markup = From(new Span { Text = "all", Bold = true, Italic = true, Strike = true, Highlight = true, Tone = TextTone.Danger });
        Assert.Equal("all", Shown(markup));
        Assert.Contains("foreground=\"#c01c28\"", markup);
    }

    [Fact]
    public void EscapesWhatALinkOpens()
    {
        string markup = From(new Span { Text = "a & b", Link = "https://example.com/?a=1&b=\"2\"", Tooltip = "<Notes>" });
        Assert.Equal("<a href=\"https://example.com/?a=1&amp;b=&quot;2&quot;\" title=\"&amp;lt;Notes&amp;gt;\">a &amp; b</a>", markup);
    }
}
