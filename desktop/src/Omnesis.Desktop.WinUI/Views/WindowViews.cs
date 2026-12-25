// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using System.Runtime.CompilerServices;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Input;
using Omnesis.Desktop.WinUI.Host;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>The content of the window: the pages beside the navigation pane, or alone during setup.</summary>
internal sealed class WindowView : WinView<WindowProps>
{
    private readonly Kit kit;
    private readonly Grid content = new();
    private readonly CustomSlot sidebarSlot;
    private readonly CustomSlot pagesSlot;
    private readonly CustomSlot overlaySlot;
    private SidebarView? sidebar;
    private WinView? pages;

    public WindowView(Kit kit)
    {
        this.kit = kit;
        sidebarSlot = new CustomSlot((_, child) => SetSidebar((SidebarView)child), (_, _) => SetSidebar(null), (_, _, _) => { });
        pagesSlot = new CustomSlot((_, child) => SetPages(child), (_, _) => SetPages(null), (_, _, _) => { });
        overlaySlot = new CustomSlot(
            (_, child) =>
            {
                if (child is IOverlay overlay) kit.AfterPatch(overlay.Open);
            },
            (_, child) =>
            {
                if (child is not IOverlay overlay) return;
                // What came and went in one patch was never asked.
                kit.NotAfterPatch(overlay.Open);
                overlay.Close();
            },
            (_, _, _) => { });
    }

    public override FrameworkElement Element => content;

    public override void Update(WindowProps props, PropertyChanges changes)
    {
        if (changes.Has(nameof(WindowProps.Title))) kit.Window.Title = props.Title;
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

    private void SetSidebar(SidebarView? next)
    {
        if (next is null && sidebar is not null) sidebar.Navigation.Content = null;
        sidebar = next;
        kit.AfterPatch(Arrange);
    }

    private void SetPages(WinView? next)
    {
        if (next is null) Detach();
        pages = next;
        kit.AfterPatch(Arrange);
    }

    private void Arrange()
    {
        bool library = kit.Layout == WindowLayout.Library && sidebar is not null;
        FrameworkElement? wanted = library ? sidebar!.Navigation : pages?.Element;
        if (content.Children.FirstOrDefault() != wanted)
        {
            Detach();
            content.Children.Clear();
            if (wanted is not null) content.Children.Add(wanted);
        }

        if (library && !ReferenceEquals(sidebar!.Navigation.Content, pages?.Element)) sidebar.Navigation.Content = pages?.Element;
        // The title bar and the pane are one surface, on which the page lies. In setup the page lies under both.
        kit.Bar.Wear(null, ("Background", library ? "OmnesisSidebarBrush" : "SubtleFillColorTransparentBrush"));
        content.Wear(null, ("Background", library ? "OmnesisSidebarBrush" : "SubtleFillColorTransparentBrush"));
        kit.Bar.IsPaneToggleButtonVisible = library;
        if (!library) kit.Bar.Subtitle = "";
    }

    /// <summary>Takes the pages out of where they are, because an element has one parent at a time.</summary>
    private void Detach()
    {
        if (pages is null) return;
        content.Children.Remove(pages.Element);
        if (sidebar is not null && ReferenceEquals(sidebar.Navigation.Content, pages.Element)) sidebar.Navigation.Content = null;
    }
}

/// <summary>An entry of the navigation pane that does something when chosen.</summary>
internal interface IDestination
{
    void Activate();
}

/// <summary>The navigation pane. The shared code says which entry is selected.</summary>
internal sealed class SidebarView : WinView<SidebarProps>
{
    /// <summary>A window narrower than this shows the pane only over the page.</summary>
    public const double WideWindow = 721;

    private static readonly ConditionalWeakTable<WinView, NavigationViewItemHeader> Wrappers = [];
    private readonly Kit kit;
    private readonly ListSlot children;
    private readonly PanelSlot footer = PanelSlot.Column(4);

    public SidebarView(Kit kit)
    {
        this.kit = kit;
        children = new ListSlot(Changed);
        footer.Panel.Margin = new Thickness(4, 4, 4, 4);
        Navigation.PaneFooter = footer.Panel;
        Navigation.ItemInvoked += (_, invoked) => (invoked.InvokedItemContainer?.Tag as IDestination)?.Activate();
        // Left to find its first shape by itself, the pane starts folded and then unfolds, and until that
        // movement ends a click on an entry goes to what is behind the pane.
        Navigation.PaneDisplayMode = kit.Narrow ? NavigationViewPaneDisplayMode.LeftMinimal : NavigationViewPaneDisplayMode.Left;
        Navigation.Loaded += (_, _) =>
        {
            FillPane(Navigation);
            Navigation.PaneDisplayMode = NavigationViewPaneDisplayMode.Auto;
        };
        Navigation.PaneOpening += (_, _) => Fold(false);
        Navigation.PaneClosing += (_, _) => Fold(true);
        Navigation.DisplayModeChanged += (_, _) => Fold(!Navigation.IsPaneOpen);
        kit.Bar.PaneToggleRequested += Toggle;
        AtEnd(() => kit.Bar.PaneToggleRequested -= Toggle);
        AtEnd(() => kit.Destinations = []);
    }

    /// <summary>Only the icons of the pane are in view.</summary>
    public event Action? Folding;

    public bool IsFolded { get; private set; }

    public NavigationView Navigation { get; } = new()
    {
        IsSettingsVisible = false,
        IsBackButtonVisible = NavigationViewBackButtonVisible.Collapsed,
        IsPaneToggleButtonVisible = false,
        AlwaysShowHeader = false,
        IsTitleBarAutoPaddingEnabled = false,
        CompactModeThresholdWidth = WideWindow,
        ExpandedModeThresholdWidth = WideWindow,
        OpenPaneLength = 280,
    };

    public override FrameworkElement Element => Navigation;

    public override void Update(SidebarProps props, PropertyChanges changes)
    {
        kit.Bar.Title = props.Title;
        kit.Bar.Subtitle = props.Subtitle ?? "";
    }

    /// <summary>Puts the entries in order when the patch is complete.</summary>
    public void Changed() => kit.AfterPatch(Arrange);

    /// <summary>Marks the selected entry when the patch is complete.</summary>
    public void SelectionChanged() => kit.AfterPatch(Select);

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Footer => footer,
        _ => base.Slot(name),
    };

#if AUTOMATION
    /// <summary>A narrow window shows the pane only after a press on the button in the title bar.</summary>
    protected override IEnumerable<AutomationPart> Parts() =>
        Navigation is { DisplayMode: NavigationViewDisplayMode.Minimal, IsPaneOpen: false } && Stage.Named(kit.Bar, "PART_PaneToggleButton") is { } toggle
            ? Stage.Part(toggle, "open", null)
            : [];
#endif

    /// <summary>
    /// Lets the entries take all the height above the footer. The pane limits them to a height it measured
    /// earlier, and once the footer is lower than then, that would centre them with a gap above the first.
    /// </summary>
    private static void FillPane(DependencyObject root)
    {
        if (root is ScrollViewer { Name: "MenuItemsScrollViewer" } entries)
        {
            entries.MaxHeight = double.PositiveInfinity;
            entries.RegisterPropertyChangedCallback(FrameworkElement.MaxHeightProperty, (_, _) => entries.MaxHeight = double.PositiveInfinity);
            return;
        }

        for (int index = 0; index < VisualTreeHelper.GetChildrenCount(root); index++) FillPane(VisualTreeHelper.GetChild(root, index));
    }

    private void Toggle(TitleBar bar, object arguments) => Navigation.IsPaneOpen = !Navigation.IsPaneOpen;

    private void Fold(bool folded)
    {
        folded &= Navigation.DisplayMode != NavigationViewDisplayMode.Minimal;
        if (IsFolded == folded) return;
        IsFolded = folded;
        Folding?.Invoke();
        Arrange();
    }

    private void Arrange()
    {
        List<object> main = [];
        List<object> last = [];
        List<Action> destinations = [];
        foreach (WinView child in children.Children)
        {
            switch (child)
            {
                case NavItemView place:
                    (place.IsSettings ? last : main).Add(place.Element);
                    destinations.Add(place.Activate);
                    place.Number(destinations.Count);
                    break;
                case NavSectionView section when !IsFolded:
                    main.AddRange(section.Entries);
                    break;
                case NavSectionView:
                    break;
                default:
                    if (!IsFolded) main.Add(Wrapped(child));
                    break;
            }
        }

        Sync(Navigation.MenuItems, main);
        Sync(Navigation.FooterMenuItems, last);
        kit.Destinations = destinations;
        Select();
    }

    /// <summary>A node that is no entry, in the only other thing the pane accepts.</summary>
    public static NavigationViewItemHeader Wrapped(WinView child) => Wrappers.GetValue(
        child,
        view => NewPaneContent(view.Element, new Thickness(16, 4, 12, 4)));

    /// <summary>Holds something in the pane that is not an entry.</summary>
    public static NavigationViewItemHeader NewPaneContent(UIElement content, Thickness margin)
    {
        NavigationViewItemHeader holder = new() { Content = content, Style = Look.Named("OmnesisPaneContentStyle"), Margin = margin };
        // The pane turns headings off, and with them every control inside.
        holder.IsEnabledChanged += (_, _) => holder.IsEnabled = true;
        holder.IsEnabled = true;
        return holder;
    }

    private void Select()
    {
        // A conversation is more precise than the place it belongs to.
        NavigationViewItem? selected = children.Children.OfType<NavSectionView>().Select(section => section.Selected).FirstOrDefault(item => item is not null)
            ?? children.Children.OfType<NavItemView>().FirstOrDefault(item => item.IsSelected)?.Item;
        if (IsFolded) selected = children.Children.OfType<NavItemView>().FirstOrDefault(item => item.IsSelected)?.Item;
        if (ReferenceEquals(Navigation.SelectedItem, selected)) return;
        // The pane marks no entry that a press may not select, even when asked to from here.
        NavigationViewItem? before = Navigation.SelectedItem as NavigationViewItem;
        if (selected is not null) selected.SelectsOnInvoked = true;
        Navigation.SelectedItem = selected;
        if (before is not null) before.SelectsOnInvoked = false;
    }

    private static void Sync(IList<object> shown, List<object> wanted)
    {
        HashSet<object> kept = [.. wanted];
        for (int index = shown.Count - 1; index >= 0; index--)
        {
            if (!kept.Contains(shown[index])) shown.RemoveAt(index);
        }

        for (int index = 0; index < wanted.Count; index++)
        {
            if (index < shown.Count && ReferenceEquals(shown[index], wanted[index])) continue;
            shown.Remove(wanted[index]);
            shown.Insert(index, wanted[index]);
        }
    }
}

internal sealed class NavItemView : WinView<NavItemProps>, IDestination
{
    private readonly NavItemEvents events;

    public NavItemView(NavItemEvents events)
    {
        this.events = events;
        Item.AccessKeyInvoked += (_, invoked) =>
        {
            Activate();
            invoked.Handled = true;
        };
    }

    // The shared code says which entry is selected, so a press alone selects none.
    public NavigationViewItem Item { get; } = new() { SelectsOnInvoked = false };

    public override FrameworkElement Element => Item;

    public bool IsSelected { get; private set; }

    /// <summary>Windows keeps settings at the bottom of the pane.</summary>
    public bool IsSettings { get; private set; }

    public void Activate() => events.Activate();

    /// <summary>The number that opens the place together with Alt.</summary>
    public void Number(int number) => Item.AccessKey = number <= 9 ? number.ToString(CultureInfo.InvariantCulture) : "";

    public override void Update(NavItemProps props, PropertyChanges changes)
    {
        Item.Content = props.Title;
        if (changes.Has(nameof(NavItemProps.Symbol))) Item.Icon = Symbols.NewIcon(props.Symbol);
        if (changes.HasAny(nameof(NavItemProps.Count), nameof(NavItemProps.Attention)))
        {
            bool attention = props.Attention == true;
            InfoBadge? badge = props.Count is > 0
                ? new InfoBadge { Value = props.Count.Value, Style = Look.Named(attention ? "AttentionValueInfoBadgeStyle" : "InformationalValueInfoBadgeStyle") }
                : attention ? new InfoBadge { Style = Look.Named("AttentionDotInfoBadgeStyle") } : null;
            if (badge is not null) AutomationProperties.SetName(badge, attention ? "Needs attention" : "");
            Item.InfoBadge = badge;
        }

        IsSettings = props.Symbol == SymbolName.Settings;
        IsSelected = props.Selected == true;
        // On creation the parent arranges everything anyway.
        Ancestor<SidebarView>()?.SelectionChanged();
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Part(Item, "entry", null, Item.IsSelected);
#endif
}

internal sealed class NavSectionView : WinView<NavSectionProps>
{
    private readonly NavSectionEvents events;
    private readonly NavigationViewItemHeader header;
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly BusyMark busy = new(14);
    private readonly Button searchButton = new() { Content = Symbols.NewIcon(SymbolName.Search, 14), Width = 32, Height = 32, Padding = new Thickness(0) };
    private readonly TextBox search = new() { Margin = new Thickness(0, 4, 0, 4), Visibility = Visibility.Collapsed };
    private readonly ListSlot children;
    private bool updating;

    public NavSectionView(NavSectionEvents events)
    {
        this.events = events;
        children = new ListSlot(() => Ancestor<SidebarView>()?.Changed());
        title.VerticalAlignment = VerticalAlignment.Center;
        AutomationProperties.SetHeadingLevel(title, Microsoft.UI.Xaml.Automation.Peers.AutomationHeadingLevel.Level2);
        searchButton.Wear("SubtleButtonStyle");
        Grid line = new() { ColumnSpacing = 8, MinHeight = 40 };
        line.ColumnDefinitions.Add(new ColumnDefinition());
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(busy.Element, 1);
        Grid.SetColumn(searchButton, 2);
        line.Children.Add(title);
        line.Children.Add(busy.Element);
        line.Children.Add(searchButton);
        StackPanel box = new();
        box.Children.Add(line);
        box.Children.Add(search);
        header = SidebarView.NewPaneContent(box, new Thickness(16, 12, 4, 0));

        searchButton.Click += (_, _) => Open(search.Visibility == Visibility.Collapsed);
        search.KeyDown += (_, key) =>
        {
            if (key.Key != Windows.System.VirtualKey.Escape) return;
            key.Handled = true;
            Open(false);
            searchButton.Focus(FocusState.Keyboard);
        };
        search.TextChanged += (_, _) =>
        {
            if (!updating) events.Search(search.Text);
        };
        new EdgeWatcher(() => events.HasReachEnd, events.ReachEnd).WatchAround(header);
    }

    public override FrameworkElement Element => header;

    /// <summary>The heading and everything under it.</summary>
    public IEnumerable<object> Entries =>
        [header, .. children.Children.Select(child => child is ConversationItemView ? child.Element : (object)SidebarView.Wrapped(child))];

    public NavigationViewItem? Selected => children.Children.OfType<ConversationItemView>().FirstOrDefault(child => child.IsSelected)?.Item;

    public override void Update(NavSectionProps props, PropertyChanges changes)
    {
        title.Text = props.Title;
        busy.Show(props.Busy == true);
        searchButton.Show(props.SearchLabel is not null);
        if (props.SearchLabel is { } label)
        {
            search.PlaceholderText = label;
            AutomationProperties.SetName(search, label);
            AutomationProperties.SetName(searchButton, label);
            ToolTipService.SetToolTip(searchButton, label);
        }

        string query = props.Query ?? "";
        updating = true;
        if (search.Text != query) search.Text = query;
        updating = false;
        if (query.Length > 0) search.Show(true);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Part(searchButton, "search", null, search.Visibility == Visibility.Visible);
#endif

    private void Open(bool open)
    {
        search.Show(open);
        if (open)
        {
            search.UpdateLayout();
            search.Focus(FocusState.Programmatic);
        }
        else if (search.Text.Length > 0)
        {
            search.Text = "";
        }
    }
}

internal sealed class ConversationItemView : WinView<ConversationItemProps>, IDestination
{
    private readonly ConversationItemEvents events;
    private readonly TextBlock title = Look.NewText("BodyTextBlockStyle", wrap: false);
    private readonly InfoBadge unread = new() { VerticalAlignment = VerticalAlignment.Center };
    private readonly FontIcon pin = Symbols.NewIcon(SymbolName.Pin, 12);
    private readonly BusyMark busy = new(14);
    private readonly StackPanel marks = new() { Orientation = Orientation.Horizontal, Spacing = 6, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 0) };
    private readonly MoreMenu more;
    private bool pointed;

    public ConversationItemView(ConversationItemEvents events)
    {
        this.events = events;
        Grid content = new() { ColumnSpacing = 6 };
        content.ColumnDefinitions.Add(new ColumnDefinition());
        more = new MoreMenu(Item, events.Menu);
        more.Button.Width = more.Button.Height = 28;
        unread.Style = Look.Named("AttentionDotInfoBadgeStyle");
        AutomationProperties.SetName(unread, "New Answer");
        ToolTipService.SetToolTip(unread, "New Answer");
        AutomationProperties.SetName(pin, "Pinned");
        ToolTipService.SetToolTip(pin, "Pinned");
        pin.Wear(null, ("Foreground", "TextFillColorTertiaryBrush"));
        title.VerticalAlignment = VerticalAlignment.Center;
        foreach (UIElement mark in new UIElement[] { unread, busy.Element, pin }) marks.Children.Add(mark);
        content.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto, MinWidth = 28 });
        Grid.SetColumn(marks, 1);
        Grid.SetColumn(more.Button, 1);
        content.Children.Add(title);
        content.Children.Add(marks);
        content.Children.Add(more.Button);

        Item.Content = content;
        Item.PointerEntered += (_, _) => Point(true);
        Item.PointerExited += (_, _) => Point(false);
        Item.PointerCaptureLost += (_, _) => Reveal();
        Item.GotFocus += (_, _) => Reveal();
        Item.LostFocus += (_, _) => Reveal();
        Reveal();
    }

    public NavigationViewItem Item { get; } = new()
    {
        HorizontalContentAlignment = HorizontalAlignment.Stretch,
        SelectsOnInvoked = false,
    };

    public override FrameworkElement Element => Item;

    public bool IsSelected { get; private set; }

    public void Activate() => events.Activate();

    public override void Update(ConversationItemProps props, PropertyChanges changes)
    {
        title.Text = props.Title;
        title.Type(props.Unread == true ? "BodyStrongTextBlockStyle" : "BodyTextBlockStyle");
        AutomationProperties.SetName(Item, props.Title);
        ToolTipService.SetToolTip(Item, props.Title);
        unread.Show(props.Unread == true);
        pin.Show(props.Pinned == true);
        busy.Show(props.Busy == true);
        more.Describe(props.Title);
        if (changes.Has(nameof(ConversationItemProps.Menu))) more.Show(props.Menu);
        IsSelected = props.Selected == true;
        Ancestor<SidebarView>()?.SelectionChanged();
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => more.Parts();
#endif

    private void Point(bool over)
    {
        pointed = over;
        Reveal();
    }

    /// <summary>The three dots take the place of the marks for the pointer or the keyboard, so a long list stays quiet.</summary>
    private void Reveal()
    {
        bool wanted = pointed || more.IsOpen || more.Button.FocusState != FocusState.Unfocused || Item.FocusState == FocusState.Keyboard;
        more.Button.Opacity = wanted ? 1 : 0;
        marks.Opacity = wanted ? 0 : 1;
    }
}

internal sealed class SidebarStatusView : WinView<SidebarStatusProps>
{
    private readonly SidebarStatusEvents events;
    private readonly Button button = new() { HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left, Padding = new Thickness(12, 8, 12, 8) };
    private readonly StatusMark mark = new(showsLabel: false);
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle", wrap: false);
    private readonly TextBlock detail = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
    private readonly StackPanel words = new();

    public SidebarStatusView(SidebarStatusEvents events)
    {
        this.events = events;
        words.Children.Add(title);
        words.Children.Add(detail);
        Grid content = new() { ColumnSpacing = 12 };
        content.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        content.ColumnDefinitions.Add(new ColumnDefinition());
        Grid.SetColumn(words, 1);
        content.Children.Add(mark.Element);
        content.Children.Add(words);
        button.Content = content;
        button.Wear("SubtleButtonStyle");
        button.Click += (_, _) => events.Activate();
    }

    public override FrameworkElement Element => button;

    public override void EventsChanged() => button.IsHitTestVisible = button.IsTabStop = events.HasActivate;

    public override void Update(SidebarStatusProps props, PropertyChanges changes)
    {
        mark.Show(props.Status);
        title.Text = props.Title;
        detail.Show(props.Detail);
        AutomationProperties.SetName(button, props.Detail is null ? props.Title : $"{props.Title}. {props.Detail}");
    }

    protected override void Placed()
    {
        EventsChanged();
        if (Ancestor<SidebarView>() is not { } sidebar) return;
        sidebar.Folding += Fold;
        AtEnd(() => sidebar.Folding -= Fold);
        Fold();

        void Fold()
        {
            words.Show(!sidebar.IsFolded);
            ToolTipService.SetToolTip(button, sidebar.IsFolded ? title.Text : null);
        }
    }
}

/// <summary>The icon beside the clock.</summary>
internal sealed class TrayView : WinView<TrayProps>
{
    private readonly TrayEvents events;
    private readonly Tray tray;
    private readonly Grid nothing = new();

    public TrayView(TrayEvents events, Tray tray)
    {
        this.events = events;
        this.tray = tray;
        AtEnd(tray.Hide);
    }

    public override FrameworkElement Element => nothing;

    public override void Update(TrayProps props, PropertyChanges changes) => tray.Show(props, events);
}
