// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Text;
using Microsoft.UI.Xaml.Automation;
using Windows.ApplicationModel.DataTransfer;
using Windows.Graphics.Imaging;
using Windows.Storage;
using Windows.Storage.Streams;
using Windows.System;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

internal sealed class TranscriptView : WinView<TranscriptProps>
{
    private const double Slack = 24;
    private readonly Kit kit;
    private readonly Grid grid = new();
    private readonly StackingPanel panel = new() { Gap = 20, Padding = new Thickness(0, 8, 0, 24) };
    private readonly ScrollViewer scroller = new()
    {
        BringIntoViewOnFocusChange = false,
        VerticalAnchorRatio = 1,
        HorizontalScrollMode = ScrollMode.Disabled,
        HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
    };
    private readonly Button jump = new() { Content = Symbols.NewIcon(Symbols.Down, 14), Width = 36, Height = 36, Padding = new Thickness(0), CornerRadius = new CornerRadius(18), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(0, 0, 0, 12) };
    private readonly PanelSlot messages;
    private readonly CustomSlot children;
    private bool follows = true;
    private bool opening;
    private double offset;

    public TranscriptView(TranscriptEvents events, Kit kit)
    {
        this.kit = kit;
        messages = new PanelSlot(panel, hidesWhenEmpty: false);
        Grid page = new();
        page.Children.Add(new Border { Child = panel, MaxWidth = PageView.ReadingWidth, Padding = PageView.SideMargin });
        scroller.Content = page;
        panel.SizeChanged += (_, _) => Resized();
        scroller.SizeChanged += (_, _) => Resized();
        scroller.ViewChanged += (_, _) => Scrolled();
        scroller.GotFocus += (_, focus) =>
        {
            // The keyboard moves the page to what it focuses. A click inside a long answer must not.
            if (focus.OriginalSource is Control { FocusState: FocusState.Keyboard } control) control.StartBringIntoView();
        };
        scroller.Loaded += (_, _) => Settle();
        new EdgeWatcher(() => events.HasReachStart && !opening, events.ReachStart, atStart: true).Watch(scroller);

        jump.Wear(null, ("Background", "SolidBackgroundFillColorQuarternaryBrush"), ("BorderBrush", "ControlStrokeColorDefaultBrush"));
        AutomationProperties.SetName(jump, "Jump to the Latest Message");
        ToolTipService.SetToolTip(jump, "Jump to the Latest Message");
        jump.Show(false);
        jump.Click += (_, _) =>
        {
            follows = true;
            jump.Show(false);
            scroller.ChangeView(null, scroller.ScrollableHeight, null);
        };
        grid.Children.Add(scroller);
        grid.Children.Add(jump);

        children = new CustomSlot(
            (index, child) =>
            {
                // What the owner just wrote is where they are reading.
                if (index == messages.Children.Count && child is UserMessageView && !opening) follows = true;
                child.Element.CanBeScrollAnchor = true;
                messages.Insert(index, child);
                if (opening) kit.AfterPatch(Settle);
            },
            messages.Remove,
            messages.Move);
    }

    public override FrameworkElement Element => grid;

    public override bool FillsPage => true;

    public override void Update(TranscriptProps props, PropertyChanges changes)
    {
        if (!changes.Has(nameof(TranscriptProps.Conversation))) return;
        opening = true;
        follows = false;
        jump.Show(false);
        kit.AfterPatch(Settle);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

    /// <summary>
    /// A conversation opens at its last question, where reading continues, or at its last answer when
    /// Omnesis wrote first, and at its end while an answer is still being written.
    /// </summary>
    private void Settle()
    {
        if (!opening || !scroller.IsLoaded) return;
        if ((messages.Children.LastOrDefault(child => child is UserMessageView) ?? messages.Children.LastOrDefault(child => child is AnswerView)) is not { } question) return;
        scroller.UpdateLayout();
        opening = false;
        follows = messages.Children[^1] is AnswerView { Busy: true };
        double place = question.Element.TransformToVisual(panel).TransformPoint(default).Y - Slack;
        MoveTo(follows ? scroller.ScrollableHeight : Math.Clamp(place, 0, scroller.ScrollableHeight));
        jump.Show(!follows && scroller.ScrollableHeight - place > Slack);
    }

    private void Resized()
    {
        if (opening) return;
        if (follows) MoveTo(scroller.ScrollableHeight);
        jump.Show(!follows && !AtEnd());
    }

    private void Scrolled()
    {
        if (opening) return;
        bool up = scroller.VerticalOffset < offset - 1;
        offset = scroller.VerticalOffset;
        if (AtEnd()) follows = true;
        else if (up) follows = false;
        jump.Show(!follows);
    }

    private bool AtEnd() => scroller.ScrollableHeight - scroller.VerticalOffset < Slack;

    private void MoveTo(double value)
    {
        offset = Math.Min(offset, value);
        scroller.ChangeView(null, value, null, disableAnimation: true);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Part(jump, "jump", null);
#endif
}

/// <summary>A file on a message: its picture or icon, its name and what is wrong with it.</summary>
internal sealed class AttachmentChip
{
    private readonly Kit kit;
    private readonly IconImage icon;
    private readonly Border preview = new() { Width = 36, Height = 36, CornerRadius = new CornerRadius(4) };
    private readonly Image picture = new() { Stretch = Stretch.UniformToFill, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly TextBlock title = Look.NewText("BodyTextBlockStyle", wrap: false);
    private readonly TextBlock error = Look.NewText("CaptionTextBlockStyle", TextTone.Danger, wrap: false);
    private readonly BusyMark busy = new();

    public AttachmentChip(string id, Kit kit, Action<string>? open, Action<string>? remove)
    {
        Id = id;
        this.kit = kit;
        icon = new IconImage(kit.Assets, 16, 20);
        title.MaxWidth = 200;
        preview.Child = picture;
        StackPanel words = new() { VerticalAlignment = VerticalAlignment.Center };
        words.Children.Add(title);
        words.Children.Add(error);
        StackPanel content = new() { Orientation = Orientation.Horizontal, Spacing = 8 };
        content.Children.Add(preview);
        content.Children.Add(icon.Element);
        content.Children.Add(busy.Element);
        content.Children.Add(words);
        MainButton.Content = content;
        MainButton.Wear("SubtleButtonStyle");
        MainButton.IsHitTestVisible = MainButton.IsTabStop = open is not null;
        MainButton.Click += (_, _) => open?.Invoke(id);
        StackPanel parts = new() { Orientation = Orientation.Horizontal };
        parts.Children.Add(MainButton);
        Element.Child = parts;
        if (remove is null) return;
        RemoveButton = new Button { Content = Symbols.NewIcon(SymbolName.Close, 10), Width = 28, Height = 28, Padding = new Thickness(0), Margin = new Thickness(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center };
        RemoveButton.Wear("SubtleButtonStyle");
        RemoveButton.Click += (_, _) => remove(id);
        parts.Children.Add(RemoveButton);
    }

    public string Id { get; }

    public Border Element { get; } = new() { CornerRadius = new CornerRadius(4), BorderThickness = new Thickness(1) };

    public Button MainButton { get; } = new() { Padding = new Thickness(8, 6, 10, 6), BorderThickness = new Thickness(0), MinHeight = 40 };

    public Button? RemoveButton { get; }

    public void Show(Attachment attachment)
    {
        bool working = attachment.Busy == true;
        ImageSource? image = kit.Assets.Find(attachment.Asset) is { } asset ? Pictures.Load(asset, 96) : null;
        Look.Show(preview, image is not null && !working);
        picture.Source = image;
        icon.Show(image is null && !working ? attachment.Icon ?? new Icon { Symbol = SymbolName.Document } : null);
        busy.Show(working);
        title.Text = attachment.Title;
        error.Show(attachment.Error);
        Element.Wear(null,
            ("Background", attachment.Error is null ? "CardBackgroundFillColorDefaultBrush" : "SystemFillColorCriticalBackgroundBrush"),
            ("BorderBrush", "CardStrokeColorDefaultBrush"));
        AutomationProperties.SetName(MainButton, attachment.Error is null ? attachment.Title : $"{attachment.Title}, {attachment.Error}");
        if (RemoveButton is null) return;
        AutomationProperties.SetName(RemoveButton, $"Remove {attachment.Title}");
        ToolTipService.SetToolTip(RemoveButton, $"Remove {attachment.Title}");
    }
}

/// <summary>The files of a message, kept by their identifiers.</summary>
internal sealed class AttachmentStrip(Func<string, AttachmentChip> create)
{
    private readonly List<AttachmentChip> chips = [];

    public StackingPanel Element { get; } = new() { Horizontal = true, Wrap = true, Gap = 8, Visibility = Visibility.Collapsed };

    public IReadOnlyList<AttachmentChip> Chips => chips;

    public void Show(IReadOnlyList<Attachment>? attachments)
    {
        IReadOnlyList<Attachment> wanted = attachments ?? [];
        if (!wanted.Select(item => item.Id).SequenceEqual(chips.Select(chip => chip.Id)))
        {
            Dictionary<string, AttachmentChip> known = chips.ToDictionary(chip => chip.Id);
            chips.Clear();
            Element.Children.Clear();
            foreach (Attachment item in wanted)
            {
                chips.Add(known.GetValueOrDefault(item.Id) ?? create(item.Id));
                Element.Children.Add(chips[^1].Element);
            }
        }

        foreach ((AttachmentChip chip, Attachment item) in chips.Zip(wanted)) chip.Show(item);
        Look.Show(Element, wanted.Count > 0);
    }
}

internal sealed class UserMessageView : WinView<UserMessageProps>
{
    private readonly StackPanel panel = new() { Spacing = 4, HorizontalAlignment = HorizontalAlignment.Stretch };
    private readonly Border bubble = new() { CornerRadius = new CornerRadius(12), Padding = new Thickness(14, 8, 14, 9), MaxWidth = 560 };
    private readonly TextBlock text = Look.NewText("BodyTextBlockStyle");
    private readonly TextBlock time = Look.NewText("CaptionTextBlockStyle", TextTone.Tertiary, wrap: false);
    private readonly AttachmentStrip attachments;
    private readonly MoreMenu more;
    private bool hovered;

    public UserMessageView(UserMessageEvents events, Kit kit)
    {
        attachments = new AttachmentStrip(id => new AttachmentChip(id, kit, events.HasAttachment ? events.Attachment : null, remove: null));
        attachments.Element.Justify = Alignment.End;
        text.IsTextSelectionEnabled = true;
        bubble.Child = text;
        bubble.Wear(null, ("Background", "OmnesisOwnWordsBrush"));
        // The text has its own menu, which is of use only for a selection.
        text.ContextMenuOpening += (_, opening) =>
        {
            if (text.SelectedText.Length > 0 || bubble.ContextFlyout is not { } menu) return;
            opening.Handled = true;
            menu.ShowAt(text, new Microsoft.UI.Xaml.Controls.Primitives.FlyoutShowOptions { Position = new Windows.Foundation.Point(opening.CursorLeft, opening.CursorTop) });
        };
        more = new MoreMenu(bubble, events.Menu);
        more.Button.GotFocus += (_, _) => ShowMore();
        more.Button.LostFocus += (_, _) => ShowMore();
        Grid line = new() { ColumnSpacing = 4, HorizontalAlignment = HorizontalAlignment.Right };
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        line.ColumnDefinitions.Add(new ColumnDefinition());
        Grid.SetColumn(bubble, 1);
        line.Children.Add(more.Button);
        line.Children.Add(bubble);
        time.HorizontalAlignment = HorizontalAlignment.Right;
        panel.Children.Add(attachments.Element);
        panel.Children.Add(line);
        panel.Children.Add(time);
        panel.Wear(null, ("Background", "SubtleFillColorTransparentBrush"));
        panel.PointerEntered += (_, _) => Hover(true);
        panel.PointerExited += (_, _) => Hover(false);
        ShowMore();
    }

    public override FrameworkElement Element => panel;

    public override void Update(UserMessageProps props, PropertyChanges changes)
    {
        text.Text = props.Text;
        bubble.Show(props.Text.Length > 0);
        time.Show(props.Time);
        panel.Opacity = props.Pending == true ? 0.6 : 1;
        attachments.Show(props.Attachments);
        if (changes.Has(nameof(UserMessageProps.Menu))) more.Show(props.Menu);
    }

    private void Hover(bool over)
    {
        hovered = over;
        ShowMore();
    }

    private void ShowMore() => more.Button.Opacity = hovered || more.IsOpen || more.Button.FocusState != FocusState.Unfocused ? 1 : 0;

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        [.. attachments.Chips.SelectMany(chip => Stage.Part(chip.MainButton, $"attachment:{chip.Id}", null)), .. more.Parts()];
#endif
}

internal sealed class AnswerView : WinView<AnswerProps>
{
    private readonly StackingPanel panel = new() { Gap = 10 };
    private readonly BlockList blocks;
    private readonly SwingMark thinking = new();
    private readonly PanelSlot activity = PanelSlot.Column(2);
    private readonly PanelSlot sources = PanelSlot.Column(4);
    private readonly PanelSlot actions = PanelSlot.Line(4);
    private readonly PanelSlot children = PanelSlot.Column(10);

    public AnswerView(AnswerEvents events, Kit kit)
    {
        blocks = new BlockList(kit, events.Link);
        AtEnd(thinking.Dispose);
        actions.Panel.HorizontalAlignment = HorizontalAlignment.Right;
        foreach (UIElement part in new UIElement[] { activity.Panel, blocks.Element, children.Panel, thinking.Element, sources.Panel, actions.Panel }) panel.Children.Add(part);
    }

    public override FrameworkElement Element => panel;

    /// <summary>The answer is still being written.</summary>
    public bool Busy { get; private set; }

    public override void Update(AnswerProps props, PropertyChanges changes)
    {
        Busy = props.Streaming == true || props.Thinking == true;
        blocks.Show(props.Blocks);
        Look.Show(blocks.Element, props.Blocks.Count > 0);
        thinking.Show(props.Thinking == true);
        AutomationProperties.SetItemStatus(panel, Busy ? "Busy" : "");
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Activity => activity,
        Slots.Sources => sources,
        Slots.Actions => actions,
        Slots.Children => children,
        _ => base.Slot(name),
    };

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Links(blocks.Element);
#endif
}

internal sealed class ToolActivityView : WinView<ToolActivityProps>
{
    /// <summary>What passes by while an answer is prepared is small beside it.</summary>
    private const double SmallText = 12;
    private readonly Kit kit;
    private readonly Border edge = new();
    private readonly StackPanel panel = new();
    private readonly Button button = new();
    private readonly StackingPanel line = new() { Horizontal = true, Gap = 8 };
    private readonly BusyMark busy = new(12);
    private readonly TextBlock title = Look.NewText("BodyTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly TextBlock detail = Look.NewText("BodyTextBlockStyle", TextTone.Tertiary, wrap: false);
    private readonly TextBlock thought = Look.NewText("CaptionTextBlockStyle", TextTone.Tertiary, maxLines: 2);
    private readonly IconImage scope;
    private readonly StackPanel sources = new() { Orientation = Orientation.Horizontal };
    private readonly IconImage currentIcon;
    private readonly StackingPanel current = new() { Horizontal = true, Gap = 6 };
    private readonly Border currentHolder = new() { MinHeight = 16 };
    private readonly FontIcon failed = Symbols.NewIcon(SymbolName.Error, 14);
    private readonly FontIcon arrow = Symbols.NewIcon(SymbolName.ChevronDown, 10);
    private readonly Border frame = new() { Margin = new Thickness(24, 2, 0, 6) };
    private readonly PanelSlot children = PanelSlot.Column(6);
    private IconImage? icon;
    private SwingMark? swing;
    private string? currentShown;
    private bool expanded;

    public ToolActivityView(ToolActivityEvents events, Kit kit)
    {
        this.kit = kit;
        scope = new IconImage(kit.Assets, 14, 14);
        currentIcon = new IconImage(kit.Assets, 12, 14);
        AtEnd(() => swing?.Dispose());
        AutomationProperties.SetName(failed, "Failed");
        foreach (FrameworkElement part in new FrameworkElement[] { failed, title, scope.Element, detail, sources, busy.Element, arrow }) Put(part, line.Children.Count);

        button.Content = line;
        button.HorizontalAlignment = HorizontalAlignment.Left;
        button.Click += (_, _) =>
        {
            Expand(!expanded);
            events.Toggle(expanded);
        };
        current.Children.Add(currentIcon.Element);
        current.Children.Add(currentHolder);
        frame.Child = children.Panel;
        children.Changed += () => Expand(expanded);
        panel.Children.Add(button);
        panel.Children.Add(thought);
        panel.Children.Add(current);
        panel.Children.Add(frame);
        edge.Child = panel;
    }

    public override FrameworkElement Element => edge;

    public override bool Grows => true;

    public override void Update(ToolActivityProps props, PropertyChanges changes)
    {
        bool running = props.State == ActivityState.Running;
        bool broken = props.State == ActivityState.Failed;
        Dress(props.Kind, broken);
        title.Text = props.Title;
        bool thinks = props.Kind == ActivityKind.Thought;
        detail.Show(thinks ? null : props.Detail);
        thought.Show(thinks ? props.Detail : null);
        ShowWork(running, props.Kind);
        ShowIcon(props, broken);
        if (changes.Has(nameof(ToolActivityProps.Scope))) scope.Show(props.Scope);
        if (changes.Has(nameof(ToolActivityProps.CurrentIcon))) currentIcon.Show(props.CurrentIcon);
        if (changes.Has(nameof(ToolActivityProps.Sources))) ShowSources(props.Sources);
        ShowCurrent(props.Current);
        failed.Show(broken);
        edge.OpacityTransition ??= new ScalarTransition();
        edge.Opacity = props.Fading == true ? 0.55 : 1;
        bool opens = props.Expanded is not null;
        button.IsHitTestVisible = button.IsTabStop = opens;
        arrow.Show(opens);
        AutomationProperties.SetName(button, props.Detail is null ? props.Title : $"{props.Title}, {props.Detail}");
        Expand(props.Expanded != false);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

    private void Put(FrameworkElement part, int index)
    {
        part.VerticalAlignment = VerticalAlignment.Center;
        line.Children.Insert(index, part);
    }

    /// <summary>What is looked at has a bar in the accent colour, what is cited stands in a capsule, and a step on a surface.</summary>
    private void Dress(ActivityKind? kind, bool broken)
    {
        bool looks = kind == ActivityKind.Look;
        bool step = kind == ActivityKind.Step;
        string ground = kind == ActivityKind.Citing ? "OmnesisActivityBrush" : step && !broken ? "OmnesisChoiceBrush" : "SubtleFillColorTransparentBrush";
        button.Wear("OmnesisLineButtonStyle", ("Background", ground));
        button.CornerRadius = new CornerRadius(kind == ActivityKind.Citing ? 13 : 8);
        (button.Padding, button.Margin) = kind switch
        {
            null => (new Thickness(8, 5, 8, 6), new Thickness(-8, 0, 0, 0)),
            ActivityKind.Citing => (new Thickness(8, 4, 10, 5), default),
            ActivityKind.Step when !broken => (new Thickness(10, 6, 10, 7), default),
            _ => (default, default),
        };
        edge.Wear(null, ("BorderBrush", "OmnesisActivityEdgeBrush"));
        edge.BorderThickness = new Thickness(looks ? 2 : 0, 0, 0, 0);
        edge.Padding = looks ? new Thickness(10, 4, 0, 5) : default;
        line.Gap = kind is null ? 8 : 6;
        current.Margin = kind is null ? new Thickness(24, 0, 0, 4) : new Thickness(0, 3, 0, 0);
        title.Type("BodyTextBlockStyle", step && broken ? TextTone.Warning : step || kind == ActivityKind.Researcher ? null : TextTone.Secondary);
        failed.Wear(null, ("Foreground", step ? "SystemFillColorCautionBrush" : "SystemFillColorCriticalBrush"));
        if (kind is null) return;
        title.FontSize = detail.FontSize = SmallText;
        title.FontWeight = looks || kind == ActivityKind.Thought ? FontWeights.SemiBold : FontWeights.Normal;
        if (looks) detail.FontFamily = Look.Resource<FontFamily>("OmnesisMonospace");
    }

    private void ShowIcon(ToolActivityProps props, bool broken)
    {
        if (icon is null)
        {
            bool small = props.Kind is not null;
            icon = new IconImage(kit.Assets, small ? 13 : 16, small ? 13 : 16, accent: props.Kind is ActivityKind.Look or ActivityKind.Step or ActivityKind.Researcher);
            Put(icon.Element, line.Children.IndexOf(title));
        }

        // A step that failed has the sign of that in place of its own.
        icon.Show(broken && props.Kind == ActivityKind.Step ? null : props.Icon);
    }

    /// <summary>The mark that moves with an answer also moves where it cites or leaves something behind.</summary>
    private void ShowWork(bool running, ActivityKind? kind)
    {
        bool swings = running && kind is ActivityKind.Citing or ActivityKind.Step;
        busy.Show(running && !swings && kind is not (ActivityKind.Thought or ActivityKind.Researcher));
        if (swings && swing is null)
        {
            swing = new SwingMark(18);
            Put(swing.Element, kind == ActivityKind.Citing ? 0 : line.Children.Count);
        }

        swing?.Show(swings);
    }

    private void ShowSources(IReadOnlyList<Icon>? icons)
    {
        sources.Children.Clear();
        sources.Show(icons is { Count: > 0 });
        foreach (Icon source in icons ?? [])
        {
            IconImage image = new(kit.Assets, 14, 14);
            image.Show(source);
            image.Element.Margin = new Thickness(0, 0, -4, 0);
            sources.Children.Add(image.Element);
        }
    }

    private void ShowCurrent(string? text)
    {
        Look.Show(current, text is not null);
        if (text is null || text == currentShown) return;
        currentShown = text;
        TextBlock words = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
        words.Text = text;
        currentHolder.Child = words;
        Motion.Enter(words, y: 10);
    }

    private void Expand(bool open)
    {
        expanded = open;
        Look.Show(frame, open && children.Children.Count > 0);
        arrow.Glyph = Symbols.GlyphOf(open ? SymbolName.ChevronDown : SymbolName.ChevronRight);
        AutomationProperties.SetItemStatus(button, open ? "Expanded" : "Collapsed");
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Part(button, "toggle", title.Text, expanded);
#endif
}

internal sealed class ComposerView : WinView<ComposerProps>
{
    private readonly ComposerEvents events;
    private readonly Kit kit;
    private readonly ContentControl holder = Look.NewHolder();
    private readonly Border frame = new() { CornerRadius = new CornerRadius(16), BorderThickness = new Thickness(1), Padding = new Thickness(8), AllowDrop = true };
    private readonly AttachmentStrip attachments;
    private readonly TextBox box = new() { AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MaxHeight = 220, MinHeight = 36, BorderThickness = new Thickness(0), Padding = new Thickness(8, 7, 8, 7) };
    private readonly StackingPanel recordingLine = new() { Horizontal = true, Gap = 12, MinHeight = 36, Padding = new Thickness(8, 0, 8, 0) };
    private readonly ProgressBar level = new() { Maximum = 1, VerticalAlignment = VerticalAlignment.Center, Width = 240 };
    private readonly TextBlock recordingLabel = Look.NewText("BodyTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly BusyMark transcribing = new();
    private readonly PanelSlot options = PanelSlot.Line(4);
    private readonly Button attach = NewTool(Symbols.GlyphOf(SymbolName.Attach), "Attach Files", "SubtleButtonStyle");
    private readonly Button record = NewTool(Symbols.GlyphOf(SymbolName.Microphone), "Record a Question", "SubtleButtonStyle");
    private readonly Button send = NewTool(Symbols.Up, "Send", "AccentButtonStyle");
    private readonly Button stop = NewTool(Symbols.GlyphOf(SymbolName.Stop), "Stop", "SubtleButtonStyle");
    private ComposerProps? shown;
    private readonly TypedText typed = new();
    private readonly Grid lines = new() { ColumnSpacing = 4, RowSpacing = 4 };
    private bool focused;
    private bool dropping;
    private bool landing;

    public ComposerView(ComposerEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        attachments = new AttachmentStrip(id => new AttachmentChip(id, kit, open: null, events.RemoveAttachment));
        holder.Content = frame;

        // The frame around the field and its commands stands for the field's own.
        SolidColorBrush clear = new(Microsoft.UI.Colors.Transparent);
        foreach (string state in new[] { "", "PointerOver", "Focused", "Disabled" }) box.Resources[$"TextControlBackground{state}"] = clear;
        box.Resources["TextControlBorderThemeThicknessFocused"] = new Thickness(0);
        box.Resources["TextControlBorderThemeThickness"] = new Thickness(0);
        ScrollViewer.SetVerticalScrollBarVisibility(box, ScrollBarVisibility.Auto);
        box.TextChanged += (_, _) =>
        {
            ShowReady();
            TakeText();
        };
        box.PreviewKeyDown += (_, key) =>
        {
            if (key.Key != VirtualKey.Enter || Keys.IsDown(VirtualKey.Shift)) return;
            key.Handled = true;
            Submit();
        };
        box.Paste += Paste;
        box.GotFocus += (_, _) => Focused(true);
        box.LostFocus += (_, _) => Focused(false);

        AutomationProperties.SetName(level, "Loudness");
        recordingLabel.VerticalAlignment = VerticalAlignment.Center;
        recordingLine.Children.Add(transcribing.Element);
        recordingLine.Children.Add(recordingLabel);
        recordingLine.Children.Add(level);

        attach.Click += (_, _) => events.Attach();
        record.Click += (_, _) => events.Record();
        send.Click += (_, _) => Submit();
        stop.Click += (_, _) => events.Stop();
        foreach (GridLength width in new[] { GridLength.Auto, GridLength.Auto, new GridLength(1, GridUnitType.Star), GridLength.Auto, GridLength.Auto, GridLength.Auto })
        {
            lines.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
        }

        for (int row = 0; row < 3; row++) lines.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        options.Panel.HorizontalAlignment = HorizontalAlignment.Left;
        Grid.SetColumnSpan(attachments.Element, lines.ColumnDefinitions.Count);
        lines.Children.Add(attachments.Element);
        foreach (FrameworkElement part in new FrameworkElement[] { attach, options.Panel, box, recordingLine, record, send, stop }) lines.Children.Add(part);
        Arrange();
        frame.Child = lines;
        frame.DragOver += (_, drag) =>
        {
            if (!TakesFiles || !drag.DataView.Contains(StandardDataFormats.StorageItems)) return;
            drag.AcceptedOperation = DataPackageOperation.Copy;
            Dropping(true);
        };
        frame.DragLeave += (_, _) => Dropping(false);
        frame.Drop += async (_, drop) =>
        {
            Dropping(false);
            if (TakesFiles) Send(await drop.DataView.GetStorageItemsAsync());
        };
        // A click beside the text still means the text.
        frame.Tapped += (_, tap) =>
        {
            if (tap.OriginalSource is Border or Panel) box.Focus(FocusState.Pointer);
        };
        Outline();
        kit.RecordingLevel += ShowLevel;
        AtEnd(() => kit.RecordingLevel -= ShowLevel);
    }

    public override FrameworkElement Element => holder;

    public override bool Grows => true;

    private string Text => box.Text.Replace("\r\n", "\n").Replace('\r', '\n');

    private bool TakesFiles => shown?.CanAttach == true && shown.Disabled != true && events.HasFiles;

    public override void Update(ComposerProps props, PropertyChanges changes)
    {
        shown = props;
        if (typed.Show(props.Value, Text) is { } text)
        {
            int caret = box.SelectionStart;
            bool atEnd = caret == box.Text.Length;
            box.Text = text;
            box.SelectionStart = atEnd ? box.Text.Length : Math.Min(caret, box.Text.Length);
        }

        box.PlaceholderText = props.Placeholder;
        AutomationProperties.SetName(box, props.Placeholder);
        attachments.Show(props.Attachments);
        attach.Show(props.CanAttach == true);

        bool recording = props.Recording == true;
        bool hearing = props.Transcribing == true;
        box.Show(!recording && !hearing);
        Look.Show(recordingLine, recording || hearing);
        recordingLabel.Text = hearing ? "Writing down what you said…" : "Listening…";
        transcribing.Show(hearing);
        Look.Show(level, recording);
        if (!recording) level.Value = 0;
        record.Show(props.CanRecord == true || recording);
        record.IsEnabled = !hearing;
        record.Content = Symbols.NewIcon(recording ? SymbolName.Stop : SymbolName.Microphone);
        Describe(record, recording ? "Finish Recording" : "Record a Question");
        record.Wear(recording ? "OmnesisDestructiveButtonStyle" : "SubtleButtonStyle");

        holder.IsEnabled = props.Disabled != true;
        stop.Show(props.Sending == true);
        Describe(send, props.Sending == true ? "Send After This Answer" : "Send");
        ShowReady();
        if (changes.Has(nameof(ComposerProps.Focus)) && props.Focus is not null) box.FocusWhenShown();
    }

    protected override ISlot Slot(string name) => name == Slots.Options ? options : base.Slot(name);

    private static Button NewTool(string glyph, string name, string style)
    {
        Button button = new() { Content = Symbols.NewIcon(glyph), Width = 32, Height = 32, Padding = new Thickness(0), VerticalAlignment = VerticalAlignment.Center };
        button.Wear(style);
        Describe(button, name);
        return button;
    }

    private static void Describe(Button button, string name)
    {
        AutomationProperties.SetName(button, name);
        ToolTipService.SetToolTip(button, name);
    }

    /// <summary>One line below a conversation. On the start page the text has a line above its commands.</summary>
    private void Arrange()
    {
        FrameworkElement?[] line = [attach, options.Panel, landing ? null : box, record, send, stop];
        for (int column = 0; column < line.Length; column++)
        {
            if (line[column] is not { } part) continue;
            Grid.SetColumn(part, column);
            Grid.SetRow(part, landing ? 2 : 1);
            if (part != box) part.VerticalAlignment = VerticalAlignment.Bottom;
        }

        foreach (FrameworkElement text in new FrameworkElement[] { box, recordingLine })
        {
            Grid.SetRow(text, 1);
            Grid.SetColumn(text, landing ? 0 : 2);
            Grid.SetColumnSpan(text, landing ? lines.ColumnDefinitions.Count : 1);
        }

        foreach (Button tool in new[] { attach, record, send, stop }) tool.Margin = new Thickness(0, 0, 0, landing ? 0 : 2);
    }

    /// <summary>Gives the field the shape and the colours of the start page.</summary>
    public void OnLanding()
    {
        landing = true;
        Arrange();
        Outline();
    }

    private void Focused(bool next)
    {
        focused = next;
        Outline();
    }

    private void Dropping(bool next)
    {
        dropping = next;
        Outline();
    }

    private void Outline() => frame.Wear(null,
        ("Background", landing ? "OmnesisLandingComposerBrush" : "SolidBackgroundFillColorQuarternaryBrush"),
        ("BorderBrush", focused || dropping ? "OmnesisAccentEdgeBrush" : landing ? "OmnesisLandingComposerBorderBrush" : "OmnesisComposerBorderBrush"));

    private async void Paste(object sender, TextControlPasteEventArgs paste)
    {
        DataPackageView data = Clipboard.GetContent();
        if (!TakesFiles) return;
        if (data.Contains(StandardDataFormats.StorageItems))
        {
            paste.Handled = true;
            Send(await data.GetStorageItemsAsync());
            return;
        }

        if (data.Contains(StandardDataFormats.Text) || !data.Contains(StandardDataFormats.Bitmap)) return;
        paste.Handled = true;
        string path = kit.ScratchFile("Pasted picture", "png");
        await SavePicture(await data.GetBitmapAsync(), path);
        events.Files([path]);
    }

    private static async Task SavePicture(RandomAccessStreamReference picture, string path)
    {
        using IRandomAccessStreamWithContentType source = await picture.OpenReadAsync();
        BitmapDecoder decoder = await BitmapDecoder.CreateAsync(source);
        using SoftwareBitmap bitmap = await decoder.GetSoftwareBitmapAsync();
        using FileStream file = File.Create(path);
        using IRandomAccessStream target = file.AsRandomAccessStream();
        BitmapEncoder encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, target);
        encoder.SetSoftwareBitmap(bitmap);
        await encoder.FlushAsync();
    }

    private void Send(IReadOnlyList<IStorageItem> items)
    {
        string[] paths = [.. items.OfType<StorageFile>().Select(item => item.Path).Where(path => path.Length > 0)];
        if (paths.Length > 0) events.Files(paths);
    }

    private void Submit()
    {
        if (!CanSubmit()) return;
        // The field reports a change a little later than the key that made it, which can be after this one.
        TakeText();
        events.Submit(typed.Agreed);
    }

    private void TakeText()
    {
        if (typed.Take(Text)) events.Change(typed.Agreed);
    }

    private bool CanSubmit() =>
        shown is { Disabled: not true, Recording: not true, Transcribing: not true }
        && (shown.Sending != true || shown.FollowUps == true)
        && (Text.Trim().Length > 0 || shown.Attachments is { Count: > 0 });

    private void ShowReady()
    {
        send.IsEnabled = CanSubmit();
        send.Show(shown?.Sending != true || CanSubmit());
    }

    private void ShowLevel(double loudness) => level.Value = Math.Clamp(loudness, 0, 1);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
    [
        .. Stage.Part(box, "text", null),
        .. Stage.Part(attach, "attach", null),
        .. Stage.Part(record, "record", null, shown?.Recording == true),
        .. Stage.Part(send, "send", null),
        .. Stage.Part(stop, "stop", null),
        .. attachments.Chips.SelectMany(chip => Stage.Part(chip.RemoveButton!, $"remove:{chip.Id}", null)),
    ];
#endif
}
