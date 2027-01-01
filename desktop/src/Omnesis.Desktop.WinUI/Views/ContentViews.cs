// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using System.Runtime.InteropServices.WindowsRuntime;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Media.Imaging;
using Omnesis.Desktop.Shared.Client;
using Windows.Foundation;
using Windows.System;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

internal sealed class TextView(TextEvents events) : WinView<TextProps>
{
    private readonly SpanLabel text = new(events.Link, selectable: false);

    public override FrameworkElement Element => text.Element;

    public override void Update(TextProps props, PropertyChanges changes)
    {
        RichTextBlock block = text.Element;
        if (changes.HasAny(nameof(TextProps.Style), nameof(TextProps.Tone))) Dress(block, props.Style ?? TextStyle.Body, props.Tone);
        text.Show(props.Spans ?? [new Span { Text = props.Text ?? "" }]);
        block.TextAlignment = (props.Align ?? Alignment.Start) switch
        {
            Alignment.Start => TextAlignment.Left,
            Alignment.Center => TextAlignment.Center,
            Alignment.End => TextAlignment.Right,
            Alignment.Fill => TextAlignment.Justify,
        };
        block.MaxLines = props.MaxLines ?? 0;
        block.TextTrimming = props.MaxLines is null ? TextTrimming.None : TextTrimming.CharacterEllipsis;
        block.IsTextSelectionEnabled = props.Selectable == true;
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Links(Element);
#endif

    /// <summary>The steps of the Fluent type ramp.</summary>
    internal static void Dress(RichTextBlock block, TextStyle style, TextTone? tone)
    {
        block.Type("BodyRichTextBlockStyle", tone);
        (double size, double line, bool strong) = style switch
        {
            TextStyle.Display => (40d, 52d, true),
            TextStyle.Title => (20, 28, true),
            TextStyle.Heading => (14, 20, true),
            TextStyle.Body => (14, 20, false),
            TextStyle.Caption => (12, 16, false),
            TextStyle.Mono => (13, 20, false),
            TextStyle.Figure => (28, 36, true),
        };
        block.FontSize = size;
        block.LineHeight = line;
        block.FontWeight = strong ? FontWeights.SemiBold : FontWeights.Normal;
        if (style == TextStyle.Mono) block.FontFamily = Look.Resource<FontFamily>("OmnesisMonospace");
        else block.ClearValue(RichTextBlock.FontFamilyProperty);
        AutomationProperties.SetHeadingLevel(block, style switch
        {
            TextStyle.Display => AutomationHeadingLevel.Level1,
            TextStyle.Title => AutomationHeadingLevel.Level2,
            TextStyle.Heading => AutomationHeadingLevel.Level3,
            TextStyle.Body or TextStyle.Caption or TextStyle.Mono or TextStyle.Figure => AutomationHeadingLevel.None,
        });
    }
}

internal sealed class RichTextView : WinView<RichTextProps>
{
    private readonly BlockList blocks;

    public RichTextView(RichTextEvents events, Kit kit) => blocks = new BlockList(kit, events.Link);

    public override FrameworkElement Element => blocks.Element;

    public override bool Grows => true;

    public override void Update(RichTextProps props, PropertyChanges changes)
    {
        blocks.Compact(props.Compact == true);
        blocks.Show(props.Blocks);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Links(Element);
#endif
}

internal sealed class ImageView : WinView<ImageProps>
{
    private const int LongestSide = 1600;
    private readonly ImageEvents events;
    private readonly AssetStore assets;
    private readonly ContentControl holder = Look.NewHolder();
    private readonly PicturePanel panel = new() { HorizontalAlignment = HorizontalAlignment.Left };
    private readonly Border frame = new();
    private readonly Image image = new() { Stretch = Stretch.UniformToFill, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly Button button = new() { Padding = new Thickness(0), BorderThickness = new Thickness(0), HorizontalAlignment = HorizontalAlignment.Left };
    private ImageProps? shown;

    public ImageView(ImageEvents events, AssetStore assets)
    {
        this.events = events;
        this.assets = assets;
        frame.Child = image;
        panel.Children.Add(frame);
        button.Click += (_, _) => events.Activate();
        button.Wear("SubtleButtonStyle");
        image.ImageOpened += (_, _) => FitTo();
        holder.HorizontalContentAlignment = HorizontalAlignment.Left;
        EventsChanged();
        holder.Content ??= panel;
    }

    public override FrameworkElement Element => holder;

    public override void EventsChanged()
    {
        bool pressed = ReferenceEquals(holder.Content, button);
        if (pressed == events.HasActivate) return;
        holder.Content = null;
        button.Content = null;
        if (events.HasActivate) button.Content = panel;
        holder.Content = events.HasActivate ? button : panel;
    }

    public override void Update(ImageProps props, PropertyChanges changes)
    {
        shown = props;
        if (changes.Has(nameof(ImageProps.Asset)))
        {
            image.Source = assets.Find(props.Asset) is { } asset ? Pictures.Load(asset, LongestSide) : null;
            if (image.Source is null) Motion.Pulse(frame, 0.5f, TimeSpan.FromSeconds(1.6));
            else Motion.Stop(frame);
        }

        frame.Wear(null, ("Background", image.Source is null ? "OmnesisSelectedBrush" : "SubtleFillColorTransparentBrush"));
        frame.CornerRadius = new CornerRadius(props.Rounded == true ? 8 : 0);
        AutomationProperties.SetName(image, props.Description);
        AutomationProperties.SetName(button, props.Description);
        ToolTipService.SetToolTip(panel, props.Description);
        FitTo();
    }

    private void FitTo()
    {
        BitmapImage? bitmap = image.Source as BitmapImage;
        bool known = bitmap is { PixelWidth: > 0, PixelHeight: > 0 };
        panel.Ratio = shown?.AspectRatio ?? (known ? (double)bitmap!.PixelWidth / bitmap.PixelHeight : 16.0 / 9);
        panel.MaximumHeight = shown?.MaxHeight ?? double.PositiveInfinity;
        panel.NaturalWidth = known ? bitmap!.PixelWidth : double.PositiveInfinity;
        panel.InvalidateMeasure();
    }
}

internal sealed class IconView(Kit kit) : WinView<IconProps>
{
    private readonly IconImage icon = new(kit.Assets, 32, 32, bare: true);

    public override FrameworkElement Element => icon.Element;

    public override void Update(IconProps props, PropertyChanges changes)
    {
        int size = (int)(props.Size ?? 32);
        icon.Resize(size, size);
        icon.Show(props.Icon);
        ToolTipService.SetToolTip(icon.Element, props.Description);
        AutomationProperties.SetAccessibilityView(icon.Element, props.Description is null ? AccessibilityView.Raw : AccessibilityView.Content);
        AutomationProperties.SetName(icon.Element, props.Description ?? "");
    }
}

internal sealed class BadgeView : WinView<BadgeProps>
{
    private readonly IconImage icon;
    private readonly BadgeLabel badge;
    private readonly StatusMark state = new();
    private readonly Grid grid = new() { HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center };

    public BadgeView(Kit kit)
    {
        icon = new IconImage(kit.Assets, 12, 14);
        badge = new BadgeLabel(icon);
        grid.Children.Add(badge.Element);
        grid.Children.Add(state.Element);
    }

    public override FrameworkElement Element => grid;

    public override void Update(BadgeProps props, PropertyChanges changes)
    {
        icon.Show(props.Icon);
        badge.Show(props.Status is null ? props.Text : null, props.Tone);
        state.Show(props.Status is { } kind ? new Status { Kind = kind, Label = props.Text } : null);
    }
}

/// <summary>Icon, words and spinner of a button or a menu button.</summary>
internal sealed class ButtonContent
{
    private const double LinkSide = 4;
    private readonly IconImage icon;
    private readonly BusyMark busy = new();
    private readonly TextBlock label = new() { TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };

    public ButtonContent(Kit kit)
    {
        icon = new IconImage(kit.Assets, 16, 18);
        Element.Children.Add(busy.Element);
        Element.Children.Add(icon.Element);
        Element.Children.Add(label);
    }

    public StackPanel Element { get; } = new() { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Center };

    public void Show(Button button, string title, Icon? image, ButtonStyle? style, bool iconOnly, bool working, bool selected, string? tooltip)
    {
        bool onlyIcon = iconOnly && image is not null;
        icon.Show(working ? null : image);
        busy.Show(working);
        label.Text = title;
        label.Show(!onlyIcon);
        ToolTipService.SetToolTip(button, tooltip ?? (onlyIcon ? title : null));
        AutomationProperties.SetName(button, selected ? $"{title}, selected" : title);
        string resource = (style ?? ButtonStyle.Normal) switch
        {
            ButtonStyle.Normal or ButtonStyle.Removal or ButtonStyle.Pill => "DefaultButtonStyle",
            ButtonStyle.Suggested => "AccentButtonStyle",
            ButtonStyle.Destructive => "OmnesisDestructiveButtonStyle",
            ButtonStyle.Flat => "SubtleButtonStyle",
            ButtonStyle.Link => "OmnesisLinkButtonStyle",
        };
        if (selected) button.Wear(resource, ("Background", "OmnesisSelectedBrush"), ("Foreground", "AccentTextFillColorPrimaryBrush"));
        else if (style == ButtonStyle.Removal) button.Wear(resource, ("Foreground", "OmnesisDangerWordsBrush"));
        else button.Wear(resource);
        bool link = style == ButtonStyle.Link;
        bool pill = style == ButtonStyle.Pill;
        // The words of a link line up with the text above it, and its surface under the pointer reaches past them.
        button.Margin = new Thickness(link ? -LinkSide : 0, 0, 0, 0);
        button.MinHeight = link ? 0 : 32;
        button.MinWidth = onlyIcon ? 32 : 0;
        if (link) button.Padding = new Thickness(LinkSide, 5, LinkSide, 6);
        else button.Padding = onlyIcon ? new Thickness(7) : pill ? new Thickness(14, 5, 14, 6) : new Thickness(11, 5, 11, 6);
        if (pill) button.CornerRadius = new CornerRadius(16);
        else button.ClearValue(Control.CornerRadiusProperty);
    }

    public static Icon? IconOf(SymbolName? symbol, Icon? icon) => icon ?? (symbol is { } name ? new Icon { Symbol = name } : null);
}

internal sealed class ButtonView : WinView<ButtonProps>
{
    private readonly ButtonEvents events;
    private readonly Kit kit;
    private readonly Button button = new() { VerticalAlignment = VerticalAlignment.Center };
    private readonly ButtonContent content;

    public ButtonView(ButtonEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        content = new ButtonContent(kit);
        button.Content = content.Element;
        button.Click += (_, _) => events.Activate();
        kit.Buttons.Add(this);
        AtEnd(() => kit.Buttons.Remove(this));
    }

    public override FrameworkElement Element => button;

    /// <summary>The button fits a narrow header.</summary>
    public bool ShowsOnlyIcon { get; private set; }

    public string Title { get; private set; } = "";

    /// <summary>Enter in a text field of the same dialog or page presses this button.</summary>
    public bool IsDefault { get; private set; }

    /// <summary>The button does what its dialog is for.</summary>
    public bool IsMain { get; private set; }

    public void Press()
    {
        if (button.IsEnabled) events.Activate();
    }

    public override void Update(ButtonProps props, PropertyChanges changes)
    {
        Icon? icon = ButtonContent.IconOf(props.Symbol, props.Icon);
        ShowsOnlyIcon = props.IconOnly == true && icon is not null;
        IsDefault = props.IsDefault == true;
        IsMain = IsDefault || props.Style is ButtonStyle.Suggested or ButtonStyle.Destructive;
        content.Show(button, props.Title, icon, props.Style, props.IconOnly == true, props.Busy == true, props.Selected == true, props.Tooltip);
        button.IsEnabled = props.Disabled != true;
        if (Title == props.Title) return;
        Title = props.Title;
        kit.AfterPatch(kit.AssignAccessKeys);
    }
}

internal sealed class MenuButtonView : WinView<MenuButtonProps>
{
    private readonly Button button = new() { VerticalAlignment = VerticalAlignment.Center };
    private readonly ButtonContent content;
    private readonly FontIcon arrow = Symbols.NewIcon(SymbolName.ChevronDown, 10);
    private readonly ItemMenu menu;

    /// <summary>The button is a sign alone.</summary>
    public bool ShowsOnlyIcon { get; private set; }

    public MenuButtonView(MenuButtonEvents events, Kit kit)
    {
        content = new ButtonContent(kit);
        content.Element.Children.Add(arrow);
        menu = new ItemMenu(events.Choose);
        button.Content = content.Element;
        button.Flyout = menu.Flyout;
        menu.Flyout.Placement = Microsoft.UI.Xaml.Controls.Primitives.FlyoutPlacementMode.BottomEdgeAlignedLeft;
    }

    public override FrameworkElement Element => button;

    public override void Update(MenuButtonProps props, PropertyChanges changes)
    {
        Icon? icon = ButtonContent.IconOf(props.Symbol, props.Icon);
        content.Show(button, props.Title, icon, props.Style, props.IconOnly == true, props.Busy == true, selected: false, tooltip: null);
        ShowsOnlyIcon = props.IconOnly == true && icon is not null;
        arrow.Show(props.IconOnly != true);
        button.IsEnabled = props.Disabled != true;
        if (changes.Has(nameof(MenuButtonProps.Items))) menu.Show(props.Items);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => [.. Stage.Part(button, "menu", "Menu"), .. menu.Parts()];
#endif
}

internal sealed class SearchFieldView : WinView<SearchFieldProps>
{
    private const double CompactWidth = 420;
    /// <summary>Its one column ends at the width of a short field, which then stands where the line begins.</summary>
    private readonly Grid place = new() { ColumnDefinitions = { new ColumnDefinition() } };
    private readonly StackingPanel panel = new() { Horizontal = true, Gap = 8 };
    private readonly AutoSuggestBox box = new() { QueryIcon = Symbols.NewIcon(SymbolName.Search, 12), VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Stretch };
    private readonly BusyMark busy = new();
    private readonly PanelSlot trailing = PanelSlot.Line(8);
    private readonly TypedText typed = new();

    public SearchFieldView(SearchFieldEvents events, Kit kit)
    {
        // The field itself is the part that takes the width.
        box.Tag = this;
        panel.Children.Add(box);
        panel.Children.Add(busy.Element);
        panel.Children.Add(trailing.Panel);
        place.Children.Add(panel);
        box.TextChanged += OnTextChanged;
        // The field reports a change a little later than it happens, which can be after its page has closed.
        AtEnd(() => box.TextChanged -= OnTextChanged);
        box.QuerySubmitted += (_, _) =>
        {
            // The field reports a change a little later than the key that made it, which can be after this one.
            TakeText();
            events.Submit(box.Text);
        };
        // Seen before the field itself, which would keep the key from the dialog or page it stands in.
        box.PreviewKeyDown += (_, key) =>
        {
            if (key.Key != VirtualKey.Escape) return;
            if (box.Text.Length > 0) box.Text = "";
            else if (kit.Overlays.Front is { } front) front.Dismiss();
            else if (kit.GoBack is { } back) back();
            else return;
            key.Handled = true;
        };

        void OnTextChanged(AutoSuggestBox sender, AutoSuggestBoxTextChangedEventArgs change) => TakeText();

        void TakeText()
        {
            if (typed.Take(box.Text)) events.Change(typed.Agreed);
        }
    }

    public override FrameworkElement Element => place;

    public override bool Grows => true;

    public override void Update(SearchFieldProps props, PropertyChanges changes)
    {
        if (typed.Show(props.Value, box.Text) is { } text) box.Text = text;
        box.PlaceholderText = props.Placeholder;
        AutomationProperties.SetName(box, props.Placeholder);
        busy.Show(props.Busy == true);
        place.ColumnDefinitions[0].MaxWidth = props.Compact == true ? CompactWidth : double.PositiveInfinity;
        if (changes.Has(nameof(SearchFieldProps.Focus)) && props.Focus == true) box.FocusWhenShown();
    }

    protected override ISlot Slot(string name) => name == Slots.Trailing ? trailing : base.Slot(name);
}

internal sealed class ChipsView : WinView<ChipsProps>
{
    private readonly ChipsEvents events;
    private readonly Kit kit;
    private readonly StackingPanel panel = new() { Horizontal = true, Wrap = true, Gap = 8 };
    private readonly List<ChipButton> chips = [];
    private readonly PanelSlot trailing = PanelSlot.Line(8);

    public ChipsView(ChipsEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        panel.Children.Add(trailing.Panel);
    }

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void EventsChanged() => chips.ForEach(chip => chip.Selectable(events.HasSelect));

    public override void Update(ChipsProps props, PropertyChanges changes)
    {
        AutomationProperties.SetName(panel, props.Label);
        // The id is what a press reports, so chips of one id are one chip.
        Chip[] items = props.Items.DistinctBy(item => item.Id).ToArray();
        foreach (ChipButton gone in chips.Where(chip => items.All(item => item.Id != chip.Id)).ToArray())
        {
            chips.Remove(gone);
            panel.Children.Remove(gone.Element);
        }

        for (int index = 0; index < items.Length; index++)
        {
            Chip item = items[index];
            int at = chips.FindIndex(chip => chip.Id == item.Id);
            ChipButton chip = at < 0 ? new ChipButton(item.Id, kit, events) : chips[at];
            if (at >= 0) chips.RemoveAt(at);
            chips.Insert(index, chip);
            if (at < 0) panel.Children.Insert(index, chip.Element);
            else if (at != index) panel.Children.Move((uint)at, (uint)index);
            chip.Show(item);
            chip.Selectable(events.HasSelect);
        }
    }

    protected override ISlot Slot(string name) => name == Slots.Trailing ? trailing : base.Slot(name);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => chips.SelectMany(chip => chip.Parts());
#endif

    private sealed class ChipButton
    {
        private readonly Button main = new() { MinHeight = 0, MinWidth = 0, BorderThickness = new Thickness(0), CornerRadius = new CornerRadius(15) };
        private readonly Button remove = new() { MinHeight = 0, MinWidth = 0, Width = 24, Height = 24, Padding = new Thickness(0), BorderThickness = new Thickness(0), CornerRadius = new CornerRadius(12), Margin = new Thickness(0, 0, 3, 0) };
        private readonly IconImage icon;
        private readonly TextBlock title = new() { TextTrimming = TextTrimming.CharacterEllipsis, MaxWidth = 280 };
        private readonly TextBlock count = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
        private Chip? shown;

        public ChipButton(string id, Kit kit, ChipsEvents events)
        {
            Id = id;
            icon = new IconImage(kit.Assets, 14, 16);
            count.VerticalAlignment = VerticalAlignment.Center;
            StackPanel content = new() { Orientation = Orientation.Horizontal, Spacing = 6 };
            content.Children.Add(icon.Element);
            content.Children.Add(title);
            content.Children.Add(count);
            main.Content = content;
            main.Wear("SubtleButtonStyle");
            main.Click += (_, _) => events.Select(id);
            remove.Content = Symbols.NewIcon(SymbolName.Close, 10);
            remove.Wear("SubtleButtonStyle");
            remove.Click += (_, _) => events.Remove(id);
            StackPanel parts = new() { Orientation = Orientation.Horizontal };
            parts.Children.Add(main);
            parts.Children.Add(remove);
            Element.Child = parts;
        }

        public string Id { get; }

        public Border Element { get; } = new() { CornerRadius = new CornerRadius(16), BorderThickness = new Thickness(1), VerticalAlignment = VerticalAlignment.Center };

        public void Show(Chip chip)
        {
            shown = chip;
            bool selected = chip.Selected == true;
            icon.Show(chip.Icon);
            title.Text = chip.Title;
            title.Type("BodyTextBlockStyle", selected ? TextTone.Accent : null);
            count.Show(chip.Count?.ToString(CultureInfo.CurrentCulture));
            ToolTipService.SetToolTip(main, chip.Tooltip);
            AutomationProperties.SetName(main, selected ? $"{chip.Title}, selected" : chip.Title);
            AutomationProperties.SetName(remove, $"Remove {chip.Title}");
            ToolTipService.SetToolTip(remove, $"Remove {chip.Title}");
            Element.Wear(null,
                ("Background", selected ? "SystemFillColorAttentionBackgroundBrush" : "CardBackgroundFillColorDefaultBrush"),
                ("BorderBrush", selected ? "OmnesisAccentEdgeBrush" : "ControlStrokeColorDefaultBrush"));
            remove.Show(chip.Removable == true);
            main.Padding = new Thickness(12, 4, chip.Removable == true ? 6 : 12, 5);
        }

        public void Selectable(bool selectable)
        {
            main.IsHitTestVisible = selectable;
            main.IsTabStop = selectable;
        }

#if AUTOMATION
        public IEnumerable<AutomationPart> Parts() =>
            [.. Stage.Part(main, Id, shown?.Title, shown?.Selected == true), .. Stage.Part(remove, $"remove:{Id}", shown?.Title)];
#endif
    }
}

internal sealed class ThumbnailsView : WinView<ThumbnailsProps>
{
    private readonly ThumbnailsEvents events;
    private readonly Kit kit;
    private readonly StackingPanel panel = new() { Horizontal = true, Wrap = true, Gap = 10 };
    private readonly List<ThumbnailButton> buttons = [];

    public ThumbnailsView(ThumbnailsEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
    }

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void Update(ThumbnailsProps props, PropertyChanges changes)
    {
        AutomationProperties.SetName(panel, props.Label);
        // The id is what a press reports, so files of one id are one file.
        Thumbnail[] items = props.Items.DistinctBy(item => item.Id).ToArray();
        foreach (ThumbnailButton gone in buttons.Where(button => items.All(item => item.Id != button.Id)).ToArray())
        {
            buttons.Remove(gone);
            panel.Children.Remove(gone.Element);
        }

        for (int index = 0; index < items.Length; index++)
        {
            Thumbnail item = items[index];
            int at = buttons.FindIndex(button => button.Id == item.Id);
            ThumbnailButton button = at < 0 ? new ThumbnailButton(item.Id, kit, events) : buttons[at];
            if (at >= 0) buttons.RemoveAt(at);
            buttons.Insert(index, button);
            if (at < 0) panel.Children.Insert(index, button.Element);
            else if (at != index) panel.Children.Move((uint)at, (uint)index);
            button.Show(item);
        }
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => buttons.SelectMany(button => button.Parts());
#endif

    private sealed class ThumbnailButton
    {
        private const double Width = 96;
        private const double Height = 68;
        private const int LongestSide = 320;
        private readonly Kit kit;
        private readonly Image picture = new() { Stretch = Stretch.UniformToFill, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        private readonly IconImage icon;
        private readonly TextBlock more = Look.NewText("BodyStrongTextBlockStyle", TextTone.Secondary, wrap: false);
        private readonly TextBlock title = Look.NewText("CaptionTextBlockStyle", wrap: false);
        private Thumbnail? shown;

        public ThumbnailButton(string id, Kit kit, ThumbnailsEvents events)
        {
            Id = id;
            this.kit = kit;
            icon = new IconImage(kit.Assets, 24, 24, bare: true);
            more.HorizontalAlignment = HorizontalAlignment.Center;
            more.VerticalAlignment = VerticalAlignment.Center;
            title.TextTrimming = TextTrimming.CharacterEllipsis;
            // The frame has the size of a tile, its line included.
            Grid place = new() { Width = Width - 2, Height = Height - 2 };
            place.Children.Add(picture);
            place.Children.Add(icon.Element);
            place.Children.Add(more);
            Border frame = new() { Child = place, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(6) };
            frame.Wear(null, ("Background", "OmnesisChoiceBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));
            StackPanel content = new() { Width = Width, Spacing = 4 };
            content.Children.Add(frame);
            content.Children.Add(title);
            Element.Content = content;
            Element.Wear("SubtleButtonStyle");
            Element.Click += (_, _) => events.Select(id);
        }

        public string Id { get; }

        public Button Element { get; } = new() { MinHeight = 0, MinWidth = 0, Padding = new Thickness(0), BorderThickness = new Thickness(0), CornerRadius = new CornerRadius(6), VerticalAlignment = VerticalAlignment.Top };

        public void Show(Thumbnail item)
        {
            shown = item;
            picture.Source = kit.Assets.Find(item.Asset) is { } asset ? Pictures.Load(asset, LongestSide) : null;
            icon.Show(picture.Source is null && item.More is null ? item.Symbol : null);
            more.Show(item.More);
            title.Show(item.More is null ? item.Title : null);
            ToolTipService.SetToolTip(Element, item.Title);
            AutomationProperties.SetName(Element, item.Title);
        }

#if AUTOMATION
        public IEnumerable<AutomationPart> Parts() => Stage.Part(Element, Id, shown?.Title);
#endif
    }
}

internal sealed class EmptyView : WinView<EmptyProps>
{
    private readonly StackPanel panel = new() { Spacing = 8, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center, MaxWidth = 420, Padding = new Thickness(0, 32, 0, 32) };
    private readonly FontIcon symbol = Symbols.NewIcon("", 28);
    private readonly Border disc = new() { Width = 64, Height = 64, CornerRadius = new CornerRadius(32), HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 0, 0, 8) };
    private readonly TextBlock title = Look.NewText("SubtitleTextBlockStyle");
    private readonly TextBlock message = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
    private readonly PanelSlot children = new(new StackingPanel { Gap = 8, Margin = new Thickness(0, 12, 0, 0) }) { Placing = child => child.Element.HorizontalAlignment = HorizontalAlignment.Center };

    public EmptyView()
    {
        disc.Child = symbol;
        disc.Wear(null, ("Background", "OmnesisTileBrush"));
        symbol.Wear(null, ("Foreground", "AccentTextFillColorPrimaryBrush"));
        title.FontSize = 17;
        AutomationProperties.SetAccessibilityView(symbol, AccessibilityView.Raw);
        title.TextAlignment = message.TextAlignment = TextAlignment.Center;
        panel.Children.Add(disc);
        panel.Children.Add(title);
        panel.Children.Add(message);
        panel.Children.Add(children.Panel);
    }

    public override FrameworkElement Element => panel;

    /// <summary>In the middle when it is all that is there; below a title or anything else it follows that.</summary>
    public override bool FillsPage => !FollowsTitle && panel.Parent is Panel { Children.Count: 1 };

    /// <summary>The page above it has a title.</summary>
    public bool FollowsTitle { get; set; }

    public override void Update(EmptyProps props, PropertyChanges changes)
    {
        disc.Show(props.Symbol is not null);
        if (props.Symbol is { } name) symbol.Glyph = Symbols.GlyphOf(name);
        title.Text = props.Title;
        message.Show(props.Message);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);
}

/// <summary>The first page of a conversation, with a quiet light in the product's colour behind it.</summary>
internal sealed class LandingView : WinView<LandingProps>
{
    private const int Width = 640;
    private readonly ScrollViewer scroller = new() { HorizontalScrollMode = ScrollMode.Disabled, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };
    private readonly Grid grid = new() { Padding = PageView.SideMargin };
    private readonly TextBlock title = Look.NewText("SubtitleTextBlockStyle");
    private readonly TextBlock message = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);

    // The composer takes the width; a button does not.
    private readonly PanelSlot children = new(new StackingPanel { Gap = 12, Margin = new Thickness(0, 16, 0, 0) })
    {
        Placing = child =>
        {
            child.Element.HorizontalAlignment = child is ButtonView ? HorizontalAlignment.Center : HorizontalAlignment.Stretch;
            if (child is ComposerView composer) composer.OnLanding();
        },
    };

    private readonly PanelSlot caption = PanelSlot.Line(8);
    private readonly Viewbox mark = Look.NewMark(128);
    private readonly Viewbox quietMark = Look.NewMark(72, "TextFillColorPrimaryBrush");

    public LandingView()
    {
        // The drawing keeps an eighth of its side free all around, which would indent it from the title.
        mark.Margin = new Thickness(-14, -14, -14, 8);
        quietMark.Margin = new Thickness(-9, -9, -9, 0);
        AutomationProperties.SetAccessibilityView(mark, AccessibilityView.Raw);
        AutomationProperties.SetAccessibilityView(quietMark, AccessibilityView.Raw);
        children.Changed += PartComposer;
        caption.Panel.Margin = new Thickness(0, 4, 0, 0);
        StackPanel column = new() { Spacing = 8, MaxWidth = Width, VerticalAlignment = VerticalAlignment.Center, Padding = new Thickness(0, 24, 0, 48) };
        column.Children.Add(caption.Panel);
        column.Children.Add(mark);
        column.Children.Add(quietMark);
        column.Children.Add(title);
        column.Children.Add(message);
        column.Children.Add(children.Panel);
        grid.Children.Add(column);
        scroller.Content = grid;
        // In the middle of the page while it fits, from the top once it does not.
        scroller.SizeChanged += (_, change) => grid.MinHeight = change.NewSize.Height;
    }

    public override FrameworkElement Element => scroller;

    public override bool FillsPage => true;

    public override void Update(LandingProps props, PropertyChanges changes)
    {
        bool starts = props.Align == Alignment.Start;
        title.TextAlignment = message.TextAlignment = starts ? TextAlignment.Left : TextAlignment.Center;
        mark.Visibility = props.Quiet == true ? Visibility.Collapsed : Visibility.Visible;
        quietMark.Visibility = props.Quiet == true ? Visibility.Visible : Visibility.Collapsed;
        mark.HorizontalAlignment = quietMark.HorizontalAlignment = caption.Panel.HorizontalAlignment = starts ? HorizontalAlignment.Left : HorizontalAlignment.Center;
        title.Text = props.Title;
        // Under the large mark the title is the second thing to see; on a page of setup it is the first.
        title.FontSize = props.Quiet == true ? 24 : 21;
        message.Show(props.Message);
    }

    /// <summary>Keeps a button apart from the composer under it, which it does not belong to.</summary>
    private void PartComposer()
    {
        for (int index = 0; index < children.Children.Count; index++)
        {
            if (children.Children[index] is ComposerView composer)
                composer.Element.Margin = new Thickness(0, index > 0 && children.Children[index - 1] is ButtonView ? 12 : 0, 0, 0);
        }
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Caption => caption,
        _ => base.Slot(name),
    };
}

internal sealed class CodeView : WinView<CodeProps>
{
    private readonly StackPanel panel = new() { Spacing = 6 };
    private readonly TextBlock title = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
    private readonly CodeCard card;

    public CodeView(CodeEvents events, Kit kit)
    {
        card = new CodeCard(text =>
        {
            // The shared code copies where the text is a secret or needs a word about it.
            if (events.HasCopy) events.Copy();
            else kit.Copy(text);
        });
        panel.Children.Add(title);
        panel.Children.Add(card.Element);
    }

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void Update(CodeProps props, PropertyChanges changes)
    {
        title.Show(props.Label);
        card.Show(props.Text, name: null, props.Compare == true ? props.Copyable == true : props.Copyable != false, props.Wrap == true || props.Compare == true);
        card.Copy.Name(props.CopyTitle);
        card.Compare(props.Compare == true);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Part(card.Copy.Element, "copy", "Copy");
#endif
}

/// <summary>A code on white in either theme, in whole device pixels so its edges stay sharp for a camera.</summary>
internal sealed class QrView : WinView<QrProps>
{
    private readonly Image image = new() { HorizontalAlignment = HorizontalAlignment.Center };
    private readonly Border frame = new() { CornerRadius = new CornerRadius(8), HorizontalAlignment = HorizontalAlignment.Center };
    private IReadOnlyList<string> modules = [];

    public QrView()
    {
        frame.Child = image;
        frame.Loaded += (_, _) => Draw();
    }

    public override FrameworkElement Element => frame;

    public override void Update(QrProps props, PropertyChanges changes)
    {
        modules = props.Modules;
        image.Width = image.Height = QrLayout.Side(modules.Count);
        AutomationProperties.SetName(image, props.Description);
        ToolTipService.SetToolTip(image, props.Description);
        Draw();
    }

    private void Draw()
    {
        if (modules.Count == 0 || frame.XamlRoot is not { } root) return;
        int side = (int)Math.Round(image.Width * root.RasterizationScale);
        int cell = Math.Max(1, side / (modules.Count + (2 * QrLayout.QuietZone)));
        int margin = (side - (cell * modules.Count)) / 2;
        byte[] pixels = new byte[4 * side * side];
        Array.Fill(pixels, (byte)255);
        for (int y = margin; y < side - margin; y++)
        {
            string line = modules[Math.Min((y - margin) / cell, modules.Count - 1)];
            for (int x = margin; x < side - margin; x++)
            {
                if (line[Math.Min((x - margin) / cell, line.Length - 1)] != '1') continue;
                pixels.AsSpan(4 * ((y * side) + x), 3).Clear();
            }
        }

        WriteableBitmap bitmap = new(side, side);
        pixels.CopyTo(bitmap.PixelBuffer);
        image.Source = bitmap;
    }
}
