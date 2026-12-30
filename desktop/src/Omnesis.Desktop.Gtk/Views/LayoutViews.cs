// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class GroupView : GtkView<GroupProps>
{
    private const int ActionGap = 6;
    private readonly Kit kit;
    private readonly Adw.PreferencesGroup group = Adw.PreferencesGroup.New();
    private readonly BusyMark busy = new();
    private readonly ListSlot children = new(12);
    private readonly BoxSlot actions = new(Gtk.Box.New(Gtk.Orientation.Horizontal, ActionGap));
    private readonly Gtk.Box suffix = Gtk.Box.New(Gtk.Orientation.Horizontal, ActionGap);
    private readonly Gtk.Box lowerActions = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.Label note = Gtk.Label.New(null);

    public GroupView(Kit kit)
    {
        this.kit = kit;
        lowerActions.SetMarginBottom(12);
        lowerActions.SetVisible(false);
        group.Add(lowerActions);
        suffix.Append(busy.Widget);
        suffix.Append(actions.Box);
        group.Add(children.Box);
        note.SetXalign(0);
        note.SetWrap(true);
        note.SetWrapMode(Pango.WrapMode.WordChar);
        note.AddCssClass("dim-label");
        note.AddCssClass("omn-group-note");
        group.Add(note);
        actions.Changed += ShowHeader;
        kit.ShapeChanged += ShowHeader;
        AtEnd(() => kit.ShapeChanged -= ShowHeader);
    }

    public override Gtk.Widget Widget => group;

    public override void Update(GroupProps props, PropertyChanges changes)
    {
        group.SetTitle(Markup.Escape(props.Title ?? ""));
        children.ListName = props.Title;
        note.SetVisible(!string.IsNullOrEmpty(props.Description));
        note.SetText(props.Description ?? "");
        busy.Show(props.Busy == true);
        ShowHeader();
    }

    /// <summary>A header with anything at its end takes a line of its own, even when that is empty.</summary>
    private void ShowHeader()
    {
        bool lower = kit.Narrow && actions.Children.Any(child => child is not ButtonView { ShowsOnlyIcon: true } and not MenuButtonView);
        PlaceActions(lower);
        bool wanted = busy.Widget.GetVisible() || (!lower && actions.Children.Count > 0);
        if (wanted != (suffix.GetParent() is not null)) group.SetHeaderSuffix(wanted ? suffix : null);
    }

    /// <summary>Moves commands that would be cut beside the title of a narrow window below it.</summary>
    private void PlaceActions(bool lower)
    {
        lowerActions.SetVisible(lower);
        if (lower == (actions.Box.GetParent() == lowerActions)) return;
        if (lower)
        {
            suffix.Remove(actions.Box);
            new WrapLayout(ActionGap, ActionGap).Attach(actions.Box);
            actions.Box.SetHexpand(true);
            lowerActions.Append(actions.Box);
        }
        else
        {
            lowerActions.Remove(actions.Box);
            actions.Box.SetHexpand(false);
            Gtk.BoxLayout line = Gtk.BoxLayout.New(Gtk.Orientation.Horizontal);
            line.SetSpacing(ActionGap);
            actions.Box.SetLayoutManager(line);
            suffix.Append(actions.Box);
        }
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };
}

internal sealed class StackView : GtkView<StackProps>
{
    private readonly ListSlot children = new(0);
    private StackProps shown = new();
    private (bool Vertical, bool Wraps, bool Spreads, int Gap, Alignment Justify)? arranged;

    public StackView() => children.Changed += Arrange;

    public bool HoldsButtons => children.Children.Any(child => child is ButtonView or StackView { HoldsButtons: true });

    public override Gtk.Widget Widget => children.Box;

    public override void Update(StackProps props, PropertyChanges changes)
    {
        shown = props;
        Arrange();
    }

    private void Arrange()
    {
        int gap = shown.Gap switch
        {
            Gap.None => 0,
            Gap.Tight => 6,
            null or Gap.Normal => 12,
            Gap.Loose => 24,
        };
        bool vertical = shown.Direction != Direction.Horizontal;
        // A line of commands takes a second line rather than cutting any of their titles.
        bool spreads = !vertical && shown.Justify == Alignment.Fill;
        bool wraps = !vertical && (shown.Wrap == true || spreads || (children.Children.Any() && children.Children.All(child => child is ITitledButton)));
        Alignment justify = shown.Justify ?? (vertical ? Alignment.Start : Alignment.Fill);
        if (arranged != (vertical, wraps, spreads, gap, justify))
        {
            // The lines place themselves in the whole width, unless the parent has placed this stack.
            if (wraps && arranged is { Vertical: false, Wraps: false } line && children.Box.GetHalign() == Place(line.Justify))
            {
                children.Box.SetHalign(Gtk.Align.Fill);
            }

            arranged = (vertical, wraps, spreads, gap, justify);
            Lay(vertical, wraps, spreads, gap, justify);
        }

        foreach (GtkView child in children.Children)
        {
            // A paragraph that does not fill the width asks for one narrower than there is room for.
            if ((!vertical || shown.Align is not null) && child.Widget is Gtk.Label words) words.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
            if (shown.Align is not { } across) continue;
            if (vertical) child.Widget.SetHalign(Place(across));
            else child.Widget.SetValign(Place(across));
        }
    }

    private void Lay(bool vertical, bool wraps, bool spreads, int gap, Alignment justify)
    {
        if (wraps)
        {
            WrapLayout lines = new(gap, gap)
            {
                LastAtEnd = spreads,
                Justify = justify switch
                {
                    Alignment.Start or Alignment.Fill => 0,
                    Alignment.Center => 0.5,
                    Alignment.End => 1,
                },
            };
            lines.Attach(children.Box);
            return;
        }

        Gtk.BoxLayout line = Gtk.BoxLayout.New(vertical ? Gtk.Orientation.Vertical : Gtk.Orientation.Horizontal);
        line.SetSpacing((uint)gap);
        children.Box.SetLayoutManager(line);
        if (vertical) children.Box.SetValign(Place(justify));
        else children.Box.SetHalign(Place(justify));
    }

    public static Gtk.Align Place(Alignment alignment) => alignment switch
    {
        Alignment.Start => Gtk.Align.Start,
        Alignment.Center => Gtk.Align.Center,
        Alignment.End => Gtk.Align.End,
        Alignment.Fill => Gtk.Align.Fill,
    };

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);
}

/// <summary>
/// Two panes. A second pane with a title is a side bar of its page, which a narrow window slides over
/// the first; one without belongs to the content and goes below it.
/// </summary>
internal sealed class SplitView : GtkView<SplitProps>
{
    private readonly SplitEvents events;
    private readonly Kit kit;
    private readonly Adw.Bin holder = Adw.Bin.New();
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly SplitLayout layout = new();
    private readonly ListSlot first = new(18);
    private readonly ListSlot second = new(18, hideWhenEmpty: true);
    private SidePane? pane;
    private SplitProps? shown;

    public SplitView(SplitEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        layout.Attach(box);
        box.Append(first.Box);
        box.Append(second.Box);
        holder.SetChild(box);
        second.Changed += Follow;
        kit.ShapeChanged += Follow;
        AtEnd(() => kit.ShapeChanged -= Follow);
        AtEnd(() => pane?.Leave());
    }

    public override Gtk.Widget Widget => holder;

    public override void Update(SplitProps props, PropertyChanges changes)
    {
        shown = props;
        layout.Ratio = props.Ratio ?? 0.5;
        box.QueueResize();
        if (props.SecondaryTitle is not null && pane is null)
        {
            box.Remove(first.Box);
            box.Remove(second.Box);
            pane = new SidePane(first.Box, second.Box, kit, Toggled);
            holder.SetChild(pane.Widget);
        }

        Follow();
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => first,
        Slots.Secondary => second,
        _ => base.Slot(name),
    };

    private void Follow()
    {
        if (pane is not null && shown is not null) pane.Show(shown, second.Children.Any());
    }

    private void Toggled(bool open)
    {
        shown = shown! with { SecondaryOpen = open };
        events.Toggle(open);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => pane?.Parts() ?? [];
#endif
}

/// <summary>The side bar of one page, with the button in the title bar that opens it in a narrow window.</summary>
internal sealed class SidePane
{
    private readonly Kit kit;
    private readonly Action<bool> toggled;
    private readonly Adw.HeaderBar header = Adw.HeaderBar.New();
    private readonly Adw.WindowTitle title = Adw.WindowTitle.New("", "");
    private readonly Gtk.Button close = ThemeIcons.Button("window-close-symbolic");
    private readonly Gtk.ToggleButton open = Gtk.ToggleButton.New();
    private readonly Gtk.Box reading = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private PageView? page;
    private bool updating;

    public SidePane(Gtk.Widget content, Gtk.Box side, Kit kit, Action<bool> toggled)
    {
        this.kit = kit;
        this.toggled = toggled;
        close.SetTooltipText("Close");
        close.OnClicked += (_, _) => Widget.SetShowSidebar(false);
        header.SetShowStartTitleButtons(false);
        header.SetShowEndTitleButtons(false);
        header.SetShowBackButton(false);
        header.SetTitleWidget(title);
        header.PackEnd(close);
        side.AddCssClass("omn-side-pane");
        Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);
        scroller.SetChild(side);
        Adw.ToolbarView view = Adw.ToolbarView.New();
        view.AddTopBar(header);
        view.SetContent(scroller);
        Widget.AddCssClass("omn-beside");
        Widget.SetSidebarPosition(Gtk.PackType.End);
        Widget.SetMinSidebarWidth(280);
        Widget.SetMaxSidebarWidth(400);
        content.SetVexpand(true);
        reading.Append(content);
        Widget.SetContent(reading);
        Widget.SetSidebar(view);
        Widget.OnNotify += (_, change) =>
        {
            if (change.Pspec.GetName() != "show-sidebar") return;
            open.SetActive(Widget.GetShowSidebar());
            if (!updating && Widget.GetCollapsed()) toggled(Widget.GetShowSidebar());
        };
        open.OnToggled += (_, _) => Widget.SetShowSidebar(open.GetActive());
        Widget.OnMap += (_, _) =>
        {
            if (page is not null) return;
            page = kit.Pages.Find(candidate => Widget.IsAncestor(candidate.Page));
            page?.AddButton(open);
            // The page's footer belongs to what is read, not to the pane beside it.
            page?.PutFooterIn(reading);
        };
    }

    public Adw.OverlaySplitView Widget { get; } = Adw.OverlaySplitView.New();

    public void Show(SplitProps props, bool filled)
    {
        string name = props.SecondaryTitle ?? "";
        title.SetTitle(name);
        open.SetLabel(name);
        // Beside the page it needs no name: what it holds explains it.
        header.SetVisible(kit.Narrow);
        open.SetVisible(kit.Narrow && filled);
        Widget.SetSidebarWidthFraction(Math.Clamp(1 - (props.Ratio ?? 0.5), 0.1, 0.9));
        updating = true;
        Widget.SetCollapsed(kit.Narrow);
        Panes.ShowSide(Widget, filled && (!kit.Narrow || props.SecondaryOpen == true));
        updating = false;
    }

    public void Leave()
    {
        page?.RemoveButton(open);
        page?.PutFooterIn(null);
    }

#if AUTOMATION
    public IEnumerable<AutomationPart> Parts() =>
        [.. Automation.Geometry.Part(open, "open", open.GetLabel(), open.GetActive()), .. Automation.Geometry.Part(close, "close", "Close", false)];
#endif
}

internal sealed class GridView : GtkView<GridProps>
{
    private readonly BoxSlot children = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 0), hideWhenEmpty: false);
    private readonly TileLayout layout = new();

    public GridView() => layout.Attach(children.Box);

    public override Gtk.Widget Widget => children.Box;

    public override void Update(GridProps props, PropertyChanges changes)
    {
        layout.MinimumTileWidth = (int)props.MinTileWidth;
        layout.MaximumColumns = Math.Max(1, props.MaxColumns ?? int.MaxValue);
        children.Box.QueueResize();
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);
}

/// <summary>A card that is a button while something listens for its activation, and plain otherwise.</summary>
internal sealed class Surface
{
    private readonly Gtk.Widget content;
    private readonly Action activate;
    private Gtk.Button? button;

    public Surface(Gtk.Widget content, Action activate)
    {
        this.content = content;
        this.activate = activate;
        Widget.SetChild(content);
        Widget.AddCssClass("card");
        Widget.SetOverflow(Gtk.Overflow.Hidden);
    }

    public Adw.Bin Widget { get; } = Adw.Bin.New();

    public void Activatable(bool activatable)
    {
        Widget.SetClass("omn-choice", activatable);
        if (activatable == button is not null) return;
        if (activatable)
        {
            Widget.SetChild(null);
            button = Gtk.Button.New();
            button.AddCssClass("omn-surface");
            button.OnClicked += (_, _) => activate();
            button.SetChild(content);
            Widget.SetChild(button);
            return;
        }

        button!.SetChild(null);
        button = null;
        Widget.SetChild(content);
    }

    /// <summary>What a screen reader says for the whole card.</summary>
    public void Describe(string label) => ((Gtk.Widget?)button ?? Widget).SetAccessibleLabel(label);
}

internal sealed class TileView : GtkView<TileProps>
{
    private readonly TileEvents events;
    private readonly Gtk.Overlay overlay = Gtk.Overlay.New();
    private readonly Surface surface;
    private readonly Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
    private readonly IconImage icon;
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Box heading = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
    private readonly StatusMark sign = new(showsLabel: false);
    private readonly Gtk.Image chosen = ThemeIcons.Image("object-select-symbolic");
    private readonly Gtk.Image done = ThemeIcons.Image("omnesis-check-circle-symbolic");
    private readonly Gtk.Label detail = Gtk.Label.New(null);
    private readonly Gtk.Box marks = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
    private readonly StatusMark status = new();
    private readonly BadgeLabel badge = new();
    private readonly BusyMark busy = new();
    private readonly MoreButton more;
    private readonly ContextMenu context;
    private readonly BoxSlot children = new(Gtk.Box.New(Gtk.Orientation.Vertical, 6));

    public TileView(TileEvents events, Kit kit)
    {
        this.events = events;
        icon = new IconImage(kit.Assets, kit.Appearance, 22, 32);
        icon.Widget.AddCssClass("omn-tile-icon");
        AtEnd(icon.Dispose);
        content.AddCssClass("omn-tile");
        surface = new Surface(content, events.Activate);
        more = new MoreButton(events.Menu);
        more.Widget.SetHalign(Gtk.Align.End);
        more.Widget.SetValign(Gtk.Align.Start);
        more.Widget.AddCssClass("omn-tile-menu");
        context = new ContextMenu(overlay, events.Menu);
        AtEnd(context.Close);
        overlay.SetChild(surface.Widget);
        overlay.AddOverlay(more.Widget);
        chosen.AddCssClass("omn-chosen-sign");
        done.AddCssClass("success");
        done.SetAccessibleLabel(Symbols.Describe(StatusKind.Ready));
        foreach (Gtk.Image corner in new[] { chosen, done })
        {
            corner.AddCssClass("omn-tile-chosen");
            corner.SetHalign(Gtk.Align.End);
            corner.SetValign(Gtk.Align.Start);
            corner.SetCanTarget(false);
            overlay.AddOverlay(corner);
        }

        title.AddCssClass("heading");
        detail.AddCssClass("caption");
        detail.AddCssClass("dim-label");
        foreach (Gtk.Label label in new[] { title, detail })
        {
            label.SetWrap(true);
            label.SetWrapMode(Pango.WrapMode.WordChar);
            label.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
            label.SetLines(label == title ? 2 : 4);
            label.SetEllipsize(Pango.EllipsizeMode.End);
        }

        marks.Append(status.Widget);
        marks.Append(badge.Widget);
        marks.Append(busy.Widget);
        content.Append(icon.Widget);
        heading.Append(sign.Widget);
        heading.Append(title);
        content.Append(heading);
        content.Append(detail);
        content.Append(marks);
        content.Append(children.Box);
        EventsChanged();
    }

    public override Gtk.Widget Widget => overlay;

    public override void EventsChanged() => surface.Activatable(events.HasActivate);

    public override void Update(TileProps props, PropertyChanges changes)
    {
        bool centred = props.Square == true;
        Gtk.Align across = centred ? Gtk.Align.Center : Gtk.Align.Start;
        foreach (Gtk.Widget part in new Gtk.Widget[] { icon.Widget, heading, detail, marks }) part.SetHalign(across);
        children.Box.SetHalign(centred ? Gtk.Align.Center : Gtk.Align.Fill);
        foreach (Gtk.Label label in new[] { title, detail })
        {
            label.SetJustify(centred ? Gtk.Justification.Center : Gtk.Justification.Left);
            label.SetXalign(centred ? 0.5f : 0);
        }

        icon.Show(props.Icon);
        title.SetText(props.Title);
        detail.SetVisible(props.Detail is not null);
        detail.SetText(props.Detail ?? "");
        // A state without words is a sign beside the title; one with words has a line of its own.
        Status? worded = props.Status?.Label is null ? null : props.Status;
        // What is done is outlined and ticked in its corner, where the menu of another tile would be.
        bool ticked = worded is null && props.Status?.Kind == StatusKind.Ready && props.Menu is null && props.Selected != true;
        done.SetVisible(ticked);
        surface.Widget.SetClass("omn-done", ticked);
        sign.Show(worded is null && !ticked ? props.Status : null);
        status.Show(worded);
        badge.Show(props.Badge);
        busy.Show(props.Busy == true);
        marks.SetVisible(worded is not null || props.Badge is not null || props.Busy == true);
        surface.Widget.SetClass("omn-chosen", props.Selected == true);
        chosen.SetVisible(props.Selected == true && props.Menu is null);
        surface.Describe(props.Detail is null ? props.Title : $"{props.Title}, {props.Detail}");
        surface.Widget.SetAccessibleSelected(props.Selected == true);
        overlay.SetSensitive(props.Disabled != true);
        more.Describe(props.Title);
        if (!changes.Has(nameof(TileProps.Menu))) return;
        more.Show(props.Menu);
        context.Show(props.Menu);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => [.. more.Parts(), .. Automation.Geometry.Menu(context)];
#endif
}

internal sealed class CardView : GtkView<CardProps>
{
    private static readonly string[] ToneClasses =
        ["omn-tone-secondary", "omn-tone-accent", "omn-tone-success", "omn-tone-warning", "omn-tone-danger"];

    private readonly CardEvents events;
    private readonly Surface surface;
    private readonly ListSlot children = new(12);

    public CardView(CardEvents events)
    {
        this.events = events;
        surface = new Surface(children.Box, events.Activate);
        EventsChanged();
    }

    public override Gtk.Widget Widget => surface.Widget;

    public override void EventsChanged() => surface.Activatable(events.HasActivate);

    public override void Update(CardProps props, PropertyChanges changes)
    {
        children.Box.SetClass("omn-card-padding", props.Padded != false);
        surface.Widget.SetClass("omn-selected", props.Selected == true);
        surface.Widget.SetOneClass(ToneClasses, (props.Tone ?? TextTone.Normal) switch
        {
            TextTone.Normal => null,
            TextTone.Secondary or TextTone.Tertiary => "omn-tone-secondary",
            TextTone.Accent => "omn-tone-accent",
            TextTone.Success => "omn-tone-success",
            TextTone.Warning => "omn-tone-warning",
            TextTone.Danger => "omn-tone-danger",
        });
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);
}

internal sealed class DividerView : GtkView<DividerProps>
{
    private readonly Gtk.Separator separator = Gtk.Separator.New(Gtk.Orientation.Horizontal);

    public override Gtk.Widget Widget => separator;

    public override void Update(DividerProps props, PropertyChanges changes)
    {
    }
}

internal sealed class TabsView : GtkView<TabsProps>
{
    private readonly TabsEvents events;
    private readonly Kit kit;
    private readonly Adw.Bin bin = Adw.Bin.New();
    private readonly List<Tab> tabs = [];
    private TabStyle? style;
    private bool updating;

    public TabsView(TabsEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        AtEnd(DropTabs);
    }

    public override Gtk.Widget Widget => bin;

    public override void Update(TabsProps props, PropertyChanges changes)
    {
        TabStyle wanted = props.Style ?? TabStyle.Tabs;
        updating = true;
        if (style != wanted || !props.Items.Select(item => item.Id).SequenceEqual(tabs.Select(tab => tab.Id)))
        {
            style = wanted;
            Build(props.Items, wanted);
        }

        foreach ((Tab tab, TabItem item) in tabs.Zip(props.Items))
        {
            tab.Title.SetText(item.Title);
            tab.Icon.Show(item.Icon);
            tab.Count.SetVisible(item.Count is not null);
            tab.Count.SetText(item.Count?.ToString(CultureInfo.CurrentCulture) ?? "");
            tab.Button.SetAccessibleLabel(item.Count is { } count ? $"{item.Title}, {count}" : item.Title);
            tab.Button.SetActive(item.Id == props.Selected);
        }

        updating = false;
    }

    private void Build(IReadOnlyList<TabItem> items, TabStyle wanted)
    {
        DropTabs();
        bool places = wanted == TabStyle.Places;
        Gtk.Box row = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        row.SetHalign(wanted == TabStyle.Segments ? Gtk.Align.Start : Gtk.Align.Fill);
        if (wanted == TabStyle.Segments) row.AddCssClass("linked");
        else new WrapLayout(4, 4).Attach(row);
        foreach (TabItem item in items)
        {
            Tab tab = new(item.Id, new IconImage(kit.Assets, kit.Appearance, places ? 22 : 16, places ? 24 : 18));
            Gtk.Box content = Gtk.Box.New(places ? Gtk.Orientation.Vertical : Gtk.Orientation.Horizontal, places ? 4 : 6);
            content.SetHalign(Gtk.Align.Center);
            content.Append(tab.Icon.Widget);
            content.Append(tab.Title);
            content.Append(tab.Count);
            tab.Title.SetEllipsize(Pango.EllipsizeMode.End);
            tab.Count.AddCssClass("omn-count");
            tab.Count.SetValign(Gtk.Align.Center);
            tab.Button.SetChild(content);
            if (wanted != TabStyle.Segments) tab.Button.AddCssClass("flat");
            if (places) tab.Button.AddCssClass("omn-place-tab");
            tab.Button.AddCssClass("omn-tab");
            if (tabs.Count > 0) tab.Button.SetGroup(tabs[0].Button);
            tab.Button.OnToggled += (_, _) =>
            {
                if (!updating && tab.Button.GetActive()) events.Select(tab.Id);
            };
            row.Append(tab.Button);
            tabs.Add(tab);
        }

        if (!places)
        {
            bin.SetChild(row);
            return;
        }

        Gtk.Box lines = Gtk.Box.New(Gtk.Orientation.Vertical, 8);
        lines.Append(row);
        lines.Append(Gtk.Separator.New(Gtk.Orientation.Horizontal));
        bin.SetChild(lines);
    }

    private void DropTabs()
    {
        foreach (Tab tab in tabs) tab.Icon.Dispose();
        tabs.Clear();
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        tabs.SelectMany(tab => Automation.Geometry.Part(tab.Button, tab.Id, tab.Title.GetText(), tab.Button.GetActive()));
#endif

    private sealed record Tab(string Id, IconImage Icon)
    {
        public Gtk.ToggleButton Button { get; } = Gtk.ToggleButton.New();

        public Gtk.Label Title { get; } = Gtk.Label.New(null);

        public Gtk.Label Count { get; } = Gtk.Label.New(null);
    }
}
