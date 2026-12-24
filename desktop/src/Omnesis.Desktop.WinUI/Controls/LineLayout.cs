// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Windows.Foundation;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>Puts the tabs of a bar next to each other, and on another line when one is full.</summary>
internal sealed partial class LineLayout : NonVirtualizingLayout
{
    protected override Size MeasureOverride(NonVirtualizingLayoutContext context, Size available)
    {
        foreach (UIElement tab in context.Children) tab.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
        return Place(context.Children, available.Width, arrange: false);
    }

    protected override Size ArrangeOverride(NonVirtualizingLayoutContext context, Size final)
    {
        Place(context.Children, final.Width, arrange: true);
        return final;
    }

    private static Size Place(IEnumerable<UIElement> tabs, double room, bool arrange)
    {
        double x = 0, y = 0, line = 0, width = 0;
        foreach (UIElement tab in tabs)
        {
            Size size = tab.DesiredSize;
            if (x > 0 && x + size.Width > room)
            {
                y += line;
                x = line = 0;
            }

            if (arrange) tab.Arrange(new Rect(x, y, size.Width, size.Height));
            x += size.Width;
            line = Math.Max(line, size.Height);
            width = Math.Max(width, x);
        }

        return new Size(width, y + line);
    }
}
