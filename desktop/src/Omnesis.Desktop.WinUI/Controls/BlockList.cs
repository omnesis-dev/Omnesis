// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Omnesis.Desktop.WinUI.Views;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>
/// Formatted text as one element for each block. An answer that streams changes the element at its end
/// and leaves the others alone, with their selection.
/// </summary>
internal sealed class BlockList(Kit kit, Action<string> openLink)
{
    private readonly List<BlockElement> shown = [];
    private bool compact;

    public StackPanel Element { get; } = new();

    public void Compact(bool next)
    {
        compact = next;
        Space();
    }

    public void Show(IReadOnlyList<Block> blocks)
    {
        for (int index = 0; index < blocks.Count; index++)
        {
            Block block = blocks[index];
            if (index < shown.Count && shown[index].Kind == block.Kind && shown[index].TryShow(block)) continue;
            BlockElement next = Create(block);
            next.TryShow(block);
            if (index < shown.Count)
            {
                Element.Children[index] = next.Element;
                shown[index] = next;
            }
            else
            {
                Element.Children.Add(next.Element);
                shown.Add(next);
            }
        }

        while (shown.Count > blocks.Count)
        {
            Element.Children.RemoveAt(shown.Count - 1);
            shown.RemoveAt(shown.Count - 1);
        }

        Space();
    }

    /// <summary>Entries of one list stand closer together than paragraphs.</summary>
    private void Space()
    {
        double usual = compact ? 4 : 10;
        for (int index = 0; index < shown.Count; index++)
        {
            double above = index == 0 ? 0
                : shown[index] is ItemBlock && shown[index - 1] is ItemBlock ? compact ? 2 : 5
                : shown[index] is HeadingBlock ? usual + 6 : usual;
            Thickness margin = new(0, above, 0, 0);
            if (shown[index].Element.Margin != margin) shown[index].Element.Margin = margin;
        }
    }

    private SpanLabel NewLabel(string ramp = "BodyRichTextBlockStyle", TextTone? tone = null) => new(openLink, ramp: ramp, tone: tone);

    private BlockElement Create(Block block) => block.Kind switch
    {
        BlockKind.Paragraph => new TextBlockElement(block.Kind, NewLabel()),
        BlockKind.Heading => new HeadingBlock(NewLabel()),
        BlockKind.Bullet or BlockKind.Numbered or BlockKind.Task => new ItemBlock(block.Kind, NewLabel()),
        BlockKind.Quote => new QuoteBlock(NewLabel(tone: TextTone.Secondary)),
        BlockKind.Code => new CodeBlock(kit),
        BlockKind.Rule => new RuleBlock(),
        BlockKind.Table => new TableBlock(() => NewLabel()),
    };

    private abstract class BlockElement(BlockKind kind)
    {
        public BlockKind Kind { get; } = kind;

        public abstract FrameworkElement Element { get; }

        /// <summary>Changes what the element shows. False when only another element can show it.</summary>
        public abstract bool TryShow(Block block);
    }

    private sealed class TextBlockElement(BlockKind kind, SpanLabel text) : BlockElement(kind)
    {
        public override FrameworkElement Element => text.Element;

        public override bool TryShow(Block block)
        {
            text.Show(block.Spans ?? []);
            return true;
        }
    }

    private sealed class HeadingBlock(SpanLabel text) : BlockElement(BlockKind.Heading)
    {
        private static readonly (double Size, double Line)[] Sizes = [(22, 30), (18, 25), (16, 23), (14, 20)];

        public override FrameworkElement Element => text.Element;

        public override bool TryShow(Block block)
        {
            (double size, double line) = Sizes[Math.Clamp((block.Level ?? 1) - 1, 0, Sizes.Length - 1)];
            text.Element.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
            text.Element.FontSize = size;
            text.Element.LineHeight = line;
            AutomationProperties.SetHeadingLevel(text.Element, (AutomationHeadingLevel)Math.Clamp((block.Level ?? 1) + 1, 1, 9));
            text.Show(block.Spans ?? []);
            return true;
        }
    }

    private sealed class ItemBlock : BlockElement
    {
        private const int Indent = 22;
        private readonly Grid grid = new() { ColumnSpacing = 8 };
        private readonly SpanLabel text;
        private readonly TextBlock mark = Look.NewText("BodyTextBlockStyle", TextTone.Secondary, wrap: false);
        private readonly FontIcon check = Symbols.NewIcon("", 14);

        public ItemBlock(BlockKind kind, SpanLabel text)
            : base(kind)
        {
            this.text = text;
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto, MinWidth = 20 });
            grid.ColumnDefinitions.Add(new ColumnDefinition());
            mark.HorizontalAlignment = HorizontalAlignment.Right;
            check.VerticalAlignment = VerticalAlignment.Top;
            check.Margin = new Thickness(0, 3, 0, 0);
            mark.Show(kind != BlockKind.Task);
            check.Show(kind == BlockKind.Task);
            Grid.SetColumn(text.Element, 1);
            grid.Children.Add(mark);
            grid.Children.Add(check);
            grid.Children.Add(text.Element);
        }

        public override FrameworkElement Element => grid;

        public override bool TryShow(Block block)
        {
            grid.Padding = new Thickness(Indent * Math.Max(0, (block.Level ?? 1) - 1), 0, 0, 0);
            mark.Text = Kind == BlockKind.Numbered ? $"{(block.Number ?? 1).ToString(CultureInfo.CurrentCulture)}." : "•";
            bool done = block.Checked == true;
            check.Glyph = done ? Symbols.CircleCheck : Symbols.Circle;
            check.Wear(null, ("Foreground", Look.ColorOf(done ? TextTone.Accent : TextTone.Secondary)!));
            AutomationProperties.SetName(check, done ? "Done" : "Not done");
            text.Show(block.Spans ?? []);
            return true;
        }
    }

    private sealed class QuoteBlock : BlockElement
    {
        private readonly SpanLabel text;
        private readonly Border border = new() { BorderThickness = new Thickness(3, 0, 0, 0), Padding = new Thickness(12, 2, 0, 2) };

        public QuoteBlock(SpanLabel text)
            : base(BlockKind.Quote)
        {
            this.text = text;
            border.Wear(null, ("BorderBrush", "ControlStrongStrokeColorDisabledBrush"));
            border.Child = text.Element;
        }

        public override FrameworkElement Element => border;

        public override bool TryShow(Block block)
        {
            text.Show(block.Spans ?? []);
            return true;
        }
    }

    private sealed class CodeBlock(Kit kit) : BlockElement(BlockKind.Code)
    {
        private readonly CodeCard card = new(text => kit.Copy(text));

        public override FrameworkElement Element => card.Element;

        public override bool TryShow(Block block)
        {
            card.Show(SpanLabel.PlainText(block.Spans ?? []), block.Language, copyable: true, wrap: false);
            return true;
        }
    }

    private sealed class RuleBlock() : BlockElement(BlockKind.Rule)
    {
        private readonly Border line = NewRule();

        public override FrameworkElement Element => line;

        public override bool TryShow(Block block) => true;
    }

    private sealed class TableBlock : BlockElement
    {
        private readonly Func<SpanLabel> newLabel;
        private readonly ScrollViewer scroller = new()
        {
            HorizontalScrollMode = ScrollMode.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalScrollMode = ScrollMode.Disabled,
            VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
        };
        private readonly Border frame = new() { CornerRadius = new CornerRadius(4), BorderThickness = new Thickness(1), HorizontalAlignment = HorizontalAlignment.Left };
        private readonly Grid grid = new();
        private readonly Dictionary<(int Row, int Column), SpanLabel> cells = [];

        public TableBlock(Func<SpanLabel> newLabel)
            : base(BlockKind.Table)
        {
            this.newLabel = newLabel;
            frame.Wear(null, ("Background", "CardBackgroundFillColorDefaultBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));
            frame.Child = grid;
            scroller.Content = frame;
        }

        public override FrameworkElement Element => scroller;

        public override bool TryShow(Block block)
        {
            IReadOnlyList<RichTableRow> rows = block.Rows ?? [];
            if (cells.Keys.Any(cell => cell.Row >= rows.Count || cell.Column >= rows[cell.Row].Cells.Count)) return false;
            while (grid.RowDefinitions.Count < rows.Count) grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            int columns = rows.Count == 0 ? 0 : rows.Max(row => row.Cells.Count);
            while (grid.ColumnDefinitions.Count < columns) grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto, MaxWidth = 320 });
            for (int row = 0; row < rows.Count; row++)
            {
                for (int column = 0; column < rows[row].Cells.Count; column++)
                {
                    if (!cells.TryGetValue((row, column), out SpanLabel? cell))
                    {
                        cells[(row, column)] = cell = newLabel();
                        if (row == 0) cell.Element.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
                        Border border = new() { Child = cell.Element, Padding = new Thickness(12, 7, 12, 8), BorderThickness = new Thickness(0, row == 0 ? 0 : 1, 0, 0) };
                        border.Wear(null, ("BorderBrush", "DividerStrokeColorDefaultBrush"), ("Background", row == 0 ? "CardBackgroundFillColorSecondaryBrush" : "SubtleFillColorTransparentBrush"));
                        Grid.SetRow(border, row);
                        Grid.SetColumn(border, column);
                        grid.Children.Add(border);
                    }

                    cell.Show(rows[row].Cells[column]);
                }
            }

            return true;
        }
    }

    public static Border NewRule()
    {
        Border line = new() { Height = 1 };
        line.Wear(null, ("Background", "DividerStrokeColorDefaultBrush"));
        AutomationProperties.SetAccessibilityView(line, AccessibilityView.Raw);
        return line;
    }
}
