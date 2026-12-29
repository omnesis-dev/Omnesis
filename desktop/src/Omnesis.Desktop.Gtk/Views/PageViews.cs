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
        PageView[] staying = [.. pages.Where(page => !left.Contains(page))];
        for (int index = 0; index < staying.Length; index++) staying[index].Back = index > 0 ? () => view.Pop() : null;
        Adw.NavigationPage[] wanted = [.. staying.Select(page => page.Page)];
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
    public const int ReadingWidth = 720;
    private const int WideWidth = 1000;

    // Wider than any screen. A clamp computes with multiples of its limit, so the largest integer overflows.
    private const int Unlimited = 100_000;

    // The style sheet leaves this much on both sides together.
    private const int Margins = 56;

    private const int ActionGap = 6;
    private const int TitleHeight = 36;
    private readonly Kit kit;
    private readonly Gtk.Overlay layers = Gtk.Overlay.New();
    private readonly Adw.ToolbarView view = Adw.ToolbarView.New();
    private readonly Adw.HeaderBar header = Adw.HeaderBar.New();
    private readonly Adw.WindowTitle title = Adw.WindowTitle.New("", "");
    private readonly Gtk.MenuButton menu = PrimaryMenu.NewButton();
    private readonly Gtk.Button backButton = ThemeIcons.Button("go-previous-symbolic");
    private readonly WindowButtons startButtons;
    private readonly WindowButtons endButtons;
    private readonly Gtk.Box heading = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
    private readonly Gtk.Label largeTitle = Gtk.Label.New(null);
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
    private Action? back;
    private GtkView? landed;
    private LandingGround? ground;
    private bool? scrolls;
    private bool titled;
    private Gtk.Widget? actionPlace;

    public PageView(PageEvents events, Kit kit)
    {
        this.kit = kit;
        layers.AddOverlay(view);
        layers.SetMeasureOverlay(view, true);
        Page = Adw.NavigationPage.New(layers, "Omnesis");
        AtEnd(() => ground?.Dispose());
        icon = new IconImage(kit.Assets, kit.Appearance, 28, 40, badgesSymbols: true);
        AtEnd(icon.Dispose);
        header.SetTitleWidget(title);
        startButtons = new WindowButtons(kit.Window, Gtk.PackType.Start);
        endButtons = new WindowButtons(kit.Window, Gtk.PackType.End);
        AtEnd(startButtons.Dispose);
        AtEnd(endButtons.Dispose);
        backButton.SetTooltipText("Back");
        backButton.OnClicked += (_, _) => (back ?? kit.ShowSidebar)();
        header.SetShowStartTitleButtons(false);
        header.SetShowEndTitleButtons(false);
        header.SetShowBackButton(false);
        header.PackStart(startButtons.Widget);
        header.PackStart(backButton);
        header.PackEnd(endButtons.Widget);
        view.AddTopBar(header);

        banner = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 0)) { Placing = child => (child as StatusCardView)?.BecomeStrip() };
        view.AddTopBar(banner.Box);
        actions = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Horizontal, ActionGap))
        {
            Placing = child =>
            {
                child.Widget.SetValign(Gtk.Align.Center);
                // A few words ask for the width they need on one line, or they would be cut beside the title.
                if (child.Widget is Gtk.Label words) words.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
                kit.AfterPatch(PlaceActions);
            },
        };
        // As high as the title beside it, so anything lower stands at its middle.
        actions.Box.SetSizeRequest(-1, TitleHeight);
        header.PackEnd(menu);
        actions.Box.SetValign(Gtk.Align.Start);
        lowerActions.AddCssClass("toolbar");
        lowerActions.SetVisible(false);

        footer = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 6));
        footer.Box.AddCssClass("omn-page-footer");
        footerClamp.SetChild(footer.Box);
        // Buttons close the page and stand apart from it; what is written below a page belongs to it.
        footer.Changed += () => footerClamp.SetClass("omn-footer-line", footer.Children.Any(child => child is StackView { HoldsButtons: true } or ButtonView));
        footerPlace = stage;
        corner = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 0)) { Placing = child => (child as StatusCardView)?.Float() };
        corner.Box.SetHalign(Gtk.Align.End);
        corner.Box.SetValign(Gtk.Align.End);
        corner.Changed += () => MainLoop.Soon(MakeRoom);
        // It lies over what the page shows, never over what is written or decided below it.
        Gtk.Overlay content = Gtk.Overlay.New();
        content.SetChild(body);
        content.AddOverlay(corner.Box);
        content.SetVexpand(true);
        stage.Append(content);
        stage.Append(footerClamp);
        stage.Append(lowerActions);

        subtitle.AddCssClass("dim-label");
        largeTitle.AddCssClass("omn-page-title");
        Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 4);
        words.SetHexpand(true);
        words.SetValign(Gtk.Align.Center);
        foreach (Gtk.Label label in new[] { largeTitle, subtitle })
        {
            label.SetWrap(true);
            label.SetWrapMode(Pango.WrapMode.WordChar);
            label.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
            label.SetXalign(0);
            words.Append(label);
        }

        largeTitle.AccessibleRole = Gtk.AccessibleRole.Heading;
        icon.Widget.SetValign(Gtk.Align.Start);
        heading.Append(icon.Widget);
        heading.Append(words);
        column.Append(heading);
        column.Append(children.Box);
        children.Box.SetVexpand(true);
        children.Changed += FillHeight;
        view.SetContent(stage);

        new EdgeWatcher(() => scrolls != false && events.HasReachEnd, events.ReachEnd).Watch(scroller.GetVadjustment());
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);

        // The bar names the page once its title has scrolled away.
        scroller.GetVadjustment()!.OnValueChanged += (_, _) => ShowTitle();
        double height = 0;
        scroller.GetVadjustment()!.OnChanged += (adjustment, _) =>
        {
            double now = adjustment.GetPageSize();
            if (now < height) MainLoop.Soon(ShowFocused);
            height = now;
        };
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

    /// <summary>Goes to the page under this one. Without one, a narrow window still has the sidebar to go to.</summary>
    public Action? Back
    {
        set
        {
            back = value;
            ShowCorner();
        }
    }

    public override Gtk.Widget Widget => Page;

    public override void Update(PageProps props, PropertyChanges changes)
    {
        Page.SetTitle(props.Title);
        title.SetTitle(props.Title);
        titled = props.HidesTitle != true;
        largeTitle.SetText(props.Title);
        largeTitle.SetVisible(titled);
        ShowGround(props.Glow == true);
        bool scrolling = props.Scrolls ?? true;
        // A sentence belongs above the content; a page that scrolls itself has no room for one.
        title.SetSubtitle(scrolling ? "" : props.Subtitle ?? "");
        subtitle.SetText(props.Subtitle ?? "");
        subtitle.SetVisible(props.Subtitle is not null);
        icon.Show(props.Icon);
        // A person is their picture, as large as the two lines beside it.
        icon.Resize(28, props.Icon?.Monogram is null ? 40 : 56);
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
        ShowHeading();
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

        PlaceActions();
        FillHeight();
    }

    /// <summary>The end of a page can be scrolled out from under the card that lies over it.</summary>
    private void MakeRoom()
    {
        int height = 0;
        if (corner.Children.Count > 0)
        {
            corner.Box.Measure(Gtk.Orientation.Horizontal, -1, out _, out int width, out _, out _);
            corner.Box.Measure(Gtk.Orientation.Vertical, width, out _, out height, out _, out _);
        }

        clamp.SetMarginBottom(height);
    }

    /// <summary>Keeps the field being typed in above a footer that has just taken some of the page's height.</summary>
    private void ShowFocused()
    {
        if (Focus.Inside(scroller) is { } focused) (focused.GetAncestor(Gtk.Viewport.GetGType()) as Gtk.Viewport)?.ScrollTo(focused, null);
    }

    private void ShowTitle() => header.SetShowTitle(titled && (scrolls == false || scroller.GetVadjustment()!.GetValue() > largeTitle.GetHeight()));

    private void ShowHeading()
    {
        heading.SetVisible(scrolls != false && (titled || subtitle.GetVisible() || (actions.Children.Count > 0 && actions.Box.GetParent() == heading)));
        ShowTitle();
    }

    /// <summary>The light of a new conversation lies behind the whole page, its header included.</summary>
    private void ShowGround(bool glows)
    {
        if (glows == (ground is not null)) return;
        if (glows)
        {
            ground = new LandingGround(kit.Appearance);
            layers.SetChild(ground.Widget);
        }
        else
        {
            layers.SetChild(null);
            ground!.Dispose();
            ground = null;
        }
    }

    private void FillHeight()
    {
        GtkView? start = children.Children.FirstOrDefault(child => child is LandingView);
        // Another start is another page to the reader, which begins at its top.
        if (start != landed) scroller.GetVadjustment()!.SetValue(0);
        landed = start;
        // A message in the middle of a page is all that it shows; below a title or anything else it follows that.
        bool alone = children.Children.Count() == 1;
        foreach (GtkView child in children.Children)
        {
            child.Widget.SetVexpand(scrolls == false || (child.FillsPage && ((alone && !titled) || child is not EmptyView)));
            if (child is LandingView landing) landing.ScrollsByItself(scrolls == false);
        }
    }

    private void Follow()
    {
        menu.SetVisible(kit.Layout == WindowLayout.Setup);
        ShowCorner();
        PlaceActions();
    }

    /// <summary>The start of the bar is a corner of the window unless the sidebar is beside it.</summary>
    private void ShowCorner()
    {
        bool alone = kit.Layout == WindowLayout.Setup || kit.Narrow;
        startButtons.Show(alone);
        backButton.SetVisible(back is not null || (kit.Narrow && kit.Layout == WindowLayout.Library));
    }

    /// <summary>
    /// Puts the commands of the page beside its title: on the page, or in the bar of a page that scrolls by itself.
    /// In a narrow window they would squeeze it, and stand below the page.
    /// </summary>
    private void PlaceActions()
    {
        bool lower = kit.Narrow && actions.Children.Any(child => child is not ButtonView { ShowsOnlyIcon: true } and not MenuButtonView);
        lowerActions.SetVisible(lower && actions.Children.Count > 0);
        Gtk.Widget wanted = lower ? lowerActions : scrolls == false ? header : heading;
        if (actionPlace == wanted) return;
        if (actionPlace == header) header.Remove(actions.Box);
        else (actionPlace as Gtk.Box)?.Remove(actions.Box);
        actionPlace = wanted;
        actions.Box.SetHexpand(lower);
        if (lower)
        {
            new WrapLayout(ActionGap, ActionGap) { Justify = 0.5 }.Attach(actions.Box);
        }
        else
        {
            Gtk.BoxLayout line = Gtk.BoxLayout.New(Gtk.Orientation.Horizontal);
            line.SetSpacing(ActionGap);
            actions.Box.SetLayoutManager(line);
        }

        if (wanted == header) header.PackEnd(actions.Box);
        else ((Gtk.Box)wanted).Append(actions.Box);
        ShowHeading();
    }
}
