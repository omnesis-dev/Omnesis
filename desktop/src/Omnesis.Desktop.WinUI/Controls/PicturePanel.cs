// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Windows.Foundation;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>Keeps the proportions of one picture while it takes the width it is given, up to its own size.</summary>
internal sealed partial class PicturePanel : Panel
{
    public double Ratio { get; set; } = 16.0 / 9;

    public double MaximumHeight { get; set; } = double.PositiveInfinity;

    /// <summary>How wide the picture is by itself, when that is known.</summary>
    public double NaturalWidth { get; set; } = double.PositiveInfinity;

    protected override Size MeasureOverride(Size available)
    {
        double width = Math.Min(Math.Min(available.Width, NaturalWidth), MaximumHeight * Ratio);
        if (double.IsInfinity(width)) width = 320;
        Size size = new(width, width / Ratio);
        foreach (UIElement child in Children) child.Measure(size);
        return size;
    }

    protected override Size ArrangeOverride(Size final)
    {
        foreach (UIElement child in Children) child.Arrange(new Rect(0, 0, final.Width, final.Height));
        return final;
    }
}
