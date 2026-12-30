// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Views;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>Children at their natural width, continuing on a new line when one is full.</summary>
internal sealed class WrapLayout(int gap, int lineGap) : LayoutRule
{
    public int Gap { get; set; } = gap;

    public int LineGap { get; set; } = lineGap;

    /// <summary>Where a line sits when it does not fill the width: 0 at the start, 1 at the end.</summary>
    public double Justify { get; set; }

    /// <summary>Puts the last of several children at the end of its line, also when it has that line to itself.</summary>
    public bool LastAtEnd { get; set; }

    protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children)
    {
        int minimum = 0;
        int natural = 0;
        foreach (nint child in children)
        {
            (int least, int wanted) = Size(child, Horizontal);
            minimum = Math.Max(minimum, least);
            natural += wanted + (natural > 0 ? Gap : 0);
        }

        return (minimum, natural);
    }

    protected override int Height(IReadOnlyList<nint> children, int width)
    {
        List<Line> lines = Lines(children, width);
        return lines.Sum(line => line.Height) + (Math.Max(0, lines.Count - 1) * LineGap);
    }

    protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
    {
        int y = 0;
        foreach (Line line in Lines(children, width))
        {
            int x = (int)Math.Max(0, (width - line.Width) * Justify);
            foreach ((nint child, int childWidth, int childHeight) in line.Items)
            {
                if (LastAtEnd && children.Count > 1 && child == children[^1]) x = Math.Max(x, width - childWidth);
                place(child, x, y + ((line.Height - childHeight) / 2), childWidth, childHeight);
                x += childWidth + Gap;
            }

            y += line.Height + LineGap;
        }
    }

    private List<Line> Lines(IReadOnlyList<nint> children, int width)
    {
        List<Line> lines = [];
        foreach (nint child in children)
        {
            (int minimum, int natural) = Size(child, Horizontal);
            int childWidth = Math.Max(minimum, Math.Min(natural, width));
            int childHeight = HeightAt(child, childWidth);
            if (lines.Count == 0 || lines[^1].Width + Gap + childWidth > width) lines.Add(new Line());
            Line line = lines[^1];
            line.Width += childWidth + (line.Items.Count > 0 ? Gap : 0);
            line.Height = Math.Max(line.Height, childHeight);
            line.Items.Add((child, childWidth, childHeight));
        }

        return lines;
    }

    private sealed class Line
    {
        public int Width { get; set; }
        public int Height { get; set; }
        public List<(nint Child, int Width, int Height)> Items { get; } = [];
    }
}

/// <summary>Equal columns, as many as fit, with rows as high as their highest tile.</summary>
internal sealed class TileLayout : LayoutRule
{
    private const int Gap = 12;

    public int MinimumTileWidth { get; set; } = 150;

    public int MaximumColumns { get; set; } = int.MaxValue;

    protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children)
    {
        int minimum = children.Count == 0 ? 0 : children.Max(child => Size(child, Horizontal).Minimum);
        int columns = Math.Min(Math.Max(1, children.Count), Math.Min(MaximumColumns, 6));
        return (minimum, Math.Max(minimum, (columns * MinimumTileWidth) + ((columns - 1) * Gap)));
    }

    protected override int Height(IReadOnlyList<nint> children, int width)
    {
        (int columns, int tileWidth) = Columns(children, width);
        int height = 0;
        foreach (nint[] row in children.Chunk(columns))
        {
            height += row.Max(child => HeightAt(child, tileWidth)) + (height > 0 ? Gap : 0);
        }

        return height;
    }

    protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
    {
        (int columns, int tileWidth) = Columns(children, width);
        int y = 0;
        foreach (nint[] row in children.Chunk(columns))
        {
            int rowHeight = row.Max(child => HeightAt(child, tileWidth));
            for (int index = 0; index < row.Length; index++) place(row[index], index * (tileWidth + Gap), y, tileWidth, rowHeight);
            y += rowHeight + Gap;
        }
    }

    private (int Columns, int TileWidth) Columns(IReadOnlyList<nint> children, int width)
    {
        int widest = children.Count == 0 ? 0 : children.Max(child => Size(child, Horizontal).Minimum);
        int least = Math.Max(MinimumTileWidth, widest);
        int columns = Math.Clamp((width + Gap) / (least + Gap), 1, MaximumColumns);
        return (columns, Math.Max(widest, (width - ((columns - 1) * Gap)) / columns));
    }
}

/// <summary>Two panes side by side, or one above the other when there is no room.</summary>
internal sealed class SplitLayout : LayoutRule
{
    private const int Gap = 18;
    private const int NarrowestPane = 240;

    public double Ratio { get; set; } = 0.5;

    protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children)
    {
        if (children.Count == 0) return (0, 0);
        return (children.Max(child => Size(child, Horizontal).Minimum),
            children.Sum(child => Size(child, Horizontal).Natural) + ((children.Count - 1) * Gap));
    }

    protected override int Height(IReadOnlyList<nint> children, int width)
    {
        if (children.Count == 0) return 0;
        if (Panes(children, width) is { } panes) return Math.Max(HeightAt(children[0], panes.First), HeightAt(children[1], panes.Second));
        return children.Sum(child => HeightAt(child, width)) + ((children.Count - 1) * Gap);
    }

    protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
    {
        if (Panes(children, width) is { } panes)
        {
            place(children[0], 0, 0, panes.First, height);
            place(children[1], panes.First + Gap, 0, panes.Second, height);
            return;
        }

        int y = 0;
        foreach (nint child in children)
        {
            int childHeight = HeightAt(child, width);
            place(child, 0, y, width, childHeight);
            y += childHeight + Gap;
        }
    }

    private (int First, int Second)? Panes(IReadOnlyList<nint> children, int width)
    {
        if (children.Count < 2) return null;
        int first = (int)((width - Gap) * Math.Clamp(Ratio, 0.1, 0.9));
        int second = width - Gap - first;
        bool fits = first >= Math.Max(NarrowestPane, Size(children[0], Horizontal).Minimum)
            && second >= Math.Max(NarrowestPane, Size(children[1], Horizontal).Minimum);
        return fits ? (first, second) : null;
    }
}

/// <summary>One child that keeps a proportion and stays under a height.</summary>
internal sealed class ProportionLayout : LayoutRule
{
    public double Ratio { get; set; } = 16.0 / 9;

    public int? MaximumHeight { get; set; }

    /// <summary>The width a small picture is not stretched beyond.</summary>
    public int? NaturalWidth { get; set; }

    protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children) => (0, FittingWidth(int.MaxValue / 2));

    protected override int Height(IReadOnlyList<nint> children, int width) => (int)Math.Round(FittingWidth(width) / Ratio);

    protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
    {
        int fitting = FittingWidth(width);
        foreach (nint child in children) place(child, 0, 0, fitting, (int)Math.Round(fitting / Ratio));
    }

    private int FittingWidth(int width)
    {
        double limit = Math.Min(width, NaturalWidth ?? 640);
        if (MaximumHeight is { } height) limit = Math.Min(limit, height * Ratio);
        return (int)limit;
    }
}

/// <summary>Children that share the width in proportion to their weights.</summary>
internal sealed class WeightLayout : LayoutRule
{
    private const int Gap = 2;

    public required int BarHeight { get; init; }

    public IReadOnlyList<double> Weights { get; set; } = [];

    protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children) => (0, 240);

    protected override int Height(IReadOnlyList<nint> children, int width) => BarHeight;

    protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
    {
        double total = Weights.Sum();
        if (total <= 0) return;
        double free = Math.Max(0, width - ((children.Count - 1) * Gap));
        double x = 0;
        for (int index = 0; index < children.Count; index++)
        {
            double share = Math.Max(3, free * Weights[index] / total);
            place(children[index], (int)x, 0, (int)Math.Min(share, Math.Max(1, width - x)), height);
            x += share + Gap;
        }
    }
}

/// <summary>
/// Children one over the other, as large as the one that has the words is at the width it really gets.
/// A sideways scroller or an overlay asks for the height of its narrowest content instead, which leaves
/// a gap below text that did not need to wrap.
/// </summary>
internal sealed class LayerLayout(Gtk.Widget content) : LayoutRule
{
    protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children) =>
        (0, Size(content.Handle.DangerousGetHandle(), Horizontal).Natural);

    protected override int Height(IReadOnlyList<nint> children, int width) => HeightAt(content.Handle.DangerousGetHandle(), width);

    protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
    {
        foreach (nint child in children) place(child, 0, 0, width, height);
    }
}

/// <summary>
/// A scroller around an editable text, as tall as the text is at the width it gets, up to a limit. The text
/// view cannot be asked: until it has been drawn once it answers with the height at hardly any width.
/// </summary>
internal sealed class TextLayout : LayoutRule
{
    private readonly Gtk.TextView view;
    private readonly int maximumHeight;

    private TextLayout(Gtk.TextView view, int maximumHeight)
    {
        this.view = view;
        this.maximumHeight = maximumHeight;
    }

    public static Gtk.Box Scroll(Gtk.TextView view, int minimumHeight, int maximumHeight)
    {
        Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetMinContentHeight(minimumHeight);
        scroller.SetChild(view);
        Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        box.Append(scroller);
        new TextLayout(view, maximumHeight).Attach(box);
        view.GetBuffer().OnChanged += (_, _) => box.QueueResize();
        // The view glides to the cursor by the height it had before the text grew, past where the text now
        // ends. Placing it once more gives the scroller the height the view really has.
        Gtk.Adjustment down = scroller.GetVadjustment();
        down.OnValueChanged += (_, _) =>
        {
            if ((int)down.GetPageSize() != view.GetHeight()) MainLoop.Soon(view.QueueAllocate);
        };
        return box;
    }

    protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children) =>
        children.Count == 0 ? (0, 0) : Size(children[0], Horizontal);

    protected override int Height(IReadOnlyList<nint> children, int width)
    {
        if (children.Count == 0) return 0;
        int room = Math.Max(1, width - view.GetLeftMargin() - view.GetRightMargin());
        int height = view.GetTopMargin() + view.GetBottomMargin();
        foreach (string paragraph in view.GetBuffer().Read().Split('\n'))
        {
            Pango.Layout text = view.CreatePangoLayout(paragraph);
            text.SetWrap(Pango.WrapMode.WordChar);
            text.SetWidth(room * Pango.Constants.SCALE);
            text.GetPixelSize(out _, out int lines);
            height += lines;
            if (height >= maximumHeight) break;
        }

        return Math.Max(Size(children[0], Vertical).Minimum, Math.Min(height, maximumHeight));
    }

    protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
    {
        foreach (nint child in children) place(child, 0, 0, width, height);
    }
}
