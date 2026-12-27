// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Xml.Linq;
using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Shared.Tests;

public class VectorTintTests
{
    private const string Ink = "#123456";

    [Theory]
    [InlineData("<svg viewBox=\"0 0 24 24\"><path d=\"M0 0h9\"/></svg>", Ink, null)]
    [InlineData("<svg>\n<path d=\"M0 0h9\"/></svg>", Ink, null)]
    [InlineData("<svg viewBox=\"0 0 24 24\" fill=\"none\"><path d=\"M0 0h9\" fill=\"currentColor\"/></svg>", "none", Ink)]
    [InlineData("<svg width=\"24\" fill=\"currentColor\"\n  viewBox=\"0 0 24 24\"><path d=\"M0 0h9\"/></svg>", Ink, null)]
    [InlineData("<svg><path d=\"M0 0h9\" fill='red'/></svg>", Ink, Ink)]
    public void PaintsEveryShapeAndStaysReadable(string svg, string root, string? shape)
    {
        XElement drawing = XElement.Parse(VectorTint.Apply(svg, Ink));

        Assert.Equal(root, (string?)drawing.Attribute("fill"));
        Assert.Equal(shape, (string?)drawing.Element("path")!.Attribute("fill"));
    }
}
