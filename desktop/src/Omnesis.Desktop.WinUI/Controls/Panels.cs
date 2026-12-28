// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.WinUI.Views;
using Windows.Foundation;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>
/// Children one after another. In a column, the rows of a list make one card, and a child that fills
/// its page takes what is left of the height. In a line, the widest texts give way first.
/// </summary>
internal sealed partial class StackingPanel : Panel
{
    /// <summary>Two rows of one card share the line between them.</summary>
    private const double SharedLine = -1;

    /// <summary>Between two rows that have surfaces of their own.</summary>
    private const double RowGap = 4;

    public bool Horizontal { get; set; }

    /// <summary>Continues on the next line when a line is full.</summary>
    public bool Wrap { get; set; }

    public double Gap { get; set; }

    public Thickness Padding { get; set; }

    /// <summary>Placement along the direction of the panel.</summary>
    public Alignment Justify { get; set; } = Alignment.Start;

    /// <summary>Every child may use the height that is left, as on a page that does not scroll itself.</summary>
    public bool LastFills { get; set; }

    protected override Size MeasureOverride(Size available)
    {
        Size inner = Inside(available);
        // A hidden child that was never measured does not tell its parent when it shows.
        foreach (UIElement child in Children.Where(child => child.Visibility == Visibility.Collapsed)) child.Measure(inner);
        Size size = !Horizontal ? MeasureColumn(inner) : Wrap ? Lines(inner.Width, measure: true).Size : MeasureLine(inner);
        return new Size(size.Width + Padding.Left + Padding.Right, size.Height + Padding.Top + Padding.Bottom);
    }

    protected override Size ArrangeOverride(Size final)
    {
        Size inner = Inside(final);
        if (!Horizontal) ArrangeColumn(inner);
        else if (Wrap) ArrangeLines(inner);
        else ArrangeLine([.. Shown()], inner.Width, 0, inner.Height);
        return final;
    }

    private Size Inside(Size size) =>
        new(Math.Max(0, size.Width - Padding.Left - Padding.Right), Math.Max(0, size.Height - Padding.Top - Padding.Bottom));

    private void Place(UIElement child, double x, double y, double width, double height) =>
        child.Arrange(new Rect(Padding.Left + x, Padding.Top + y, width, height));

    private IEnumerable<UIElement> Shown() => Children.Where(child => child.Visibility == Visibility.Visible);

    private bool Fills(UIElement child) => WinView.Of(child)?.FillsPage == true || (LastFills && child == Children[^1]);

    private double GapBetween(UIElement before, UIElement after) =>
        Join(before, after) ? SharedLine : WinView.Of(before)?.IsRow == true && WinView.Of(after)?.IsRow == true ? Math.Min(RowGap, Gap) : Gap;

    private static bool Join(UIElement? before, UIElement? after) =>
        before is not null && after is not null && WinView.Of(before)?.Joins == true && WinView.Of(after)?.Joins == true;

    /// <summary>Rounds the first and the last row of every card.</summary>
    private static void ShapeCards(UIElement[] shown)
    {
        for (int index = 0; index < shown.Length; index++)
        {
            if (WinView.Of(shown[index]) is not { Joins: true } row) continue;
            row.Join(!Join(shown.ElementAtOrDefault(index - 1), shown[index]), !Join(shown[index], shown.ElementAtOrDefault(index + 1)));
        }
    }

    private double Gaps(UIElement[] shown)
    {
        double gaps = 0;
        for (int index = 1; index < shown.Length; index++) gaps += GapBetween(shown[index - 1], shown[index]);
        return gaps;
    }

    private Size MeasureColumn(Size available)
    {
        UIElement[] shown = [.. Shown()];
        ShapeCards(shown);
        double height = Gaps(shown);
        double width = 0;
        UIElement[] filling = double.IsInfinity(available.Height) ? [] : [.. shown.Where(Fills)];
        foreach (UIElement child in shown.Except(filling))
        {
            child.Measure(new Size(available.Width, double.PositiveInfinity));
            width = Math.Max(width, child.DesiredSize.Width);
            height += child.DesiredSize.Height;
        }

        double left = Math.Max(0, available.Height - height);
        foreach (UIElement child in filling)
        {
            child.Measure(new Size(available.Width, left / filling.Length));
            width = Math.Max(width, child.DesiredSize.Width);
            height += child.DesiredSize.Height;
        }

        return new Size(width, height);
    }

    private void ArrangeColumn(Size final)
    {
        UIElement[] shown = [.. Shown()];
        int filling = shown.Count(Fills);
        double left = Math.Max(0, final.Height - Gaps(shown) - shown.Sum(child => child.DesiredSize.Height));
        double y = filling > 0 ? 0 : Offset(left);
        for (int index = 0; index < shown.Length; index++)
        {
            if (index > 0) y += GapBetween(shown[index - 1], shown[index]);
            double height = shown[index].DesiredSize.Height + (Fills(shown[index]) ? left / filling : 0);
            Place(shown[index], 0, y, final.Width, height);
            y += height;
        }
    }

    private double Offset(double left) => Justify switch
    {
        Alignment.Start or Alignment.Fill => 0,
        Alignment.Center => left / 2,
        Alignment.End => left,
    };

    private Size MeasureLine(Size available)
    {
        UIElement[] shown = [.. Shown()];
        foreach (UIElement child in shown) child.Measure(new Size(double.PositiveInfinity, available.Height));
        double room = available.Width - (Gap * Math.Max(0, shown.Length - 1));
        double natural = shown.Sum(child => child.DesiredSize.Width);
        if (natural > room)
        {
            double limit = LimitFor([.. shown.Select(child => child.DesiredSize.Width)], room);
            foreach (UIElement child in shown.Where(child => child.DesiredSize.Width > limit)) child.Measure(new Size(limit, available.Height));
        }
        else if (!double.IsInfinity(room))
        {
            // What grows is measured with the width it will get, because its height can depend on it.
            UIElement[] growing = [.. shown.Where(Grows)];
            double extra = (room - natural) / Math.Max(1, growing.Length);
            foreach (UIElement child in growing) child.Measure(new Size(child.DesiredSize.Width + extra, available.Height));
        }

        return new Size(
            shown.Sum(child => child.DesiredSize.Width) + (Gap * Math.Max(0, shown.Length - 1)),
            shown.Select(child => child.DesiredSize.Height).DefaultIfEmpty().Max());
    }

    /// <summary>The width no child may exceed for all of them to fit.</summary>
    private static double LimitFor(double[] widths, double room)
    {
        Array.Sort(widths);
        double left = Math.Max(0, room);
        for (int index = 0; index < widths.Length; index++)
        {
            double share = left / (widths.Length - index);
            if (widths[index] > share) return share;
            left -= widths[index];
        }

        return double.PositiveInfinity;
    }

    private static bool Grows(UIElement child) => WinView.Of(child)?.Grows == true;

    private void ArrangeLine(UIElement[] line, double width, double y, double height)
    {
        double left = Math.Max(0, width - line.Sum(child => child.DesiredSize.Width) - (Gap * Math.Max(0, line.Length - 1)));
        int growing = Wrap ? 0 : line.Count(Grows);
        double x = growing > 0 ? 0 : Offset(left);
        foreach (UIElement child in line)
        {
            // The room that is left lies before the last child, also when it needs a line of its own.
            if (Justify == Alignment.Fill && growing == 0 && child == line[^1] && child == Shown().Last() && child != Shown().First()) x += left;
            double share = child.DesiredSize.Width + (growing > 0 && Grows(child) ? left / growing : 0);
            Place(child, x, y, share, height);
            x += share + Gap;
        }
    }

    private (Size Size, List<(UIElement[] Children, double Height)> Lines) Lines(double width, bool measure)
    {
        List<(UIElement[], double)> lines = [];
        List<UIElement> line = [];
        double used = 0;
        double widest = 0;
        double tallest = 0;
        double height = 0;
        foreach (UIElement child in Shown())
        {
            if (measure) child.Measure(new Size(width, double.PositiveInfinity));
            double needed = child.DesiredSize.Width;
            if (line.Count > 0 && used + Gap + needed > width + 0.5) End();
            used += (line.Count > 0 ? Gap : 0) + needed;
            tallest = Math.Max(tallest, child.DesiredSize.Height);
            line.Add(child);
        }

        if (line.Count > 0) End();
        return (new Size(widest, height), lines);

        void End()
        {
            height += tallest + (lines.Count > 0 ? Gap : 0);
            widest = Math.Max(widest, used);
            lines.Add(([.. line], tallest));
            line.Clear();
            used = 0;
            tallest = 0;
        }
    }

    private void ArrangeLines(Size final)
    {
        double y = 0;
        foreach ((UIElement[] line, double height) in Lines(final.Width, measure: false).Lines)
        {
            ArrangeLine(line, final.Width, y, height);
            y += height + Gap;
        }
    }
}

/// <summary>Equal tiles in as many columns as fit. The tiles of one line are equally high.</summary>
internal sealed partial class TilePanel : Panel
{
    private const double Gap = 12;

    public double MinimumTileWidth { get; set; } = 200;

    public int MaximumColumns { get; set; } = int.MaxValue;

    protected override Size MeasureOverride(Size available)
    {
        double width = double.IsInfinity(available.Width) ? MinimumTileWidth * Math.Min(MaximumColumns, Math.Max(1, Children.Count)) : available.Width;
        double tile = TileWidth(width, out _);
        foreach (UIElement child in Children) child.Measure(new Size(tile, double.PositiveInfinity));
        double[] heights = Heights(width);
        return new Size(width, heights.Sum() + (Gap * Math.Max(0, heights.Length - 1)));
    }

    protected override Size ArrangeOverride(Size final)
    {
        double tile = TileWidth(final.Width, out int columns);
        // A line is as high as its tiles are at this width, whatever width they were last measured at.
        foreach (UIElement child in Children) child.Measure(new Size(tile, double.PositiveInfinity));
        double y = 0;
        double[] heights = Heights(final.Width);
        for (int index = 0; index < Children.Count; index++)
        {
            int column = index % columns;
            if (column == 0 && index > 0) y += heights[(index / columns) - 1] + Gap;
            Children[index].Arrange(new Rect(column * (tile + Gap), y, tile, heights[index / columns]));
        }

        return final;
    }

    private double TileWidth(double width, out int columns)
    {
        int fitting = Math.Max(1, (int)((width + Gap) / (MinimumTileWidth + Gap)));
        columns = Math.Min(fitting, MaximumColumns);
        return Math.Max(0, (width - (Gap * (columns - 1))) / columns);
    }

    private double[] Heights(double width)
    {
        TileWidth(width, out int columns);
        return [.. Children.Chunk(columns).Select(line => line.Max(tile => tile.DesiredSize.Height))];
    }
}

/// <summary>Two panes side by side, or one below the other when there is no room.</summary>
internal sealed partial class SplitPanel : Panel
{
    private const double Gap = 24;
    private const double WidthForTwo = 640;
    private const double Narrowest = 240;

    public double Ratio { get; set; } = 0.5;

    protected override Size MeasureOverride(Size available)
    {
        (UIElement first, UIElement second) = (Children[0], Children[1]);
        if (!SideBySide(available.Width))
        {
            first.Measure(new Size(available.Width, double.PositiveInfinity));
            second.Measure(new Size(available.Width, double.PositiveInfinity));
            double between = second.Visibility == Visibility.Visible ? Gap : 0;
            return new Size(Math.Max(first.DesiredSize.Width, second.DesiredSize.Width), first.DesiredSize.Height + between + second.DesiredSize.Height);
        }

        double left = First(available.Width);
        first.Measure(new Size(left, available.Height));
        second.Measure(new Size(available.Width - Gap - left, available.Height));
        return new Size(available.Width, Math.Max(first.DesiredSize.Height, second.DesiredSize.Height));
    }

    protected override Size ArrangeOverride(Size final)
    {
        (UIElement first, UIElement second) = (Children[0], Children[1]);
        if (!SideBySide(final.Width))
        {
            double height = second.Visibility == Visibility.Visible ? first.DesiredSize.Height : final.Height;
            first.Arrange(new Rect(0, 0, final.Width, height));
            second.Arrange(new Rect(0, height + Gap, final.Width, second.DesiredSize.Height));
            return final;
        }

        double left = First(final.Width);
        first.Arrange(new Rect(0, 0, left, final.Height));
        second.Arrange(new Rect(left + Gap, 0, final.Width - Gap - left, final.Height));
        return final;
    }

    /// <summary>The share of the first pane, with enough left for either to be read.</summary>
    private double First(double width) => Math.Clamp((width - Gap) * Ratio, Narrowest, width - Gap - Narrowest);

    private bool SideBySide(double width) => Children[1].Visibility == Visibility.Visible && width >= WidthForTwo && !double.IsInfinity(width);
}

/// <summary>Holds the pane of a split.</summary>
internal sealed partial class PanePanel : Panel
{
    /// <summary>The pane lies over the page: it takes the height of the split and never makes it higher.</summary>
    public bool Over
    {
        get;
        set
        {
            if (field == value) return;
            field = value;
            InvalidateMeasure();
        }
    }

    protected override Size MeasureOverride(Size availableSize)
    {
        UIElement child = Children[0];
        child.Measure(availableSize);
        return new Size(child.DesiredSize.Width, Over ? 0 : child.DesiredSize.Height);
    }

    protected override Size ArrangeOverride(Size finalSize)
    {
        Children[0].Arrange(new Rect(0, 0, finalSize.Width, finalSize.Height));
        return finalSize;
    }
}
