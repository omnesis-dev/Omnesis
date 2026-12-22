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

    // The style sheet leaves this much on both sides together.
    private const int Margins = 36;
    private readonly Kit kit;
    private readonly Adw.ToolbarView view = Adw.ToolbarView.New();
    private readonly Adw.HeaderBar header = Adw.HeaderBar.New();
    private readonly Adw.WindowTitle title = Adw.WindowTitle.New("", "");
    private readonly Gtk.MenuButton menu = PrimaryMenu.NewButton();
    private readonly Gtk.Box introduction = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
    private readonly Gtk.Label subtitle = Gtk.Label.New(null);
    private readonly Gtk.Box welcome = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
    private readonly Gtk.Label heading = Gtk.Label.New(null);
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
    private readonly BoxSlot footer;
    private Adw.ToolbarView footerPlace;
    private bool? scrolls;
    private bool hidesTitle;

    public PageView(PageEvents events, Kit kit)
    {
        this.kit = kit;
        Page = Adw.NavigationPage.New(view, "Omnesis");
        icon = new IconImage(kit.Assets, kit.Appearance, 24, 32);
        AtEnd(icon.Dispose);
        header.SetTitleWidget(title);
        view.AddTopBar(header);

        banner = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 0)) { Placing = child => (child as StatusCardView)?.BecomeStrip() };
        view.AddTopBar(banner.Box);
        actions = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Horizontal, 6)) { Placing = _ => kit.AfterPatch(PlaceActions) };
        header.PackEnd(menu);
        header.PackEnd(actions.Box);
        lowerActions.AddCssClass("toolbar");
        lowerActions.SetHalign(Gtk.Align.Center);
        lowerActions.SetVisible(false);

        footer = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 6));
        footer.Box.AddCssClass("omn-page-footer");
        footerClamp.SetChild(footer.Box);
        footerPlace = view;
        view.AddBottomBar(footerClamp);
        view.AddBottomBar(lowerActions);

        subtitle.SetWrap(true);
        subtitle.SetWrapMode(Pango.WrapMode.WordChar);
        subtitle.AddCssClass("dim-label");
        introduction.Append(icon.Widget);
        introduction.Append(subtitle);
        subtitle.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
        subtitle.SetMaxWidthChars(72);
        Gtk.Image mark = Gtk.Image.NewFromIconName("omnesis-mark");
        mark.SetPixelSize(72);
        heading.AddCssClass("title-1");
        heading.SetWrap(true);
        heading.SetJustify(Gtk.Justification.Center);
        welcome.Append(mark);
        welcome.Append(heading);
        column.Append(welcome);
        column.Append(introduction);
        column.Append(children.Box);
        children.Box.SetVexpand(true);
        children.Changed += FillHeight;
        view.SetContent(body);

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
    public void PutFooterIn(Adw.ToolbarView? part)
    {
        Adw.ToolbarView next = part ?? view;
        if (footerPlace == next) return;
        Gtk.Widget? focused = Focus.Inside(footerClamp);
        footerPlace.Remove(footerClamp);
        next.AddBottomBar(footerClamp);
        footerPlace = next;
        focused?.GrabFocus();
    }

    public Adw.NavigationPage Page { get; }

    public override Gtk.Widget Widget => Page;

    public override void Update(PageProps props, PropertyChanges changes)
    {
        Page.SetTitle(props.Title);
        title.SetTitle(props.Title);
        heading.SetText(props.Title);
        hidesTitle = props.HidesTitle == true;
        header.SetShowTitle(!hidesTitle && kit.Layout != WindowLayout.Setup);
        bool scrolling = props.Scrolls ?? true;
        // A sentence belongs above the content; a page that scrolls itself has no room for one.
        title.SetSubtitle(scrolling ? "" : props.Subtitle ?? "");
        subtitle.SetText(props.Subtitle ?? "");
        subtitle.SetVisible(props.Subtitle is not null);
        introduction.SetVisible(scrolling && (props.Subtitle is not null || props.Icon is not null));
        icon.Show(props.Icon);
        if (changes.Has(nameof(PageProps.Width)))
        {
            int width = (props.Width ?? PageWidth.Reading) switch
            {
                PageWidth.Reading => ReadingWidth + Margins,
                PageWidth.Wide => WideWidth + Margins,
                PageWidth.Full => int.MaxValue,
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
        view.SetClass("omn-glow", children.Children.Any(child => child is LandingView));
        foreach (GtkView child in children.Children)
        {
            if (scrolls == false || child.FillsPage) child.Widget.SetVexpand(true);
        }
    }

    private void Follow()
    {
        bool setup = kit.Layout == WindowLayout.Setup;
        menu.SetVisible(setup);
        // A step of the setup is all there is to see, so it stands in the middle of the window.
        column.SetValign(setup ? Gtk.Align.Center : Gtk.Align.Fill);
        welcome.SetVisible(setup);
        header.SetShowTitle(!hidesTitle && !setup);
        introduction.SetHalign(setup ? Gtk.Align.Center : Gtk.Align.Fill);
        subtitle.SetXalign(setup ? 0.5f : 0);
        subtitle.SetJustify(setup ? Gtk.Justification.Center : Gtk.Justification.Left);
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
            lowerActions.Append(actions.Box);
        }
        else
        {
            lowerActions.Remove(actions.Box);
            header.PackEnd(actions.Box);
        }
    }
}
