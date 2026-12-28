// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Microsoft.UI.Xaml.Automation;
using Windows.Foundation;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

internal sealed class TableView : WinView<TableProps>
{
    private static readonly Thickness RowPadding = new(16, 0, 8, 0);
    private readonly TableEvents events;
    private readonly Kit kit;
    private readonly Border frame = new() { CornerRadius = Corners.Of(), BorderThickness = new Thickness(1) };
    private readonly TableColumns columns = new();
    private readonly TableRowPanel header;
    private readonly StackPanel list = new();
    private readonly List<Heading> headings = [];
    private readonly List<Row> rows = [];

    public TableView(TableEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        header = new TableRowPanel(columns) { MinHeight = 40, Margin = RowPadding };
        columns.Rows.Add(header);
        StackPanel lines = new();
        lines.Children.Add(header);
        lines.Children.Add(BlockList.NewRule());
        lines.Children.Add(list);
        frame.Child = lines;
        frame.Wear(null, ("Background", "CardBackgroundFillColorDefaultBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));
        // Text has its real size only once it stands in the window.
        frame.Loaded += (_, _) => columns.Measure();
        new EdgeWatcher(() => events.HasReachEnd, events.ReachEnd).WatchAround(frame);
    }

    public override FrameworkElement Element => frame;

    public override bool Grows => true;

    public override void EventsChanged() => rows.ForEach(row => row.Activatable(events.HasActivate));

    public override void Update(TableProps props, PropertyChanges changes)
    {
        AutomationProperties.SetName(list, props.Label);
        bool reshaped = changes.Has(nameof(TableProps.Columns)) && !columns.Columns.SequenceEqual(props.Columns);
        if (reshaped)
        {
            columns.Reshape(props.Columns);
            headings.Clear();
            header.Children.Clear();
            foreach (Column column in props.Columns)
            {
                Heading heading = new(column, events);
                headings.Add(heading);
                header.Children.Add(heading.Element);
            }

            header.Children.Add(new Border());
        }

        foreach (Heading heading in headings) heading.Sorted(heading.Column.Id == props.SortColumn ? props.SortDescending == true : null);
        if (reshaped || changes.Has(nameof(TableProps.Rows))) ShowRows(props, reshaped);
        if (frame.IsLoaded) columns.Measure();
    }

    private void ShowRows(TableProps props, bool reshaped)
    {
        HashSet<string> wanted = [.. props.Rows.Select(row => row.Id)];
        foreach (Row gone in rows.Where(row => reshaped || !wanted.Contains(row.Id)).ToArray())
        {
            rows.Remove(gone);
            columns.Rows.Remove(gone.Cells);
            list.Children.Remove(gone.Element);
        }

        Dictionary<string, Row> known = rows.ToDictionary(row => row.Id);
        for (int index = 0; index < props.Rows.Count; index++)
        {
            DataRow data = props.Rows[index];
            if (!known.TryGetValue(data.Id, out Row? row))
            {
                row = new Row(data.Id, props.Columns, columns, events, kit);
                row.Activatable(events.HasActivate);
                columns.Rows.Add(row.Cells);
                rows.Insert(index, row);
                list.Children.Insert(index, row.Element);
            }
            else if (rows[index] != row)
            {
                int from = rows.IndexOf(row);
                rows.RemoveAt(from);
                rows.Insert(index, row);
                list.Children.Move((uint)from, (uint)index);
            }

            row.Show(data, first: index == 0);
        }
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
    [
        .. headings.Where(heading => heading.Column.Sortable == true).SelectMany(heading => Stage.Part(heading.Element, $"sort:{heading.Column.Id}", heading.Column.Title)),
        .. rows.SelectMany(row => row.Parts()),
    ];
#endif

    private static HorizontalAlignment Place(Column column) => (column.Align ?? Alignment.Start) switch
    {
        Alignment.Start or Alignment.Fill => HorizontalAlignment.Left,
        Alignment.Center => HorizontalAlignment.Center,
        Alignment.End => HorizontalAlignment.Right,
    };

    private sealed class Heading
    {
        private readonly FontIcon arrow = Symbols.NewIcon("", 10);

        public Heading(Column column, TableEvents events)
        {
            Column = column;
            TextBlock title = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
            title.Text = column.Title;
            StackPanel content = new() { Orientation = Orientation.Horizontal, Spacing = 4, HorizontalAlignment = Place(column), VerticalAlignment = VerticalAlignment.Center };
            content.Children.Add(title);
            if (column.Sortable != true)
            {
                Element = content;
                return;
            }

            content.Children.Add(arrow);
            // The padding of the button reaches into the gap, so its title stands over the cells.
            Button button = new() { Content = content, Padding = new Thickness(8, 4, 8, 4), Margin = new Thickness(-8, 0, -8, 0), HorizontalAlignment = Place(column), VerticalAlignment = VerticalAlignment.Center };
            button.Wear("SubtleButtonStyle");
            button.Click += (_, _) => events.Sort(column.Id);
            Element = button;
        }

        public Column Column { get; }

        public FrameworkElement Element { get; }

        /// <param name="descending">Null when the table is sorted by another column.</param>
        public void Sorted(bool? descending)
        {
            // The space stays, so choosing a column does not move its title.
            arrow.Opacity = descending is null ? 0 : 1;
            arrow.Glyph = descending == true ? Symbols.GlyphOf(SymbolName.ChevronDown) : Symbols.ChevronUp;
            if (Column.Sortable != true) return;
            AutomationProperties.SetName(Element, descending switch
            {
                null => $"Sort by {Column.Title}",
                true => $"{Column.Title}, sorted from the end",
                false => $"{Column.Title}, sorted",
            });
        }
    }

    private sealed class Row
    {
        private readonly List<CellContent> cells = [];
        private readonly BusyMark busy = new();
        private readonly MoreMenu more;
        private readonly Surface surface;
        private DataRow? shown;

        public Row(string id, IReadOnlyList<Column> columns, TableColumns widths, TableEvents events, Kit kit)
        {
            Id = id;
            Cells = new TableRowPanel(widths) { MinHeight = 48, Margin = RowPadding };
            foreach (Column column in columns)
            {
                CellContent cell = new(column, kit, link => events.Link(new RowChoice { Row = id, Choice = link }));
                cells.Add(cell);
                Cells.Children.Add(cell.Element);
            }

            surface = new Surface(Cells, () => events.Activate(id), flat: true);
            more = new MoreMenu(Element, item => events.Menu(new RowChoice { Row = id, Choice = item }));
            StackPanel end = new() { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
            end.Children.Add(busy.Element);
            end.Children.Add(more.Button);
            Cells.Children.Add(end);
            Element.BorderThickness = new Thickness(0, 1, 0, 0);
            Element.Child = surface.Element;
        }

        public string Id { get; }

        public Border Element { get; } = new();

        public TableRowPanel Cells { get; }

        public void Activatable(bool activatable) => surface.Activatable(activatable);

        public void Show(DataRow data, bool first)
        {
            DataRow? before = shown;
            shown = data;
            foreach ((CellContent cell, Cell value) in cells.Zip(data.Cells)) cell.Show(value, data.Selected == true);
            busy.Show(data.Busy == true);
            if (data.Cells.FirstOrDefault()?.Text is { } name) more.Describe(name);
            Element.Wear(null,
                ("Background", data.Selected == true ? "OmnesisSelectedBrush" : "SubtleFillColorTransparentBrush"),
                ("BorderBrush", first ? "SubtleFillColorTransparentBrush" : "DividerStrokeColorDefaultBrush"));
            surface.Describe(string.Join(", ", data.Cells.Select(cell => cell.Text ?? cell.Status?.Label).Where(text => text is not null)));
            AutomationProperties.SetItemStatus(Element, data.Selected == true ? "Selected" : "");
            if (before is null || !(before.Menu ?? []).SequenceEqual(data.Menu ?? [])) more.Show(data.Menu);
        }

#if AUTOMATION
        public IEnumerable<AutomationPart> Parts() =>
        [
            .. Stage.Part(Element, Id, shown?.Cells.FirstOrDefault()?.Text, shown?.Selected == true),
            .. cells.SelectMany(cell => Stage.Part(cell.LinkButton, $"link:{Id}", null)),
            .. more.Parts().Select(part => part with { Id = $"{Id}:{part.Id}" }),
        ];
#endif
    }

    private sealed class CellContent
    {
        private readonly IconImage icon;
        private readonly TextBlock text = Look.NewText("BodyTextBlockStyle", wrap: false);
        private readonly TextBlock detail = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
        private readonly StatusMark status = new();
        private readonly TextBlock linkText = new() { TextTrimming = TextTrimming.CharacterEllipsis };
        private Cell? shown;

        public CellContent(Column column, Kit kit, Action<string> openLink)
        {
            icon = new IconImage(kit.Assets, 16, 20);
            HorizontalAlignment across = Place(column);
            text.HorizontalAlignment = detail.HorizontalAlignment = across;
            LinkButton.Content = linkText;
            LinkButton.HorizontalAlignment = across;
            LinkButton.Wear("OmnesisLinkButtonStyle");
            LinkButton.Click += (_, _) =>
            {
                if (shown?.Link is { } link) openLink(link);
            };
            StackPanel words = new() { VerticalAlignment = VerticalAlignment.Center };
            words.Children.Add(status.Element);
            words.Children.Add(text);
            words.Children.Add(LinkButton);
            words.Children.Add(detail);
            Element.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Element.ColumnDefinitions.Add(new ColumnDefinition());
            Element.HorizontalAlignment = across;
            Element.Padding = new Thickness(0, 6, 0, 6);
            Grid.SetColumn(words, 1);
            Element.Children.Add(icon.Element);
            Element.Children.Add(words);
        }

        public Grid Element { get; } = new() { ColumnSpacing = 12, VerticalAlignment = VerticalAlignment.Center };

        public Button LinkButton { get; } = new();

        public void Show(Cell cell, bool selected)
        {
            if (cell == shown) return;
            shown = cell;
            icon.Show(cell.Icon);
            Element.ColumnSpacing = cell.Icon is null ? 0 : 12;
            status.Show(cell.Status);
            // On the surface of a selected row the tones are hard to read.
            text.Type(cell.Strong == true ? "BodyStrongTextBlockStyle" : "BodyTextBlockStyle", selected ? null : cell.Tone);
            text.Show(cell.Link is null ? cell.Text : null);
            LinkButton.Show(cell.Link is not null);
            linkText.Text = cell.Text ?? cell.Link ?? "";
            linkText.FontWeight = cell.Strong == true ? Microsoft.UI.Text.FontWeights.SemiBold : Microsoft.UI.Text.FontWeights.Normal;
            detail.Show(cell.Detail);
            ToolTipService.SetToolTip(Element, cell.Tooltip);
        }
    }
}

/// <summary>
/// The widths of a table's columns, shared by its heading and its rows. A column that does not fit is
/// left out, the one with the highest priority number first.
/// </summary>
internal sealed class TableColumns
{
    public const double Gap = 16;
    private const double NarrowestShare = 120;
    private double[] fitting = [];

    public IReadOnlyList<Column> Columns { get; private set; } = [];

    public List<TableRowPanel> Rows { get; } = [];

    /// <summary>The width of what stands after the last column.</summary>
    public double End { get; private set; }

    public double Natural => fitting.Sum() + (fitting.Length * Gap) + End;

    public void Reshape(IReadOnlyList<Column> columns)
    {
        Columns = columns;
        fitting = new double[columns.Count];
        End = 0;
    }

    /// <summary>
    /// Finds the widest cell of each column. Called after the content changed. A column keeps the most it
    /// ever needed, so the table stands still while a state comes and goes.
    /// </summary>
    public void Measure()
    {
        foreach (TableRowPanel row in Rows)
        {
            for (int index = 0; index < row.Children.Count; index++)
            {
                row.Children[index].Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
                double natural = Math.Ceiling(row.Children[index].DesiredSize.Width);
                if (index < fitting.Length) fitting[index] = Math.Max(fitting[index], natural);
                else End = Math.Max(End, natural);
            }
        }

        foreach (TableRowPanel row in Rows) row.InvalidateMeasure();
    }

    /// <returns>The width of each column, or null for one that is left out.</returns>
    public double?[] Widths(double total)
    {
        double?[] widths = new double?[Columns.Count];
        if (Columns.Count == 0) return widths;
        double free = total - (End > 0 ? End + Gap : 0);
        List<int> visible = [.. Enumerable.Range(0, Columns.Count)];
        while (visible.Count > 1 && visible.Sum(Least) + ((visible.Count - 1) * Gap) > free)
        {
            visible.Remove(visible.OrderByDescending(index => Columns[index].Priority ?? 0).ThenByDescending(index => index).First());
        }

        foreach (int index in visible) widths[index] = Least(index);
        double spare = Math.Max(0, free - ((visible.Count - 1) * Gap) - visible.Sum(Least));

        // Room goes first to what is cut short, and only then to columns that already show everything.
        List<int> cut = [.. visible.Where(index => widths[index] < fitting[index])];
        while (spare > 0.5 && cut.Count > 0)
        {
            double weights = cut.Sum(Weight);
            double given = 0;
            foreach (int index in cut)
            {
                double more = Math.Min(fitting[index] - widths[index]!.Value, spare * Weight(index) / weights);
                widths[index] += more;
                given += more;
            }

            spare -= given;
            cut.RemoveAll(index => widths[index] >= fitting[index] - 0.01);
        }

        double all = visible.Sum(Weight);
        if (all <= 0) widths[visible[0]] += spare;
        else foreach (int index in visible) widths[index] += spare * Weight(index) / all;
        return widths;
    }

    private double Weight(int index) => Columns[index].Weight ?? 1;

    private double Least(int index) => Weight(index) <= 0 ? fitting[index] : Math.Min(fitting[index], NarrowestShare * Math.Max(1, Weight(index)));
}

/// <summary>One line of a table: a cell for each column, and one more at the end.</summary>
internal sealed partial class TableRowPanel(TableColumns columns) : Panel
{
    protected override Size MeasureOverride(Size available)
    {
        double width = double.IsInfinity(available.Width) ? columns.Natural : available.Width;
        double?[] widths = columns.Widths(width);
        double height = 0;
        for (int index = 0; index < Children.Count; index++)
        {
            double wide = index < widths.Length ? widths[index] ?? 0 : columns.End;
            Children[index].Measure(new Size(wide, double.PositiveInfinity));
            if (index >= widths.Length || widths[index] is not null) height = Math.Max(height, Children[index].DesiredSize.Height);
        }

        return new Size(width, height);
    }

    protected override Size ArrangeOverride(Size final)
    {
        double?[] widths = columns.Widths(final.Width);
        double x = 0;
        for (int index = 0; index < Children.Count && index < widths.Length; index++)
        {
            bool shown = widths[index] is not null;
            Children[index].Opacity = shown ? 1 : 0;
            Children[index].IsHitTestVisible = shown;
            double wide = widths[index] ?? 0;
            Children[index].Arrange(new Rect(x, 0, wide, final.Height));
            if (shown) x += wide + TableColumns.Gap;
        }

        if (Children.Count > widths.Length) Children[^1].Arrange(new Rect(final.Width - columns.End, 0, columns.End, final.Height));
        return final;
    }
}

internal sealed class TimelineView : WinView<TimelineProps>
{
    private readonly Kit kit;
    private readonly PanelSlot items;

    public TimelineView(Kit kit)
    {
        this.kit = kit;
        items = new PanelSlot(new StackingPanel(), hidesWhenEmpty: false) { Placing = child => ((TimelineItemView)child).GroupChanged = Arrange };
        items.Changed += () => kit.AfterPatch(Arrange);
    }

    public override FrameworkElement Element => items.Panel;

    public override bool Grows => true;

    public override void Update(TimelineProps props, PropertyChanges changes) => AutomationProperties.SetName(items.Panel, props.Label);

    protected override ISlot Slot(string name) => name == Slots.Children ? items : base.Slot(name);

    private void Arrange()
    {
        TimelineItemView? before = null;
        foreach (TimelineItemView item in items.Children.Cast<TimelineItemView>())
        {
            item.Join(before);
            before = item;
        }

        before?.End();
    }
}

/// <summary>A card beside its point on the line that joins the items.</summary>
internal sealed class TimelineItemView : WinView<TimelineItemProps>
{
    private const double BandCorner = 12;
    /// <summary>The narrowest card that keeps its time beside the title.</summary>
    private const double RoomForTime = 280;
    private readonly TimelineItemEvents events;
    private readonly Kit kit;
    private readonly Border band = new() { Padding = new Thickness(12, 0, 12, 0) };
    private readonly Grid heading = new() { ColumnSpacing = 12, Margin = new Thickness(0, 12, 0, 10) };
    private readonly TextBlock headingText = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly Border headingLine = new() { Height = 2, VerticalAlignment = VerticalAlignment.Center };
    private readonly Border above = new() { Width = 2, Height = 21, VerticalAlignment = VerticalAlignment.Top };
    private readonly Border below = new() { Width = 2, Margin = new Thickness(0, 21, 0, 0) };
    private readonly Surface surface;
    private readonly IconImage icon;
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle");
    private readonly TextBlock subtitle = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
    private readonly TextBlock time = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly StatusMark status = new();
    private readonly FontIcon arrow = Symbols.NewIcon(SymbolName.ChevronDown, 12);
    private readonly Button toggle = new() { Width = 32, Height = 32, Padding = new Thickness(0), VerticalAlignment = VerticalAlignment.Center };
    private readonly Border frame = new() { Margin = new Thickness(12, 0, 12, 12) };
    private readonly PanelSlot children = PanelSlot.Column(8);
    private readonly PanelSlot actions = PanelSlot.Line(4);
    private bool expanded = true;

    public TimelineItemView(TimelineItemEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        icon = new IconImage(kit.Assets, 16, 20);
        AutomationProperties.SetHeadingLevel(headingText, Microsoft.UI.Xaml.Automation.Peers.AutomationHeadingLevel.Level3);
        StackPanel words = new() { VerticalAlignment = VerticalAlignment.Center };
        words.Children.Add(title);
        words.Children.Add(subtitle);
        time.VerticalAlignment = VerticalAlignment.Center;
        Grid content = new() { ColumnSpacing = 12, Padding = new Thickness(12, 8, 12, 8), MinHeight = 40 };
        foreach (GridLength width in new[] { new GridLength(20), new GridLength(1, GridUnitType.Star), GridLength.Auto, GridLength.Auto })
        {
            content.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
        }

        content.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        content.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        FrameworkElement[] parts = [icon.Element, words, status.Element, time];
        for (int column = 0; column < parts.Length; column++)
        {
            Grid.SetColumn(parts[column], column);
            content.Children.Add(parts[column]);
        }

        // Beside the time, a narrow card would leave its title less room than a word takes.
        content.SizeChanged += (_, change) =>
        {
            bool under = change.NewSize.Width < RoomForTime;
            Grid.SetRow(time, under ? 1 : 0);
            Grid.SetColumn(time, under ? 1 : 3);
            Grid.SetColumnSpan(time, under ? 3 : 1);
        };

        surface = new Surface(content, () =>
        {
            if (events.HasActivate) events.Activate();
            else Toggle();
        }, flat: true);
        toggle.Content = arrow;
        toggle.Wear("SubtleButtonStyle");
        toggle.Click += (_, _) => Toggle();
        Grid line = new() { ColumnSpacing = 4 };
        line.ColumnDefinitions.Add(new ColumnDefinition());
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(actions.Panel, 1);
        Grid.SetColumn(toggle, 2);
        line.Children.Add(surface.Element);
        line.Children.Add(actions.Panel);
        line.Children.Add(toggle);
        frame.Child = children.Panel;
        children.Changed += ShowChildren;
        headingText.FontWeight = Microsoft.UI.Text.FontWeights.Bold;
        headingText.CharacterSpacing = 60;
        heading.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        heading.ColumnDefinitions.Add(new ColumnDefinition());
        headingLine.Wear(null, ("Background", "AccentTextFillColorPrimaryBrush"));
        Grid.SetColumn(headingLine, 1);
        heading.Children.Add(headingText);
        heading.Children.Add(headingLine);

        StackPanel inside = new();
        inside.Children.Add(line);
        inside.Children.Add(frame);
        Border card = new() { Child = inside, CornerRadius = Corners.Of(), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 10) };
        card.Wear(null, ("Background", "CardBackgroundFillColorDefaultBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));

        // The point lies beside the first line of the card.
        Border dot = new() { Width = 9, Height = 9, CornerRadius = new CornerRadius(4.5), Margin = new Thickness(0, 17, 0, 0), VerticalAlignment = VerticalAlignment.Top };
        dot.Wear(null, ("Background", "AccentTextFillColorPrimaryBrush"));
        foreach (Border piece in new[] { above, below }) piece.Wear(null, ("Background", "CardStrokeColorDefaultBrush"));
        Grid step = new() { ColumnSpacing = 12 };
        step.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(9) });
        step.ColumnDefinitions.Add(new ColumnDefinition());
        foreach (Border piece in new[] { above, below, dot }) step.Children.Add(piece);
        Grid.SetColumn(card, 1);
        step.Children.Add(card);

        StackPanel panel = new();
        panel.Children.Add(heading);
        panel.Children.Add(step);
        band.Child = panel;
    }

    public override FrameworkElement Element => band;

    public override bool Grows => true;

    public string? Group { get; private set; }

    public Action? GroupChanged { get; set; }

    private bool Inside { get; set; }

    /// <summary>Draws the heading, the line and the band as they follow from the item before.</summary>
    public void Join(TimelineItemView? before)
    {
        bool starts = Group is not null && Group != before?.Group;
        bool crosses = starts && Inside != (before?.Inside ?? false);
        Look.Show(heading, starts);
        Look.Show(headingLine, crosses);
        headingText.Wear(null, ("Foreground", crosses ? "AccentTextFillColorPrimaryBrush" : "TextFillColorSecondaryBrush"));
        Look.Show(above, before is not null && !starts);
        Look.Show(below, true);
        band.Wear(null, ("Background", Inside ? "OmnesisBandBrush" : "SubtleFillColorTransparentBrush"));
        double top = Inside && before?.Inside != true ? BandCorner : 0;
        band.CornerRadius = new CornerRadius(top, top, 0, 0);
        if (before is null) return;
        if (starts) Look.Show(before.below, false);
        if (before.Inside && !Inside) before.CloseBand();
    }

    /// <summary>Ends the line and the band at the last item.</summary>
    public void End()
    {
        Look.Show(below, false);
        if (Inside) CloseBand();
    }

    private void CloseBand() => band.CornerRadius = band.CornerRadius with { BottomLeft = BandCorner, BottomRight = BandCorner };

    public override void EventsChanged() => ShowButton();

    public override void Update(TimelineItemProps props, PropertyChanges changes)
    {
        if (Group != props.Group || Inside != (props.Inside == true))
        {
            Group = props.Group;
            Inside = props.Inside == true;
            // Windows has no capitals as a style of text; a screen reader gets the words as they are.
            headingText.Text = props.Group?.ToUpper(CultureInfo.CurrentCulture) ?? "";
            AutomationProperties.SetName(headingText, props.Group ?? "");
            if (GroupChanged is { } changed) kit.AfterPatch(changed);
        }

        icon.Show(props.Icon);
        title.Text = props.Title;
        subtitle.Show(props.Subtitle);
        time.Show(props.Time);
        status.Show(props.Status);
        toggle.Show(props.Expanded is not null);
        Expand(props.Expanded != false);
        ShowButton();
        surface.Describe(string.Join(", ", new[] { props.Title, props.Subtitle, props.Time }.Where(part => part is not null)));
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };

    private void ShowButton() => surface.Activatable(events.HasActivate || toggle.Visibility == Visibility.Visible);

    private void Toggle()
    {
        Expand(!expanded);
        events.Toggle(expanded);
    }

    private void Expand(bool open)
    {
        expanded = open;
        ShowChildren();
        arrow.Glyph = Symbols.GlyphOf(open ? SymbolName.ChevronDown : SymbolName.ChevronRight);
        string words = open ? "Hide Details" : "Show Details";
        ToolTipService.SetToolTip(toggle, words);
        AutomationProperties.SetName(toggle, words);
    }

    private void ShowChildren() => Look.Show(frame, expanded && children.Children.Count > 0);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        [.. Stage.Part(toggle, "toggle", null, expanded), .. Stage.Part(surface.Element, "activate", title.Text)];
#endif
}
