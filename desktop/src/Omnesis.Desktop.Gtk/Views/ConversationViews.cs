// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class TranscriptView : GtkView<TranscriptProps>
{
    private const int Width = 716;
    private const double Slack = 24;
    private readonly Gtk.Overlay overlay = Gtk.Overlay.New();
    private readonly Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
    private readonly Gtk.Viewport viewport;
    private readonly Gtk.Adjustment adjustment;
    private readonly Gtk.Button jump = Gtk.Button.New();
    private readonly BoxSlot messages = new(Gtk.Box.New(Gtk.Orientation.Vertical, 20), hideWhenEmpty: false);
    private readonly CustomSlot children;
    private readonly EdgeWatcher start;
    private bool follows = true;
    private bool opening;
    private bool atAnswer;
    private bool moving;
    private bool resized;
    private bool grewAbove;
    private double length;

    public TranscriptView(TranscriptEvents events, Kit kit)
    {
        messages.Box.AddCssClass("omn-transcript");
        Adw.Clamp clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(Width);
        clamp.SetTighteningThreshold(Width);
        clamp.SetChild(messages.Box);
        viewport = Gtk.Viewport.New(null, null);
        viewport.SetChild(clamp);
        viewport.SetScrollToFocus(false);
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);
        scroller.SetChild(viewport);
        adjustment = scroller.GetVadjustment();
        adjustment.OnChanged += (_, _) => Resized();
        adjustment.OnValueChanged += (_, _) => Scrolled();
        start = new EdgeWatcher(() => events.HasReachStart && !opening, events.ReachStart, atStart: true);
        start.Watch(adjustment);

        jump.ShowIcon("go-bottom-symbolic");
        jump.SetTooltipText("Jump to the Latest Message");
        jump.AddCssClass("circular");
        jump.AddCssClass("omn-standard");
        jump.SetHalign(Gtk.Align.End);
        jump.SetValign(Gtk.Align.End);
        jump.SetMarginEnd(18);
        jump.SetMarginBottom(12);
        jump.SetVisible(false);
        jump.OnClicked += (_, _) =>
        {
            follows = true;
            MoveTo(adjustment.GetUpper());
        };
        overlay.SetChild(scroller);
        overlay.AddOverlay(jump);

        children = new CustomSlot(
            (index, child) =>
            {
                if (index < messages.Children.Count) grewAbove = true;
                // What the owner just wrote is where they are reading.
                else if (child is UserMessageView && !opening) follows = true;
                messages.Insert(index, child);
                if (opening) kit.AfterPatch(Settle);
            },
            (index, child) => messages.Remove(index, child),
            (from, to, child) => messages.Move(from, to, child));

        void FollowKeyboard(GObject.Object sender, GObject.Object.NotifySignalArgs change)
        {
            // The keyboard moves the page to what it focuses. A click inside a long answer must not.
            if (change.Pspec.GetName() == "focus-visible") viewport.SetScrollToFocus(kit.Window.GetFocusVisible());
        }

        void PlaceAgain(Gdk.FrameClock clock, EventArgs layout)
        {
            if (!resized) return;
            resized = false;
            viewport.QueueAllocate();
            jump.SetVisible(!AtEnd());
        }

        // Every window lays itself out on this signal from the time it is realized, so this comes after it.
        Gdk.FrameClock? clock = null;
        overlay.OnMap += (_, _) =>
        {
            clock = overlay.GetFrameClock();
            if (clock is not null) clock.OnLayout += PlaceAgain;
        };
        overlay.OnUnmap += (_, _) =>
        {
            if (clock is not null) clock.OnLayout -= PlaceAgain;
            clock = null;
        };

        kit.Window.OnNotify += FollowKeyboard;
        AtEnd(() => kit.Window.OnNotify -= FollowKeyboard);
    }

    public override Gtk.Widget Widget => overlay;

    public override void Update(TranscriptProps props, PropertyChanges changes)
    {
        if (!changes.Has(nameof(TranscriptProps.Conversation))) return;
        opening = true;
        atAnswer = props.AtAnswer == true;
        follows = false;
        jump.SetVisible(false);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

    /// <summary>
    /// A conversation opens at the start of an answer that is still to be read, and otherwise at its
    /// end. It stays invisible for the frame it takes to find that place.
    /// </summary>
    private void Settle()
    {
        if (!opening || !messages.Children.Any(child => child is UserMessageView or AnswerView)) return;
        AnswerView? answer = atAnswer ? messages.Children.OfType<AnswerView>().LastOrDefault(child => !child.Busy) : null;
        messages.Box.SetOpacity(0);
        int frames = 0;
        messages.Box.AddTickCallback((_, _) =>
        {
            if (++frames < 2) return true;
            opening = false;
            messages.Box.SetOpacity(1);
            follows = answer is null;
            double place = adjustment.GetUpper();
            if (answer is not null)
            {
                answer.Widget.ComputeBounds(viewport.GetChild()!, out Graphene.Rect bounds);
                place = bounds.GetY() - Slack;
            }

            MoveTo(place);
            Scrolled();
            start.Check();
            return false;
        });
    }

    /// <summary>
    /// GTK reports a new length while it places the content, at the position from before. It places
    /// everything again before it draws when asked to between the two, so the text never jumps.
    /// </summary>
    private void Resized()
    {
        double grown = adjustment.GetUpper() - length;
        length = adjustment.GetUpper();
        if (opening) return;
        if (follows) MoveTo(length);
        else if (grewAbove && grown > 0) MoveTo(adjustment.GetValue() + grown);
        if (grown != 0) grewAbove = false;
        resized = true;
    }

    private void Scrolled()
    {
        if (moving || opening) return;
        follows = AtEnd();
        jump.SetVisible(!follows);
    }

    private bool AtEnd() => adjustment.GetUpper() - adjustment.GetPageSize() - adjustment.GetValue() < Slack;

    private void MoveTo(double value)
    {
        moving = true;
        adjustment.SetValue(value);
        moving = false;
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Automation.Geometry.Part(jump, "jump", null, false);
#endif
}

/// <summary>A file on a message: its picture or icon, its name and what is wrong with it.</summary>
internal sealed class AttachmentChip : IDisposable
{
    private readonly Kit kit;
    private readonly IconImage icon;
    private readonly Gtk.Overlay frame = Gtk.Overlay.New();
    private readonly Gtk.Picture preview = Gtk.Picture.New();
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Label error = Gtk.Label.New(null);
    private readonly BusyMark busy = new();
    private readonly Gtk.Button main = Gtk.Button.New();

    public AttachmentChip(string id, Kit kit, Action<string>? open, Action<string>? remove)
    {
        Id = id;
        this.kit = kit;
        icon = new IconImage(kit.Assets, kit.Appearance, 16, 20);
        preview.SetContentFit(Gtk.ContentFit.Cover);
        // An overlay does not ask for the picture's own size.
        frame.SetSizeRequest(36, 36);
        frame.AddOverlay(preview);
        frame.SetOverflow(Gtk.Overflow.Hidden);
        frame.AddCssClass("omn-attachment-preview");
        title.SetEllipsize(Pango.EllipsizeMode.Middle);
        title.SetMaxWidthChars(24);
        title.SetXalign(0);
        error.SetXalign(0);
        error.AddCssClass("caption");
        error.AddCssClass("error");
        Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        words.SetValign(Gtk.Align.Center);
        words.Append(title);
        words.Append(error);
        Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        content.Append(frame);
        content.Append(icon.Widget);
        content.Append(busy.Widget);
        content.Append(words);
        main.SetChild(content);
        main.SetCanTarget(open is not null);
        main.SetFocusable(open is not null);
        main.OnClicked += (_, _) => open?.Invoke(id);
        Widget.AddCssClass("omn-attachment");
        Widget.Append(main);
        if (remove is null) return;
        RemoveButton = ThemeIcons.Button("window-close-symbolic");
        RemoveButton.OnClicked += (_, _) => remove(id);
        Widget.AddCssClass("removable");
        Widget.Append(RemoveButton);
    }

    public string Id { get; }

    public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);

    public Gtk.Button MainButton => main;

    public Gtk.Button? RemoveButton { get; }

    public void Show(Attachment attachment)
    {
        Gdk.Texture? picture = kit.Assets.Find(attachment.Asset) is { } asset ? Textures.Load(asset, 96) : null;
        bool working = attachment.Busy == true;
        frame.SetVisible(picture is not null && !working);
        preview.SetPaintable(picture);
        icon.Show(picture is null && !working ? attachment.Icon ?? new Icon { Symbol = SymbolName.Document } : null);
        busy.Show(working);
        title.SetText(attachment.Title);
        title.SetTooltipText(attachment.Title);
        error.SetVisible(attachment.Error is not null);
        error.SetText(attachment.Error ?? "");
        Widget.SetClass("failed", attachment.Error is not null);
        main.SetAccessibleLabel(attachment.Error is null ? attachment.Title : $"{attachment.Title}, {attachment.Error}");
        RemoveButton?.SetTooltipText($"Remove {attachment.Title}");
    }

    public void Dispose() => icon.Dispose();
}

/// <summary>The files of a message, kept by their identifiers.</summary>
internal sealed class AttachmentStrip : IDisposable
{
    private readonly Func<string, AttachmentChip> create;
    private readonly List<AttachmentChip> chips = [];

    public AttachmentStrip(Func<string, AttachmentChip> create)
    {
        this.create = create;
        Layout.Attach(Widget);
        Widget.SetVisible(false);
    }

    public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);

    public WrapLayout Layout { get; } = new(6, 6);

    public IReadOnlyList<AttachmentChip> Chips => chips;

    public void Show(IReadOnlyList<Attachment>? attachments)
    {
        IReadOnlyList<Attachment> wanted = attachments ?? [];
        if (!wanted.Select(item => item.Id).SequenceEqual(chips.Select(chip => chip.Id)))
        {
            foreach (AttachmentChip chip in chips) Widget.Remove(chip.Widget);
            Dictionary<string, AttachmentChip> known = chips.ToDictionary(chip => chip.Id);
            chips.Clear();
            foreach (Attachment item in wanted)
            {
                if (!known.Remove(item.Id, out AttachmentChip? chip)) chip = create(item.Id);
                chips.Add(chip);
                Widget.Append(chip.Widget);
            }

            foreach (AttachmentChip gone in known.Values) gone.Dispose();
        }

        foreach ((AttachmentChip chip, Attachment item) in chips.Zip(wanted)) chip.Show(item);
        Widget.SetVisible(wanted.Count > 0);
    }

    public void Dispose() => chips.ForEach(chip => chip.Dispose());
}

internal sealed class UserMessageView : GtkView<UserMessageProps>
{
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 4);
    private readonly Gtk.Label text = Gtk.Label.New(null);
    private readonly Gtk.Label time = Gtk.Label.New(null);
    private readonly AttachmentStrip attachments;
    private readonly MoreButton more;
    private readonly ContextMenu context;

    public UserMessageView(UserMessageEvents events, Kit kit)
    {
        attachments = new AttachmentStrip(id => new AttachmentChip(id, kit, events.HasAttachment ? events.Attachment : null, remove: null));
        attachments.Layout.Justify = 1;
        AtEnd(attachments.Dispose);
        more = new MoreButton(events.Menu);
        more.Widget.AddCssClass("omn-on-hover");
        Gtk.Box bubble = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        bubble.AddCssClass("omn-user-bubble");
        text.SetWrap(true);
        text.SetWrapMode(Pango.WrapMode.WordChar);
        text.SetXalign(0);
        text.SetMaxWidthChars(58);
        text.SetSelectable(true);
        bubble.Append(text);
        Gtk.Box line = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
        line.SetHalign(Gtk.Align.End);
        line.Append(more.Widget);
        line.Append(bubble);
        // The text has its own menu, which is of use only for a selection.
        context = new ContextMenu(bubble, events.Menu, yields: () => text.GetSelectionBounds(out _, out _));
        AtEnd(context.Close);
        time.SetHalign(Gtk.Align.End);
        time.AddCssClass("caption");
        time.AddCssClass("omn-tertiary");
        box.AddCssClass("omn-user-message");
        box.Append(attachments.Widget);
        box.Append(line);
        box.Append(time);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(UserMessageProps props, PropertyChanges changes)
    {
        text.SetText(props.Text);
        text.GetParent()!.SetVisible(props.Text.Length > 0);
        time.SetVisible(props.Time is not null);
        time.SetText(props.Time ?? "");
        box.SetClass("pending", props.Pending == true);
        attachments.Show(props.Attachments);
        if (!changes.Has(nameof(UserMessageProps.Menu))) return;
        more.Show(props.Menu);
        context.Show(props.Menu);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
    [
        .. attachments.Chips.SelectMany(chip => Automation.Geometry.Part(chip.MainButton, $"attachment:{chip.Id}", null, false)),
        .. more.Parts(),
        .. Automation.Geometry.Menu(context),
    ];
#endif
}

internal sealed class AnswerView : GtkView<AnswerProps>
{
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 10);
    private readonly BlockList blocks;
    private readonly SwingMark thinking;
    private readonly BoxSlot activity = new(Gtk.Box.New(Gtk.Orientation.Vertical, 2));
    private readonly BoxSlot sources = new(Gtk.Box.New(Gtk.Orientation.Vertical, 4));
    private readonly BoxSlot actions = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 2));
    private readonly ListSlot children = new(10, hideWhenEmpty: true);

    public AnswerView(AnswerEvents events, Kit kit)
    {
        blocks = new BlockList(kit, events.Link);
        AtEnd(blocks.Dispose);
        thinking = new SwingMark(kit.Appearance);
        AtEnd(thinking.Dispose);
        box.Append(activity.Box);
        box.Append(blocks.Widget);
        box.Append(children.Box);
        box.Append(thinking.Widget);
        box.Append(sources.Box);
        actions.Box.SetHalign(Gtk.Align.End);
        box.Append(actions.Box);
    }

    public override Gtk.Widget Widget => box;

    /// <summary>The answer is still being written.</summary>
    public bool Busy { get; private set; }

    public override void Update(AnswerProps props, PropertyChanges changes)
    {
        Busy = props.Streaming == true || props.Thinking == true;
        blocks.Show(props.Blocks);
        blocks.Widget.SetVisible(props.Blocks.Count > 0);
        thinking.Widget.SetVisible(props.Thinking == true);
        box.SetAccessibleBusy(Busy);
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
    protected override IEnumerable<AutomationPart> Parts() => [.. Automation.Geometry.Links(blocks.Widget)];
#endif
}

internal sealed class ToolActivityView : GtkView<ToolActivityProps>
{
    private static readonly string[] Looks = ["omn-activity-look", "omn-activity-thought", "omn-activity-citing", "omn-activity-step", "omn-activity-researcher"];
    private readonly ToolActivityEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
    private readonly Gtk.Button button = Gtk.Button.New();
    private readonly Gtk.Box line = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
    private readonly IconImage icon;
    private readonly BusyMark busy = new(10);
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Label detail = Gtk.Label.New(null);
    private readonly Gtk.Label thought = Gtk.Label.New(null);
    private readonly IconImage scope;
    private readonly Gtk.Box sources = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly List<IconImage> sourceIcons = [];
    private readonly IconImage currentIcon;
    private readonly Gtk.Box current = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
    private readonly Gtk.Stack currentText = Gtk.Stack.New();
    private string? currentShown;
    private readonly Gtk.Image failed = ThemeIcons.Image("omnesis-failed-circle-symbolic");
    private readonly Gtk.Image arrow = Gtk.Image.New();
    private readonly Gtk.Revealer revealer = Gtk.Revealer.New();
    private readonly ListSlot children = new(6);
    private SwingMark? swing;
    private bool expanded;

    public ToolActivityView(ToolActivityEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        icon = new IconImage(kit.Assets, kit.Appearance, 13, 13);
        scope = new IconImage(kit.Assets, kit.Appearance, 14, 14);
        currentIcon = new IconImage(kit.Assets, kit.Appearance, 12, 14);
        AtEnd(icon.Dispose);
        AtEnd(scope.Dispose);
        AtEnd(currentIcon.Dispose);
        AtEnd(() => swing?.Dispose());
        AtEnd(() => ShowSources(null));
        icon.Widget.AddCssClass("omn-activity-icon");
        currentText.SetTransitionType(Gtk.StackTransitionType.SlideUp);
        currentText.SetTransitionDuration(220);
        currentText.SetHexpand(true);
        currentText.SetOverflow(Gtk.Overflow.Hidden);
        current.AddCssClass("omn-activity-current");
        current.Append(currentIcon.Widget);
        current.Append(currentText);
        failed.AddCssClass("error");
        failed.SetAccessibleLabel("Failed");
        title.AddCssClass("omn-activity-title");
        title.SetXalign(0);
        title.SetEllipsize(Pango.EllipsizeMode.End);
        detail.SetXalign(0);
        detail.SetEllipsize(Pango.EllipsizeMode.End);
        detail.AddCssClass("omn-activity-detail");
        thought.SetXalign(0);
        thought.SetWrap(true);
        thought.SetWrapMode(Pango.WrapMode.WordChar);
        thought.SetLines(2);
        thought.SetEllipsize(Pango.EllipsizeMode.Start);
        thought.AddCssClass("omn-activity-detail");
        foreach (Gtk.Widget part in new[] { icon.Widget, title, scope.Widget, detail, sources, failed, busy.Widget, arrow }) line.Append(part);
        button.SetChild(line);
        button.SetHalign(Gtk.Align.Start);
        button.AddCssClass("flat");
        button.AddCssClass("omn-activity");
        button.OnClicked += (_, _) =>
        {
            Expand(!expanded);
            events.Toggle(expanded);
        };
        children.Box.AddCssClass("omn-activity-children");
        revealer.SetChild(children.Box);
        box.Append(button);
        box.Append(thought);
        box.Append(current);
        box.Append(revealer);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(ToolActivityProps props, PropertyChanges changes)
    {
        bool running = props.State == ActivityState.Running;
        bool broken = props.State == ActivityState.Failed;
        box.SetOneClass(Looks, props.Kind is { } kind ? Looks[(int)kind] : null);
        box.SetClass("failed", broken);
        title.SetText(props.Title);
        bool thinks = props.Kind == ActivityKind.Thought;
        detail.SetVisible(props.Detail is not null && !thinks);
        detail.SetText(props.Detail ?? "");
        thought.SetVisible(props.Detail is not null && thinks);
        thought.SetText(props.Detail ?? "");
        ShowWork(running, props.Kind);
        icon.Show(props.Icon);
        if (changes.Has(nameof(ToolActivityProps.Scope))) scope.Show(props.Scope);
        if (changes.Has(nameof(ToolActivityProps.CurrentIcon))) currentIcon.Show(props.CurrentIcon);
        if (changes.Has(nameof(ToolActivityProps.Sources))) ShowSources(props.Sources);
        ShowCurrent(props.Current);
        // A step that failed says so with its own icon and colour.
        failed.SetVisible(broken && props.Kind != ActivityKind.Step);
        box.SetClass("fading", props.Fading == true);
        bool opens = props.Expanded is not null;
        button.SetCanTarget(opens);
        button.SetFocusable(opens);
        arrow.SetVisible(opens);
        Expand(props.Expanded != false);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

    /// <summary>The mark that moves with an answer also moves where it cites or leaves something behind.</summary>
    private void ShowWork(bool running, ActivityKind? kind)
    {
        bool swings = running && kind is ActivityKind.Citing or ActivityKind.Step;
        busy.Show(running && !swings && kind is not (ActivityKind.Thought or ActivityKind.Researcher));
        if (swings && swing is null)
        {
            swing = new SwingMark(kit.Appearance, 18);
            if (kind == ActivityKind.Citing) line.Prepend(swing.Widget);
            else line.Append(swing.Widget);
        }

        swing?.Widget.SetVisible(swings);
    }

    private void ShowSources(IReadOnlyList<Icon>? icons)
    {
        foreach (IconImage known in sourceIcons)
        {
            sources.Remove(known.Widget);
            known.Dispose();
        }

        sourceIcons.Clear();
        sources.SetVisible(icons is { Count: > 0 });
        foreach (Icon source in icons ?? [])
        {
            IconImage image = new(kit.Assets, kit.Appearance, 14, 14);
            image.Show(source);
            image.Widget.AddCssClass("omn-overlapping");
            sources.Append(image.Widget);
            sourceIcons.Add(image);
        }
    }

    private void ShowCurrent(string? text)
    {
        current.SetVisible(text is not null);
        if (text is null || text == currentShown) return;
        currentShown = text;
        Gtk.Widget? last = currentText.GetVisibleChild();
        // Only the line that slides away and the one that takes its place are needed.
        for (Gtk.Widget? child = currentText.GetFirstChild(); child is not null;)
        {
            Gtk.Widget? next = child.GetNextSibling();
            if (child != last) currentText.Remove(child);
            child = next;
        }

        Gtk.Label label = Gtk.Label.New(text);
        label.SetXalign(0);
        label.SetEllipsize(Pango.EllipsizeMode.End);
        currentText.AddChild(label);
        currentText.SetVisibleChild(label);
    }

    private void Expand(bool open)
    {
        expanded = open;
        revealer.SetRevealChild(open);
        arrow.ShowIcon(open ? "pan-down-symbolic" : "pan-end-symbolic");
        button.SetAccessibleExpanded(open);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Automation.Geometry.Part(button, "toggle", title.GetText(), expanded);
#endif
}

internal sealed class ComposerView : GtkView<ComposerProps>
{
    private readonly ComposerEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
    private readonly AttachmentStrip attachments;
    private readonly Gtk.Stack stack = Gtk.Stack.New();
    private readonly Gtk.TextView view = Gtk.TextView.New();
    private readonly Gtk.Label placeholder = Gtk.Label.New(null);
    private readonly Gtk.LevelBar level = Gtk.LevelBar.New();
    private readonly Gtk.Label recordingLabel = Gtk.Label.New(null);
    private readonly BusyMark transcribing = new();
    private readonly Gtk.Button attach = ThemeIcons.Button("mail-attachment-symbolic");
    private readonly BoxSlot options = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 4));
    private readonly Gtk.Button record = ThemeIcons.Button("audio-input-microphone-symbolic");
    private readonly Gtk.Button send = ThemeIcons.Button("omnesis-send-symbolic");
    private readonly Gtk.Button stop = ThemeIcons.Button("media-playback-stop-symbolic");
    private readonly Gtk.Box tools = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
    private ComposerProps? shown;
    private bool updating;
    private bool landing;

    public ComposerView(ComposerEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        attachments = new AttachmentStrip(id => new AttachmentChip(id, kit, open: null, events.RemoveAttachment));
        AtEnd(attachments.Dispose);
        box.AddCssClass("omn-composer");
        box.Append(attachments.Widget);
        stack.SetVhomogeneous(false);
        stack.AddNamed(NewTextArea(), "text");
        stack.AddNamed(NewRecordingArea(), "recording");

        attach.SetTooltipText("Attach Files");
        attach.OnClicked += (_, _) => events.Attach();
        record.OnClicked += (_, _) => events.Record();
        // The whole box is the field: a press beside its text and its buttons starts writing.
        Gtk.GestureClick press = Gtk.GestureClick.New();
        press.OnReleased += (_, _) =>
        {
            if (stack.GetVisibleChildName() == "text") view.GrabFocus();
        };
        box.AddController(press);
        send.SetTooltipText("Send");
        send.AddCssClass("suggested-action");
        send.OnClicked += (_, _) => Submit();
        stop.SetTooltipText("Stop");
        stop.OnClicked += (_, _) => events.Stop();
        foreach (Gtk.Button button in new[] { attach, record, send, stop })
        {
            button.AddCssClass("omn-composer-button");
            button.SetValign(Gtk.Align.End);
        }

        foreach (Gtk.Button quiet in new[] { attach, record, stop }) quiet.AddCssClass("flat");
        options.Box.SetValign(Gtk.Align.End);
        stack.SetHexpand(true);
        tools.Append(attach);
        tools.Append(options.Box);
        tools.Append(stack);
        tools.Append(record);
        tools.Append(send);
        tools.Append(stop);
        box.Append(tools);

        Gtk.DropTarget drop = Gtk.DropTarget.New(Gdk.FileList.GetGType(), Gdk.DragAction.Copy);
        drop.OnAccept += (_, _) => TakesFiles;
        drop.OnEnter += (_, _) =>
        {
            box.AddCssClass("omn-drop");
            return Gdk.DragAction.Copy;
        };
        drop.OnLeave += (_, _) => box.RemoveCssClass("omn-drop");
        drop.OnDrop += (_, dropped) =>
        {
            box.RemoveCssClass("omn-drop");
            List<string> paths = Native.PathsOf(dropped.Value);
            if (paths.Count > 0) events.Files(paths);
            return paths.Count > 0;
        };
        box.AddController(drop);
        kit.RecordingLevel += ShowLevel;
        AtEnd(() => kit.RecordingLevel -= ShowLevel);
    }

    public override Gtk.Widget Widget => box;

    /// <summary>One line below a conversation. On the start page the text has a line above its commands.</summary>
    public void OnLanding()
    {
        if (landing) return;
        landing = true;
        Gtk.Box space = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        space.SetHexpand(true);
        tools.InsertChildAfter(space, stack);
        tools.Remove(stack);
        box.InsertChildAfter(stack, attachments.Widget);
    }

    private bool TakesFiles => shown?.CanAttach == true && shown.Disabled != true && events.HasFiles;

    public override void Update(ComposerProps props, PropertyChanges changes)
    {
        shown = props;
        updating = true;
        view.GetBuffer().Replace(props.Value);
        updating = false;
        placeholder.SetText(props.Placeholder);
        view.SetAccessibleLabel(props.Placeholder);
        attachments.Show(props.Attachments);
        attach.SetVisible(props.CanAttach == true);

        bool recording = props.Recording == true;
        bool hearing = props.Transcribing == true;
        stack.SetVisibleChildName(recording || hearing ? "recording" : "text");
        recordingLabel.SetText(hearing ? "Writing down what you said…" : "Listening…");
        transcribing.Show(hearing);
        level.SetVisible(recording);
        if (!recording) level.SetValue(0);
        record.SetVisible(props.CanRecord == true || recording);
        record.SetSensitive(!hearing);
        record.ShowIcon(recording ? "media-playback-stop-symbolic" : "audio-input-microphone-symbolic");
        record.SetTooltipText(recording ? "Finish Recording" : "Record a Question");
        record.SetClass("omn-recording", recording);

        box.SetSensitive(props.Disabled != true);
        stop.SetVisible(props.Sending == true);
        send.SetTooltipText(props.Sending == true ? "Send After This Answer" : "Send");
        ShowReady();
        if (changes.Has(nameof(ComposerProps.Focus)) && props.Focus is not null) Focus.WhenShown(view, () => view.GrabFocus());
    }

    protected override ISlot Slot(string name) => name == Slots.Options ? options : base.Slot(name);

    private Gtk.Overlay NewTextArea()
    {
        view.SetWrapMode(Gtk.WrapMode.WordChar);
        view.SetAcceptsTab(false);
        view.AddCssClass("omn-composer-text");
        view.SetTopMargin(7);
        view.SetBottomMargin(7);
        view.SetLeftMargin(8);
        view.SetRightMargin(8);
        placeholder.SetXalign(0);
        placeholder.SetYalign(0);
        placeholder.SetCanTarget(false);
        placeholder.SetEllipsize(Pango.EllipsizeMode.End);
        placeholder.AddCssClass("dim-label");
        view.GetBuffer().OnChanged += (_, _) =>
        {
            ShowReady();
            if (!updating) events.Change(view.GetBuffer().Read());
        };
        Gtk.EventControllerKey keys = Gtk.EventControllerKey.New();
        keys.SetPropagationPhase(Gtk.PropagationPhase.Capture);
        keys.OnKeyPressed += (_, key) => Pressed(keys, key.Keyval, key.State);
        view.AddController(keys);

        Gtk.Overlay overlay = Gtk.Overlay.New();
        overlay.SetChild(TextLayout.Scroll(view, minimumHeight: -1, maximumHeight: 220));
        overlay.AddOverlay(placeholder);
        return overlay;
    }

    private Gtk.Box NewRecordingArea()
    {
        level.SetHexpand(true);
        level.SetValign(Gtk.Align.Center);
        level.SetAccessibleLabel("Loudness");
        // The bar would otherwise turn yellow and red like a battery's.
        foreach (string offset in new[] { "low", "high", "full" }) level.RemoveOffsetValue(offset);
        Gtk.Box line = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        line.AddCssClass("omn-composer-recording");
        line.Append(transcribing.Widget);
        line.Append(recordingLabel);
        line.Append(level);
        return line;
    }

    private bool Pressed(Gtk.EventControllerKey keys, uint key, Gdk.ModifierType state)
    {
        bool control = state.HasFlag(Gdk.ModifierType.ControlMask);
        if (key is Gdk.Constants.KEY_Return or Gdk.Constants.KEY_KP_Enter or Gdk.Constants.KEY_ISO_Enter)
        {
            if (state.HasFlag(Gdk.ModifierType.ShiftMask)) return false;
            // Enter first accepts what an input method is composing.
            if (keys.GetCurrentEvent() is { } pressed && view.ImContextFilterKeypress(pressed)) return true;
            Submit();
            return true;
        }

        if (key is Gdk.Constants.KEY_v or Gdk.Constants.KEY_V && control && TakesFiles) return PasteFiles();
        return false;
    }

    private bool PasteFiles()
    {
        Gdk.Clipboard clipboard = view.GetClipboard();
        Gdk.ContentFormats formats = clipboard.GetFormats();
        if (formats.ContainGtype(Gdk.FileList.GetGType()) || formats.ContainMimeType("text/uri-list"))
        {
            Native.ReadFiles(clipboard, events.Files);
            return true;
        }

        if (formats.ContainMimeType("text/plain") || formats.ContainMimeType("text/plain;charset=utf-8")) return false;
        if (!formats.ContainGtype(Gdk.Texture.GetGType()) && !formats.ContainMimeType("image/png")) return false;
        string path = kit.ScratchFile("Pasted picture", "png");
        Native.SavePicture(clipboard, path, () => events.Files([path]));
        return true;
    }

    private void Submit()
    {
        if (CanSubmit()) events.Submit(view.GetBuffer().Read());
    }

    private bool CanSubmit() =>
        shown is { Disabled: not true, Recording: not true, Transcribing: not true }
        && (shown.Sending != true || shown.FollowUps == true)
        && (view.GetBuffer().Read().Trim().Length > 0 || shown.Attachments is { Count: > 0 });

    private void ShowReady()
    {
        placeholder.SetVisible(view.GetBuffer().GetCharCount() == 0);
        send.SetSensitive(CanSubmit());
        send.SetVisible(shown?.Sending != true || CanSubmit());
    }

    private void ShowLevel(double value) => level.SetValue(Math.Clamp(value, 0, 1));

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
    [
        .. Automation.Geometry.Part(stack, "text", null, false),
        .. Automation.Geometry.Part(attach, "attach", null, false),
        .. Automation.Geometry.Part(record, "record", null, shown?.Recording == true),
        .. Automation.Geometry.Part(send, "send", null, false),
        .. Automation.Geometry.Part(stop, "stop", null, false),
        .. attachments.Chips.SelectMany(chip => Automation.Geometry.Part(chip.RemoveButton!, $"remove:{chip.Id}", null, false)),
    ];
#endif
}
