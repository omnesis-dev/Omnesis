// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text.RegularExpressions;

namespace Omnesis.Desktop.Shared.Client;

/// <summary>Draws the shapes of an SVG in one colour.</summary>
public static partial class VectorTint
{
    /// <param name="color">Given as #RRGGBB.</param>
    public static string Apply(string svg, string color)
    {
        string painted = Paint().Replace(svg, match => match.Groups[2].Value is "none" or "transparent" ? match.Value : $"{match.Groups[1].Value}{color}");
        // A shape without a fill of its own takes the one of the root.
        return Root().Replace(painted, match => RootFill().IsMatch(match.Value) ? match.Value : $"<svg fill=\"{color}\"{match.Value["<svg".Length..]}", 1);
    }

    [GeneratedRegex("((?:fill|stroke|stop-color)\\s*(?:=\\s*[\"']|:)\\s*)([^\"';}]+)")]
    private static partial Regex Paint();

    [GeneratedRegex("<svg\\b[^>]*>")]
    private static partial Regex Root();

    [GeneratedRegex("\\sfill\\s*=")]
    private static partial Regex RootFill();
}
