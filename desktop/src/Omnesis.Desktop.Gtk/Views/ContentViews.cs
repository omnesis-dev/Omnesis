// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class TextView : GtkView<TextProps>
{
    private static readonly string[] StyleClasses =
        ["omn-display", "title-2", "heading", "caption", "monospace", "omn-figure"];

    private readonly SpanLabel text;

    public TextView(TextEvents events, Kit kit)
    {
        text = new SpanLabel(kit.Appearance, events.Link);
        kit.Appearance.Changed += text.Refresh;
        AtEnd(() => kit.Appearance.Changed -= text.Refresh);
    }

    public override Gtk.Widget Widget => text.Label;

    public override void Update(TextProps props, PropertyChanges changes)
    {
        Gtk.Label label = text.Label;
        text.Show(props.Spans ?? [new Span { Text = props.Text ?? "" }]);
        label.SetOneClass(StyleClasses, props.Style switch
        {
            TextStyle.Display => "omn-display",
            TextStyle.Title => "title-2",
            TextStyle.Heading => "heading",
            null or TextStyle.Body => null,
            TextStyle.Caption => "caption",
            TextStyle.Mono => "monospace",
            TextStyle.Figure => "omn-figure",
        });
        label.SetTone(props.Tone);
        (float across, Gtk.Justification lines) = (props.Align ?? Alignment.Start) switch
        {
            Alignment.Start => (0f, Gtk.Justification.Left),
            Alignment.Center => (0.5f, Gtk.Justification.Center),
            Alignment.End => (1f, Gtk.Justification.Right),
            Alignment.Fill => (0f, Gtk.Justification.Fill),
        };
        label.SetXalign(across);
        label.SetJustify(lines);
        label.SetLines(props.MaxLines ?? -1);
        label.SetEllipsize(props.MaxLines is null ? Pango.EllipsizeMode.None : Pango.EllipsizeMode.End);
        label.SetSelectable(props.Selectable == true);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => [.. Automation.Geometry.Links(Widget)];
#endif
}

internal sealed class RichTextView : GtkView<RichTextProps>
{
    private readonly BlockList blocks;

    public RichTextView(RichTextEvents events, Kit kit)
    {
        blocks = new BlockList(kit, events.Link);
        AtEnd(blocks.Dispose);
    }

    public override Gtk.Widget Widget => blocks.Widget;

    public override void Update(RichTextProps props, PropertyChanges changes)
    {
        blocks.Compact(props.Compact == true);
        blocks.Show(props.Blocks);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => [.. Automation.Geometry.Links(Widget)];
#endif
}

internal sealed class ImageView : GtkView<ImageProps>
{
    private const int LongestSide = 1600;
    private readonly ImageEvents events;
    private readonly AssetStore assets;
    private readonly Adw.Bin bin = Adw.Bin.New();
    private readonly Gtk.Box frame = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.Picture picture = Gtk.Picture.New();
    private readonly ProportionLayout layout = new();
    private readonly Gtk.Button button = Gtk.Button.New();

    public ImageView(ImageEvents events, AssetStore assets)
    {
        this.events = events;
        this.assets = assets;
        layout.Attach(frame);
        picture.SetContentFit(Gtk.ContentFit.Cover);
        picture.SetCanShrink(true);
        frame.Append(picture);
        button.AddCssClass("omn-image-button");
        button.OnClicked += (_, _) => events.Activate();
        bin.SetHalign(Gtk.Align.Start);
        bin.SetChild(frame);
        EventsChanged();
    }

    public override Gtk.Widget Widget => bin;

    public override void EventsChanged()
    {
        bool pressed = bin.GetChild() == button;
        if (pressed == events.HasActivate) return;
        bin.SetChild(null);
        button.SetChild(null);
        if (events.HasActivate) button.SetChild(frame);
        bin.SetChild(events.HasActivate ? button : frame);
    }

    public override void Update(ImageProps props, PropertyChanges changes)
    {
        Asset? asset = assets.Find(props.Asset);
        Gdk.Texture? texture = asset is null ? null : Textures.Load(asset, LongestSide);
        // What cannot be drawn leaves no hole.
        bin.SetVisible(asset is null || texture is not null);
        picture.SetPaintable(texture);
        picture.SetAlternativeText(props.Description);
        picture.SetTooltipText(props.Description);
        button.SetAccessibleLabel(props.Description);
        picture.SetOverflow(Gtk.Overflow.Hidden);
        picture.SetClass("omn-rounded", props.Rounded == true);
        picture.SetClass("omn-shimmer", texture is null);
        layout.Ratio = props.AspectRatio ?? (texture is null ? 16.0 / 9 : (double)texture.GetWidth() / texture.GetHeight());
        layout.MaximumHeight = props.MaxHeight is { } height ? (int)height : null;
        layout.NaturalWidth = texture?.GetWidth();
        frame.QueueResize();
    }
}

internal sealed class IconView : GtkView<IconProps>
{
    private readonly IconImage icon;

    public IconView(Kit kit)
    {
        icon = new IconImage(kit.Assets, kit.Appearance, 32, 32);
        AtEnd(icon.Dispose);
    }

    public override Gtk.Widget Widget => icon.Widget;

    public override void Update(IconProps props, PropertyChanges changes)
    {
        int size = (int)(props.Size ?? 32);
        icon.Show(props.Icon);
        icon.Resize(size, size);
        icon.Widget.SetTooltipText(props.Description);
        if (props.Description is { } description) icon.Widget.SetAccessibleLabel(description);
    }
}

internal sealed class BadgeView : GtkView<BadgeProps>
{
    private readonly IconImage icon;
    private readonly BadgeLabel badge;
    private readonly StatusMark state = new();
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);

    public BadgeView(Kit kit)
    {
        box.SetValign(Gtk.Align.Center);
        box.SetHalign(Gtk.Align.Start);
        icon = new IconImage(kit.Assets, kit.Appearance, 12, 14);
        AtEnd(icon.Dispose);
        badge = new BadgeLabel(icon);
        box.Append(badge.Widget);
        box.Append(state.Widget);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(BadgeProps props, PropertyChanges changes)
    {
        icon.Show(props.Icon);
        badge.Show(props.Status is null ? props.Text : null, props.Tone);
        state.Show(props.Status is { } kind ? new Status { Kind = kind, Label = props.Text } : null);
    }
}

/// <summary>A button that can have words on it.</summary>
internal interface ITitledButton
{
    /// <summary>The words on the button. Null when it only shows an icon.</summary>
    string? ShownTitle { get; }

    /// <summary>Never cuts the words, whatever room that takes from what is beside the button.</summary>
    void KeepWhole();
}

/// <summary>Icon, words and spinner of a button or a menu button.</summary>
internal sealed class ButtonContent : IDisposable
{
    private static readonly string[] StyleClasses =
        ["omn-standard", "suggested-action", "destructive-action", "omn-removal", "flat", "omn-link", "omn-pill"];

    private readonly IconImage icon;
    private readonly BusyMark busy = new();
    private readonly Gtk.Label label = Gtk.Label.New(null);

    public ButtonContent(Kit kit)
    {
        icon = new IconImage(kit.Assets, kit.Appearance, 16, 18);
        label.SetEllipsize(Pango.EllipsizeMode.End);
        Widget.SetHalign(Gtk.Align.Center);
        Widget.Append(busy.Widget);
        Widget.Append(icon.Widget);
        Widget.Append(label);
    }

    public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);

    public string? ShownTitle { get; private set; }

    public void KeepWhole() => label.SetEllipsize(Pango.EllipsizeMode.None);

    public void Show(Gtk.Widget button, string title, Icon? image, ButtonStyle? style, bool iconOnly, bool working, string? tooltip)
    {
        bool onlyIcon = iconOnly && image is not null;
        icon.Show(working ? null : image);
        busy.Show(working);
        label.SetText(title);
        label.SetVisible(!onlyIcon);
        ShownTitle = onlyIcon ? null : title;
        button.SetTooltipText(tooltip ?? (onlyIcon ? title : null));
        button.SetAccessibleLabel(title);
        button.SetClass("image-button", onlyIcon);
        button.SetOneClass(StyleClasses, (style ?? ButtonStyle.Normal) switch
        {
            ButtonStyle.Normal => "omn-standard",
            ButtonStyle.Suggested => "suggested-action",
            ButtonStyle.Destructive => "destructive-action",
            ButtonStyle.Removal => "omn-removal",
            ButtonStyle.Flat => "flat",
            ButtonStyle.Link => "omn-link",
            ButtonStyle.Pill => "omn-pill",
        });
    }

    public static Icon? IconOf(SymbolName? symbol, Icon? icon) => icon ?? (symbol is { } name ? new Icon { Symbol = name } : null);

    public void Dispose() => icon.Dispose();
}

internal sealed class ButtonView : GtkView<ButtonProps>, ITitledButton
{
    private readonly Gtk.Button button = Gtk.Button.New();
    private readonly ButtonContent content;
    private bool isDefault;

    public ButtonView(ButtonEvents events, Kit kit)
    {
        content = new ButtonContent(kit);
        AtEnd(content.Dispose);
        button.SetChild(content.Widget);
        button.SetHalign(Gtk.Align.Start);
        button.SetValign(Gtk.Align.Center);
        button.OnClicked += (_, _) => events.Activate();
        button.OnMap += (_, _) => ClaimDefault(isDefault);
        button.OnUnmap += (_, _) => ClaimDefault(false);
    }

    public override Gtk.Widget Widget => button;

    public string? ShownTitle => content.ShownTitle;

    /// <summary>The button fits a narrow header bar.</summary>
    public bool ShowsOnlyIcon => ShownTitle is null;

    public void KeepWhole() => content.KeepWhole();

    public override void Update(ButtonProps props, PropertyChanges changes)
    {
        Icon? icon = ButtonContent.IconOf(props.Symbol, props.Icon);
        content.Show(button, props.Title, icon, props.Style, props.IconOnly == true, props.Busy == true, props.Tooltip);
        button.SetSensitive(props.Disabled != true);
        if (changes.Has(nameof(ButtonProps.Selected)) && props.Selected is { } selected)
        {
            if (selected) button.SetStateFlags(Gtk.StateFlags.Checked, clear: false);
            else button.UnsetStateFlags(Gtk.StateFlags.Checked);
            button.SetAccessibleLabel(selected ? $"{props.Title}, selected" : props.Title);
        }

        if (!changes.Has(nameof(ButtonProps.IsDefault))) return;
        isDefault = props.IsDefault == true;
        if (button.GetMapped()) ClaimDefault(isDefault);
    }

    /// <summary>Lets Enter in a text field of the same dialog or window press this button.</summary>
    private void ClaimDefault(bool wanted)
    {
        if (button.GetAncestor(Adw.Dialog.GetGType()) is Adw.Dialog dialog)
        {
            if (wanted) dialog.SetDefaultWidget(button);
            else if (dialog.GetDefaultWidget() == button) dialog.SetDefaultWidget(null);
        }
        else if (button.GetRoot() is Gtk.Window window)
        {
            if (wanted) window.SetDefaultWidget(button);
            else if (window.GetDefaultWidget() == button) window.SetDefaultWidget(null);
        }
    }
}

internal sealed class MenuButtonView : GtkView<MenuButtonProps>, ITitledButton
{
    private readonly Gtk.MenuButton button = Gtk.MenuButton.New();
    private readonly ButtonContent content;
    private readonly Gtk.Image arrow = ThemeIcons.Image("pan-down-symbolic");
    private readonly MoreButton menu;

    public MenuButtonView(MenuButtonEvents events, Kit kit)
    {
        content = new ButtonContent(kit);
        AtEnd(content.Dispose);
        content.Widget.Append(arrow);
        button.SetChild(content.Widget);
        button.SetHalign(Gtk.Align.Start);
        button.SetValign(Gtk.Align.Center);
        menu = new MoreButton(events.Choose, button);
    }

    public override Gtk.Widget Widget => button;

    public string? ShownTitle => content.ShownTitle;

    public void KeepWhole() => content.KeepWhole();

    public override void Update(MenuButtonProps props, PropertyChanges changes)
    {
        Icon? icon = ButtonContent.IconOf(props.Symbol, props.Icon);
        content.Show(button, props.Title, icon, props.Style, props.IconOnly == true, props.Busy == true, tooltip: null);
        arrow.SetVisible(props.IconOnly != true);
        button.SetSensitive(props.Disabled != true);
        if (changes.Has(nameof(MenuButtonProps.Items))) menu.Show(props.Items);
        button.SetVisible(true);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => menu.Parts();
#endif
}

internal sealed class SearchFieldView : GtkView<SearchFieldProps>
{
    // In characters.
    private const int CompactWidth = 46;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
    private readonly Gtk.SearchEntry entry = Gtk.SearchEntry.New();
    private readonly BusyMark busy = new();
    private readonly BoxSlot trailing = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 6));
    private bool updating;

    public SearchFieldView(SearchFieldEvents events)
    {
        entry.SetHexpand(true);
        box.Append(entry);
        box.Append(busy.Widget);
        box.Append(trailing.Box);
        ((Gtk.Editable)entry).OnChanged += (_, _) =>
        {
            if (!updating) events.Change(entry.GetText());
        };
        entry.OnActivate += (_, _) => events.Submit(entry.GetText());
        entry.OnEscape(Escape);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(SearchFieldProps props, PropertyChanges changes)
    {
        updating = true;
        if (entry.GetText() != props.Value)
        {
            entry.SetText(props.Value);
            entry.SetPosition(-1);
        }

        updating = false;
        entry.SetPlaceholderText(props.Placeholder);
        entry.SetAccessibleLabel(props.Placeholder);
        bool compact = props.Compact == true;
        box.SetHalign(compact ? Gtk.Align.Start : Gtk.Align.Fill);
        ((Gtk.Editable)entry).SetMaxWidthChars(compact ? CompactWidth : -1);
        busy.Show(props.Busy == true);
        if (changes.Has(nameof(SearchFieldProps.Focus)) && props.Focus == true) Focus.WhenShown(entry, () => entry.GrabFocus());
    }

    protected override ISlot Slot(string name) => name == Slots.Trailing ? trailing : base.Slot(name);

    /// <summary>GTK's search field keeps Escape for itself. With nothing to clear, it means what it means elsewhere.</summary>
    private void Escape()
    {
        if (entry.GetText().Length > 0) entry.SetText("");
        else if (entry.GetAncestor(Adw.Dialog.GetGType()) is Adw.Dialog dialog) dialog.Close();
        else (entry.GetAncestor(Adw.NavigationView.GetGType()) as Adw.NavigationView)?.Pop();
    }
}

internal sealed class ChipsView : GtkView<ChipsProps>
{
    private readonly ChipsEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box row = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly List<ChipWidget> chips = [];
    private readonly BoxSlot trailing = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 6));
    private readonly WrapLayout lines = new(6, 6);

    public ChipsView(ChipsEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        lines.Attach(row);
        row.Append(trailing.Box);
        AtEnd(() => chips.ForEach(chip => chip.Dispose()));
    }

    public override Gtk.Widget Widget => row;

    /// <summary>Centres every line, for chips below centred text.</summary>
    public void Centre()
    {
        lines.Justify = 0.5;
        row.SetHalign(Gtk.Align.Center);
    }

    public override void EventsChanged() => chips.ForEach(chip => chip.Selectable(events.HasSelect));

    public override void Update(ChipsProps props, PropertyChanges changes)
    {
        row.SetAccessibleLabel(props.Label);
        // The id is what a press reports, so chips of one id are one chip.
        Chip[] items = props.Items.DistinctBy(item => item.Id).ToArray();
        foreach (ChipWidget gone in chips.Where(chip => items.All(item => item.Id != chip.Id)).ToArray())
        {
            chips.Remove(gone);
            row.Remove(gone.Widget);
            gone.Dispose();
        }

        for (int index = 0; index < items.Length; index++)
        {
            Chip item = items[index];
            int at = chips.FindIndex(chip => chip.Id == item.Id);
            ChipWidget chip = at < 0 ? new ChipWidget(item.Id, kit, events) : chips[at];
            if (at >= 0) chips.RemoveAt(at);
            chips.Insert(index, chip);
            Gtk.Widget? before = index == 0 ? null : chips[index - 1].Widget;
            if (at < 0) row.InsertChildAfter(chip.Widget, before);
            else if (at != index) row.ReorderChildAfter(chip.Widget, before);
            chip.Show(item);
            chip.Selectable(events.HasSelect);
        }
    }

    protected override ISlot Slot(string name) => name == Slots.Trailing ? trailing : base.Slot(name);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => chips.SelectMany(chip => chip.Parts());
#endif

    private sealed class ChipWidget : IDisposable
    {
        private readonly Gtk.Button main = Gtk.Button.New();
        private readonly Gtk.Button remove = ThemeIcons.Button("window-close-symbolic");
        private readonly IconImage icon;
        private readonly Gtk.Label title = Gtk.Label.New(null);
        private readonly Gtk.Label count = Gtk.Label.New(null);
        private Chip? shown;

        public ChipWidget(string id, Kit kit, ChipsEvents events)
        {
            Id = id;
            icon = new IconImage(kit.Assets, kit.Appearance, 14, 16);
            title.SetEllipsize(Pango.EllipsizeMode.End);
            count.AddCssClass("dim-label");
            count.AddCssClass("numeric");
            Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
            content.Append(icon.Widget);
            content.Append(title);
            content.Append(count);
            main.SetChild(content);
            main.OnClicked += (_, _) => events.Select(id);
            remove.OnClicked += (_, _) => events.Remove(id);
            Widget.AddCssClass("omn-chip");
            Widget.Append(main);
            Widget.Append(remove);
        }

        public string Id { get; }

        public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);

        public void Show(Chip chip)
        {
            shown = chip;
            icon.Show(chip.Icon);
            title.SetText(chip.Title);
            count.SetVisible(chip.Count is not null);
            count.SetText(chip.Count?.ToString(System.Globalization.CultureInfo.CurrentCulture) ?? "");
            main.SetTooltipText(chip.Tooltip);
            if (chip.Selected is not null) main.SetAccessibleLabel(chip.Selected == true ? $"{chip.Title}, selected" : chip.Title);
            Widget.SetClass("selected", chip.Selected == true);
            Widget.SetClass("removable", chip.Removable == true);
            remove.SetVisible(chip.Removable == true);
            remove.SetTooltipText($"Remove {chip.Title}");
        }

        public void Selectable(bool selectable)
        {
            main.SetCanTarget(selectable);
            main.SetFocusable(selectable);
        }

        public void Dispose() => icon.Dispose();

#if AUTOMATION
        public IEnumerable<AutomationPart> Parts() =>
        [
            .. Automation.Geometry.Part(main, Id, shown?.Title, shown?.Selected == true),
            .. Automation.Geometry.Part(remove, $"remove:{Id}", shown?.Title, false),
        ];
#endif
    }
}

internal sealed class ThumbnailsView : GtkView<ThumbnailsProps>
{
    private readonly ThumbnailsEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly List<ThumbnailButton> buttons = [];

    public ThumbnailsView(ThumbnailsEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        new WrapLayout(10, 10).Attach(box);
        AtEnd(() => buttons.ForEach(button => button.Dispose()));
    }

    public override Gtk.Widget Widget => box;

    public override void Update(ThumbnailsProps props, PropertyChanges changes)
    {
        box.SetAccessibleLabel(props.Label);
        // The id is what a press reports, so files of one id are one file.
        Thumbnail[] items = props.Items.DistinctBy(item => item.Id).ToArray();
        foreach (ThumbnailButton gone in buttons.Where(button => items.All(item => item.Id != button.Id)).ToArray())
        {
            buttons.Remove(gone);
            box.Remove(gone.Widget);
            gone.Dispose();
        }

        for (int index = 0; index < items.Length; index++)
        {
            Thumbnail item = items[index];
            int at = buttons.FindIndex(button => button.Id == item.Id);
            ThumbnailButton button = at < 0 ? new ThumbnailButton(item.Id, kit, events) : buttons[at];
            if (at >= 0) buttons.RemoveAt(at);
            buttons.Insert(index, button);
            Gtk.Widget? before = index == 0 ? null : buttons[index - 1].Widget;
            if (at < 0) box.InsertChildAfter(button.Widget, before);
            else if (at != index) box.ReorderChildAfter(button.Widget, before);
            button.Show(item);
        }
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => buttons.SelectMany(button => button.Parts());
#endif

    private sealed class ThumbnailButton : IDisposable
    {
        private const int Width = 96;
        private const int Height = 68;
        private const int LongestSide = 320;
        private readonly Kit kit;
        private readonly Gtk.Picture picture = Gtk.Picture.New();
        private readonly IconImage icon;
        private readonly Gtk.Label more = Gtk.Label.New(null);
        private readonly Gtk.Overlay frame = Gtk.Overlay.New();
        private readonly Gtk.Label title = Gtk.Label.New(null);
        private Thumbnail? shown;

        public ThumbnailButton(string id, Kit kit, ThumbnailsEvents events)
        {
            Id = id;
            this.kit = kit;
            icon = new IconImage(kit.Assets, kit.Appearance, 24, 24);
            picture.SetContentFit(Gtk.ContentFit.Cover);
            picture.SetCanShrink(true);
            more.AddCssClass("heading");
            more.AddCssClass("dim-label");
            // The frame has the size of the picture's place, whatever the picture's own size is.
            Gtk.Box place = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
            place.SetSizeRequest(Width, Height);
            frame.SetChild(place);
            frame.AddOverlay(picture);
            frame.AddOverlay(icon.Widget);
            frame.AddOverlay(more);
            frame.SetOverflow(Gtk.Overflow.Hidden);
            frame.AddCssClass("omn-thumbnail-frame");
            title.AddCssClass("caption");
            title.SetEllipsize(Pango.EllipsizeMode.Middle);
            title.SetWidthChars(1);
            title.SetMaxWidthChars(1);
            title.SetXalign(0);
            title.SetHexpand(true);
            Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Vertical, 4);
            content.Append(frame);
            content.Append(title);
            Widget.SetChild(content);
            Widget.SetValign(Gtk.Align.Start);
            Widget.AddCssClass("omn-thumbnail");
            Widget.OnClicked += (_, _) => events.Select(id);
        }

        public string Id { get; }

        public Gtk.Button Widget { get; } = Gtk.Button.New();

        public void Show(Thumbnail item)
        {
            shown = item;
            Gdk.Texture? texture = kit.Assets.Find(item.Asset) is { } asset ? Textures.Load(asset, LongestSide) : null;
            picture.SetPaintable(texture);
            picture.SetVisible(texture is not null);
            icon.Show(texture is null && item.More is null ? item.Symbol : null);
            more.SetText(item.More ?? "");
            more.SetVisible(item.More is not null);
            title.SetText(item.More is null ? item.Title : "");
            Widget.SetTooltipText(item.Title);
            Widget.SetAccessibleLabel(item.Title);
        }

        public void Dispose() => icon.Dispose();

#if AUTOMATION
        public IEnumerable<AutomationPart> Parts() => Automation.Geometry.Part(Widget, Id, shown?.Title, false);
#endif
    }
}

internal sealed class EmptyView : GtkView<EmptyProps>
{
    // A card that hugs this would otherwise grow to the length of the message on one line.
    private readonly Adw.Clamp clamp = Adw.Clamp.New();
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
    private readonly Gtk.Image symbol = Gtk.Image.New();
    private readonly Gtk.Box circle = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Label message = Gtk.Label.New(null);
    private readonly BoxSlot children = new(Gtk.Box.New(Gtk.Orientation.Vertical, 12))
    {
        Placing = child =>
        {
            if (child is ChipsView chips) chips.Centre();
            else child.Widget.SetHalign(Gtk.Align.Center);
        },
    };

    public EmptyView()
    {
        // An image given more room than its icon draws the icon larger, so the circle is a box around it.
        symbol.SetPixelSize(30);
        symbol.SetHexpand(true);
        symbol.SetHalign(Gtk.Align.Center);
        symbol.SetValign(Gtk.Align.Center);
        symbol.SetAccessibleHidden();
        circle.SetHalign(Gtk.Align.Center);
        circle.AddCssClass("omn-empty-symbol");
        circle.Append(symbol);
        title.AddCssClass("omn-empty-title");
        foreach (Gtk.Label label in new[] { title, message })
        {
            label.SetWrap(true);
            label.SetWrapMode(Pango.WrapMode.WordChar);
            label.SetJustify(Gtk.Justification.Center);
            label.SetMaxWidthChars(52);
        }

        message.AddCssClass("dim-label");
        children.Box.SetHalign(Gtk.Align.Center);
        children.Box.SetMarginTop(6);
        box.AddCssClass("omn-empty");
        clamp.SetMaximumSize(460);
        clamp.SetTighteningThreshold(460);
        clamp.SetChild(box);
        clamp.SetValign(Gtk.Align.Center);
        box.Append(circle);
        box.Append(title);
        box.Append(message);
        box.Append(children.Box);
    }

    public override Gtk.Widget Widget => clamp;

    public override bool FillsPage => true;

    public override void Update(EmptyProps props, PropertyChanges changes)
    {
        circle.SetVisible(props.Symbol is not null);
        if (props.Symbol is { } name) symbol.ShowIcon(Symbols.NameOf(name));
        title.SetText(props.Title);
        message.SetVisible(props.Message is not null);
        message.SetText(props.Message ?? "");
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);
}

internal sealed class LandingView : GtkView<LandingProps>
{
    // The style sheet leaves 18 pixels on both sides of the 640 that the content gets.
    private const int Width = 676;
    private readonly Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
    private readonly Adw.Clamp clamp = Adw.Clamp.New();
    private readonly Gtk.Image mark = Gtk.Image.New();
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Label message = Gtk.Label.New(null);
    private readonly BoxSlot children = new(Gtk.Box.New(Gtk.Orientation.Vertical, 12))
    {
        // The composer takes the width; a button does not.
        Placing = child => child.Widget.SetHalign(child is ButtonView ? Gtk.Align.Center : Gtk.Align.Fill),
    };

    private readonly BoxSlot caption = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 6));

    public LandingView()
    {
        mark.SetMarginBottom(6);
        message.AddCssClass("dim-label");
        foreach (Gtk.Label label in new[] { title, message })
        {
            label.SetWrap(true);
            label.SetWrapMode(Pango.WrapMode.WordChar);
            label.SetJustify(Gtk.Justification.Center);
            label.SetMaxWidthChars(52);
        }

        children.Box.SetMarginTop(12);
        children.Changed += PartComposer;
        Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        box.AddCssClass("omn-landing");
        box.SetValign(Gtk.Align.Center);
        box.Append(caption.Box);
        box.Append(mark);
        box.Append(title);
        box.Append(message);
        box.Append(children.Box);
        clamp.SetMaximumSize(Width);
        clamp.SetTighteningThreshold(Width);
        clamp.SetChild(box);
        scroller.SetChild(clamp);
        ScrollsByItself(false);
    }

    public override Gtk.Widget Widget => scroller;

    public override bool FillsPage => true;

    /// <summary>Keeps a button apart from the composer under it, which it does not belong to.</summary>
    private void PartComposer()
    {
        for (int index = 0; index < children.Children.Count; index++)
        {
            if (children.Children[index] is ComposerView composer)
            {
                composer.OnLanding();
                composer.Widget.SetMarginTop(index > 0 && children.Children[index - 1] is ButtonView ? 12 : 0);
            }
        }
    }

    /// <summary>Scrolls what is taller than a page that does not scroll; elsewhere the page does.</summary>
    public void ScrollsByItself(bool scrolls) =>
        scroller.SetPolicy(Gtk.PolicyType.Never, scrolls ? Gtk.PolicyType.Automatic : Gtk.PolicyType.Never);

    public override void Update(LandingProps props, PropertyChanges changes)
    {
        bool quiet = props.Quiet == true;
        mark.SetPixelSize(quiet ? 56 : 100);
        // Under the large mark the title is the second thing to see; on a page of setup it is the first.
        title.SetClass("omn-page-title", quiet);
        title.SetClass("omn-landing-title", !quiet);
        mark.ShowIcon(quiet ? "omnesis-mark-symbolic" : "omnesis-mark");
        bool starts = props.Align == Alignment.Start;
        foreach (Gtk.Widget part in new Gtk.Widget[] { mark, title, message, caption.Box }) part.SetHalign(starts ? Gtk.Align.Start : Gtk.Align.Center);
        foreach (Gtk.Label label in new[] { title, message })
        {
            label.SetXalign(starts ? 0 : 0.5f);
            // Centred words stay a short measure; words at the start take the width of what is below them.
            label.SetMaxWidthChars(starts ? -1 : 52);
            label.SetNaturalWrapMode(starts ? Gtk.NaturalWrapMode.None : Gtk.NaturalWrapMode.Inherit);
            label.SetJustify(starts ? Gtk.Justification.Left : Gtk.Justification.Center);
        }

        title.SetText(props.Title);
        message.SetVisible(props.Message is not null);
        message.SetText(props.Message ?? "");
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Caption => caption,
        _ => base.Slot(name),
    };
}

/// <summary>A button that copies and says so with a check mark.</summary>
internal sealed class CopyButton
{
    private static readonly TimeSpan ConfirmationTime = TimeSpan.FromSeconds(1.5);
    private Action? pending;
    private string? title;

    public CopyButton(Action copy)
    {
        Widget = Gtk.Button.New();
        Name(null);
        Widget.SetValign(Gtk.Align.Start);
        Widget.OnClicked += (_, _) =>
        {
            copy();
            pending?.Invoke();
            ShowSign("object-select-symbolic");
            pending = MainLoop.After(ConfirmationTime, () => ShowSign("edit-copy-symbolic"));
        };
    }

    /// <param name="words">Words for the button, which then stands out. Nothing leaves a small sign.</param>
    public void Name(string? words)
    {
        title = words;
        Widget.SetClass("flat", words is null);
        Widget.SetTooltipText(words is null ? "Copy" : null);
        ShowSign("edit-copy-symbolic");
    }

    private void ShowSign(string icon)
    {
        if (title is null)
        {
            Widget.ShowIcon(icon);
            return;
        }

        Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        content.Append(ThemeIcons.Image(icon));
        content.Append(Gtk.Label.New(title));
        Widget.SetChild(content);
    }

    public Gtk.Button Widget { get; }
}

internal sealed class CodeView : GtkView<CodeProps>
{
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly CodeCard card;

    public CodeView(CodeEvents events, Kit kit)
    {
        card = new CodeCard(text =>
        {
            // The shared code copies where the text is a secret or needs a word about it.
            if (events.HasCopy) events.Copy();
            else kit.Copy(text);
        });
        title.SetXalign(0);
        title.AddCssClass("caption");
        title.AddCssClass("dim-label");
        box.Append(title);
        box.Append(card.Widget);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(CodeProps props, PropertyChanges changes)
    {
        title.SetVisible(props.Label is not null);
        title.SetText(props.Label ?? "");
        card.Show(props.Text, language: null, props.Compare == true ? props.Copyable == true : props.Copyable != false, props.Wrap == true || props.Compare == true);
        card.Compare(props.Compare == true);
        card.Copy.Name(props.CopyTitle);
        card.Widget.SetClass("omn-code-named", props.CopyTitle is not null && props.Compare != true);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Automation.Geometry.Part(card.Copy.Widget, "copy", "Copy", false);
#endif
}

/// <summary>Exact text on a surface of its own, with a button to copy it.</summary>
internal sealed class CodeCard
{
    private readonly Gtk.Label label = Gtk.Label.New(null);
    private readonly Gtk.Label language = Gtk.Label.New(null);
    private readonly Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
    private string? shown;

    public CodeCard(Action<string> copy)
    {
        Copy = new CopyButton(() => copy(shown ?? ""));
        label.SetXalign(0);
        label.SetYalign(0.5f);
        label.SetSelectable(true);
        label.AddCssClass("monospace");
        language.SetXalign(0);
        language.AddCssClass("caption");
        language.AddCssClass("dim-label");
        language.AddCssClass("omn-code-language");
        scroller.SetPolicy(Gtk.PolicyType.Automatic, Gtk.PolicyType.Never);
        scroller.SetPropagateNaturalHeight(true);
        scroller.SetHexpand(true);
        scroller.SetChild(label);
        Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        words.Append(language);
        words.Append(scroller);
        words.SetValign(Gtk.Align.Center);
        Widget.AddCssClass("omn-code");
        Widget.Append(words);
        Widget.Append(Copy.Widget);
    }

    public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);

    public CopyButton Copy { get; }

    /// <summary>Draws the text large and spaced, to be read next to another screen.</summary>
    public void Compare(bool compares)
    {
        label.SetClass("omn-code-compare", compares);
        label.SetXalign(compares ? 0.5f : 0);
        label.SetJustify(compares ? Gtk.Justification.Center : Gtk.Justification.Left);
        Copy.Widget.SetValign(compares ? Gtk.Align.Center : Gtk.Align.Start);
        Widget.SetClass("omn-compare-card", compares);
    }

    public void Show(string text, string? language, bool copyable, bool wrap)
    {
        if (text != shown) label.SetText(text);
        shown = text;
        this.language.SetVisible(!string.IsNullOrEmpty(language));
        this.language.SetText(language ?? "");
        Copy.Widget.SetVisible(copyable);
        label.SetWrap(wrap);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        scroller.SetPolicy(wrap ? Gtk.PolicyType.Never : Gtk.PolicyType.Automatic, Gtk.PolicyType.Never);
    }
}

internal sealed class QrView : GtkView<QrProps>
{
    private readonly Gtk.DrawingArea area = Gtk.DrawingArea.New();
    private IReadOnlyList<string> modules = [];

    public QrView()
    {
        area.SetHalign(Gtk.Align.Center);
        area.AddCssClass("omn-qr");
        area.SetOverflow(Gtk.Overflow.Hidden);
        area.SetDrawFunc((_, cairo, width, height) =>
        {
            cairo.SetSourceRgb(1, 1, 1);
            cairo.Paint();
            if (modules.Count == 0) return;
            // Whole device pixels, so the edges stay sharp for a camera.
            int scale = area.GetScaleFactor();
            int cell = Math.Max(1, Math.Min(width, height) * scale / (modules.Count + (2 * QrLayout.QuietZone)));
            double side = (double)cell / scale;
            double left = Math.Floor((width - (modules.Count * side)) / 2 * scale) / scale;
            double top = Math.Floor((height - (modules.Count * side)) / 2 * scale) / scale;
            cairo.SetSourceRgb(0, 0, 0);
            for (int y = 0; y < modules.Count; y++)
            {
                for (int x = 0; x < modules[y].Length; x++)
                {
                    if (modules[y][x] == '1') cairo.Rectangle(left + (x * side), top + (y * side), side, side);
                }
            }

            cairo.Fill();
        });
    }

    public override Gtk.Widget Widget => area;

    public override void Update(QrProps props, PropertyChanges changes)
    {
        modules = props.Modules;
        int side = QrLayout.Side(modules.Count);
        area.SetContentWidth(side);
        area.SetContentHeight(side);
        area.SetAccessibleLabel(props.Description);
        area.SetTooltipText(props.Description);
        area.QueueDraw();
    }
}
