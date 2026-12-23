// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>Something shown over the window: a dialog, a question, or the tray icon outside it.</summary>
internal interface IOverlay
{
    void Open();

    void Close();
}

internal sealed class WindowView : GtkView<WindowProps>
{
    private readonly Kit kit;
    private readonly Adw.Bin content = Adw.Bin.New();
    private readonly Adw.NavigationSplitView split = Adw.NavigationSplitView.New();
    private readonly CustomSlot sidebarSlot;
    private readonly CustomSlot pagesSlot;
    private readonly CustomSlot overlaySlot;
    private GtkView? sidebar;
    private GtkView? pages;

    public WindowView(Kit kit)
    {
        this.kit = kit;
        split.SetMinSidebarWidth(220);
        split.SetMaxSidebarWidth(300);
        split.SetSidebarWidthFraction(0.24);
        kit.ShowPage = () => split.SetShowContent(true);
        kit.ShapeChanged += Follow;
        AtEnd(() => kit.ShapeChanged -= Follow);
        Follow();
        sidebarSlot = new CustomSlot((_, child) => Fill(ref sidebar, child), (_, _) => Fill(ref sidebar, null), (_, _, _) => { });
        pagesSlot = new CustomSlot((_, child) => Fill(ref pages, child), (_, _) => Fill(ref pages, null), (_, _, _) => { });
        overlaySlot = new CustomSlot(
            (_, child) => kit.AfterPatch(((IOverlay)child).Open),
            (_, child) => ((IOverlay)child).Close(),
            (_, _, _) => { });
    }

    public override Gtk.Widget Widget => content;

    public override void Update(WindowProps props, PropertyChanges changes)
    {
        if (changes.Has(nameof(WindowProps.Title))) kit.Window.SetTitle(props.Title);
        if (!changes.Has(nameof(WindowProps.Layout))) return;
        kit.Layout = props.Layout;
        kit.AfterPatch(Arrange);
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Sidebar => sidebarSlot,
        Slots.Children => pagesSlot,
        Slots.Overlays => overlaySlot,
        _ => base.Slot(name),
    };

    private void Fill(ref GtkView? place, GtkView? child)
    {
        place = child;
        kit.AfterPatch(Arrange);
    }

    private void Follow() => split.SetCollapsed(kit.Narrow);

    /// <summary>Puts the pages beside the sidebar, or alone while Omnesis is being set up.</summary>
    private void Arrange()
    {
        Gtk.Widget? front = pages?.Widget;
        if (kit.Layout == WindowLayout.Library && sidebar is not null && front is not null)
        {
            if (split.GetSidebar()?.GetChild() != sidebar.Widget) split.SetSidebar(Adw.NavigationPage.New(sidebar.Widget, "Omnesis"));
            if (split.GetContent()?.GetChild() != front)
            {
                if (content.GetChild() == front) content.SetChild(null);
                split.SetContent(Adw.NavigationPage.New(front, "Omnesis"));
            }

            if (content.GetChild() != split) content.SetChild(split);
            return;
        }

        if (split.GetContent() is { } holder && holder.GetChild() == front) holder.SetChild(null);
        if (content.GetChild() != front) content.SetChild(front);
    }
}

internal sealed class SidebarView : GtkView<SidebarProps>
{
    private readonly Adw.ToolbarView view = Adw.ToolbarView.New();
    private readonly Adw.WindowTitle title = Adw.WindowTitle.New("", "");
    private readonly ListSlot children;
    private readonly BoxSlot footer;

    public SidebarView()
    {
        Adw.HeaderBar header = Adw.HeaderBar.New();
        header.SetTitleWidget(title);
        header.PackEnd(PrimaryMenu.NewButton());
        view.AddTopBar(header);

        children = new ListSlot(6, createList: NewList);
        children.Box.SetMarginBottom(12);
        Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);
        scroller.SetChild(children.Box);
        view.SetContent(scroller);

        footer = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 6));
        footer.Box.AddCssClass("omn-sidebar-footer");
        view.AddBottomBar(footer.Box);
    }

    public override Gtk.Widget Widget => view;

    /// <summary>A list that looks like navigation. The shared code says which row is selected.</summary>
    public static Gtk.ListBox NewList()
    {
        Gtk.ListBox list = Gtk.ListBox.New();
        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.AddCssClass("navigation-sidebar");
        return list;
    }

    public override void Update(SidebarProps props, PropertyChanges changes)
    {
        title.SetTitle(props.Title);
        title.SetSubtitle(props.Subtitle ?? "");
        children.ListName = props.Title;
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Footer => footer,
        _ => base.Slot(name),
    };
}

/// <summary>A row of the sidebar, selected by the shared code instead of by the list.</summary>
internal abstract class SidebarRowView<TProps> : GtkView<TProps>
{
    protected SidebarRowView()
    {
        Content.AddCssClass("omn-sidebar-row");
        Row.SetChild(Content);
    }

    public override Gtk.Widget Widget => Row;

    public override bool IsRow => true;

    protected Gtk.ListBoxRow Row { get; } = Gtk.ListBoxRow.New();

    protected Gtk.Box Content { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);

    protected void Select(bool selected)
    {
        if (selected) Row.SetStateFlags(Gtk.StateFlags.Selected, clear: false);
        else Row.UnsetStateFlags(Gtk.StateFlags.Selected);
        Row.SetAccessibleSelected(selected);
    }

    protected static Gtk.Label NewTitle()
    {
        Gtk.Label label = Gtk.Label.New(null);
        label.SetXalign(0);
        label.SetHexpand(true);
        label.SetEllipsize(Pango.EllipsizeMode.End);
        label.TellWhenCut();
        return label;
    }
}

internal sealed class NavItemView : SidebarRowView<NavItemProps>
{
    private readonly NavItemEvents events;
    private readonly Kit kit;
    private readonly Gtk.Image icon = Gtk.Image.New();
    private readonly Gtk.Label title = NewTitle();
    private readonly Gtk.Label count = Gtk.Label.New(null);
    private readonly Gtk.Box dot = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);

    public NavItemView(NavItemEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        count.AddCssClass("omn-count");
        count.SetValign(Gtk.Align.Center);
        dot.AddCssClass("omn-dot");
        dot.SetValign(Gtk.Align.Center);
        dot.SetTooltipText("Needs attention");
        Content.Append(icon);
        Content.Append(title);
        Content.Append(dot);
        Content.Append(count);
        kit.Destinations.Add(RowActivated);
        AtEnd(() => kit.Destinations.Remove(RowActivated));
    }

    public override void RowActivated()
    {
        events.Activate();
        kit.ShowPage();
    }

    public override void Update(NavItemProps props, PropertyChanges changes)
    {
        icon.SetFromIconName(Symbols.NameOf(props.Symbol));
        title.SetText(props.Title);
        count.SetVisible(props.Count is > 0);
        count.SetText(props.Count?.ToString(System.Globalization.CultureInfo.CurrentCulture) ?? "");
        count.SetClass("attention", props.Attention == true);
        dot.SetVisible(props.Attention == true && props.Count is null or 0);
        if (changes.Has(nameof(NavItemProps.Selected))) Select(props.Selected == true);
    }

#if AUTOMATION
    protected override IEnumerable<Shared.Automation.AutomationPart> Parts() =>
        Automation.Geometry.Part(Row, "entry", null, Row.GetStateFlags().HasFlag(Gtk.StateFlags.Selected));
#endif
}

internal sealed class NavSectionView : GtkView<NavSectionProps>
{
    private readonly NavSectionEvents events;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly BusyMark busy = new();
    private readonly Gtk.ToggleButton searchButton = Gtk.ToggleButton.New();
    private readonly Gtk.Revealer searchArea = Gtk.Revealer.New();
    private readonly Gtk.SearchEntry search = Gtk.SearchEntry.New();
    private readonly ListSlot children = new(0, createList: SidebarView.NewList);
    private bool updating;

    public NavSectionView(NavSectionEvents events)
    {
        this.events = events;
        title.SetXalign(0);
        title.SetHexpand(true);
        title.AddCssClass("caption-heading");
        title.AddCssClass("dim-label");
        searchButton.SetIconName("system-search-symbolic");
        searchButton.AddCssClass("flat");
        searchButton.AddCssClass("circular");
        searchButton.AddCssClass("omn-small-button");

        Gtk.Box header = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        header.AddCssClass("omn-section-header");
        header.Append(title);
        header.Append(busy.Widget);
        header.Append(searchButton);
        search.AddCssClass("omn-section-search");
        searchArea.SetChild(search);
        children.Box.AddCssClass("omn-section-children");
        box.Append(header);
        box.Append(searchArea);
        box.Append(children.Box);

        searchButton.OnToggled += (_, _) =>
        {
            bool open = searchButton.GetActive();
            searchArea.SetRevealChild(open);
            if (open) search.GrabFocus();
            else if (search.GetText().Length > 0) search.SetText("");
        };
        search.OnEscape(() => searchButton.SetActive(false));
        ((Gtk.Editable)search).OnChanged += (_, _) =>
        {
            if (!updating) events.Search(search.GetText());
        };
        new EdgeWatcher(() => events.HasReachEnd, events.ReachEnd).WatchAround(children.Box);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(NavSectionProps props, PropertyChanges changes)
    {
        title.SetText(props.Title);
        children.ListName = props.Title;
        busy.Show(props.Busy == true);
        searchButton.SetVisible(props.SearchLabel is not null);
        if (props.SearchLabel is { } label)
        {
            search.SetPlaceholderText(label);
            search.SetAccessibleLabel(label);
            searchButton.SetTooltipText(label);
        }

        string query = props.Query ?? "";
        updating = true;
        if (search.GetText() != query) search.SetText(query);
        updating = false;
        if (query.Length > 0) searchButton.SetActive(true);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

#if AUTOMATION
    protected override IEnumerable<Shared.Automation.AutomationPart> Parts() =>
        [.. Automation.Geometry.Part(searchButton, "search", null, searchButton.GetActive())];
#endif
}

internal sealed class ConversationItemView : SidebarRowView<ConversationItemProps>
{
    private readonly ConversationItemEvents events;
    private readonly Kit kit;
    private readonly Gtk.Label title = NewTitle();
    private readonly Gtk.Box unread = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.Image pin = Gtk.Image.NewFromIconName("omnesis-pin-symbolic");
    private readonly BusyMark busy = new();
    private readonly MoreButton more;
    private readonly ContextMenu context;

    public ConversationItemView(ConversationItemEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        more = new MoreButton(events.Menu);
        more.Widget.AddCssClass("omn-on-hover");
        context = new ContextMenu(Row, events.Menu);
        AtEnd(context.Close);
        Row.AddCssClass("omn-conversation");
        pin.SetTooltipText("Pinned");
        pin.AddCssClass("dim-label");
        pin.SetPixelSize(12);
        Content.SetSpacing(6);
        unread.AddCssClass("omn-unread");
        unread.SetValign(Gtk.Align.Center);
        unread.SetTooltipText("New Answer");
        Content.Append(title);
        Content.Append(unread);
        Content.Append(busy.Widget);
        Content.Append(pin);
        Content.Append(more.Widget);
    }

    public override void RowActivated()
    {
        events.Activate();
        kit.ShowPage();
    }

    public override void Update(ConversationItemProps props, PropertyChanges changes)
    {
        title.SetText(props.Title);
        title.SetClass("heading", props.Unread == true);
        unread.SetVisible(props.Unread == true);
        pin.SetVisible(props.Pinned == true);
        busy.Show(props.Busy == true);
        more.Describe(props.Title);
        if (changes.Has(nameof(ConversationItemProps.Menu)))
        {
            more.Show(props.Menu);
            context.Show(props.Menu);
        }

        if (changes.Has(nameof(ConversationItemProps.Selected))) Select(props.Selected == true);
    }

#if AUTOMATION
    protected override IEnumerable<Shared.Automation.AutomationPart> Parts() => [.. more.Parts(), .. Automation.Geometry.Menu(context)];
#endif
}

internal sealed class SidebarStatusView : GtkView<SidebarStatusProps>
{
    private readonly Gtk.Button button = Gtk.Button.New();
    private readonly StatusMark mark = new(showsLabel: false);
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Label detail = Gtk.Label.New(null);

    public SidebarStatusView(SidebarStatusEvents events)
    {
        Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        foreach (Gtk.Label label in new[] { title, detail })
        {
            label.SetXalign(0);
            label.SetEllipsize(Pango.EllipsizeMode.End);
            words.Append(label);
        }

        title.AddCssClass("heading");
        detail.AddCssClass("caption");
        detail.AddCssClass("dim-label");
        Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        content.Append(mark.Widget);
        content.Append(words);
        button.SetChild(content);
        button.AddCssClass("flat");
        button.AddCssClass("omn-sidebar-status");
        button.OnClicked += (_, _) => events.Activate();
    }

    public override Gtk.Widget Widget => button;

    public override void Update(SidebarStatusProps props, PropertyChanges changes)
    {
        mark.Show(props.Status);
        title.SetText(props.Title);
        detail.SetVisible(props.Detail is not null);
        detail.SetText(props.Detail ?? "");
    }
}
