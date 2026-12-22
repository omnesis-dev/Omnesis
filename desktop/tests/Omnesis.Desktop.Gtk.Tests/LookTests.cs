// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Numerics;
using System.Text.RegularExpressions;
using Omnesis.Desktop.Gnome.Application;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed partial class LookTests
{
    private const double Readable = 4.5;

    [GeneratedRegex(@"#[0-9a-fA-F]{3,8}\b(?=[^{}]*;)|\brgba?\(|\bhsla?\(")]
    private static partial Regex WrittenColor { get; }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public void TheToolkitReadsEveryRule(bool dark, bool highContrast)
    {
        List<string> errors = [];
        Gtk.CssProvider provider = Gtk.CssProvider.New();
        provider.OnParsingError += (_, problem) => errors.Add($"{problem.Section.ToString()}: {problem.Error.Message}");
        provider.LoadFromString(Look.StyleSheet(dark, highContrast, variables: Gtk.Functions.GetMinorVersion() >= 16));
        Assert.Empty(errors);
    }

    [Theory]
    [InlineData("palette.css")]
    [InlineData("variables.css")]
    [InlineData("contrast.css")]
    [InlineData("style.css")]
    public void NoStyleSheetWritesAColorItself(string name) => Assert.Empty(WrittenColor.Matches(Look.Read(name)).Select(match => match.Value));

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void HighContrastLeavesThePaletteOut(bool dark)
    {
        string sheet = Look.StyleSheet(dark, highContrast: true, variables: false);
        Assert.DoesNotContain("@define-color window_bg_color", sheet);
        Assert.DoesNotContain($"#{(dark ? Palette.Accent.Dark : Palette.Accent.Light):x6}", sheet);
    }

    public static TheoryData<string, string> WordsAndGrounds()
    {
        TheoryData<string, string> pairs = [];
        string[] solid = ["canvas", "sidebar", "surface", "elevated", "grouped", "row_hover", "warning_surface", "danger_surface"];
        foreach (string ground in solid) foreach (string words in (string[])["ink", "secondary", "tertiary", "accent"]) pairs.Add(words, ground);
        foreach (string ground in (string[])["hover", "selected", "pressed"]) foreach (string words in (string[])["ink", "secondary", "tertiary"]) pairs.Add(words, ground);
        foreach (string ground in (string[])["canvas", "elevated", "grouped", "row_hover"]) foreach (string words in (string[])["success", "warning", "danger"]) pairs.Add(words, ground);
        foreach (string ground in (string[])["accent", "accent_hover", "accent_pressed"]) pairs.Add("accent_foreground", ground);
        foreach (string ground in (string[])["danger", "danger_hover", "danger_pressed"]) pairs.Add("danger_ink", ground);
        pairs.Add("accent", "selected");
        foreach (string tone in (string[])["accent", "success", "warning", "danger"]) pairs.Add($"{tone}_words", $"{tone}_tint");
        return pairs;
    }

    [Theory]
    [MemberData(nameof(WordsAndGrounds))]
    public void WordsCanBeReadOnEveryGround(string words, string ground)
    {
        foreach (bool dark in (bool[])[false, true])
        {
            double contrast = Contrast(Of(words, dark), Of(ground, dark));
            Assert.True(contrast >= Readable, $"{words} on {ground} is {contrast:0.00} in {(dark ? "dark" : "light")}");
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void WordsCanBeReadAnywhereOnTheLandingGround(bool dark)
    {
        for (int across = 0; across <= 20; across++)
        {
            for (int down = 0; down <= 20; down++)
            {
                Vector3 ground = LandingGround.ColorAt(across / 20f, down / 20f, 1200, 800, dark);
                Assert.True(Contrast(Of("ink", dark), ground) >= Readable);
                Assert.True(Contrast(Of("secondary", dark), ground) >= Readable, $"secondary at {across},{down}");
            }
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void TheLandingGroundShowsNoEdgesBetweenItsShades(bool dark)
    {
        const int width = 1203;
        const int height = 805;
        const int block = 16;
        byte[] pixels = LandingGround.Pixels(width, height, dark);
        Assert.Equal(width * height * 3, pixels.Length);
        for (int top = 0; top + block <= height; top += block)
        {
            for (int left = 0; left + block <= width; left += block)
            {
                Vector3 seen = Vector3.Zero;
                Vector3 exact = Vector3.Zero;
                for (int y = top; y < top + block; y++)
                {
                    for (int x = left; x < left + block; x++)
                    {
                        int at = ((y * width) + x) * 3;
                        seen += new Vector3(pixels[at], pixels[at + 1], pixels[at + 2]);
                        exact += LandingGround.ColorAt((float)x / width, (float)y / height, width, height, dark) * 255;
                    }
                }

                // What the eye sees of a few pixels together: the exact colour, not the nearest shade.
                Vector3 off = Vector3.Abs(seen - exact) / (block * block);
                Assert.True(Math.Max(off.X, Math.Max(off.Y, off.Z)) < 0.25f, $"{off} at {left},{top}");
            }
        }
    }

    /// <summary>A colour as the toolkit works it out of the style sheet.</summary>
    private static Vector3 Of(string name, bool dark)
    {
        Gtk.CssProvider provider = Gtk.CssProvider.New();
        provider.LoadFromString(Look.StyleSheet(dark, highContrast: false, variables: false));
        Gtk.Label label = Gtk.Label.New(null);
        label.GetStyleContext().AddProvider(provider, uint.MaxValue);
        Assert.True(label.GetStyleContext().LookupColor($"palette_{name}", out Gdk.RGBA color));
        return new Vector3(color.Red, color.Green, color.Blue);
    }

    private static double Contrast(Vector3 one, Vector3 other)
    {
        double a = Light(one), b = Light(other);
        return (Math.Max(a, b) + 0.05) / (Math.Min(a, b) + 0.05);
    }

    private static double Light(Vector3 color) => 0.2126 * Linear(color.X) + 0.7152 * Linear(color.Y) + 0.0722 * Linear(color.Z);

    private static double Linear(double channel) => channel <= 0.04045 ? channel / 12.92 : Math.Pow((channel + 0.055) / 1.055, 2.4);
}
