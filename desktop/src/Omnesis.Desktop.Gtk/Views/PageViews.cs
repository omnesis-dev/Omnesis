// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class PageStackView : GtkView<PageStackProps>
{
    // A page that is still in the tree this long after the owner left it was meant to stay.
    private static readonly TimeSpan LeaveTime = TimeSpan.FromSeconds(1);
    private readonly PageStackEvents events;
    private readonly Kit kit;
    private readonly Adw.NavigationView view = Adw.NavigationView.New();
    private readonly List<PageView> pages = [];
    private readonly HashSet<PageView> left = [];
    private readonly CustomSlot children;
    private bool arranging;

    public PageStackView(PageStackEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        view.OnPopped += (_, popped) => Leave(popped.Page);
        children = new CustomSlot(
            (index, child) => Change(() => pages.Insert(index, (PageView)child)),
            (index, _) => Change(() => pages.RemoveAt(index)),
            (from, to, child) => Change(() =>
            {
                pages.RemoveAt(from);
                pages.Insert(to, (PageView)child);
            }));
    }

    public override Gtk.Widget Widget => view;

    public override void Update(PageStackProps props, PropertyChanges changes)
    {
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

    private void Change(Action change)
    {
        change();
        left.IntersectWith(pages);
        kit.AfterPatch(Arrange);
    }

    private void Leave(Adw.NavigationPage page)
    {
        if (arranging || pages.Find(candidate => candidate.Page == page) is not { } gone) return;
        left.Add(gone);
        events.Back();
        MainLoop.After(LeaveTime, () =>
        {
            if (left.Remove(gone)) Arrange();
        });
    }

    /// <summary>Goes from the pages on show to the wanted ones, with the animation that says what happened.</summary>
    private void Arrange()
    {
        Adw.NavigationPage[] wanted = [.. pages.Where(page => !left.Contains(page)).Select(page => page.Page)];
        List<Adw.NavigationPage> shown = Shown();
        if (wanted.Length == 0 || wanted.SequenceEqual(shown)) return;
        arranging = true;
        try
        {
            if (shown.Count > 0 && wanted.Length == shown.Count + 1 && wanted[..^1].SequenceEqual(shown)) view.Push(wanted[^1]);
            else if (wanted.Length < shown.Count && wanted.SequenceEqual(shown[..wanted.Length])) view.PopToPage(wanted[^1]);
            else Native.Replace(view, wanted);
        }
        finally
        {
            arranging = false;
        }
    }

    private List<Adw.NavigationPage> Shown()
    {
        List<Adw.NavigationPage> shown = [];
        for (Adw.NavigationPage? page = view.GetVisiblePage(); page is not null; page = view.GetPreviousPage(page)) shown.Insert(0, page);
        return shown;
    }
}

internal sealed class PageView : GtkView<PageProps>
{
    private const int ReadingWidth = 680;
    private const int WideWidth = 1100;

    // Wider than any screen. A clamp computes with multiples of its limit, so the largest integer overflows.
    private const int Unlimited = 100_000;

    // The style sheet leaves this much on both sides together.
    private const int Margins = 36;

    private const int ActionGap = 6;
    private readonly Kit kit;
    private readonly Gtk.Overlay layers = Gtk.Overlay.New();
    private readonly Adw.ToolbarView view = Adw.ToolbarView.New();
    private readonly Adw.HeaderBar header = Adw.HeaderBar.New();
    private readonly Adw.WindowTitle title = Adw.WindowTitle.New("", "");
    private readonly Gtk.MenuButton menu = PrimaryMenu.NewButton();
    private readonly Gtk.Box introduction = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
    private readonly Gtk.Label subtitle = Gtk.Label.New(null);
    private readonly IconImage icon;
    private readonly Adw.Bin body = Adw.Bin.New();
    private readonly Adw.Clamp clamp = Adw.Clamp.New();
    private readonly Gtk.Box column = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
    private readonly Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
    private readonly Adw.Clamp footerClamp = Adw.Clamp.New();
    private readonly Gtk.Box lowerActions = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly ListSlot children = new(18);
    private readonly BoxSlot actions;
    private readonly BoxSlot banner;
    private readonly BoxSlot corner;
    private readonly BoxSlot footer;

    // What is below a page stands in its column: the bottom bars of a toolbar view are given the height of a
    // single line, however many they need at the width of the page.
    private readonly Gtk.Box stage = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private Gtk.Box footerPlace;
    private GtkView? landed;
    private LandingGround? ground;
    private bool? scrolls;

    public PageView(PageEvents events, Kit kit)
    {
        this.kit = kit;
        layers.AddOverlay(view);
        layers.SetMeasureOverlay(view, true);
        Page = Adw.NavigationPage.New(layers, "Omnesis");
        AtEnd(() => ground?.Dispose());
        icon = new IconImage(kit.Assets, kit.Appearance, 24, 32);
        AtEnd(icon.Dispose);
        header.SetTitleWidget(title);
        view.AddTopBar(header);

        banner = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 0)) { Placing = child => (child as StatusCardView)?.BecomeStrip() };
        view.AddTopBar(banner.Box);
        actions = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Horizontal, ActionGap)) { Placing = _ => kit.AfterPatch(PlaceActions) };
        header.PackEnd(menu);
        header.PackEnd(actions.Box);
        lowerActions.AddCssClass("toolbar");
        lowerActions.SetVisible(false);

        footer = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 6));
        footer.Box.AddCssClass("omn-page-footer");
        footerClamp.SetChild(footer.Box);
        footerPlace = stage;
        corner = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 0)) { Placing = child => (child as StatusCardView)?.Float() };
        corner.Box.SetHalign(Gtk.Align.End);
        corner.Box.SetValign(Gtk.Align.End);
        // It lies over what the page shows, never over what is written or decided below it.
        Gtk.Overlay content = Gtk.Overlay.New();
        content.SetChild(body);
        content.AddOverlay(corner.Box);
        content.SetVexpand(true);
        stage.Append(content);
        stage.Append(footerClamp);
        stage.Append(lowerActions);

        subtitle.SetWrap(true);
        subtitle.SetWrapMode(Pango.WrapMode.WordChar);
        subtitle.AddCssClass("dim-label");
        subtitle.SetXalign(0);
        introduction.Append(icon.Widget);
        introduction.Append(subtitle);
        subtitle.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
        subtitle.SetMaxWidthChars(72);
        column.Append(introduction);
        column.Append(children.Box);
        children.Box.SetVexpand(true);
        children.Changed += FillHeight;
        view.SetContent(stage);

        new EdgeWatcher(() => scrolls != false && events.HasReachEnd, events.ReachEnd).Watch(scroller.GetVadjustment());
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);

        kit.ShapeChanged += Follow;
        AtEnd(() => kit.ShapeChanged -= Follow);
        kit.Pages.Add(this);
        AtEnd(() => kit.Pages.Remove(this));
        Follow();
    }

    /// <summary>Puts a button for a part of the page into the title bar.</summary>
    public void AddButton(Gtk.Widget button) => header.PackEnd(button);

    public void RemoveButton(Gtk.Widget button) => header.Remove(button);

    /// <summary>Moves the footer below one part of the page, or back below all of it.</summary>
    public void PutFooterIn(Gtk.Box? part)
    {
        Gtk.Box next = part ?? stage;
        if (footerPlace == next) return;
        Gtk.Widget? focused = Focus.Inside(footerClamp);
        footerPlace.Remove(footerClamp);
        next.InsertChildAfter(footerClamp, next.GetFirstChild());
        footerPlace = next;
        focused?.GrabFocus();
    }

    public Adw.NavigationPage Page { get; }

    public override Gtk.Widget Widget => Page;

    public override void Update(PageProps props, PropertyChanges changes)
    {
        Page.SetTitle(props.Title);
        title.SetTitle(props.Title);
        header.SetShowTitle(props.HidesTitle != true);
        bool scrolling = props.Scrolls ?? true;
        // A sentence belongs above the content; a page that scrolls itself has no room for one.
        title.SetSubtitle(scrolling ? "" : props.Subtitle ?? "");
        subtitle.SetText(props.Subtitle ?? "");
        subtitle.SetVisible(props.Subtitle is not null);
        // The title is in the header bar, so an icon alone would stand beside nothing.
        introduction.SetVisible(scrolling && props.Subtitle is not null);
        icon.Show(props.Icon);
        if (changes.Has(nameof(PageProps.Width)))
        {
            int width = (props.Width ?? PageWidth.Reading) switch
            {
                PageWidth.Reading => ReadingWidth + Margins,
                PageWidth.Wide => WideWidth + Margins,
                PageWidth.Full => Unlimited,
            };
            Limit(clamp, width);
            // What is written or decided below a page is never wider than what people read above it.
            Limit(footerClamp, Math.Min(width, ReadingWidth + Margins));
        }

        if (scrolls != scrolling) SetScrolling(scrolling);
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        Slots.Banner => banner,
        Slots.Corner => corner,
        Slots.Footer => footer,
        _ => base.Slot(name),
    };

    private static void Limit(Adw.Clamp clamp, int width)
    {
        clamp.SetMaximumSize(width);
        clamp.SetTighteningThreshold(width);
    }

    private void SetScrolling(bool scrolling)
    {
        scrolls = scrolling;
        body.SetChild(null);
        scroller.SetChild(null);
        column.SetClass("omn-page", scrolling);
        if (scrolling)
        {
            clamp.SetChild(column);
            scroller.SetChild(clamp);
            body.SetChild(scroller);
        }
        else
        {
            clamp.SetChild(null);
            body.SetChild(column);
        }

        FillHeight();
    }

    private void FillHeight()
    {
        GtkView? start = children.Children.FirstOrDefault(child => child is LandingView);
        if (start is not null && ground is null)
        {
            ground = new LandingGround(kit.Appearance);
            layers.SetChild(ground.Widget);
        }
        else if (start is null && ground is not null)
        {
            layers.SetChild(null);
            ground.Dispose();
            ground = null;
        }

        // Another start is another page to the reader, which begins at its top.
        if (start != landed) scroller.GetVadjustment()!.SetValue(0);
        landed = start;
        foreach (GtkView child in children.Children)
        {
            if (scrolls == false || child.FillsPage) child.Widget.SetVexpand(true);
            if (child is LandingView landing) landing.ScrollsByItself(scrolls == false);
        }
    }

    private void Follow()
    {
        menu.SetVisible(kit.Layout == WindowLayout.Setup);
        PlaceActions();
    }

    /// <summary>Moves commands that would squeeze the title of a narrow window below the page.</summary>
    private void PlaceActions()
    {
        bool lower = kit.Narrow && actions.Children.Any(child => child is not ButtonView { ShowsOnlyIcon: true } and not MenuButtonView);
        bool isLower = actions.Box.GetParent() == lowerActions;
        lowerActions.SetVisible(lower && actions.Children.Count > 0);
        if (lower == isLower) return;
        if (lower)
        {
            header.Remove(actions.Box);
            new WrapLayout(ActionGap, ActionGap) { Justify = 0.5 }.Attach(actions.Box);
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
            header.PackEnd(actions.Box);
        }
    }
}
