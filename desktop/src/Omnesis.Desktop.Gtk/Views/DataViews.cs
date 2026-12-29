// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class TableView : GtkView<TableProps>
{
    private readonly TableEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private readonly Gtk.Box header = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.ListBox list = Gtk.ListBox.New();
    private readonly TableColumns columns = new();
    private readonly List<HeadingWidget> headings = [];
    private readonly List<RowWidget> rows = [];

    public TableView(TableEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        header.AddCssClass("omn-table-header");
        columns.AddRow(header);
        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.AddCssClass("omn-table");
        list.OnRowActivated += (_, activated) =>
        {
            if (rows.Find(row => row.Widget == activated.Row) is { } chosen) events.Activate(chosen.Id);
        };
        box.AddCssClass("card");
        box.SetOverflow(Gtk.Overflow.Hidden);
        box.Append(header);
        box.Append(Gtk.Separator.New(Gtk.Orientation.Horizontal));
        box.Append(list);
        new EdgeWatcher(() => events.HasReachEnd, events.ReachEnd).WatchAround(box);
        AtEnd(() => rows.ForEach(row => row.Dispose()));
    }

    public override Gtk.Widget Widget => box;

    public override void EventsChanged() => rows.ForEach(row => row.Widget.SetActivatable(events.HasActivate));

    public override void Update(TableProps props, PropertyChanges changes)
    {
        list.SetAccessibleLabel(props.Label);
        bool reshaped = changes.Has(nameof(TableProps.Columns)) && !columns.Columns.SequenceEqual(props.Columns);
        if (reshaped)
        {
            columns.Reshape(props.Columns);
            headings.Clear();
            while (header.GetFirstChild() is { } old) header.Remove(old);
            foreach (Column column in props.Columns)
            {
                HeadingWidget heading = new(column, events);
                headings.Add(heading);
                header.Append(heading.Widget);
            }

            header.Append(Gtk.Box.New(Gtk.Orientation.Horizontal, 0));
        }

        foreach (HeadingWidget heading in headings) heading.Sorted(heading.Column.Id == props.SortColumn ? props.SortDescending == true : null);
        if (reshaped || changes.Has(nameof(TableProps.Rows))) ShowRows(props, reshaped);
        columns.Measure();
    }

    private void ShowRows(TableProps props, bool reshaped)
    {
        HashSet<string> wanted = [.. props.Rows.Select(row => row.Id)];
        foreach (RowWidget gone in rows.Where(row => reshaped || !wanted.Contains(row.Id)).ToArray())
        {
            rows.Remove(gone);
            columns.RemoveRow(gone.Content);
            list.Remove(gone.Widget);
            gone.Dispose();
        }

        Dictionary<string, RowWidget> known = rows.ToDictionary(row => row.Id);
        for (int index = 0; index < props.Rows.Count; index++)
        {
            DataRow data = props.Rows[index];
            if (!known.TryGetValue(data.Id, out RowWidget? row))
            {
                row = new RowWidget(data.Id, props.Columns, events, kit);
                row.Widget.SetActivatable(events.HasActivate);
                columns.AddRow(row.Content);
                rows.Insert(index, row);
                list.Insert(row.Widget, index);
            }
            else if (rows[index] != row)
            {
                rows.Remove(row);
                rows.Insert(index, row);
                list.Remove(row.Widget);
                list.Insert(row.Widget, index);
            }

            row.Show(data);
        }
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
    [
        .. headings.Where(heading => heading.Column.Sortable == true).SelectMany(heading => Automation.Geometry.Part(heading.Widget, $"sort:{heading.Column.Id}", heading.Column.Title, false)),
        .. rows.SelectMany(row => row.Parts()),
    ];
#endif

    private sealed class HeadingWidget
    {
        private readonly Gtk.Image arrow = Gtk.Image.New();

        public HeadingWidget(Column column, TableEvents events)
        {
            Column = column;
            Gtk.Label title = Gtk.Label.New(column.Title);
            title.SetEllipsize(Pango.EllipsizeMode.End);
            title.AddCssClass("caption-heading");
            title.AddCssClass("dim-label");
            Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
            content.SetHalign((column.Align ?? Alignment.Start) switch
            {
                Alignment.Start or Alignment.Fill => Gtk.Align.Start,
                Alignment.Center => Gtk.Align.Center,
                Alignment.End => Gtk.Align.End,
            });
            content.Append(title);
            content.Append(arrow);
            if (column.Sortable != true)
            {
                Widget = content;
                content.AddCssClass("omn-table-heading");
                return;
            }

            Gtk.Button button = Gtk.Button.New();
            button.AddCssClass("flat");
            button.AddCssClass("omn-table-heading");
            button.SetChild(content);
            button.OnClicked += (_, _) => events.Sort(column.Id);
            Widget = button;
        }

        public Column Column { get; }

        public Gtk.Widget Widget { get; }

        /// <param name="descending">Null when the table is sorted by another column.</param>
        public void Sorted(bool? descending)
        {
            // The space stays, so choosing a column does not move its title.
            arrow.SetVisible(Column.Sortable == true);
            arrow.SetOpacity(descending is null ? 0 : 1);
            arrow.ShowIcon(descending == true ? "pan-down-symbolic" : "pan-up-symbolic");
            if (Column.Sortable != true) return;
            Widget.SetAccessibleLabel(descending switch
            {
                null => $"Sort by {Column.Title}",
                true => $"{Column.Title}, sorted from the end",
                false => $"{Column.Title}, sorted",
            });
        }
    }

    private sealed class RowWidget : IDisposable
    {
        private readonly List<CellWidget> cells = [];
        private readonly BusyMark busy = new();
        private readonly MoreButton more;
        private readonly ContextMenu context;
        private DataRow? shown;

        public RowWidget(string id, IReadOnlyList<Column> columns, TableEvents events, Kit kit)
        {
            Id = id;
            void Choose(string item) => events.Menu(new RowChoice { Row = id, Choice = item });
            more = new MoreButton(Choose);
            context = new ContextMenu(Widget, Choose);
            foreach (Column column in columns)
            {
                CellWidget cell = new(column, kit, link => events.Link(new RowChoice { Row = id, Choice = link }));
                cells.Add(cell);
                Content.Append(cell.Widget);
            }

            Gtk.Box end = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
            end.SetValign(Gtk.Align.Center);
            end.Append(busy.Widget);
            end.Append(more.Widget);
            Content.Append(end);
            Widget.SetChild(Content);
        }

        public string Id { get; }

        public Gtk.ListBoxRow Widget { get; } = Gtk.ListBoxRow.New();

        public Gtk.Box Content { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);

        public void Show(DataRow data)
        {
            DataRow? before = shown;
            shown = data;
            foreach ((CellWidget cell, Cell value) in cells.Zip(data.Cells)) cell.Show(value);
            busy.Show(data.Busy == true);
            if (data.Cells.FirstOrDefault()?.Text is { } name) more.Describe(name);
            Widget.SetClass("omn-chosen-row", data.Selected == true);
            Widget.SetAccessibleSelected(data.Selected == true);
            if (before is not null && (before.Menu ?? []).SequenceEqual(data.Menu ?? [])) return;
            more.Show(data.Menu);
            context.Show(data.Menu);
        }

        public void Dispose()
        {
            context.Close();
            cells.ForEach(cell => cell.Dispose());
        }

#if AUTOMATION
        public IEnumerable<AutomationPart> Parts() =>
        [
            .. Automation.Geometry.Part(Widget, Id, shown?.Cells.FirstOrDefault()?.Text, shown?.Selected == true),
            .. cells.Where(cell => cell.LinkButton is not null).SelectMany(cell => Automation.Geometry.Part(cell.LinkButton!, $"link:{Id}", null, false)),
            .. more.Parts().Concat(Automation.Geometry.Menu(context)).Select(part => part with { Id = $"{Id}:{part.Id}" }),
        ];
#endif
    }

    /// <summary>One cell. Most show a single text, so each other part is made when it is first needed.</summary>
    private sealed class CellWidget : IDisposable
    {
        private readonly Kit kit;
        private readonly Action<string> openLink;
        private readonly Gtk.Align across;
        private readonly Gtk.Label text;
        private readonly Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 1);
        private readonly Gtk.Box line = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        private IconImage? icon;
        private StatusMark? status;
        private Gtk.Label? linkText;
        private Gtk.Label? detail;
        private Cell? shown;

        public CellWidget(Column column, Kit kit, Action<string> openLink)
        {
            this.kit = kit;
            this.openLink = openLink;
            across = (column.Align ?? Alignment.Start) switch
            {
                Alignment.Start or Alignment.Fill => Gtk.Align.Start,
                Alignment.Center => Gtk.Align.Center,
                Alignment.End => Gtk.Align.End,
            };
            text = NewLabel("numeric");
            words.SetValign(Gtk.Align.Center);
            words.Append(text);
            line.SetHalign(across);
            line.Append(words);
            Widget = Adw.Bin.New();
            Widget.SetChild(line);
        }

        public Adw.Bin Widget { get; }

        /// <summary>Null until the cell opens something.</summary>
        public Gtk.Button? LinkButton { get; private set; }

        public void Show(Cell cell)
        {
            if (cell == shown) return;
            shown = cell;
            if (cell.Icon is not null && icon is null)
            {
                icon = new IconImage(kit.Assets, kit.Appearance, 16, 24, badgesSymbols: true);
                line.Prepend(icon.Widget);
            }

            if (cell.Status is not null && status is null)
            {
                status = new StatusMark();
                status.AllowTwoLines();
                status.Widget.SetHalign(across);
                words.Prepend(status.Widget);
            }

            if (cell.Link is not null && LinkButton is null) AddLink();
            if (cell.Detail is not null && detail is null)
            {
                detail = NewLabel("caption", "dim-label");
                words.Append(detail);
            }

            icon?.Show(cell.Icon);
            status?.Show(cell.Status);
            text.SetVisible(cell.Text is not null && cell.Link is null);
            text.SetText(cell.Text ?? "");
            text.SetTone(cell.Tone);
            text.SetClass("heading", cell.Strong == true);
            linkText?.SetClass("heading", cell.Strong == true);
            LinkButton?.SetVisible(cell.Link is not null);
            linkText?.SetText(cell.Text ?? cell.Link ?? "");
            detail?.SetVisible(cell.Detail is not null);
            detail?.SetText(cell.Detail ?? "");
            Widget.SetTooltipText(cell.Tooltip);
        }

        public void Dispose() => icon?.Dispose();

        private Gtk.Label NewLabel(params string[] classes)
        {
            Gtk.Label label = Gtk.Label.New(null);
            label.SetHalign(across);
            label.SetEllipsize(Pango.EllipsizeMode.End);
            label.TellWhenCut();
            foreach (string name in classes) label.AddCssClass(name);
            return label;
        }

        private void AddLink()
        {
            linkText = Gtk.Label.New(null);
            linkText.SetEllipsize(Pango.EllipsizeMode.End);
            linkText.AddCssClass("numeric");
            LinkButton = Gtk.Button.New();
            LinkButton.SetChild(linkText);
            LinkButton.AddCssClass("omn-cell-link");
            LinkButton.SetHalign(across);
            LinkButton.OnClicked += (_, _) =>
            {
                if (shown?.Link is { } link) openLink(link);
            };
            words.InsertChildAfter(LinkButton, text);
        }
    }
}

/// <summary>
/// The widths of a table's columns, shared by its heading and its rows. A column that does not fit is
/// left out, the one with the highest priority number first.
/// </summary>
internal sealed class TableColumns
{
    private const int Gap = 16;
    private const int ComfortableShare = 120;
    private const int NarrowestShare = 40;
    private readonly Dictionary<Gtk.Widget, RowLayout> rows = [];
    private int[] fitting = [];
    private int end;

    public IReadOnlyList<Column> Columns { get; private set; } = [];

    public void Reshape(IReadOnlyList<Column> columns)
    {
        Columns = columns;
        fitting = new int[columns.Count];
        end = 0;
    }

    public void AddRow(Gtk.Box row)
    {
        RowLayout layout = new(this);
        rows[row] = layout;
        layout.Attach(row);
    }

    public void RemoveRow(Gtk.Box row) => rows.Remove(row);

    /// <summary>
    /// Finds the widest cell of each column. Called after the content changed. A column keeps the most it
    /// ever needed, so the table stands still while a state comes and goes.
    /// </summary>
    public void Measure()
    {
        foreach (Gtk.Widget row in rows.Keys)
        {
            int index = 0;
            for (Gtk.Widget? cell = row.GetFirstChild(); cell is not null; cell = cell.GetNextSibling(), index++)
            {
                cell.Measure(Gtk.Orientation.Horizontal, -1, out _, out int natural, out _, out _);
                if (index < fitting.Length) fitting[index] = Math.Max(fitting[index], natural);
                else end = Math.Max(end, natural);
            }
        }

        foreach (Gtk.Widget row in rows.Keys) row.QueueResize();
    }

    /// <returns>The width of each column, or null for one that is left out.</returns>
    public int?[] Widths(int total)
    {
        int free = total - (end > 0 ? end + Gap : 0);
        List<int> visible = [.. Enumerable.Range(0, Columns.Count)];
        int share = ComfortableShare;
        int Needed() => visible.Sum(index => Least(index, share)) + ((visible.Count - 1) * Gap);
        while (visible.Count > 1 && Needed() > free)
        {
            int last = visible.OrderByDescending(index => Columns[index].Priority ?? 0).ThenByDescending(index => index).First();
            // What a table is about is cut short before it is left out.
            if ((Columns[last].Priority ?? 0) == 0 && share == ComfortableShare) share = NarrowestShare;
            else visible.Remove(last);
        }

        int?[] widths = new int?[Columns.Count];
        foreach (int index in visible) widths[index] = Least(index, share);
        // The last column has nothing left to give way, so it is cut to the room there is.
        if (visible is [int only]) widths[only] = Math.Clamp(widths[only]!.Value, 0, Math.Max(0, free));
        int spare = Math.Max(0, free - Needed());

        // Room goes first to what is cut short, and only then to columns that already show everything.
        List<int> cut = [.. visible.Where(index => widths[index] < fitting[index])];
        while (spare > 0 && cut.Count > 0)
        {
            double weights = cut.Sum(Weight);
            int given = 0;
            foreach (int index in cut)
            {
                int more = Math.Min(fitting[index] - widths[index]!.Value, (int)(spare * Weight(index) / weights));
                widths[index] += more;
                given += more;
            }

            spare -= given;
            if (given == 0) break;
            cut.RemoveAll(index => widths[index] >= fitting[index]);
        }

        double all = visible.Sum(Weight);
        if (all <= 0) widths[visible[0]] += spare;
        else foreach (int index in visible) widths[index] += (int)(spare * Weight(index) / all);
        return widths;
    }

    private double Weight(int index) => Columns[index].Weight ?? 1;

    private int Least(int index, int share) => Weight(index) <= 0 ? fitting[index] : Math.Min(fitting[index], (int)(share * Math.Max(1, Weight(index))));

    private sealed class RowLayout(TableColumns table) : LayoutRule
    {
        protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children) =>
            (0, table.fitting.Sum() + (Math.Max(0, table.fitting.Length - 1) * Gap) + table.end);

        protected override int Height(IReadOnlyList<nint> children, int width)
        {
            int?[] widths = table.Widths(width);
            int height = 0;
            for (int index = 0; index < children.Count; index++)
            {
                if (index >= widths.Length) height = Math.Max(height, HeightAt(children[index], table.end));
                else if (widths[index] is { } column) height = Math.Max(height, HeightAt(children[index], column));
            }

            return height;
        }

        protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
        {
            int?[] widths = table.Widths(width);
            int x = 0;
            for (int index = 0; index < children.Count && index < widths.Length; index++)
            {
                Native.SetChildVisible(children[index], widths[index] is not null);
                if (widths[index] is not { } column) continue;
                int least = Size(children[index], Horizontal).Minimum;
                place(children[index], x, 0, Math.Max(column, least), height);
                x += column + Gap;
            }

            if (children.Count > widths.Length) place(children[^1], width - table.end, 0, Math.Max(table.end, Size(children[^1], Horizontal).Minimum), height);
        }
    }
}

internal sealed class TimelineView : GtkView<TimelineProps>
{
    private readonly Kit kit;
    private readonly BoxSlot items;

    public TimelineView(Kit kit)
    {
        this.kit = kit;
        items = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 0), hideWhenEmpty: false)
        {
            Placing = child =>
            {
                ((TimelineItemView)child).GroupChanged = Arrange;
                kit.AfterPatch(Arrange);
            },
        };
    }

    public override Gtk.Widget Widget => items.Box;

    public override void Update(TimelineProps props, PropertyChanges changes) => items.Box.SetAccessibleLabel(props.Label);

    protected override ISlot Slot(string name)
    {
        if (name != Slots.Children) return base.Slot(name);
        kit.AfterPatch(Arrange);
        return items;
    }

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
internal sealed class TimelineItemView : GtkView<TimelineItemProps>
{
    private const int RailWidth = 9;
    private readonly TimelineItemEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private readonly Gtk.Box heading = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
    private readonly Gtk.Label headingText = Gtk.Label.New(null);
    private readonly Gtk.Box headingLine = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.Box rail = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private readonly Gtk.Button button = Gtk.Button.New();
    private readonly IconImage icon;
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Label subtitle = Gtk.Label.New(null);
    private readonly Gtk.Label time = Gtk.Label.New(null);
    private readonly StatusMark status = new();
    private readonly Gtk.ToggleButton toggle = Gtk.ToggleButton.New();
    private readonly Gtk.Revealer revealer = Gtk.Revealer.New();
    private readonly ListSlot children = new(8);
    private readonly BoxSlot actions = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 2));
    private bool updating;

    public TimelineItemView(TimelineItemEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        icon = new IconImage(kit.Assets, kit.Appearance, 16, 20);
        AtEnd(icon.Dispose);
        headingText.SetXalign(0);
        headingText.AccessibleRole = Gtk.AccessibleRole.Heading;
        headingLine.AddCssClass("omn-timeline-boundary");
        headingLine.SetHexpand(true);
        headingLine.SetValign(Gtk.Align.Center);
        heading.AddCssClass("omn-timeline-heading");
        heading.Append(headingText);
        heading.Append(headingLine);
        Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 1);
        words.SetHexpand(true);
        words.SetValign(Gtk.Align.Center);
        foreach (Gtk.Label label in new[] { title, subtitle })
        {
            label.SetXalign(0);
            label.SetWrap(true);
            label.SetWrapMode(Pango.WrapMode.WordChar);
            words.Append(label);
        }

        title.AddCssClass("heading");
        subtitle.AddCssClass("caption");
        subtitle.AddCssClass("dim-label");
        time.AddCssClass("caption");
        time.AddCssClass("dim-label");
        time.AddCssClass("numeric");
        Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        content.Append(icon.Widget);
        content.Append(words);
        content.Append(status.Widget);
        content.Append(time);
        button.SetChild(content);
        button.SetHexpand(true);
        button.AddCssClass("flat");
        button.AddCssClass("omn-timeline-item");
        button.OnClicked += (_, _) =>
        {
            if (events.HasActivate) events.Activate();
            else toggle.SetActive(!toggle.GetActive());
        };

        toggle.AddCssClass("flat");
        toggle.AddCssClass("circular");
        toggle.SetValign(Gtk.Align.Center);
        toggle.OnToggled += (_, _) =>
        {
            Expand(toggle.GetActive());
            if (!updating) events.Toggle(toggle.GetActive());
        };
        Gtk.Box line = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
        actions.Box.SetValign(Gtk.Align.Center);
        line.Append(button);
        line.Append(actions.Box);
        line.Append(toggle);
        children.Box.AddCssClass("omn-timeline-children");
        revealer.SetChild(children.Box);
        Gtk.Box card = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        card.AddCssClass("omn-timeline-card");
        card.SetHexpand(true);
        card.Append(line);
        card.Append(revealer);

        // The point lies beside the first line of the card.
        Gtk.Box above = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        above.AddCssClass("omn-timeline-line-above");
        above.SetHalign(Gtk.Align.Center);
        Gtk.Box dot = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        dot.AddCssClass("omn-timeline-dot");
        dot.SetSizeRequest(RailWidth, RailWidth);
        Gtk.Box below = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        below.AddCssClass("omn-timeline-line-below");
        below.SetHalign(Gtk.Align.Center);
        below.SetVexpand(true);
        rail.Append(above);
        rail.Append(dot);
        rail.Append(below);
        Gtk.Box row = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        // The line is as tall as the card, and the card no taller than what it holds.
        row.SetVexpand(false);
        row.Append(rail);
        row.Append(card);
        box.AddCssClass("omn-timeline-step");
        box.Append(heading);
        box.Append(row);
    }

    public override Gtk.Widget Widget => box;

    public string? Group { get; private set; }

    public Action? GroupChanged { get; set; }

    private bool Inside { get; set; }

    /// <summary>Draws the heading, the line and the band as they follow from the item before.</summary>
    public void Join(TimelineItemView? before)
    {
        bool starts = Group is not null && Group != before?.Group;
        bool crosses = starts && Inside != (before?.Inside ?? false);
        heading.SetVisible(starts);
        heading.SetClass("omn-timeline-crossing", crosses);
        headingLine.SetVisible(crosses);
        rail.SetClass("first", before is null || starts);
        box.SetClass("omn-timeline-inside", Inside);
        box.SetClass("first", Inside && before?.Inside != true);
        before?.rail.SetClass("last", starts);
        before?.box.SetClass("last", before.Inside && !Inside);
    }

    /// <summary>Ends the line and the band at the last item.</summary>
    public void End()
    {
        rail.SetClass("last", true);
        box.SetClass("last", Inside);
    }

    public override void EventsChanged() => ShowButton();

    public override void Update(TimelineItemProps props, PropertyChanges changes)
    {
        if (Group != props.Group || Inside != (props.Inside == true))
        {
            Group = props.Group;
            Inside = props.Inside == true;
            headingText.SetText(props.Group ?? "");
            if (GroupChanged is { } changed) kit.AfterPatch(changed);
        }

        icon.Show(props.Icon);
        title.SetText(props.Title);
        subtitle.SetVisible(props.Subtitle is not null);
        subtitle.SetText(props.Subtitle ?? "");
        time.SetVisible(props.Time is not null);
        time.SetText(props.Time ?? "");
        status.Show(props.Status);
        toggle.SetVisible(props.Expanded is not null);
        updating = true;
        toggle.SetActive(props.Expanded != false);
        Expand(props.Expanded != false);
        updating = false;
        ShowButton();
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };

    private void ShowButton()
    {
        bool acts = events.HasActivate || toggle.GetVisible();
        button.SetCanTarget(acts);
        button.SetFocusable(acts);
    }

    private void Expand(bool open)
    {
        revealer.SetRevealChild(open);
        toggle.ShowIcon(open ? "pan-down-symbolic" : "pan-end-symbolic");
        toggle.SetTooltipText(open ? "Hide Details" : "Show Details");
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        [.. Automation.Geometry.Part(toggle, "toggle", null, toggle.GetActive()), .. Automation.Geometry.Part(button, "activate", title.GetText(), false)];
#endif
}
