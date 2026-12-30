// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>What an answer used, in order, on one line in the colours of the sources.</summary>
internal sealed class TrailView : GtkView<TrailProps>
{
    private readonly Kit kit;
    private readonly BoxSlot items;

    public TrailView(Kit kit)
    {
        this.kit = kit;
        items = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Vertical, 0), hideWhenEmpty: false)
        {
            Placing = child =>
            {
                ((TrailItemView)child).LineChanged = Arrange;
                kit.AfterPatch(Arrange);
            },
        };
    }

    public override Gtk.Widget Widget => items.Box;

    public override void Update(TrailProps props, PropertyChanges changes) => items.Box.SetAccessibleLabel(props.Label);

    protected override ISlot Slot(string name)
    {
        if (name != Slots.Children) return base.Slot(name);
        kit.AfterPatch(Arrange);
        return items;
    }

    private void Arrange()
    {
        TrailItemView[] all = [.. items.Children.Cast<TrailItemView>()];
        for (int index = 0; index < all.Length; index++)
        {
            all[index].Join(index == 0 ? null : all[index - 1], index == all.Length - 1 ? null : all[index + 1]);
        }
    }
}

/// <summary>A card beside the icon of its source, which stands on the line.</summary>
internal sealed class TrailItemView : GtkView<TrailItemProps>
{
    private const int IconSide = 15;
    private const int SquareSide = 19;
    /// <summary>Where the middle of the icon lies: beside the first line of the title.</summary>
    private const int IconMiddle = 15;
    private readonly TrailItemEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private readonly Gtk.Box heading = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.Label headingText = Gtk.Label.New(null);
    private readonly TrailLine headingLine;
    private readonly TrailLine line;
    private readonly IconImage icon;
    private readonly IconImage kind;
    private readonly Gtk.Button button = Gtk.Button.New();
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Label subtitle = Gtk.Label.New(null);
    private readonly BoxSlot actions = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 2));
    private readonly BoxSlot children = new(Gtk.Box.New(Gtk.Orientation.Vertical, 8));
    private string? color;

    public TrailItemView(TrailItemEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        icon = new IconImage(kit.Assets, kit.Appearance, IconSide, IconSide);
        kind = new IconImage(kit.Assets, kit.Appearance, 12, 12);
        headingLine = new TrailLine(kit.Appearance, null);
        line = new TrailLine(kit.Appearance, (IconMiddle - 11, IconMiddle + 11));
        AtEnd(icon.Dispose);
        AtEnd(kind.Dispose);
        AtEnd(headingLine.Dispose);
        AtEnd(line.Dispose);

        headingText.SetXalign(0);
        headingText.AccessibleRole = Gtk.AccessibleRole.Heading;
        heading.AddCssClass("omn-trail-heading");
        heading.Append(headingLine.Widget);
        heading.Append(headingText);

        Gtk.Overlay rail = Gtk.Overlay.New();
        rail.SetChild(line.Widget);
        Gtk.CenterBox place = Gtk.CenterBox.New();
        place.SetOrientation(Gtk.Orientation.Vertical);
        place.SetCenterWidget(icon.Widget);
        place.SetSizeRequest(-1, 2 * IconMiddle);
        place.SetValign(Gtk.Align.Start);
        rail.AddOverlay(place);

        title.SetXalign(0);
        title.SetWrap(true);
        title.SetWrapMode(Pango.WrapMode.WordChar);
        title.SetLines(2);
        title.SetEllipsize(Pango.EllipsizeMode.End);
        kind.Widget.SetValign(Gtk.Align.Start);
        kind.Widget.AddCssClass("omn-trail-kind");
        Gtk.Box named = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        named.Append(kind.Widget);
        named.Append(title);
        button.SetChild(named);
        button.AddCssClass("flat");
        button.AddCssClass("omn-trail-title");
        button.OnClicked += (_, _) => events.Activate();
        actions.Box.AddCssClass("omn-trail-actions");
        actions.Box.SetValign(Gtk.Align.Start);
        Gtk.Box first = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
        first.Append(button);
        first.Append(actions.Box);

        subtitle.SetXalign(0);
        subtitle.SetWrap(true);
        subtitle.AddCssClass("omn-trail-small");
        children.Box.AddCssClass("omn-trail-small");
        Gtk.Box card = Gtk.Box.New(Gtk.Orientation.Vertical, 3);
        card.AddCssClass("omn-trail-card");
        card.SetHexpand(true);
        card.Append(first);
        card.Append(subtitle);
        card.Append(children.Box);

        Gtk.Box row = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        row.SetVexpand(false);
        row.Append(rail);
        row.Append(card);
        box.Append(heading);
        box.Append(row);
    }

    public override Gtk.Widget Widget => box;

    public Action? LineChanged { get; set; }

    private string? Group { get; set; }

    /// <summary>Shows the day where it changes, and carries the line on to the next item.</summary>
    public void Join(TrailItemView? before, TrailItemView? after)
    {
        bool starts = Group is not null && Group != before?.Group;
        heading.SetVisible(starts);
        heading.SetClass("first", before is null);
        headingLine.Show(color, color, starts: before is null, ends: false);
        line.Show(color, after is null ? color : after.color, starts: before is null && !starts, ends: after is null);
    }

    public override void EventsChanged() => ShowButton();

    public override void Update(TrailItemProps props, PropertyChanges changes)
    {
        if (Group != props.Group || color != props.Icon.Color)
        {
            Group = props.Group;
            color = props.Icon.Color;
            headingText.SetText(props.Group ?? "");
            if (LineChanged is { } changed) kit.AfterPatch(changed);
        }

        // A square around a logo takes room of its own.
        icon.Resize(IconSide, props.Icon.Background is null ? IconSide : SquareSide);
        icon.Show(props.Icon);
        kind.Show(props.Kind);
        title.SetText(props.Title);
        subtitle.SetVisible(props.Subtitle is not null);
        subtitle.SetText(props.Subtitle ?? "");
        ShowButton();
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };

    private void ShowButton()
    {
        button.SetCanTarget(events.HasActivate);
        button.SetFocusable(events.HasActivate);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        [.. Automation.Geometry.Part(button, "activate", title.GetText(), false)];
#endif
}

/// <summary>
/// The stretch of a trail beside one item, in the colour of its source. It blends into the next
/// colour just before the next item, and fades in and out at the two ends of the trail.
/// </summary>
internal sealed class TrailLine : IDisposable
{
    private const int Width = 28;
    private const double Thickness = 1.5;
    private const double Strength = 0.55;
    private const double Blend = 20;
    private readonly Appearance appearance;
    private readonly (int From, int To)? gap;
    private string? color;
    private string? next;
    private bool starts;
    private bool ends;

    /// <param name="gap">Where the line leaves room for an icon.</param>
    public TrailLine(Appearance appearance, (int From, int To)? gap)
    {
        this.appearance = appearance;
        this.gap = gap;
        Widget.SetContentWidth(Width);
        Widget.SetAccessibleHidden();
        Widget.SetDrawFunc((_, cairo, width, height) => Draw(cairo, width, height));
        appearance.Changed += Widget.QueueDraw;
    }

    public Gtk.DrawingArea Widget { get; } = Gtk.DrawingArea.New();

    public void Dispose() => appearance.Changed -= Widget.QueueDraw;

    /// <param name="color">Nothing is a quiet grey.</param>
    public void Show(string? color, string? next, bool starts, bool ends)
    {
        if ((this.color, this.next, this.starts, this.ends) == (color, next, starts, ends)) return;
        (this.color, this.next, this.starts, this.ends) = (color, next, starts, ends);
        Widget.QueueDraw();
    }

    private void Draw(Cairo.Context cairo, int width, int height)
    {
        double strength = appearance.HighContrast ? 1 : Strength;
        double blend = Math.Min(Blend, height / 2.0) / height;
        using Cairo.LinearGradient ink = new(0, 0, 0, height);
        Stop(0, color, starts ? 0 : strength);
        if (starts) Stop(blend, color, strength);
        Stop(1 - blend, color, strength);
        Stop(1, next, ends ? 0 : strength);
        cairo.SetSource(ink);
        double left = (width - Thickness) / 2;
        if (gap is { } room)
        {
            cairo.Rectangle(left, 0, Thickness, room.From);
            cairo.Rectangle(left, room.To, Thickness, Math.Max(0, height - room.To));
        }
        else
        {
            cairo.Rectangle(left, 0, Thickness, height);
        }

        cairo.Fill();

        void Stop(double place, string? shade, double opacity)
        {
            Gdk.RGBA rgba = new();
            rgba.Parse(shade ?? appearance.ColorOf("palette_decorative"));
            ink.AddColorStopRgba(place, rgba.Red, rgba.Green, rgba.Blue, opacity);
        }
    }
}

/// <summary>The assistant's own words, small and slanted beside its star.</summary>
internal sealed class RemarkView : GtkView<RemarkProps>
{
    private readonly RemarkLine line;

    public RemarkView(RemarkEvents events, Kit kit)
    {
        line = new RemarkLine(kit, events.Link, italic: true);
        kit.Appearance.Changed += line.Refresh;
        AtEnd(() => kit.Appearance.Changed -= line.Refresh);
    }

    public override Gtk.Widget Widget => line.Widget;

    public override void Update(RemarkProps props, PropertyChanges changes) => line.Show(props.Spans ?? [new Span { Text = props.Text }]);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => [.. Automation.Geometry.Links(Widget)];
#endif
}

internal sealed class RemarkLine
{
    private readonly SpanLabel words;

    public RemarkLine(Kit kit, Action<string> openLink, bool italic)
    {
        words = new SpanLabel(kit.Appearance, openLink);
        Gtk.Image star = ThemeIcons.Image(Symbols.NameOf(SymbolName.Sparkle));
        star.SetPixelSize(9);
        star.SetValign(Gtk.Align.Start);
        star.SetAccessibleHidden();
        star.AddCssClass("omn-remark-star");
        Widget.AddCssClass("omn-remark");
        Widget.SetClass("italic", italic);
        Widget.Append(star);
        Widget.Append(words.Label);
    }

    public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);

    public void Show(IReadOnlyList<Span> spans) => words.Show(spans);

    public void Refresh() => words.Refresh();
}

/// <summary>Words of someone: a chat bubble when they were said in a conversation, a barred passage otherwise.</summary>
internal sealed class QuotationView : GtkView<QuotationProps>
{
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 3);
    private readonly Gtk.Box frame = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.DrawingArea bubble = Gtk.DrawingArea.New();
    private readonly Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
    private readonly Gtk.Label speaker = NewName();
    private readonly Gtk.Label writer = NewName();
    private readonly SpanLabel text;
    private readonly RemarkLine note;
    private string? color;
    private string? darkColor;
    private string? colorClass;
    private bool own;
    private bool spoken;

    public QuotationView(QuotationEvents events, Kit kit)
    {
        this.kit = kit;
        text = new SpanLabel(kit.Appearance, events.Link);
        note = new RemarkLine(kit, events.Link, italic: false);
        kit.Appearance.Changed += Refresh;
        AtEnd(() => kit.Appearance.Changed -= Refresh);
        speaker.AddCssClass("omn-bubble-author");
        text.Label.SetSelectable(true);
        words.Append(speaker);
        words.Append(text.Label);
        words.Append(writer);
        bubble.SetDrawFunc((_, cairo, width, height) => DrawBubble(cairo, width, height));
        frame.Append(bubble);
        frame.Append(words);
        new LayerLayout(words).Attach(frame);
        box.Append(frame);
        box.Append(note.Widget);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(QuotationProps props, PropertyChanges changes)
    {
        own = props.Own == true;
        spoken = props.Spoken == true;
        words.SetClass("omn-bubble", spoken);
        words.SetClass("omn-quote", !spoken);
        words.SetClass("own", own);
        Gtk.Align side = !spoken ? Gtk.Align.Fill : own ? Gtk.Align.End : Gtk.Align.Start;
        frame.SetHalign(side);
        note.Widget.SetHalign(side);
        speaker.SetVisible(spoken && props.Author is not null);
        speaker.SetText(props.Author ?? "");
        writer.SetVisible(!spoken && props.Author is not null);
        writer.SetText($"— {props.Author}");
        text.Show(props.Spans ?? [new Span { Text = props.Text }]);
        note.Widget.SetVisible(props.Note is not null);
        note.Show(props.NoteSpans ?? [new Span { Text = props.Note ?? "" }]);
        color = props.AuthorColor;
        darkColor = props.AuthorDarkColor;
        PaintSpeaker();
        bubble.QueueDraw();
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => [.. Automation.Geometry.Links(Widget)];
#endif

    private static Gtk.Label NewName()
    {
        Gtk.Label label = Gtk.Label.New(null);
        label.SetXalign(0);
        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        return label;
    }

    private void PaintSpeaker()
    {
        if (colorClass is not null) speaker.RemoveCssClass(colorClass);
        colorClass = (kit.Appearance.Dark ? darkColor ?? color : color) is { } ink ? kit.Appearance.ClassFor("color", ink) : null;
        if (colorClass is not null) speaker.AddCssClass(colorClass);
    }

    private void DrawBubble(Cairo.Context cairo, int width, int height)
    {
        if (!spoken) return;
        Gdk.RGBA ink = new();
        ink.Parse(kit.Appearance.ColorOf(own ? "palette_accent" : "palette_selected"));
        cairo.SetSourceRgba(ink.Red, ink.Green, ink.Blue, own ? 0.18 : 1);
        ChatBubble.Outline outline = new(width, height, own);
        cairo.MoveTo(outline.Start.X, outline.Start.Y);
        foreach (ChatBubble.Curve curve in outline.Curves)
        {
            cairo.CurveTo(curve.First.X, curve.First.Y, curve.Second.X, curve.Second.Y, curve.End.X, curve.End.Y);
        }

        cairo.ClosePath();
        cairo.Fill();
    }

    private void Refresh()
    {
        text.Refresh();
        note.Refresh();
        PaintSpeaker();
        bubble.QueueDraw();
    }
}
