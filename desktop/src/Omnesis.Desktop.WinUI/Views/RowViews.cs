// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using CommunityToolkit.WinUI.Controls;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Input;
using Windows.Foundation;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>A row of settings. Inside an expander, a step of a timeline or a card it has no surface of its own.</summary>
internal abstract class CardRowView<TProps>(Kit kit) : WinView<TProps>
{
    private bool nested;
    private bool bare;

    protected RowCard Card { get; } = new(kit.Assets);

    public override FrameworkElement Element => Card;

    public override bool IsRow => true;

    public override bool Grows => true;

    public override bool Joins => !nested;

    public override void Join(bool first, bool last)
    {
        if (bare) Card.BorderThickness = new Thickness(0, first ? 0 : 1, 0, 0);
        else Card.CornerRadius = Corners.Of(first, last);
    }

    protected override void Placed()
    {
        nested = Parent is ExpanderView or TimelineItemView;
        bare = !nested && Ancestor<CardView>() is not null;
        if (bare) Card.StandInCard();
        else Card.Stand(nested);
    }
}

/// <summary>The corners of a card and of the rows it is made of.</summary>
internal static class Corners
{
    private const double Radius = 12;

    public static CornerRadius Of(bool first = true, bool last = true)
    {
        double top = first ? Radius : 0;
        double bottom = last ? Radius : 0;
        return new CornerRadius(top, top, bottom, bottom);
    }
}

/// <summary>What stands at the end of a row: its state, its value and its commands.</summary>
internal sealed class RowEnd
{
    private readonly BadgeLabel badge = new();
    private readonly StatusMark status = new();
    private readonly TextBlock value = Look.NewText("BodyTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly BusyMark busy = new();
    private readonly MoreMenu? more;

    public RowEnd(MoreMenu? more = null)
    {
        this.more = more;
        value.MaxWidth = 280;
        value.VerticalAlignment = VerticalAlignment.Center;
        Element.Children.Add(badge.Element);
        Element.Children.Add(status.Element);
        Element.Children.Add(value);
        Element.Children.Add(Trailing.Panel);
        Element.Children.Add(busy.Element);
        if (more is not null) Element.Children.Add(more.Button);
    }

    public StackPanel Element { get; } = new() { Orientation = Orientation.Horizontal, Spacing = 12, VerticalAlignment = VerticalAlignment.Center };

    public PanelSlot Trailing { get; } = PanelSlot.Line(8);

    public bool IsEmpty => Element.Children.All(child => child.Visibility == Visibility.Collapsed);

    /// <param name="signed">Draws the sign of the state beside its words, which another place may hold.</param>
    public void Show(string? badgeText, Status? state, string? valueText, bool working, bool signed = true)
    {
        badge.Show(badgeText);
        status.Show(signed || state?.Label is not null ? state : null, signed);
        value.Show(valueText);
        ToolTipService.SetToolTip(value, valueText is { Length: > 36 } ? valueText : null);
        busy.Show(working);
    }
}

internal sealed class RowView : CardRowView<RowProps>
{
    private readonly RowEvents events;
    private readonly MoreMenu more;
    private readonly RowEnd end;
    private readonly SpanLabel subtitle;
    private readonly FontIcon check = Symbols.NewIcon(SymbolName.Check, 14);
    private RowProps? shown;

    public RowView(RowEvents events, Kit kit)
        : base(kit)
    {
        this.events = events;
        more = new MoreMenu(Card, events.Menu);
        end = new RowEnd(more);
        end.Element.Children.Add(check);
        end.Trailing.Changed += ShowEnd;
        check.Wear(null, ("Foreground", "AccentTextFillColorPrimaryBrush"));
        subtitle = new SpanLabel(events.Link, selectable: false);
        subtitle.Element.FontSize = 12;
        Card.Click += (_, _) => events.Activate();
    }

    public override void EventsChanged() => ShowEnd();

    public override void Update(RowProps props, PropertyChanges changes)
    {
        shown = props;
        Card.Show(props.Title, props.Subtitle, props.Icon);
        if (props.SubtitleSpans is { } spans)
        {
            subtitle.Show(spans);
            subtitle.Element.MaxLines = props.MaxLines ?? 0;
            subtitle.Element.TextTrimming = TextTrimming.CharacterEllipsis;
            AutomationProperties.SetName(Card, $"{props.Title}, {SpanLabel.PlainText(spans)}");
        }

        Card.Explain(props.SubtitleSpans is null ? null : subtitle.Element);
        Card.LimitLines(props.MaxLines ?? 0);
        Card.ShowProgress(props.Progress);
        Card.Warn(props.Destructive == true);
        Card.StateFact(props.Property == true);
        Card.ShowSign(props.StatusLeads == true ? props.Status : null);
        Card.IsEnabled = props.Disabled != true;
        ShowEnd();
        more.Describe(props.Title);
        if (!changes.Has(nameof(RowProps.Menu))) return;
        more.Show(props.Menu);
        ShowEnd();
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => Card.Children,
        Slots.Trailing => end.Trailing,
        _ => base.Slot(name),
    };

    private void ShowEnd()
    {
        if (shown is null) return;
        end.Show(shown.Badge, shown.Status, shown.Value, shown.Busy == true, signed: shown.StatusLeads != true);
        check.Show(shown.Selected == true);
        AutomationProperties.SetItemStatus(Card, shown.Selected == true ? "Selected" : "");
        Card.Content = end.IsEmpty ? null : end.Element;
        Card.IsClickEnabled = events.HasActivate;
        Card.IsActionIconVisible = events.HasActivate && shown.Destructive != true && shown.Selected is null && shown.Busy != true;
        Card.ActionIcon = shown.Expanded == true
            ? Symbols.NewIcon("\uE70E")
            : Symbols.NewIcon(shown.External == true ? SymbolName.External : shown.Expanded is null ? SymbolName.ChevronRight : SymbolName.ChevronDown);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => [.. more.Parts(), .. Stage.Links(Card)];
#endif
}

internal sealed class ExpanderView : WinView<ExpanderProps>
{
    private readonly ExpanderEvents events;
    private readonly Expander expander = new() { HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private readonly RowCard header;
    private readonly RowEnd end = new();
    private readonly StackPanel rows = new();
    private readonly CustomSlot children;
    private readonly CheckBox check = new() { MinWidth = 0, Margin = new Thickness(16, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
    private bool expanded;
    private bool bare;

    public ExpanderView(ExpanderEvents events, Kit kit)
    {
        this.events = events;
        header = new RowCard(kit.Assets)
        {
            IsHeader = true,
            Padding = new Thickness(16, 16, 4, 16),
            BorderThickness = new Thickness(0),
            MinHeight = 0,
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent),
        };
        end.Trailing.Changed += ShowEnd;
        expander.Style = Look.Named("SettingsExpanderExpanderStyle");
        check.Click += (_, _) => events.Check(check.IsChecked == true);
        Grid line = new();
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        line.ColumnDefinitions.Add(new ColumnDefinition());
        Grid.SetColumn(header, 1);
        line.Children.Add(check);
        line.Children.Add(header);
        expander.Header = line;
        expander.Content = rows;
        expander.Expanding += (_, _) => Report(true);
        expander.Collapsed += (_, _) => Report(false);
        children = new CustomSlot(
            (index, child) => rows.Children.Insert(index, AsRow(child)),
            (index, _) =>
            {
                if (rows.Children[index] is Border holder) holder.Child = null;
                rows.Children.RemoveAt(index);
            },
            (from, to, _) => rows.Children.Move((uint)from, (uint)to));
    }

    public override FrameworkElement Element => expander;

    public override bool IsRow => true;

    public override bool Joins => true;

    public override void Join(bool first, bool last)
    {
        if (!bare) expander.CornerRadius = Corners.Of(first, last);
    }

    public override bool Grows => true;

    public override void Update(ExpanderProps props, PropertyChanges changes)
    {
        header.Show(props.Title, props.Subtitle, props.Icon);
        AutomationProperties.SetName(expander, props.Title);
        check.Show(props.Checked is not null);
        check.IsChecked = props.Checked == true;
        AutomationProperties.SetName(check, props.Title);
        end.Show(null, props.Status, props.Value, working: false);
        ShowEnd();
        expanded = props.Expanded;
        if (expander.IsExpanded != expanded) expander.IsExpanded = expanded;
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Trailing => end.Trailing,
        _ => base.Slot(name),
    };

    /// <summary>On a card it has no surface of its own, as the rows there have none.</summary>
    protected override void Placed()
    {
        bare = Ancestor<CardView>() is not null;
        if (!bare) return;
        SolidColorBrush clear = new(Microsoft.UI.Colors.Transparent);
        expander.Background = clear;
        expander.BorderBrush = clear;
        expander.BorderThickness = new Thickness(0);
        expander.CornerRadius = new CornerRadius(0);
        foreach (string brush in (string[])["ExpanderHeaderBorderBrush", "ExpanderHeaderBorderPointerOverBrush", "ExpanderHeaderBorderPressedBrush", "ExpanderContentBackground", "ExpanderContentBorderBrush"])
        {
            expander.Resources[brush] = clear;
        }

        expander.Resources["ExpanderHeaderBorderThickness"] = new Thickness(0);
        expander.Resources["ExpanderContentDownBorderThickness"] = new Thickness(0);
        header.Padding = new Thickness(0, 12, 4, 12);
        check.Margin = new Thickness(0, 0, 12, 0);
    }

    private void Report(bool open)
    {
        if (open == expanded) return;
        expanded = open;
        events.Toggle(open);
    }

    private void ShowEnd() => header.Content = end.IsEmpty ? null : end.Element;

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        [.. Stage.Part(header, "toggle", null, expanded), .. Stage.Part(check, "check", null, check.IsChecked == true)];
#endif

    private FrameworkElement AsRow(WinView child)
    {
        if (child.IsRow) return child.Element;
        if (bare) return new Border { Child = child.Element, Padding = new Thickness(0, 0, 0, 12) };
        Border holder = new() { Child = child.Element, Padding = new Thickness(16, 12, 16, 16), BorderThickness = new Thickness(0, 1, 0, 0) };
        holder.Wear(null, ("BorderBrush", "CardStrokeColorDefaultBrush"));
        return holder;
    }
}

internal sealed class SwitchRowView : CardRowView<SwitchRowProps>
{
    private readonly ToggleSwitch toggle = new();
    private readonly BusyMark busy = new();
    private bool value;

    public SwitchRowView(SwitchRowEvents events, Kit kit)
        : base(kit)
    {
        toggle.Style = Look.Named("RightAlignedCompactToggleSwitchStyle");
        StackPanel end = new() { Orientation = Orientation.Horizontal, Spacing = 12 };
        end.Children.Add(busy.Element);
        end.Children.Add(toggle);
        Card.Content = end;
        Card.KeepEnd();
        Card.Pressed = () => toggle.IsOn = !toggle.IsOn;
        toggle.Toggled += (_, _) =>
        {
            if (toggle.IsOn == value) return;
            value = toggle.IsOn;
            events.Change(value);
        };
    }

    public override void Update(SwitchRowProps props, PropertyChanges changes)
    {
        Card.Show(props.Title, props.Subtitle, props.Icon);
        AutomationProperties.SetName(toggle, props.Title);
        AutomationProperties.SetHelpText(toggle, props.Subtitle ?? "");
        Card.IsEnabled = props.Disabled != true;
        busy.Show(props.Busy == true);
        value = props.Value;
        if (toggle.IsOn != value) toggle.IsOn = value;
    }
}

internal sealed class CheckRowView : CardRowView<CheckRowProps>
{
    private readonly CheckBox check = new() { MinWidth = 0, Padding = new Thickness(0) };
    private bool value;
    private bool plain;

    public CheckRowView(CheckRowEvents events, Kit kit)
        : base(kit)
    {
        Card.Lead(check);
        Card.Pressed = () => check.IsChecked = check.IsChecked != true;
        check.Checked += (_, _) => Report();
        check.Unchecked += (_, _) => Report();

        void Report()
        {
            if (check.IsChecked == value) return;
            value = check.IsChecked == true;
            events.Change(value);
        }
    }

    public override FrameworkElement Element => plain ? check : Card;

    public override bool IsRow => !plain;

    public override bool Joins => !plain && base.Joins;

    protected override void Placed()
    {
        if (!plain) base.Placed();
    }

    public override void Update(CheckRowProps props, PropertyChanges changes)
    {
        // Said once, before the row is placed.
        if (props.Plain == true && !plain)
        {
            plain = true;
            Card.Lead(null);
            check.Padding = new Thickness(8, 5, 0, 0);
            check.VerticalAlignment = VerticalAlignment.Center;
        }

        if (plain)
        {
            StackPanel words = new();
            TextBlock title = Look.NewText("BodyTextBlockStyle");
            title.Text = props.Title;
            TextBlock subtitle = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
            subtitle.Show(props.Subtitle);
            words.Children.Add(title);
            words.Children.Add(subtitle);
            check.Content = words;
            check.IsEnabled = props.Disabled != true;
        }

        Card.Show(props.Title, props.Subtitle, props.Icon);
        AutomationProperties.SetName(check, props.Title);
        AutomationProperties.SetHelpText(check, props.Subtitle ?? "");
        Card.IsEnabled = props.Disabled != true;
        value = props.Value;
        if (check.IsChecked != value) check.IsChecked = value;
    }
}

/// <summary>
/// A setting with one value. Plain names open the list of a combo box; options with an explanation, a
/// picture or a heading, and lists to search, open one that can show them.
/// </summary>
internal sealed class SelectRowView : CardRowView<SelectRowProps>
{
    private readonly SelectRowEvents events;
    private readonly Kit kit;
    private readonly StackPanel end = new() { Orientation = Orientation.Horizontal, Spacing = 12 };
    private readonly BusyMark busy = new();
    private readonly ComboBox combo = new() { MinWidth = 160, MaxWidth = 320 };
    private readonly DropDownButton button = new() { MinWidth = 160, MaxWidth = 320, HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private readonly TextBlock label = new() { TextTrimming = TextTrimming.CharacterEllipsis };
    private readonly Flyout flyout = new() { Placement = Microsoft.UI.Xaml.Controls.Primitives.FlyoutPlacementMode.BottomEdgeAlignedRight };
    private readonly AutoSuggestBox search = new() { PlaceholderText = "Search", QueryIcon = new SymbolIcon(Symbol.Find) };
    private readonly StackPanel list = new() { Spacing = 2 };
    private readonly List<(Option Option, Button Entry)> choices = [];
    private readonly List<(string Group, TextBlock Heading)> headings = [];
    private SelectRowProps? shown;
    private string? value;
    private bool filling;

    public SelectRowView(SelectRowEvents events, Kit kit)
        : base(kit)
    {
        this.events = events;
        this.kit = kit;
        end.Children.Add(busy.Element);
        end.Children.Add(combo);
        end.Children.Add(button);
        Card.Content = end;
        Card.Pressed = Open;
        combo.SelectionChanged += (_, _) =>
        {
            if (!filling && combo.SelectedIndex >= 0 && shown is not null) Choose(shown.Options[combo.SelectedIndex]);
        };

        ScrollViewer scroller = new() { Content = list, MaxHeight = 360, Padding = new Thickness(0, 0, 12, 0), Margin = new Thickness(0, 0, -12, 0) };
        StackPanel content = new() { Spacing = 8, MinWidth = 260, MaxWidth = 420 };
        content.Children.Add(search);
        content.Children.Add(scroller);
        flyout.Content = content;
        flyout.FlyoutPresenterStyle = new Style(typeof(FlyoutPresenter)) { Setters = { new Setter(Control.PaddingProperty, new Thickness(8)) } };
        flyout.Opened += (_, _) => FocusList();
        button.Content = label;
        button.Flyout = flyout;
        TypedEventHandler<AutoSuggestBox, AutoSuggestBoxTextChangedEventArgs> changed = (_, _) => Filter();
        search.TextChanged += changed;
        // It reports its last change after a moment, when the page may be gone and the field with it.
        AtEnd(() => search.TextChanged -= changed);
        search.QuerySubmitted += (_, _) =>
        {
            if (choices.Find(choice => choice.Option.Disabled != true && Matches(choice.Option)).Option is { } first) Pick(first);
        };
    }

    public override void Update(SelectRowProps props, PropertyChanges changes)
    {
        shown = props;
        value = props.Value;
        Card.Show(props.Title, props.Subtitle, props.Icon);
        Card.IsEnabled = props.Disabled != true;
        busy.Show(props.Busy == true);
        bool rich = props.Searchable == true
            || props.Options.Any(option => option.Detail is not null || option.Icon is not null || option.Group is not null || option.Badge is not null || option.Disabled == true);
        combo.Show(!rich);
        button.Show(rich);
        Option? chosen = props.Options.FirstOrDefault(option => option.Value == props.Value);
        string words = chosen?.Title ?? props.Placeholder ?? "";
        combo.PlaceholderText = props.Placeholder ?? "";
        label.Text = words;
        AutomationProperties.SetName(combo, props.Title);
        AutomationProperties.SetName(button, $"{props.Title}, {words}");
        search.Show(props.Searchable == true);
        if (!rich)
        {
            ShowNames(props);
            return;
        }

        if (changes.HasAny(nameof(SelectRowProps.Options), nameof(SelectRowProps.Value), nameof(SelectRowProps.Searchable))) ShowChoices(props);
    }

    private void Open()
    {
        if (combo.Visibility == Visibility.Visible) combo.IsDropDownOpen = true;
        else flyout.ShowAt(button);
    }

    private void Choose(Option option)
    {
        if (option.Value == value) return;
        value = option.Value;
        label.Text = option.Title;
        events.Change(option.Value);
    }

    private void Pick(Option option)
    {
        flyout.Hide();
        Choose(option);
    }

    private void ShowNames(SelectRowProps props)
    {
        filling = true;
        string[] names = [.. props.Options.Select(option => option.Title)];
        if (!names.SequenceEqual(combo.Items.Cast<ComboBoxItem>().Select(item => (string)item.Content)))
        {
            combo.Items.Clear();
            foreach (string name in names) combo.Items.Add(new ComboBoxItem { Content = name });
        }

        combo.SelectedIndex = props.Options.ToList().FindIndex(option => option.Value == props.Value);
        filling = false;
    }

    private void ShowChoices(SelectRowProps props)
    {
        choices.Clear();
        headings.Clear();
        list.Children.Clear();
        string? group = null;
        foreach (Option option in props.Options)
        {
            if (option.Group is not null && option.Group != group)
            {
                TextBlock heading = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
                heading.Text = option.Group;
                heading.Margin = new Thickness(12, list.Children.Count == 0 ? 4 : 12, 12, 4);
                headings.Add((option.Group, heading));
                list.Children.Add(heading);
            }

            group = option.Group;
            Button entry = new()
            {
                Content = OptionContent.New(option, kit, option.Value == props.Value),
                HorizontalAlignment = HorizontalAlignment.Stretch,
                HorizontalContentAlignment = HorizontalAlignment.Stretch,
                Padding = new Thickness(12, 7, 12, 8),
                IsEnabled = option.Disabled != true,
            };
            entry.Wear("SubtleButtonStyle");
            AutomationProperties.SetName(entry, option.Detail is null ? option.Title : $"{option.Title}, {option.Detail}");
            AutomationProperties.SetItemStatus(entry, option.Value == props.Value ? "Selected" : "");
            entry.Click += (_, _) => Pick(option);
            entry.KeyDown += MoveInList;
            choices.Add((option, entry));
            list.Children.Add(entry);
        }

        Filter();
    }

    private void MoveInList(object sender, KeyRoutedEventArgs key)
    {
        if (key.Key is not (Windows.System.VirtualKey.Up or Windows.System.VirtualKey.Down)) return;
        Button[] visible = [.. choices.Select(choice => choice.Entry).Where(entry => entry.Visibility == Visibility.Visible && entry.IsEnabled)];
        int next = Array.IndexOf(visible, sender) + (key.Key == Windows.System.VirtualKey.Up ? -1 : 1);
        if (next >= 0 && next < visible.Length) visible[next].Focus(FocusState.Keyboard);
        key.Handled = true;
    }

    private void FocusList()
    {
        search.Text = "";
        if (shown?.Searchable == true) search.Focus(FocusState.Programmatic);
        else choices.Find(choice => choice.Option.Value == value).Entry?.Focus(FocusState.Programmatic);
    }

    private void Filter()
    {
        foreach ((Option option, Button entry) in choices) entry.Show(Matches(option));
        foreach ((string group, TextBlock heading) in headings) Look.Show(heading, choices.Any(choice => choice.Option.Group == group && Matches(choice.Option)));
    }

    private bool Matches(Option option)
    {
        string query = search.Text.Trim();
        return option.Title.Contains(query, StringComparison.CurrentCultureIgnoreCase)
            || option.Detail?.Contains(query, StringComparison.CurrentCultureIgnoreCase) == true;
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => shown is null ? []
        : combo.IsDropDownOpen ? combo.Items.Cast<ComboBoxItem>().Zip(shown.Options).SelectMany(pair => Stage.Part(pair.First, pair.Second.Value, pair.Second.Title, pair.Second.Value == value))
        : flyout.IsOpen ? choices.SelectMany(choice => Stage.Part(choice.Entry, choice.Option.Value, choice.Option.Title, choice.Option.Value == value))
        : [];
#endif
}

/// <summary>An option as a line: its picture, its name with the explanation below, and marks at the end.</summary>
internal static class OptionContent
{
    public static TextBlock TitleOf(Grid content) => (TextBlock)((StackPanel)content.Children[1]).Children[0];

    /// <param name="chosen">Shows a check mark, or keeps the place for one. Nothing leaves it out.</param>
    public static Grid New(Option option, Kit kit, bool? chosen = null)
    {
        Grid grid = new() { ColumnSpacing = 12 };
        foreach (GridLength width in new[] { GridLength.Auto, new GridLength(1, GridUnitType.Star), GridLength.Auto, GridLength.Auto })
        {
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
        }

        IconImage icon = chosen is null ? new(kit.Assets, 14, 28, tile: true) : new(kit.Assets, 16, 20);
        icon.Show(option.Icon);
        StackPanel words = new() { VerticalAlignment = VerticalAlignment.Center };
        TextBlock title = Look.NewText("BodyStrongTextBlockStyle");
        title.Text = option.Title;
        words.Children.Add(title);
        if (option.Detail is not null)
        {
            TextBlock detail = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
            detail.Text = option.Detail;
            words.Children.Add(detail);
        }

        BadgeLabel badge = new();
        badge.Show(option.Badge);
        FrameworkElement[] parts = [icon.Element, words, badge.Element];
        for (int column = 0; column < parts.Length; column++)
        {
            Grid.SetColumn(parts[column], column);
            grid.Children.Add(parts[column]);
        }

        if (chosen is null)
        {
            // Beside the title, as the mark of the radio button is.
            icon.Element.VerticalAlignment = VerticalAlignment.Top;
            return grid;
        }

        FontIcon check = Symbols.NewIcon(SymbolName.Check, 14);
        check.Opacity = chosen == true ? 1 : 0;
        Grid.SetColumn(check, 3);
        grid.Children.Add(check);
        return grid;
    }
}

internal sealed class RadioGroupView : WinView<RadioGroupProps>
{
    private readonly RadioGroupEvents events;
    private readonly Kit kit;
    private readonly StackPanel panel = new() { Spacing = 8 };
    private readonly ContentControl holder;
    private readonly List<(Option Option, RadioButton Button)> choices = [];
    private RadioStyle style;
    private readonly string group = Guid.NewGuid().ToString("n");
    private string? value;

    public RadioGroupView(RadioGroupEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        holder = Look.NewHolder(panel);
    }

    public override FrameworkElement Element => holder;

    public override bool Grows => true;

    public override void Update(RadioGroupProps props, PropertyChanges changes)
    {
        AutomationProperties.SetName(panel, props.Label);
        holder.IsEnabled = props.Disabled != true;
        value = props.Value;
        RadioStyle wanted = props.Style ?? RadioStyle.Rows;
        if (style != wanted || !props.Options.SequenceEqual(choices.Select(choice => choice.Option)))
        {
            style = wanted;
            if (wanted == RadioStyle.Cards) BuildCards(props.Options);
            else Build(props.Options);
        }

        foreach ((Option option, RadioButton button) in choices)
        {
            bool chosen = option.Value == props.Value;
            if (button.IsChecked != chosen) button.IsChecked = chosen;
        }
    }

    private RadioButton NewButton(Option option, UIElement content)
    {
        RadioButton button = new()
        {
            Content = content,
            GroupName = group,
            IsEnabled = option.Disabled != true,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            MinHeight = 0,
        };
        AutomationProperties.SetName(button, option.Detail is null ? option.Title : $"{option.Title}, {option.Detail}");
        button.Checked += (_, _) =>
        {
            if (option.Value == value) return;
            value = option.Value;
            events.Change(option.Value);
        };
        choices.Add((option, button));
        return button;
    }

    private static void ChooseOnTap(Border surface, RadioButton button) => surface.Tapped += (_, _) =>
    {
        if (button.IsEnabled) button.IsChecked = true;
    };

    /// <summary>A card for each option, side by side, with a large icon above its words.</summary>
    private void BuildCards(IReadOnlyList<Option> options)
    {
        choices.Clear();
        panel.Children.Clear();
        TilePanel cards = new() { MinimumTileWidth = 240, MaximumColumns = options.Count };
        foreach (Option option in options)
        {
            IconImage icon = new(kit.Assets, 24, 48, tile: true);
            icon.Show(option.Icon);
            icon.Element.HorizontalAlignment = HorizontalAlignment.Left;
            icon.Element.Margin = new Thickness(0, 0, 0, 12);
            TextBlock title = Look.NewText("BodyStrongTextBlockStyle");
            title.Text = option.Title;
            TextBlock detail = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
            detail.Show(option.Detail);
            StackPanel words = new() { Spacing = 4 };
            foreach (UIElement part in new UIElement[] { icon.Element, title, detail }) words.Children.Add(part);
            // The button is the ring in the corner; the words belong to the whole card.
            RadioButton button = NewButton(option, new Grid());
            button.MinWidth = 0;
            button.Width = 20;
            button.Padding = new Thickness(0);
            button.HorizontalAlignment = HorizontalAlignment.Right;
            button.VerticalAlignment = VerticalAlignment.Top;
            Grid content = new();
            content.Children.Add(words);
            content.Children.Add(button);
            Border card = new() { Child = content, CornerRadius = Corners.Of(), BorderThickness = new Thickness(2), Padding = new Thickness(18), Opacity = option.Disabled == true ? 0.5 : 1 };
            Outline(chosen: false);
            button.Checked += (_, _) => Outline(chosen: true);
            button.Unchecked += (_, _) => Outline(chosen: false);
            ChooseOnTap(card, button);
            cards.Children.Add(card);

            void Outline(bool chosen) => card.Wear(null, ("Background", "OmnesisRowBrush"), ("BorderBrush", chosen ? "OmnesisAccentEdgeBrush" : "CardStrokeColorDefaultBrush"));
        }

        panel.Children.Add(cards);
    }

    /// <summary>What leads to a loss says so once it is the choice.</summary>
    private static void Warn(RadioButton button, bool chosen) =>
        OptionContent.TitleOf((Grid)button.Content).Type("BodyStrongTextBlockStyle", chosen ? TextTone.Danger : null);

    private void Build(IReadOnlyList<Option> options)
    {
        choices.Clear();
        panel.Children.Clear();
        StackPanel? rows = null;
        string? heading = null;
        foreach (Option option in options)
        {
            if (rows is null || option.Group != heading)
            {
                heading = option.Group;
                if (heading is not null)
                {
                    TextBlock title = Look.NewText("BodyStrongTextBlockStyle");
                    title.Text = heading;
                    panel.Children.Add(title);
                }

                rows = new StackPanel();
                if (style == RadioStyle.Plain) panel.Children.Add(rows);
                else
                {
                    Border card = new() { Child = rows, CornerRadius = Corners.Of(), BorderThickness = new Thickness(1) };
                    card.Wear(null, ("Background", "OmnesisRowBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));
                    panel.Children.Add(card);
                }
            }

            bool plain = style == RadioStyle.Plain;
            RadioButton button = NewButton(option, OptionContent.New(option, kit));
            button.VerticalContentAlignment = VerticalAlignment.Center;
            button.Padding = new Thickness(12, 5, 0, 5);
            button.Margin = plain ? new Thickness(0, 2, 0, 2) : new Thickness(16, 8, 16, 8);
            if (option.Destructive == true)
            {
                button.Checked += (_, _) => Warn(button, chosen: true);
                button.Unchecked += (_, _) => Warn(button, chosen: false);
            }

            Border row = new() { Child = button, BorderThickness = new Thickness(0, plain || rows.Children.Count == 0 ? 0 : 1, 0, 0) };
            row.Wear(null, ("BorderBrush", "CardStrokeColorDefaultBrush"), ("Background", "SubtleFillColorTransparentBrush"));
            ChooseOnTap(row, button);
            rows.Children.Add(row);
        }
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        choices.SelectMany(choice => Stage.Part(choice.Button, choice.Option.Value, choice.Option.Title, choice.Button.IsChecked == true));
#endif
}

internal sealed class SliderRowView : CardRowView<SliderRowProps>
{
    private static readonly TimeSpan Pause = TimeSpan.FromMilliseconds(500);
    private readonly SliderRowEvents events;
    private readonly TextBlock label = Look.NewText("BodyTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly Slider slider = new() { Width = 200, IsThumbToolTipEnabled = false, VerticalAlignment = VerticalAlignment.Center };
    private double value;
    private Action? pending;
    private bool held;
    private bool updating;

    public SliderRowView(SliderRowEvents events, Kit kit)
        : base(kit)
    {
        this.events = events;
        StackPanel end = new() { Orientation = Orientation.Horizontal, Spacing = 12 };
        label.VerticalAlignment = VerticalAlignment.Center;
        end.Children.Add(label);
        end.Children.Add(slider);
        Card.Content = end;
        slider.ValueChanged += (_, change) =>
        {
            if (updating || Math.Abs(change.NewValue - value) < 1e-9) return;
            value = change.NewValue;
            events.Change(value);
            pending?.Invoke();
            pending = Kit.After(Pause, () =>
            {
                if (!held) Commit();
            });
        };
        slider.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler((_, _) => held = true), handledEventsToo: true);
        slider.AddHandler(UIElement.PointerCaptureLostEvent, new PointerEventHandler((_, _) => Release()), handledEventsToo: true);
        slider.AddHandler(UIElement.PointerReleasedEvent, new PointerEventHandler((_, _) => Release()), handledEventsToo: true);
        AtEnd(() => pending?.Invoke());
    }

    public override void Update(SliderRowProps props, PropertyChanges changes)
    {
        Card.Show(props.Title, props.Subtitle, null);
        Card.IsEnabled = props.Disabled != true;
        label.Show(props.ValueLabel);
        AutomationProperties.SetName(slider, props.Title);
        value = Math.Clamp(props.Value, props.Min, Math.Max(props.Min, props.Max));
        // New limits can move the slider for a moment, which is not the owner's doing.
        updating = true;
        slider.Minimum = props.Min;
        slider.Maximum = props.Max;
        slider.StepFrequency = props.Step > 0 ? props.Step : (props.Max - props.Min) / 100;
        slider.SmallChange = slider.StepFrequency;
        slider.LargeChange = Math.Max(slider.StepFrequency, (props.Max - props.Min) / 10);
        if (Math.Abs(slider.Value - value) > 1e-9) slider.Value = value;
        updating = false;
    }

    private void Release()
    {
        held = false;
        Commit();
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Part(slider, "slider", null);
#endif

    private void Commit()
    {
        if (pending is null) return;
        pending();
        pending = null;
        events.Commit(value);
    }
}
