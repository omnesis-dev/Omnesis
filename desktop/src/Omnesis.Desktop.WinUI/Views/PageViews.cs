// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Input;

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>Pages over one another. The last one is in view; the others keep where the reader was.</summary>
internal sealed class PageStackView : WinView<PageStackProps>
{
    // A page that is still in the tree this long after the owner left it was meant to stay.
    private static readonly TimeSpan LeaveTime = TimeSpan.FromSeconds(1);
    private readonly PageStackEvents events;
    private readonly Kit kit;
    private readonly Grid stack = new();
    private readonly ListSlot pages;
    private readonly HashSet<WinView> left = [];
    // Where the keyboard was on each page that another one covers.
    private readonly Dictionary<WinView, Control> places = [];
    private WinView[] shown = [];

    public PageStackView(PageStackEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        pages = new ListSlot(() => kit.AfterPatch(Arrange));
        AtEnd(() => kit.GoBack = null);
    }

    public override FrameworkElement Element => stack;

    public override void Update(PageStackProps props, PropertyChanges changes)
    {
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? pages : base.Slot(name);

    private void Leave()
    {
        if (shown.Length < 2) return;
        WinView gone = shown[^1];
        left.Add(gone);
        Arrange();
        events.Back();
        Kit.After(LeaveTime, () =>
        {
            if (left.Remove(gone)) Arrange();
        });
    }

    /// <summary>Goes from the pages on show to the wanted ones, with the movement that says what happened.</summary>
    private void Arrange()
    {
        left.IntersectWith(pages.Children);
        WinView[] wanted = [.. pages.Children.Where(page => !left.Contains(page))];
        if (wanted.SequenceEqual(shown)) return;
        WinView[] before = shown;
        shown = wanted;
        Control? focused = stack.XamlRoot is { } root ? FocusManager.GetFocusedElement(root) as Control : null;
        bool held = before.Length > 0 && (focused is null || focused.IsInside(before[^1].Element));
        if (held && focused is not null) places[before[^1]] = focused;
        foreach (WinView gone in before.Except(wanted))
        {
            places.Remove(gone);
            stack.Children.Remove(gone.Element);
        }

        for (int index = 0; index < wanted.Length; index++)
        {
            FrameworkElement page = wanted[index].Element;
            if (page.Parent is null) stack.Children.Add(page);
            page.Show(index == wanted.Length - 1);
        }

        kit.GoBack = wanted.Length > 1 ? Leave : null;
        if (wanted.Length == 0 || (before.Length > 0 && before[^1] == wanted[^1])) return;
        WinView view = wanted[^1];
        FrameworkElement front = view.Element;
        bool deeper = before.Length > 0 && wanted.Length > before.Length;
        bool back = before.Contains(wanted[^1]);
        if (before.Length > 0) Motion.Enter(front, x: deeper ? 40 : back ? -40 : 0, y: deeper || back ? 0 : 16);
        Control? place = places.GetValueOrDefault(view);
        WhenLoaded(front, () => TakeFocus(view, place, held));
    }

    /// <summary>Runs once the page is laid out. Until then nothing on it takes the keyboard.</summary>
    private static void WhenLoaded(FrameworkElement page, Action work)
    {
        if (page.IsLoaded) Later();
        else page.Loaded += Loaded;

        void Loaded(object sender, RoutedEventArgs arguments)
        {
            page.Loaded -= Loaded;
            Later();
        }

        void Later() => page.DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => work());
    }

    /// <summary>
    /// Moves the keyboard into the page in view when it was on the page before, or nowhere: to where it was on
    /// this page, else to the start. Left alone, Windows gives it to the first button of the title bar.
    /// </summary>
    private static void TakeFocus(WinView view, Control? place, bool held)
    {
        FrameworkElement page = view.Element;
        if (page.XamlRoot is not { } root || !page.IsLoaded || page.Visibility != Visibility.Visible) return;
        if (FocusManager.GetFocusedElement(root) is Control { IsLoaded: true } focused && focused is not ScrollViewer && focused.ActualWidth > 0
            && focused.IsInside(held ? page : root.Content)) return;
        if (place is { IsLoaded: true } && place.IsInside(page) && place.Focus(FocusState.Programmatic)) return;
        // One further down would scroll the page away from its start.
        if (FocusManager.FindFirstFocusableElement(page) is Control first
            && first.TransformToVisual(page).TransformPoint(default).Y < page.ActualHeight) first.Focus(FocusState.Programmatic);
        else (view as PageView)?.HoldFocus();
    }
}

internal sealed class PageView : WinView<PageProps>
{
    /// <summary>The width of a page meant for reading, with its margins. A footer never gets wider.</summary>
    public const double ReadingWidth = 784;
    private const double WideWidth = 1064;
    private const double CornerMargin = 24;
    private readonly PageEvents events;
    private readonly Kit kit;
    private readonly Grid frame = new();
    private readonly Grid header = new();
    private readonly Border headerPlace = new() { Padding = SideMargin };
    private readonly TextBlock title = Look.NewText("SubtitleTextBlockStyle", maxLines: 2);
    private readonly TextBlock shortSubtitle = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly StackPanel buttons = new() { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(12, 0, 0, 0) };
    private readonly Grid introduction = new() { Margin = new Thickness(0, 0, 0, 24) };
    private readonly TextBlock subtitle = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
    private readonly IconImage icon;
    private readonly Border body = new();
    private readonly Grid column = new();
    private readonly ScrollViewer scroller = new() { HorizontalScrollMode = ScrollMode.Disabled, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };
    private readonly Grid centre = new();
    private readonly Border limit = new() { Padding = SideMargin };
    private readonly Border lowerActions = new() { Padding = new Thickness(16, 8, 16, 8), Visibility = Visibility.Collapsed, BorderThickness = new Thickness(0, 1, 0, 0) };
    private readonly PanelSlot children;
    private readonly PanelSlot actions;
    private readonly PanelSlot banner;
    private readonly PanelSlot corner;
    private readonly PanelSlot footer;
    private readonly Border footerPlace;
    private readonly int footerRow;
    private Grid? ground;
    private bool? scrolls;

    /// <summary>
    /// Keeps the keyboard on a page that shows nothing to press yet: the arrows scroll it, and Tab goes to its
    /// first control. It is a stop only while it holds the keyboard.
    /// </summary>
    public void HoldFocus()
    {
        scroller.IsTabStop = true;
        scroller.UseSystemFocusVisuals = false;
        if (!scroller.Focus(FocusState.Programmatic))
        {
            scroller.IsTabStop = false;
            return;
        }

        scroller.LostFocus += Lost;

        void Lost(object sender, RoutedEventArgs arguments)
        {
            // Also raised for the controls inside, once the keyboard has moved on to them.
            if (!ReferenceEquals(arguments.OriginalSource, scroller)) return;
            scroller.LostFocus -= Lost;
            scroller.IsTabStop = false;
        }
    }

    public PageView(PageEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        icon = new IconImage(kit.Assets, 24, 36, tile: true);
        children = new PanelSlot(new StackingPanel { Gap = 24 }) { Placing = Prepare };
        actions = new PanelSlot(new StackingPanel { Horizontal = true, Gap = 8 })
        {
            Placing = child =>
            {
                child.Element.VerticalAlignment = VerticalAlignment.Center;
                kit.AfterPatch(PlaceActions);
            },
        };
        banner = new PanelSlot(new StackingPanel()) { Placing = child => (child as StatusCardView)?.BecomeStrip() };
        corner = new PanelSlot(new StackingPanel()) { Placing = child => (child as StatusCardView)?.Float() };
        footer = new PanelSlot(new StackingPanel { Gap = 8, Padding = new Thickness(0, 8, 0, 16) });

        StackPanel titles = new() { VerticalAlignment = VerticalAlignment.Center };
        titles.Children.Add(title);
        titles.Children.Add(shortSubtitle);
        AutomationProperties.SetHeadingLevel(title, AutomationHeadingLevel.Level1);
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.ColumnDefinitions.Add(new ColumnDefinition());
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(titles, 1);
        Grid.SetColumn(buttons, 2);
        header.Children.Add(icon.Element);
        header.Children.Add(titles);
        header.Children.Add(buttons);
        buttons.Children.Add(actions.Panel);
        headerPlace.Child = header;

        icon.Element.Margin = new Thickness(0, 0, 12, 0);
        introduction.Children.Add(subtitle);
        column.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        column.RowDefinitions.Add(new RowDefinition());
        Grid.SetRow(children.Panel, 1);
        column.Children.Add(introduction);
        column.Children.Add(children.Panel);
        children.Changed += FillHeight;
        children.Changed += ShowGround;

        footerPlace = new Border { Child = footer.Panel, MaxWidth = ReadingWidth, Padding = SideMargin };
        lowerActions.Wear(null, ("BorderBrush", "DividerStrokeColorDefaultBrush"));
        FrameworkElement[] rows = [banner.Panel, headerPlace, body, footerPlace, lowerActions];
        for (int row = 0; row < rows.Length; row++)
        {
            frame.RowDefinitions.Add(new RowDefinition { Height = rows[row] == body ? new GridLength(1, GridUnitType.Star) : GridLength.Auto });
            Grid.SetRow(rows[row], row);
            frame.Children.Add(rows[row]);
        }

        footerRow = Array.IndexOf(rows, footerPlace);
        // It lies over what the page shows, never over what is written or decided below it.
        Grid.SetRow(corner.Panel, Array.IndexOf(rows, body));
        corner.Panel.HorizontalAlignment = HorizontalAlignment.Right;
        corner.Panel.VerticalAlignment = VerticalAlignment.Bottom;
        corner.Panel.Margin = new Thickness(CornerMargin);
        corner.Panel.SizeChanged += (_, _) => MakeRoom();
        frame.Children.Add(corner.Panel);

        scroller.SizeChanged += (_, size) =>
        {
            FillHeight();
            if (size.NewSize.Height < size.PreviousSize.Height) ShowFocused();
        };
        new EdgeWatcher(() => scrolls != false && events.HasReachEnd, events.ReachEnd).Watch(scroller);
        frame.KeyDown += (_, key) =>
        {
            if (!key.Handled && key.Key == Windows.System.VirtualKey.Enter) key.Handled = kit.PressDefault(frame);
        };
        kit.ShapeChanged += PlaceActions;
        AtEnd(() => kit.ShapeChanged -= PlaceActions);
        kit.ShapeChanged += ExtendGround;
        kit.Bar.SizeChanged += OnBarSize;
        AtEnd(() =>
        {
            kit.ShapeChanged -= ExtendGround;
            kit.Bar.SizeChanged -= OnBarSize;
        });
    }

    /// <summary>What stays free at both sides of a page.</summary>
    public static Thickness SideMargin { get; } = new(32, 0, 32, 0);

    public override FrameworkElement Element => frame;

#if AUTOMATION
    /// <summary>The page in front stays that when a menu lies over its middle.</summary>
    protected override bool IsVisible => frame is { IsLoaded: true, Visibility: Visibility.Visible };
#endif

    /// <summary>Puts a button for a part of the page into its header.</summary>
    public void AddButton(Button button) => buttons.Children.Insert(0, button);

    public void RemoveButton(Button button) => buttons.Children.Remove(button);

    /// <summary>Moves what stands below the page into the part of it that is read, beside a pane.</summary>
    public void PutFooterIn(Grid reading, int row)
    {
        frame.Children.Remove(footerPlace);
        Grid.SetRow(footerPlace, row);
        reading.Children.Add(footerPlace);
    }

    public void TakeFooterFrom(Grid reading)
    {
        if (!reading.Children.Remove(footerPlace)) return;
        Grid.SetRow(footerPlace, footerRow);
        frame.Children.Add(footerPlace);
    }

    public override void Update(PageProps props, PropertyChanges changes)
    {
        bool scrolling = props.Scrolls ?? true;
        title.Show(props.HidesTitle == true ? null : props.Title);
        title.Type("SubtitleTextBlockStyle");
        title.FontSize = scrolling ? 24 : 18;
        title.MaxLines = scrolling ? 2 : 1;
        AutomationProperties.SetName(frame, props.Title);
        // A sentence belongs above the content; a page that scrolls itself has no room for one.
        // Beside an icon the two lines belong together. Otherwise what introduces the page moves with it.
        bool beside = !scrolling || props.Icon is not null;
        shortSubtitle.Show(beside ? props.Subtitle : null);
        shortSubtitle.Type(scrolling ? "BodyTextBlockStyle" : "CaptionTextBlockStyle");
        shortSubtitle.TextWrapping = scrolling ? TextWrapping.Wrap : TextWrapping.NoWrap;
        subtitle.Show(props.Subtitle);
        introduction.Show(!beside && props.Subtitle is not null);
        header.Margin = scrolling ? new Thickness(0, 24, 0, 16) : new Thickness(0, 8, 0, 8);
        header.MinHeight = scrolling ? 0 : 40;
        if (changes.Has(nameof(PageProps.Icon)))
        {
            icon.Show(props.Icon);
            // A person is their picture, as large as the two lines beside it.
            icon.Resize(24, props.Icon?.Monogram is null ? 36 : 52);
        }

        if (changes.Has(nameof(PageProps.Width)))
        {
            limit.MaxWidth = headerPlace.MaxWidth = (props.Width ?? PageWidth.Reading) switch
            {
                PageWidth.Reading => ReadingWidth,
                PageWidth.Wide => WideWidth,
                PageWidth.Full => double.PositiveInfinity,
            };
        }

        if (scrolls != scrolling) SetScrolling(scrolling);
        ShowHeader();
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

    private void OnBarSize(object sender, SizeChangedEventArgs change) => ExtendGround();

    private void ShowHeader() =>
        headerPlace.Show(title.Visibility == Visibility.Visible || buttons.Children.Any(child => child.Visibility == Visibility.Visible));

    private void SetScrolling(bool scrolling)
    {
        scrolls = scrolling;
        body.Child = null;
        limit.Child = null;
        centre.Children.Clear();
        ((StackingPanel)children.Panel).LastFills = !scrolling;
        MakeRoom();
        if (scrolling)
        {
            limit.Child = column;
            // A scroller misplaces content that is narrower than itself by its own limit; a grid does not.
            centre.Children.Add(limit);
            scroller.Content = centre;
            body.Child = scroller;
        }
        else
        {
            scroller.Content = null;
            body.Child = column;
        }

        foreach (WinView child in children.Children) Prepare(child);
        FillHeight();
    }

    /// <summary>The end of a page can be scrolled out from under the card that lies over it.</summary>
    private void MakeRoom()
    {
        double card = corner.Panel.ActualHeight;
        column.Padding = new Thickness(0, 0, 0, scrolls != true ? 0 : card > 0 ? card + (2 * CornerMargin) : 32);
    }

    /// <summary>Keeps the field being typed in above a footer that has just taken some of the page's height.</summary>
    private void ShowFocused()
    {
        if (scroller.XamlRoot is { } root && FocusManager.GetFocusedElement(root) is FrameworkElement focused && focused.IsInside(scroller))
            focused.StartBringIntoView(new BringIntoViewOptions { AnimationDesired = false });
    }

    /// <summary>On a page without a scroller of its own, what has no margins of its own gets them here.</summary>
    private void Prepare(WinView child)
    {
        bool bare = scrolls == false && !child.FillsPage && child is not SplitView;
        child.Element.Margin = bare ? SideMargin : new Thickness(0);
    }

    /// <summary>Gives the content at least the height of the page when something in it wants to be in its middle.</summary>
    private void FillHeight()
    {
        bool fills = scrolls == true && children.Children.Any(child => child.FillsPage);
        column.MinHeight = fills ? Math.Max(0, scroller.ViewportHeight) : 0;
    }

    /// <summary>The light of a start page lies behind the whole page, its header included.</summary>
    private void ShowGround()
    {
        bool starts = children.Children.Any(child => child is LandingView);
        if (starts == (ground is not null)) return;
        if (starts)
        {
            ground = LandingGround.New();
            Grid.SetRowSpan(ground, frame.RowDefinitions.Count);
            ExtendGround();
            frame.Children.Insert(0, ground);
        }
        else
        {
            frame.Children.Remove(ground);
            ground = null;
        }
    }

    /// <summary>In setup nothing but the page is in the window, so the light goes on under the title bar.</summary>
    private void ExtendGround()
    {
        if (ground is not null) ground.Margin = new Thickness(0, kit.Layout == WindowLayout.Setup ? -kit.Bar.ActualHeight : 0, 0, 0);
    }

    /// <summary>Moves commands that would squeeze the title of a narrow window below the page.</summary>
    private void PlaceActions()
    {
        bool lower = kit.Narrow && actions.Children.Any(child => child is not ButtonView { ShowsOnlyIcon: true } and not MenuButtonView);
        bool isLower = lowerActions.Child is not null;
        lowerActions.Show(lower);
        if (lower != isLower)
        {
            if (lower)
            {
                buttons.Children.Remove(actions.Panel);
                lowerActions.Child = actions.Panel;
            }
            else
            {
                lowerActions.Child = null;
                buttons.Children.Add(actions.Panel);
            }
        }

        actions.Panel.HorizontalAlignment = lower ? HorizontalAlignment.Center : HorizontalAlignment.Right;
        ShowHeader();
    }
}
