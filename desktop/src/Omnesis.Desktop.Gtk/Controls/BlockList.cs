// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>
/// Formatted text as one widget for each block. An answer that streams changes the label at its end
/// and leaves the others alone, so nothing above it is laid out again.
/// </summary>
internal sealed class BlockList : IDisposable
{
    private readonly Kit kit;
    private readonly Action<string> openLink;
    private readonly List<BlockWidget> shown = [];

    public BlockList(Kit kit, Action<string> openLink)
    {
        this.kit = kit;
        this.openLink = openLink;
        Widget.AddCssClass("omn-blocks");
        kit.Appearance.Changed += Refresh;
    }

    public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Vertical, 0);

    public void Compact(bool compact) => Widget.SetClass("compact", compact);

    public void Show(IReadOnlyList<Block> blocks)
    {
        for (int index = 0; index < blocks.Count; index++)
        {
            Block block = blocks[index];
            if (index < shown.Count && shown[index].Kind == block.Kind && shown[index].TryShow(block)) continue;
            BlockWidget next = Create(block);
            next.TryShow(block);
            Widget.InsertChildAfter(next.Widget, index == 0 ? null : shown[index - 1].Widget);
            if (index < shown.Count)
            {
                Widget.Remove(shown[index].Widget);
                shown[index] = next;
            }
            else
            {
                shown.Add(next);
            }
        }

        while (shown.Count > blocks.Count)
        {
            Widget.Remove(shown[^1].Widget);
            shown.RemoveAt(shown.Count - 1);
        }
    }

    public void Dispose() => kit.Appearance.Changed -= Refresh;

    private void Refresh()
    {
        foreach (BlockWidget widget in shown) widget.Refresh();
    }

    private SpanLabel NewLabel()
    {
        SpanLabel text = new(kit.Appearance, openLink);
        text.Label.SetSelectable(true);
        text.Label.SetHexpand(true);
        return text;
    }

    private BlockWidget Create(Block block) => block.Kind switch
    {
        BlockKind.Paragraph => new TextBlock(block.Kind, NewLabel()),
        BlockKind.Heading => new HeadingBlock(NewLabel()),
        BlockKind.Bullet or BlockKind.Numbered or BlockKind.Task => new ItemBlock(block.Kind, NewLabel()),
        BlockKind.Quote => new QuoteBlock(NewLabel()),
        BlockKind.Code => new CodeBlock(kit),
        BlockKind.Rule => new RuleBlock(),
        BlockKind.Table => new TableBlock(NewLabel),
    };

    private abstract class BlockWidget(BlockKind kind)
    {
        public BlockKind Kind { get; } = kind;

        public abstract Gtk.Widget Widget { get; }

        /// <summary>Changes what the widget shows. False when only another widget can show it.</summary>
        public abstract bool TryShow(Block block);

        public virtual void Refresh()
        {
        }
    }

    private sealed class TextBlock(BlockKind kind, SpanLabel text) : BlockWidget(kind)
    {
        public override Gtk.Widget Widget => text.Label;

        public override bool TryShow(Block block)
        {
            text.Show(block.Spans ?? []);
            return true;
        }

        public override void Refresh() => text.Refresh();
    }

    private sealed class HeadingBlock(SpanLabel text) : BlockWidget(BlockKind.Heading)
    {
        private static readonly string[] Classes = ["title-2", "title-3", "title-4", "heading"];

        public override Gtk.Widget Widget => text.Label;

        public override bool TryShow(Block block)
        {
            text.Label.AddCssClass("omn-block-heading");
            text.Label.SetOneClass(Classes, Classes[Math.Clamp((block.Level ?? 1) - 1, 0, Classes.Length - 1)]);
            text.Show(block.Spans ?? []);
            return true;
        }

        public override void Refresh() => text.Refresh();
    }

    private sealed class ItemBlock : BlockWidget
    {
        private const int Indent = 22;
        private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        private readonly SpanLabel text;
        private readonly Gtk.Label mark = Gtk.Label.New(null);
        private readonly Gtk.Image check = Gtk.Image.New();

        public ItemBlock(BlockKind kind, SpanLabel text)
            : base(kind)
        {
            this.text = text;
            box.AddCssClass("omn-list-item");
            mark.SetValign(Gtk.Align.Start);
            mark.SetXalign(1);
            mark.SetWidthChars(2);
            mark.AddCssClass("dim-label");
            mark.AddCssClass("numeric");
            check.SetValign(Gtk.Align.Start);
            check.SetMarginTop(2);
            mark.SetVisible(kind != BlockKind.Task);
            check.SetVisible(kind == BlockKind.Task);
            box.Append(mark);
            box.Append(check);
            box.Append(text.Label);
        }

        public override Gtk.Widget Widget => box;

        public override bool TryShow(Block block)
        {
            box.SetMarginStart(Indent * Math.Max(0, (block.Level ?? 1) - 1));
            mark.SetText(Kind == BlockKind.Numbered ? $"{(block.Number ?? 1).ToString(CultureInfo.CurrentCulture)}." : "•");
            bool done = block.Checked == true;
            check.SetFromIconName(done ? "omnesis-check-circle-symbolic" : "omnesis-circle-symbolic");
            check.SetClass("accent", done);
            check.SetClass("dim-label", !done);
            check.SetAccessibleLabel(done ? "Done" : "Not done");
            text.Show(block.Spans ?? []);
            return true;
        }

        public override void Refresh() => text.Refresh();
    }

    private sealed class QuoteBlock : BlockWidget
    {
        private readonly SpanLabel text;
        private readonly Adw.Bin bin = Adw.Bin.New();

        public QuoteBlock(SpanLabel text)
            : base(BlockKind.Quote)
        {
            this.text = text;
            bin.AddCssClass("omn-quote");
            bin.SetChild(text.Label);
        }

        public override Gtk.Widget Widget => bin;

        public override bool TryShow(Block block)
        {
            text.Show(block.Spans ?? []);
            return true;
        }

        public override void Refresh() => text.Refresh();
    }

    private sealed class CodeBlock(Kit kit) : BlockWidget(BlockKind.Code)
    {
        private readonly CodeCard card = new(kit.Copy);

        public override Gtk.Widget Widget => card.Widget;

        public override bool TryShow(Block block)
        {
            card.Show(Markup.PlainText(block.Spans ?? []), block.Language, copyable: true, wrap: false);
            return true;
        }
    }

    private sealed class RuleBlock() : BlockWidget(BlockKind.Rule)
    {
        private readonly Gtk.Separator separator = Gtk.Separator.New(Gtk.Orientation.Horizontal);

        public override Gtk.Widget Widget => separator;

        public override bool TryShow(Block block) => true;
    }

    private sealed class TableBlock : BlockWidget
    {
        private readonly Func<SpanLabel> newLabel;
        private const int NarrowestCell = 10;
        private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        private readonly Gtk.Grid grid = Gtk.Grid.New();
        private readonly Dictionary<(int Row, int Column), SpanLabel> cells = [];

        public TableBlock(Func<SpanLabel> newLabel)
            : base(BlockKind.Table)
        {
            this.newLabel = newLabel;
            grid.AddCssClass("omn-rich-table");
            grid.SetHalign(Gtk.Align.Start);
            grid.SetOverflow(Gtk.Overflow.Hidden);
            Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
            scroller.SetPolicy(Gtk.PolicyType.Automatic, Gtk.PolicyType.Never);
            scroller.SetChild(grid);
            box.Append(scroller);
            new SidewaysLayout(grid).Attach(box);
        }

        public override Gtk.Widget Widget => box;

        public override bool TryShow(Block block)
        {
            IReadOnlyList<RichTableRow> rows = block.Rows ?? [];
            if (cells.Keys.Any(cell => cell.Row >= rows.Count || cell.Column >= rows[cell.Row].Cells.Count)) return false;
            for (int row = 0; row < rows.Count; row++)
            {
                for (int column = 0; column < rows[row].Cells.Count; column++)
                {
                    if (!cells.TryGetValue((row, column), out SpanLabel? cell))
                    {
                        cells[(row, column)] = cell = newLabel();
                        cell.Label.SetMaxWidthChars(40);
                        cell.Label.AddCssClass(row == 0 ? "omn-table-head" : "omn-table-cell");
                        grid.Attach(cell.Label, column, row, 1, 1);
                    }

                    IReadOnlyList<Span> spans = rows[row].Cells[column];
                    cell.Label.SetWidthChars(Math.Min(NarrowestCell, Markup.PlainText(spans).Length));
                    cell.Show(spans);
                }
            }

            return true;
        }

        public override void Refresh()
        {
            foreach (SpanLabel cell in cells.Values) cell.Refresh();
        }
    }
}
