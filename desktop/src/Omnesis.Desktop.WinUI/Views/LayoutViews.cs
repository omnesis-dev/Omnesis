// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using CommunityToolkit.WinUI.Controls;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

internal sealed class GroupView : WinView<GroupProps>
{
    private readonly StackingPanel panel = new() { Gap = 8 };
    private readonly Grid header = new() { ColumnSpacing = 12 };
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle");
    private readonly TextBlock description = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
    private readonly BusyMark busy = new();
    private readonly PanelSlot children = PanelSlot.Column(12);
    private readonly PanelSlot actions = PanelSlot.Line(8);
    private GroupProps? shown;

    public GroupView()
    {
        header.ColumnDefinitions.Add(new ColumnDefinition());
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        StackPanel words = new() { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        words.Children.Add(title);
        title.FontSize = 17;
        Grid.SetColumn(busy.Element, 1);
        Grid.SetColumn(actions.Panel, 2);
        header.Children.Add(words);
        header.Children.Add(busy.Element);
        header.Children.Add(actions.Panel);
        panel.Children.Add(header);
        panel.Children.Add(children.Panel);
        panel.Children.Add(description);
        AutomationProperties.SetHeadingLevel(title, AutomationHeadingLevel.Level2);
        actions.Changed += ShowHeader;
    }

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void Update(GroupProps props, PropertyChanges changes)
    {
        shown = props;
        title.Show(props.Title);
        description.Show(props.Description);
        busy.Show(props.Busy == true);
        if (props.Title is not null) AutomationProperties.SetName(panel, props.Title);
        ShowHeader();
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };

    private void ShowHeader() =>
        header.Show(shown?.Title is not null || shown?.Busy == true || actions.Children.Count > 0);
}

internal sealed class StackView : WinView<StackProps>
{
    private readonly StackingPanel panel = new();
    private readonly PanelSlot children;
    private Alignment? align;

    public StackView()
    {
        children = new PanelSlot(panel, hidesWhenEmpty: false);
        children.Changed += Align;
    }

    public bool HoldsButtons => children.Children.Any(child => child is ButtonView or StackView { HoldsButtons: true });

    public override FrameworkElement Element => panel;

    public override bool Grows => children.Children.Any(child => child.Grows);

    public override bool FillsPage => children.Children.Any(child => child.FillsPage);

    public override void Update(StackProps props, PropertyChanges changes)
    {
        panel.Horizontal = props.Direction == Direction.Horizontal;
        panel.Wrap = props.Wrap == true;
        panel.Gap = props.Gap switch
        {
            Gap.None => 0,
            Gap.Tight => panel.Horizontal ? 8 : 4,
            null or Gap.Normal => panel.Horizontal ? 8 : 12,
            Gap.Loose => 24,
        };
        panel.Justify = props.Justify ?? Alignment.Start;
        align = props.Align;
        panel.InvalidateMeasure();
        panel.InvalidateArrange();
        Align();
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

    private void Align()
    {
        foreach (WinView child in children.Children)
        {
            if (panel.Horizontal)
            {
                child.Element.VerticalAlignment = (align ?? (child.Grows ? Alignment.Fill : Alignment.Center)) switch
                {
                    Alignment.Start => VerticalAlignment.Top,
                    Alignment.Center => VerticalAlignment.Center,
                    Alignment.End => VerticalAlignment.Bottom,
                    Alignment.Fill => VerticalAlignment.Stretch,
                };
            }
            else if (align is { } across)
            {
                child.Element.HorizontalAlignment = across switch
                {
                    Alignment.Start => HorizontalAlignment.Left,
                    Alignment.Center => HorizontalAlignment.Center,
                    Alignment.End => HorizontalAlignment.Right,
                    Alignment.Fill => HorizontalAlignment.Stretch,
                };
            }
        }
    }
}

/// <summary>
/// Two panes. A second pane with a title is a side bar of its page, which a narrow window slides over
/// the first; one without belongs to the content and goes below it.
/// </summary>
internal sealed class SplitView : WinView<SplitProps>
{
    private readonly SplitEvents events;
    private readonly Kit kit;
    private readonly Grid holder = new();
    private readonly SplitPanel panel = new();
    private readonly PanelSlot first = PanelSlot.Column(24);
    private readonly PanelSlot second = PanelSlot.Column(24);
    private SidePane? pane;
    private SplitProps? shown;

    public SplitView(SplitEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        panel.Children.Add(first.Panel);
        panel.Children.Add(second.Panel);
        holder.Children.Add(panel);
        second.Changed += Follow;
        kit.ShapeChanged += Follow;
        AtEnd(() => kit.ShapeChanged -= Follow);
        AtEnd(() => pane?.Leave());
    }

    public override FrameworkElement Element => holder;

    public override bool Grows => true;

    public override bool FillsPage => pane is not null || first.Children.Any(child => child.FillsPage);

    public override void Update(SplitProps props, PropertyChanges changes)
    {
        shown = props;
        panel.Ratio = props.Ratio ?? 0.5;
        panel.InvalidateMeasure();
        if (props.SecondaryTitle is not null && pane is null)
        {
            panel.Children.Clear();
            holder.Children.Clear();
            pane = new SidePane(first.Panel, second.Panel, events.Toggle);
            holder.Children.Add(pane.Element);
            AttachButton();
        }

        Follow();
    }

    protected override void Placed() => AttachButton();

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => first,
        Slots.Secondary => second,
        _ => base.Slot(name),
    };

    private void AttachButton()
    {
        if (Parent is not null) pane?.Attach(Ancestor<PageView>());
    }

    private void Follow()
    {
        if (pane is not null && shown is not null) pane.Show(shown, second.Children.Count > 0, kit.Narrow);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => pane?.Parts() ?? [];
#endif
}

/// <summary>The side bar of one page, with the button in the page's header that opens it in a narrow window.</summary>
internal sealed class SidePane
{
    private const double LeastPane = 240;
    private readonly PanePanel room = new();
    private readonly Grid reading = new();
    private readonly Action<bool> toggled;
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle", wrap: false);
    private readonly Grid header = new() { Padding = new Thickness(16, 8, 8, 8), MinHeight = 48 };
    private readonly Button close = new() { Content = Symbols.NewIcon(SymbolName.Close, 12), Width = 32, Height = 32, Padding = new Thickness(0) };
    private readonly Button open = new() { VerticalAlignment = VerticalAlignment.Center };
    private PageView? page;
    private bool narrow;
    private bool updating;

    public SidePane(Panel content, Panel side, Action<bool> toggled)
    {
        this.toggled = toggled;
        ((StackingPanel)content).LastFills = true;
        close.Wear("SubtleButtonStyle");
        AutomationProperties.SetName(close, "Close");
        ToolTipService.SetToolTip(close, "Close");
        close.Click += (_, _) => Element.IsPaneOpen = false;
        open.Click += (_, _) => Open();
        title.VerticalAlignment = VerticalAlignment.Center;

        header.Children.Add(title);
        close.HorizontalAlignment = HorizontalAlignment.Right;
        header.Children.Add(close);
        Border inner = new() { Child = side, Padding = new Thickness(8, 0, 16, 24) };
        ScrollViewer scroller = new() { Content = inner };
        Grid.SetRow(scroller, 1);
        Grid grid = new();
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition());
        grid.Children.Add(header);
        grid.Children.Add(scroller);
        Border surface = new() { Child = grid, BorderThickness = new Thickness(1, 0, 0, 0) };
        surface.Wear(null, ("BorderBrush", "DividerStrokeColorDefaultBrush"));

        reading.RowDefinitions.Add(new RowDefinition());
        reading.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        reading.Children.Add(content);
        Element.Content = reading;
        room.Children.Add(surface);
        Element.Pane = room;
        Element.PanePlacement = SplitViewPanePlacement.Right;
        Element.PaneClosed += (_, _) => Report(false);
        Element.PaneOpened += (_, _) => Report(true);
        Element.SizeChanged += (_, change) => Element.OpenPaneLength = Math.Clamp(change.NewSize.Width * Share, 280, Math.Max(280, Math.Min(400, change.NewSize.Width - 40)));
    }

    public Microsoft.UI.Xaml.Controls.SplitView Element { get; } = new();

    private double Share { get; set; } = 0.3;

    public void Attach(PageView? to)
    {
        if (page is not null || to is null) return;
        page = to;
        to.AddButton(open);
        // What stands below the page belongs to what is read, not to the pane beside it.
        to.PutFooterIn(reading, row: 1);
    }

    public void Leave()
    {
        page?.RemoveButton(open);
        page?.TakeFooterFrom(reading);
    }

    public void Show(SplitProps props, bool filled, bool isNarrow)
    {
        narrow = isNarrow;
        title.Text = props.SecondaryTitle ?? "";
        open.Content = title.Text;
        Share = Math.Clamp(1 - (props.Ratio ?? 0.5), 0.1, 0.9);
        // Beside the page, what the pane holds speaks for itself.
        header.Show(isNarrow);
        open.Show(isNarrow && filled);
        updating = true;
        // On a page that scrolls, the content can be lower than the pane over it needs. The room is there before
        // the pane opens, because Windows closes a pane over the page when its split changes size.
        room.Over = isNarrow;
        Element.MinHeight = isNarrow && filled ? LeastPane : 0;
        Element.DisplayMode = isNarrow ? SplitViewDisplayMode.Overlay : SplitViewDisplayMode.Inline;
        // Over the page, the pane needs a surface; beside it, it is part of the page.
        Element.Wear(null, ("PaneBackground", isNarrow ? "SolidBackgroundFillColorQuarternaryBrush" : "SubtleFillColorTransparentBrush"));
        Element.IsPaneOpen = filled && (!isNarrow || props.SecondaryOpen == true);
        updating = false;
    }

    /// <summary>
    /// Opens the pane where the owner sees it, because the page under an open pane does not scroll. The page must
    /// have arrived by then: Windows notes on opening where a press counts as outside the pane.
    /// </summary>
    private void Open()
    {
        DependencyObject? at = VisualTreeHelper.GetParent(Element);
        while (at is not null and not ScrollViewer) at = VisualTreeHelper.GetParent(at);
        if (at is ScrollViewer scroller)
        {
            double top = Element.TransformToVisual(scroller).TransformPoint(default).Y;
            double beyond = top < 0 ? top : Math.Min(top, Math.Max(0, top + Element.ActualHeight - scroller.ViewportHeight));
            double wanted = Math.Clamp(scroller.VerticalOffset + beyond, 0, scroller.ScrollableHeight);
            if (Math.Abs(wanted - scroller.VerticalOffset) >= 1)
            {
                scroller.ViewChanged += Arrived;
                scroller.ChangeView(null, wanted, null, disableAnimation: true);
                return;
            }
        }

        Element.IsPaneOpen = true;

        void Arrived(object? sender, ScrollViewerViewChangedEventArgs change)
        {
            if (change.IsIntermediate) return;
            ((ScrollViewer)sender!).ViewChanged -= Arrived;
            Element.UpdateLayout();
            Element.IsPaneOpen = true;
        }
    }

    private void Report(bool isOpen)
    {
        if (!updating && narrow) toggled(isOpen);
    }

#if AUTOMATION
    public IEnumerable<AutomationPart> Parts() =>
        [.. Stage.Part(open, "open", title.Text, Element.IsPaneOpen), .. Stage.Part(close, "close", "Close")];
#endif
}

internal sealed class GridView : WinView<GridProps>
{
    private readonly TilePanel panel = new();
    private readonly PanelSlot children;

    public GridView() => children = new PanelSlot(panel, hidesWhenEmpty: false);

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void Update(GridProps props, PropertyChanges changes)
    {
        panel.MinimumTileWidth = props.MinTileWidth;
        panel.MaximumColumns = Math.Max(1, props.MaxColumns ?? int.MaxValue);
        panel.InvalidateMeasure();
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);
}

/// <summary>A card that is a button while something listens for its activation, and plain otherwise.</summary>
internal sealed class Surface
{
    private readonly UIElement content;
    private readonly Action activate;
    private readonly bool flat;
    private readonly bool tile;
    private readonly Border plain = new() { BorderThickness = new Thickness(1), CornerRadius = Corners.Of() };
    private readonly Border chosen = new() { BorderThickness = new Thickness(2), CornerRadius = Corners.Of(), IsHitTestVisible = false };
    private Button? button;

    /// <param name="flat">Shows nothing but the pointer over it, as an entry of a list does.</param>
    /// <param name="tile">One of several to choose from, on a ground of its own.</param>
    public Surface(UIElement content, Action activate, bool flat = false, bool tile = false)
    {
        this.tile = tile;
        this.content = content;
        this.activate = activate;
        this.flat = flat;
        plain.Child = content;
        chosen.Wear(null, ("BorderBrush", "OmnesisAccentEdgeBrush"));
        chosen.Show(false);
        Element.Children.Add(plain);
        Element.Children.Add(chosen);
        Tone(null);
    }

    public Grid Element { get; } = new();

    public bool Chosen
    {
        set
        {
            chosen.Show(value);
            AutomationProperties.SetItemStatus(Element, value ? "Selected" : "");
        }
    }

    /// <param name="selected">The one of its kind the owner came for.</param>
    public void Tone(TextTone? tone, bool selected = false) =>
        plain.Wear(null, ("Background", flat ? "SubtleFillColorTransparentBrush" : tile ? "OmnesisChoiceBrush" : selected ? "SystemFillColorNeutralBackgroundBrush" : tone == TextTone.Accent ? "OmnesisTileBrush" : Look.SurfaceOf(tone)), ("BorderBrush", flat ? "SubtleFillColorTransparentBrush" : tone == TextTone.Accent && !tile ? "OmnesisAccentBorderBrush" : "CardStrokeColorDefaultBrush"));

    /// <summary>Draws the edge in the colour of what was done, or of the field that is being written in.</summary>
    public void Outline(string? brush)
    {
        chosen.Wear(null, ("BorderBrush", brush ?? "OmnesisAccentEdgeBrush"));
        chosen.Show(brush is not null);
    }

    public void Activatable(bool activatable)
    {
        if (activatable == button is not null) return;
        if (activatable)
        {
            plain.Child = null;
            button = new Button
            {
                Content = content,
                HorizontalAlignment = HorizontalAlignment.Stretch,
                VerticalAlignment = VerticalAlignment.Stretch,
                HorizontalContentAlignment = HorizontalAlignment.Stretch,
                VerticalContentAlignment = VerticalAlignment.Stretch,
                Padding = new Thickness(0),
            };
            button.Wear(flat ? "OmnesisLineButtonStyle" : tile ? "OmnesisTileButtonStyle" : "OmnesisSurfaceButtonStyle");
            button.Click += (_, _) => activate();
            Element.Children[0] = button;
            return;
        }

        button!.Content = null;
        button = null;
        plain.Child = content;
        Element.Children[0] = plain;
    }

    /// <summary>What a screen reader says for the whole card.</summary>
    public void Describe(string label) => AutomationProperties.SetName((FrameworkElement?)button ?? Element, label);
}

internal sealed class TileView : WinView<TileProps>
{
    private readonly TileEvents events;
    private readonly ContentControl holder = Look.NewHolder();
    private readonly Surface surface;
    private readonly StackPanel content = new() { Spacing = 4, Padding = new Thickness(16) };
    private readonly IconImage icon;
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle", maxLines: 2);
    private readonly Grid heading = new() { ColumnDefinitions = { new() { Width = GridLength.Auto }, new() } };
    private readonly StatusMark sign = new(showsLabel: false);
    private readonly FontIcon chosen = Symbols.NewIcon(Symbols.GlyphOf(SymbolName.Check), 16);
    private readonly TextBlock detail = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, maxLines: 4);
    private readonly StackPanel marks = new() { Orientation = Orientation.Horizontal, Spacing = 8, Margin = new Thickness(0, 4, 0, 0) };
    private readonly StatusMark status = new();
    private readonly BadgeLabel badge = new();
    private readonly BusyMark busy = new();
    private readonly MoreMenu more;
    private readonly PanelSlot children = new(new StackingPanel { Gap = 8, Margin = new Thickness(0, 8, 0, 0) });

    public TileView(TileEvents events, Kit kit)
    {
        this.events = events;
        icon = new IconImage(kit.Assets, 22, 36, accent: true);
        icon.Element.Margin = new Thickness(0, 0, 0, 8);
        surface = new Surface(content, events.Activate, tile: true);
        more = new MoreMenu(holder, events.Menu);
        more.Button.HorizontalAlignment = HorizontalAlignment.Right;
        more.Button.VerticalAlignment = VerticalAlignment.Top;
        more.Button.Margin = new Thickness(4);
        Grid overlay = new();
        overlay.Children.Add(surface.Element);
        overlay.Children.Add(more.Button);
        chosen.HorizontalAlignment = HorizontalAlignment.Right;
        chosen.VerticalAlignment = VerticalAlignment.Top;
        chosen.Margin = new Thickness(16);
        chosen.IsHitTestVisible = false;
        chosen.Wear(null, ("Foreground", Look.ColorOf(TextTone.Accent)!));
        overlay.Children.Add(chosen);
        holder.Content = overlay;
        marks.Children.Add(status.Element);
        marks.Children.Add(badge.Element);
        marks.Children.Add(busy.Element);
        content.Children.Add(icon.Element);
        sign.Element.Margin = new Thickness(0, 0, 8, 0);
        Grid.SetColumn(title, 1);
        heading.Children.Add(sign.Element);
        heading.Children.Add(title);
        content.Children.Add(heading);
        content.Children.Add(detail);
        content.Children.Add(marks);
        content.Children.Add(children.Panel);
        EventsChanged();
    }

    public override FrameworkElement Element => holder;

    public override void EventsChanged() => surface.Activatable(events.HasActivate);

    public override void Update(TileProps props, PropertyChanges changes)
    {
        bool centred = props.Square == true;
        HorizontalAlignment across = centred ? HorizontalAlignment.Center : HorizontalAlignment.Left;
        foreach (FrameworkElement part in new FrameworkElement[] { icon.Element, heading, detail, marks }) part.HorizontalAlignment = across;
        children.Panel.HorizontalAlignment = centred ? HorizontalAlignment.Center : HorizontalAlignment.Stretch;
        title.TextAlignment = detail.TextAlignment = centred ? TextAlignment.Center : TextAlignment.Left;
        content.VerticalAlignment = VerticalAlignment.Top;
        content.MinHeight = centred ? 128 : 0;
        if (changes.Has(nameof(TileProps.Icon))) icon.Show(props.Icon);
        title.Text = props.Title;
        detail.Show(props.Detail);
        // What is done has a sign in the corner. Another state without words has one beside the title, and one
        // with words has a line of its own.
        bool done = props.Status?.Kind == StatusKind.Ready && props.Menu is null;
        Status? worded = done || props.Status?.Label is null ? null : props.Status;
        sign.Show(worded is null && !done ? props.Status : null);
        status.Show(worded);
        badge.Show(props.Badge);
        busy.Show(props.Busy == true);
        marks.Show(worded is not null || props.Badge is not null || props.Busy == true);
        surface.Chosen = props.Selected == true;
        if (done && props.Selected != true) surface.Outline("OmnesisSuccessBorderBrush");
        chosen.Show((props.Selected == true || done) && props.Menu is null);
        chosen.Glyph = done ? Symbols.CircleCheck : Symbols.GlyphOf(SymbolName.Check);
        chosen.Wear(null, ("Foreground", Look.ColorOf(done ? TextTone.Success : TextTone.Accent)!));
        string?[] words = [props.Title, props.Detail, done ? props.Status?.Label ?? Symbols.Describe(StatusKind.Ready) : null];
        surface.Describe(string.Join(", ", words.Where(word => word is not null)));
        holder.IsEnabled = props.Disabled != true;
        holder.Opacity = props.Disabled == true ? 0.5 : 1;
        more.Describe(props.Title);
        if (changes.Has(nameof(TileProps.Menu))) more.Show(props.Menu);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => more.Parts();
#endif
}

internal sealed class CardView : WinView<CardProps>
{
    private readonly CardEvents events;
    private readonly Surface surface;
    private readonly PanelSlot children = new(new StackingPanel { Gap = 12 }, hidesWhenEmpty: false);
    private readonly Border padding = new();

    public CardView(CardEvents events)
    {
        this.events = events;
        padding.Child = children.Panel;
        surface = new Surface(padding, events.Activate);
        EventsChanged();
    }

    /// <summary>The card is the frame of a field in it, which has the keyboard or has lost it.</summary>
    public void Writing(bool focused) => surface.Outline(focused ? "OmnesisAccentEdgeBrush" : null);

    public override FrameworkElement Element => surface.Element;

    public override bool Grows => true;

    public override void EventsChanged() => surface.Activatable(events.HasActivate);

    public override void Update(CardProps props, PropertyChanges changes)
    {
        padding.Padding = new Thickness(props.Padded == false ? 0 : 16);
        surface.Tone(props.Tone, props.Selected == true);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);
}

internal sealed class DividerView : WinView<DividerProps>
{
    private readonly Border line = BlockList.NewRule();

    public override FrameworkElement Element => line;

    public override bool Grows => true;

    public override void Update(DividerProps props, PropertyChanges changes)
    {
    }
}

internal sealed class TabsView(TabsEvents events, Kit kit) : WinView<TabsProps>
{
    private readonly ContentControl holder = Look.NewHolder();
    private readonly List<Tab> tabs = [];
    private TabStyle? style;
    private string? selected;

    public override FrameworkElement Element => holder;

    public override void Update(TabsProps props, PropertyChanges changes)
    {
        TabStyle wanted = props.Style ?? TabStyle.Tabs;
        selected = props.Selected;
        if (style != wanted || !props.Items.Select(item => item.Id).SequenceEqual(tabs.Select(tab => tab.Id)))
        {
            style = wanted;
            Build(props.Items, wanted);
        }

        foreach ((Tab tab, TabItem item) in tabs.Zip(props.Items)) tab.Show(item);
        ShowChoice();
        int index = tabs.FindIndex(tab => tab.Id == selected);
        switch (holder.Content is StackPanel lines ? lines.Children[0] : holder.Content)
        {
            case SelectorBar bar when index >= 0:
                bar.SelectedItem = bar.Items[index];
                break;
            case Segmented segments:
                segments.SelectedIndex = index;
                break;
        }
    }

    private void Build(IReadOnlyList<TabItem> items, TabStyle wanted)
    {
        tabs.Clear();
        if (wanted == TabStyle.Segments)
        {
            Segmented segments = new() { HorizontalAlignment = HorizontalAlignment.Left };
            foreach (TabItem item in items)
            {
                SegmentedItem entry = new();
                tabs.Add(new Tab(item.Id, entry, new IconImage(kit.Assets, 14, 16)));
                entry.Content = tabs[^1].Content;
                segments.Items.Add(entry);
            }

            segments.SelectionChanged += (_, _) => Choose(segments.SelectedIndex);
            holder.Content = segments;
            return;
        }

        bool places = wanted == TabStyle.Places;
        SelectorBar bar = new() { Padding = new Thickness(0), Margin = new Thickness(places ? 0 : -12, 0, 0, 0), Style = Look.Named("WrappingSelectorBarStyle") };
        foreach (TabItem item in items)
        {
            SelectorBarItem entry = new();
            tabs.Add(new Tab(item.Id, entry, places ? new IconImage(kit.Assets, 20, 22) : new IconImage(kit.Assets, 14, 16), places));
            // The bar gives its margins only to a text of its own, and what has no background takes no click.
            tabs[^1].Ground = new Border { Child = tabs[^1].Content, Padding = places ? new Thickness(12, 8, 12, 12) : new Thickness(12, 6, 12, 10), CornerRadius = new CornerRadius(places ? 8 : 0), Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
            entry.Child = tabs[^1].Ground;
            bar.Items.Add(entry);
        }

        bar.SelectionChanged += (_, _) => Choose(bar.SelectedItem is null ? -1 : bar.Items.IndexOf(bar.SelectedItem));
        if (!places)
        {
            holder.Content = bar;
            return;
        }

        StackPanel lines = new() { Spacing = 8 };
        lines.Children.Add(bar);
        lines.Children.Add(BlockList.NewRule());
        holder.Content = lines;
    }

    /// <summary>A place in view has a ground of its own under its icon.</summary>
    private void ShowChoice()
    {
        if (style != TabStyle.Places) return;
        foreach (Tab tab in tabs) tab.Ground?.Wear(null, ("Background", tab.Id == selected ? "OmnesisSelectedBrush" : "SubtleFillColorTransparentBrush"));
    }

    private void Choose(int index)
    {
        if (index < 0 || index >= tabs.Count || tabs[index].Id == selected) return;
        selected = tabs[index].Id;
        ShowChoice();
        events.Select(selected);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => tabs.SelectMany(tab => Stage.Part(tab.Entry, tab.Id, tab.Title, tab.Id == selected));
#endif

    private sealed class Tab
    {
        private readonly IconImage icon;
        private readonly TextBlock title = new() { VerticalAlignment = VerticalAlignment.Center };
        private readonly BadgeLabel count = new();

        public Tab(string id, FrameworkElement entry, IconImage icon, bool large = false)
        {
            if (large)
            {
                Content.Orientation = Orientation.Vertical;
                Content.Spacing = 4;
                Content.MinWidth = 56;
                icon.Element.HorizontalAlignment = title.HorizontalAlignment = HorizontalAlignment.Center;
            }

            Id = id;
            Entry = entry;
            this.icon = icon;
            Content.Children.Add(icon.Element);
            Content.Children.Add(title);
            Content.Children.Add(count.Element);
        }

        public string Id { get; }

        public string Title => title.Text;

        public FrameworkElement Entry { get; }

        public StackPanel Content { get; } = new() { Orientation = Orientation.Horizontal, Spacing = 8 };

        public Border? Ground { get; set; }

        public void Show(TabItem item)
        {
            title.Text = item.Title;
            icon.Show(item.Icon);
            count.Show(item.Count?.ToString(CultureInfo.CurrentCulture));
            AutomationProperties.SetName(Entry, item.Count is { } number ? $"{item.Title}, {number}" : item.Title);
        }
    }
}
