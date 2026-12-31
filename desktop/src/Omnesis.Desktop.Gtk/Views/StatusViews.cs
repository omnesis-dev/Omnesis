// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class StatusCardView : GtkView<StatusCardProps>
{
    private readonly StatusCardEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
    private readonly StatusMark mark = new(showsLabel: false, size: 22);
    private readonly IconImage icon;
    private readonly Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
    private readonly Gtk.Box tile = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Label message = Gtk.Label.New(null);
    private readonly Gtk.Button toggle = Gtk.Button.New();
    private readonly Gtk.Label toggleTitle = Gtk.Label.New(null);
    private readonly Gtk.Image toggleArrow = ThemeIcons.Image("pan-end-symbolic");
    private readonly Gtk.Revealer revealer = Gtk.Revealer.New();
    private readonly Gtk.Button close = ThemeIcons.Button("window-close-symbolic");
    private readonly ListSlot children = new(8, hideWhenEmpty: true);
    private readonly ListSlot details = new(8);
    // Its words wrap, so there is always room for a button.
    private readonly BoxSlot actions;
    private readonly Gtk.Box body = Gtk.Box.New(Gtk.Orientation.Vertical, 10);
    private const int FloatingWidth = 300;
    private bool expanded;
    private bool strip;
    private bool beside;
    private bool floating;

    public StatusCardView(StatusCardEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        actions = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Horizontal, 0))
        {
            Placing = child =>
            {
                (child as ITitledButton)?.KeepWhole();
                kit.AfterPatch(PlaceActions);
            },
        };
        kit.ShapeChanged += PlaceActions;
        AtEnd(() => kit.ShapeChanged -= PlaceActions);
        tile.AddCssClass("omn-status-tile");
        tile.SetValign(Gtk.Align.Start);
        mark.Widget.SetHexpand(true);
        tile.SetHexpand(false);
        tile.Append(mark.Widget);
        icon = new IconImage(kit.Assets, kit.Appearance, 24, 36);
        AtEnd(icon.Dispose);
        icon.Widget.SetHexpand(true);
        tile.Append(icon.Widget);
        words.SetValign(Gtk.Align.Center);
        words.SetVexpand(true);
        title.AddCssClass("heading");
        message.AddCssClass("dim-label");
        foreach (Gtk.Label label in new[] { title, message })
        {
            label.SetXalign(0);
            label.SetWrap(true);
            label.SetWrapMode(Pango.WrapMode.WordChar);
            words.Append(label);
        }

        Gtk.Box toggleContent = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
        toggleContent.Append(toggleArrow);
        toggleContent.Append(toggleTitle);
        toggle.SetChild(toggleContent);
        toggle.AddCssClass("flat");
        toggle.AddCssClass("omn-disclosure");
        toggle.SetHalign(Gtk.Align.Start);
        toggle.OnClicked += (_, _) =>
        {
            Expand(!expanded);
            events.Toggle(expanded);
        };
        revealer.SetChild(details.Box);

        close.AddCssClass("flat");
        close.AddCssClass("circular");
        close.SetValign(Gtk.Align.Start);
        close.SetTooltipText("Close");
        close.OnClicked += (_, _) => events.Close();

        new WrapLayout(8, 8).Attach(actions.Box);
        body.SetHexpand(true);
        body.Append(words);
        body.Append(children.Box);
        body.Append(toggle);
        body.Append(revealer);
        body.Append(actions.Box);
        box.AddCssClass("omn-status-card");
        // The words stand in the middle of the card, which itself takes no room that is left on a page.
        box.SetVexpand(false);
        box.Append(tile);
        box.Append(body);
        box.Append(close);
        EventsChanged();
    }

    public override Gtk.Widget Widget => box;

    /// <summary>Stands above a page, on one line where the window allows it.</summary>
    public void BecomeStrip()
    {
        if (strip) return;
        strip = true;
        box.AddCssClass("omn-strip");
        close.SetValign(Gtk.Align.Center);
        PlaceActions();
    }

    /// <summary>One thing to do stands beside the words, with the menu of the rest. More than one stand below them, as does one inside another card, which can be narrow.</summary>
    private void PlaceActions()
    {
        bool wanted = strip || (!floating && !kit.Narrow && !InsideCard() && actions.Children.Count(action => action is not MenuButtonView { ShownTitle: null }) == 1 && !toggle.GetVisible() && !children.Children.Any());
        // The sign stands beside the middle of words alone, and at the top of a card with more in it.
        bool wordsOnly = strip || (!toggle.GetVisible() && !children.Children.Any() && (wanted || actions.Children.Count == 0));
        tile.SetValign(wordsOnly ? Gtk.Align.Center : Gtk.Align.Start);
        if (wanted == beside) return;
        beside = wanted;
        (actions.Box.GetParent() as Gtk.Box)?.Remove(actions.Box);
        actions.Box.SetValign(wanted ? Gtk.Align.Center : Gtk.Align.Fill);
        if (wanted) box.InsertChildAfter(actions.Box, body);
        else body.Append(actions.Box);
    }

    private bool InsideCard()
    {
        for (Gtk.Widget? above = box.GetParent(); above is not null; above = above.GetParent())
        {
            if (above.HasCssClass("card")) return true;
        }

        return false;
    }

    /// <summary>Lies over a page, apart from what is on it.</summary>
    public void Float()
    {
        floating = true;
        box.AddCssClass("omn-floating-card");
        box.SetSizeRequest(FloatingWidth, -1);
    }

    public override void EventsChanged() => close.SetVisible(events.HasClose);

    public override void Update(StatusCardProps props, PropertyChanges changes)
    {
        if (props.Symbol is { } symbol) mark.Show(symbol);
        else mark.Show(new Status { Kind = props.Kind });
        icon.Show(props.Icon);
        mark.Widget.SetVisible(props.Icon is null);
        tile.SetClass("omn-pictured", props.Icon is not null);
        tile.SetClass("omn-offers", props.Symbol is not null);
        title.SetText(props.Title);
        message.SetVisible(props.Message is not null);
        message.SetText(props.Message ?? "");
        toggle.SetVisible(props.DetailsTitle is not null);
        toggleTitle.SetText(props.DetailsTitle ?? "");
        kit.AfterPatch(PlaceActions);
        Expand(props.Expanded == true);
        box.SetGround(props.Kind);
        box.SetClass("omn-working", props.Kind == StatusKind.Working);
        if (changes.Has(nameof(StatusCardProps.Reveal)) && props.Reveal == true) Reveal();
    }

    /// <summary>Scrolls the page to the card, once it has its place on it.</summary>
    private void Reveal()
    {
        int frames = 0;
        box.AddTickCallback((_, _) =>
        {
            if (++frames < 2) return true;
            (box.GetAncestor(Gtk.Viewport.GetGType()) as Gtk.Viewport)?.ScrollTo(box, null);
            return false;
        });
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Details => details,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };

    private void Expand(bool open)
    {
        expanded = open;
        revealer.SetVisible(open || revealer.GetChildRevealed());
        revealer.SetRevealChild(open);
        toggleArrow.ShowIcon(open ? "pan-down-symbolic" : "pan-end-symbolic");
        toggle.SetAccessibleExpanded(open);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        [.. Automation.Geometry.Part(toggle, "toggle", toggleTitle.GetText(), expanded), .. Automation.Geometry.Part(close, "close", "Close", false)];
#endif
}

/// <summary>A bar for a share that is known; a small spinner beside the words for everything else.</summary>
internal sealed class ProgressView : GtkView<ProgressProps>
{
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
    private readonly Gtk.Box line = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
    private readonly Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
    private readonly Gtk.Label label = Gtk.Label.New(null);
    private readonly Gtk.Label detail = Gtk.Label.New(null);
    private readonly Gtk.ProgressBar bar = Gtk.ProgressBar.New();
    private readonly BusyMark busy = new();

    public ProgressView()
    {
        label.SetXalign(0);
        label.SetHexpand(true);
        detail.SetXalign(0);
        detail.AddCssClass("dim-label");
        detail.AddCssClass("numeric");
        words.Append(label);
        words.Append(detail);
        line.Append(busy.Widget);
        line.Append(words);
        box.Append(line);
        box.Append(bar);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(ProgressProps props, PropertyChanges changes)
    {
        bool known = props.Value is not null;
        label.SetText(props.Label ?? "");
        detail.SetText(props.Detail ?? "");
        detail.SetVisible(props.Detail is not null);
        // A bar without words of its own stands right below what it belongs to.
        line.SetVisible(!known || props.Label is not null || props.Detail is not null);
        // Numbers stand at the end of a bar's line; a sentence goes under the words it explains.
        words.SetOrientation(known ? Gtk.Orientation.Horizontal : Gtk.Orientation.Vertical);
        words.SetSpacing(known ? 12 : 2);
        label.SetWrap(!known);
        label.SetEllipsize(known ? Pango.EllipsizeMode.End : Pango.EllipsizeMode.None);
        detail.SetWrap(!known);
        busy.Show(!known);
        bar.SetVisible(known);
        if (props.Label is { } name) (known ? (Gtk.Widget)bar : busy.Widget).SetAccessibleLabel(name);
        if (props.Value is { } value) bar.SetFraction(Math.Clamp(value, 0, 1));
    }
}

internal sealed class StepsView : GtkView<StepsProps>
{
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly List<StepWidget> steps = [];

    public StepsView()
    {
        title.SetXalign(0);
        title.AddCssClass("omn-plan-title");
        box.Append(title);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(StepsProps props, PropertyChanges changes)
    {
        bool plan = props.Plan == true;
        box.SetClass("omn-plan", plan);
        box.SetClass("omn-steps", !plan);
        title.SetVisible(props.Title is not null);
        title.SetText(props.Title ?? "");
        while (steps.Count > props.Items.Count)
        {
            box.Remove(steps[^1].Widget);
            steps.RemoveAt(steps.Count - 1);
        }

        for (int index = 0; index < props.Items.Count; index++)
        {
            if (index == steps.Count)
            {
                steps.Add(new StepWidget());
                box.Append(steps[index].Widget);
            }

            steps[index].Show(props.Items[index], plan);
        }
    }

    private sealed class StepWidget
    {
        private static readonly string[] ToneClasses = ["success", "error", "omn-tertiary"];
        private readonly Gtk.Image image = Gtk.Image.New();
        private readonly Gtk.Spinner spinner = Gtk.Spinner.New();
        private readonly Gtk.Label title = Gtk.Label.New(null);
        private readonly Gtk.Label detail = Gtk.Label.New(null);
        private readonly Gtk.ProgressBar bar = Gtk.ProgressBar.New();

        public StepWidget()
        {
            Widget.AddCssClass("omn-step");
            image.SetPixelSize(20);
            spinner.SetSizeRequest(20, 20);
            foreach (Gtk.Widget mark in new Gtk.Widget[] { image, spinner })
            {
                mark.SetValign(Gtk.Align.Start);
                Widget.Append(mark);
            }

            Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
            words.SetHexpand(true);
            foreach (Gtk.Label label in new[] { title, detail })
            {
                label.SetXalign(0);
                label.SetWrap(true);
                words.Append(label);
            }

            detail.AddCssClass("caption");
            detail.AddCssClass("dim-label");
            bar.SetMarginTop(6);
            words.Append(bar);
            Widget.Append(words);
        }

        public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);

        public void Show(Step step, bool plan)
        {
            (string icon, string? tone, string state) = step.State switch
            {
                StepState.Pending => ("omnesis-circle-symbolic", "omn-tertiary", "Waiting"),
                StepState.Active => ("omnesis-circle-symbolic", null, "Under way"),
                StepState.Done => ("omnesis-check-circle-symbolic", "success", "Done"),
                StepState.Failed => ("omnesis-failed-circle-symbolic", "error", "Failed"),
                StepState.Skipped => ("omnesis-off-symbolic", "omn-tertiary", "Skipped"),
            };
            bool active = step.State == StepState.Active;
            image.SetVisible(!active);
            image.ShowIcon(icon);
            image.SetOneClass(ToneClasses, tone);
            image.SetAccessibleLabel(state);
            spinner.SetVisible(active);
            spinner.SetSpinning(active);
            spinner.SetAccessibleLabel(state);
            image.SetPixelSize(plan ? 14 : 20);
            spinner.SetSizeRequest(plan ? 14 : 20, plan ? 14 : 20);
            Widget.SetSpacing(plan ? 8 : 12);
            title.SetText(step.Title);
            title.SetClass("omn-done", plan && step.State == StepState.Done);
            title.SetClass("dim-label", step.State is StepState.Pending or StepState.Skipped);
            detail.SetVisible(step.Detail is not null);
            detail.SetText(step.Detail ?? "");
            bar.SetVisible(step.Progress is not null);
            if (step.Progress is { } progress) bar.SetFraction(Math.Clamp(progress, 0, 1));
        }
    }
}

/// <summary>A name and a value on each line, the values in one column.</summary>
internal sealed class FactsView : GtkView<FactsProps>
{
    private readonly Gtk.Grid grid = Gtk.Grid.New();

    public FactsView()
    {
        grid.SetColumnSpacing(16);
        grid.SetRowSpacing(6);
    }

    public override Gtk.Widget Widget => grid;

    public override void Update(FactsProps props, PropertyChanges changes)
    {
        while (grid.GetFirstChild() is { } old) grid.Remove(old);
        for (int row = 0; row < props.Items.Count; row++)
        {
            Fact fact = props.Items[row];
            Gtk.Label label = Text(fact.Label);
            label.AddCssClass("dim-label");
            label.SetMaxWidthChars(24);
            Gtk.Label value = Text(fact.Value);
            value.SetSelectable(true);
            value.SetHexpand(true);
            Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
            if (fact.Status is { } kind)
            {
                StatusMark mark = new(showsLabel: false, size: 14);
                mark.Show(new Status { Kind = kind });
                words.Append(mark.Widget);
            }

            words.Append(value);
            value.SetAccessibleLabel($"{fact.Label}, {fact.Value}");
            grid.Attach(label, 0, row, 1, 1);
            grid.Attach(words, 1, row, 1, 1);
        }
    }

    private static Gtk.Label Text(string words)
    {
        Gtk.Label label = Gtk.Label.New(words);
        label.SetXalign(0);
        label.SetYalign(0);
        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        return label;
    }
}

internal sealed class SkeletonView : GtkView<SkeletonProps>
{
    private readonly Adw.Bin bin = Adw.Bin.New();

    public SkeletonView() => bin.SetAccessibleLabel("Loading");

    public override Gtk.Widget Widget => bin;

    public override void Update(SkeletonProps props, PropertyChanges changes)
    {
        int count = Math.Clamp(props.Count ?? 3, 1, 24);
        bin.SetChild(props.Shape switch
        {
            SkeletonShape.Rows => Rows(count),
            SkeletonShape.Tiles => Tiles(count),
            SkeletonShape.Text => Lines(count),
            SkeletonShape.Conversation => Reading(Conversation(count)),
            SkeletonShape.Chart => Chart(),
            SkeletonShape.Image => Bone(-1, 180),
        });
    }

    private static Gtk.Box Bone(int width, int height, string? extra = null)
    {
        Gtk.Box bone = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        bone.SetSizeRequest(width, height);
        bone.SetValign(Gtk.Align.Center);
        if (width >= 0) bone.SetHalign(Gtk.Align.Start);
        bone.AddCssClass("omn-shimmer");
        if (extra is not null) bone.AddCssClass(extra);
        return bone;
    }

    private static Gtk.ListBox Rows(int count)
    {
        Gtk.ListBox list = ListSlot.NewList();
        for (int index = 0; index < count; index++)
        {
            Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 8);
            words.SetValign(Gtk.Align.Center);
            words.Append(Bone(170 - (index % 3 * 30), 10));
            words.Append(Bone(110 + (index % 2 * 40), 8));
            Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
            content.AddCssClass("omn-skeleton-row");
            content.Append(Bone(28, 28));
            content.Append(words);
            Gtk.ListBoxRow row = Gtk.ListBoxRow.New();
            row.SetActivatable(false);
            row.SetFocusable(false);
            row.SetChild(content);
            list.Append(row);
        }

        return list;
    }

    private static Gtk.Box Tiles(int count)
    {
        Gtk.Box tiles = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        for (int index = 0; index < count; index++) tiles.Append(Bone(-1, 120, "omn-shimmer-card"));
        new TileLayout().Attach(tiles);
        return tiles;
    }

    private static Gtk.Box Lines(int count)
    {
        Gtk.Box lines = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        for (int index = 0; index < count; index++) lines.Append(index == count - 1 ? Bone(220, 10) : Bone(-1, 10));
        return lines;
    }

    /// <summary>Keeps to the column in which a conversation is read.</summary>
    private static Adw.Clamp Reading(Gtk.Box turns)
    {
        Adw.Clamp clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(PageView.ReadingWidth);
        clamp.SetTighteningThreshold(PageView.ReadingWidth);
        clamp.AddCssClass("omn-transcript");
        clamp.SetChild(turns);
        return clamp;
    }

    private static Gtk.Box Conversation(int count)
    {
        Gtk.Box turns = Gtk.Box.New(Gtk.Orientation.Vertical, 28);
        for (int index = 0; index < count; index++)
        {
            Gtk.Box question = Bone(220, 36, "omn-shimmer-card");
            question.SetHalign(Gtk.Align.End);
            turns.Append(question);
            turns.Append(Lines(3));
        }

        return turns;
    }

    private static Gtk.Box Chart()
    {
        Gtk.Box bars = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        bars.SetSizeRequest(-1, 140);
        for (int index = 0; index < 18; index++)
        {
            Gtk.Box bar = Bone(-1, 30 + (index * 37 % 100));
            bar.SetHexpand(true);
            bar.SetValign(Gtk.Align.End);
            bars.Append(bar);
        }

        return bars;
    }
}

internal sealed class MeterView : GtkView<MeterProps>
{
    private const int PaletteSize = 8;
    private readonly MeterEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 8);
    private readonly Gtk.Label label = Gtk.Label.New(null);
    private readonly Gtk.Label total = Gtk.Label.New(null);
    private readonly Gtk.Box bar = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly WeightLayout layout = new() { BarHeight = 14 };
    private readonly Gtk.Box legend = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly List<(Segment Segment, Gtk.Button Button)> entries = [];
    private IReadOnlyList<Segment> shown = [];

    public MeterView(MeterEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        label.SetXalign(0);
        label.SetHexpand(true);
        label.AddCssClass("heading");
        total.AddCssClass("dim-label");
        total.AddCssClass("numeric");
        Gtk.Box heading = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        heading.Append(label);
        heading.Append(total);
        layout.Attach(bar);
        bar.AddCssClass("omn-meter");
        bar.SetOverflow(Gtk.Overflow.Hidden);
        new WrapLayout(4, 2).Attach(legend);
        box.Append(heading);
        box.Append(bar);
        box.Append(legend);
    }

    public override Gtk.Widget Widget => box;

    public override void EventsChanged() => entries.ForEach(entry => MakeSelectable(entry.Button));

    public override void Update(MeterProps props, PropertyChanges changes)
    {
        label.SetText(props.Label);
        total.SetText(props.TotalLabel ?? "");
        legend.SetVisible(props.Legend != false);
        if (!shown.SequenceEqual(props.Segments))
        {
            shown = props.Segments;
            Build();
        }

        double free = props.Total - shown.Sum(segment => segment.Value);
        layout.Weights = [.. shown.Select(segment => segment.Value), Math.Max(0, free)];
        bar.GetLastChild()!.SetVisible(free > 0);
        bar.SetAccessibleLabel(string.Join(", ", shown.Select(segment => $"{segment.Label} {segment.ValueLabel}")));
        bar.QueueResize();
    }

    private void Build()
    {
        entries.Clear();
        while (bar.GetFirstChild() is { } old) bar.Remove(old);
        while (legend.GetFirstChild() is { } old) legend.Remove(old);
        for (int index = 0; index < shown.Count; index++)
        {
            Segment segment = shown[index];
            string color = ColorClass(segment, index);
            string words = segment.ValueLabel is null ? segment.Label : $"{segment.Label}: {segment.ValueLabel}";
            Gtk.Box part = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
            part.AddCssClass(color);
            part.SetTooltipText(words);
            Gtk.GestureClick click = Gtk.GestureClick.New();
            click.OnReleased += (_, _) => events.Select(segment.Id);
            part.AddController(click);
            bar.Append(part);

            Gtk.Box dot = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
            dot.AddCssClass("omn-legend-dot");
            dot.AddCssClass(color);
            dot.SetValign(Gtk.Align.Center);
            Gtk.Label value = Gtk.Label.New(segment.ValueLabel ?? segment.Value.ToString(CultureInfo.CurrentCulture));
            value.AddCssClass("dim-label");
            value.AddCssClass("numeric");
            Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
            content.Append(dot);
            content.Append(Gtk.Label.New(segment.Label));
            content.Append(value);
            Gtk.Button entry = Gtk.Button.New();
            entry.SetChild(content);
            entry.AddCssClass("flat");
            entry.AddCssClass("omn-legend");
            entry.OnClicked += (_, _) => events.Select(segment.Id);
            MakeSelectable(entry);
            legend.Append(entry);
            entries.Add((segment, entry));
        }

        Gtk.Box rest = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        rest.AddCssClass("omn-meter-rest");
        bar.Append(rest);
    }

    private void MakeSelectable(Gtk.Button entry)
    {
        entry.SetCanTarget(events.HasSelect);
        entry.SetFocusable(events.HasSelect);
    }

    private string ColorClass(Segment segment, int index)
    {
        if (segment.Color is { } color) return kit.Appearance.ClassFor("background-color", color);
        return (segment.Tone ?? TextTone.Normal) switch
        {
            TextTone.Normal => $"omn-part-{index % PaletteSize}",
            TextTone.Secondary or TextTone.Tertiary => "omn-part-quiet",
            TextTone.Accent => "omn-part-accent",
            TextTone.Success => "omn-part-success",
            TextTone.Warning => "omn-part-warning",
            TextTone.Danger => "omn-part-danger",
        };
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        entries.SelectMany(entry => Automation.Geometry.Part(entry.Button, entry.Segment.Id, entry.Segment.Label, false));
#endif
}

internal sealed class HistogramView : GtkView<HistogramProps>
{
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 8);
    private readonly Gtk.Label label = Gtk.Label.New(null);
    private readonly Gtk.Box bars = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly BarsLayout layout = new();
    private readonly Gtk.Box axis = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly AxisLayout axisLayout = new();

    public HistogramView()
    {
        label.SetXalign(0);
        label.AddCssClass("heading");
        layout.Attach(bars);
        axisLayout.Attach(axis);
        bars.AddCssClass("omn-histogram");
        box.Append(label);
        box.Append(bars);
        box.Append(axis);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(HistogramProps props, PropertyChanges changes)
    {
        label.SetText(props.Label);
        layout.BarHeight = (int)(props.Height ?? 140);
        if (changes.Has(nameof(HistogramProps.Bars))) Build(props.Bars);
        bars.SetAccessibleLabel(props.Label);
        bars.QueueResize();
    }

    private void Build(IReadOnlyList<Bar> values)
    {
        while (bars.GetFirstChild() is { } old) bars.Remove(old);
        while (axis.GetFirstChild() is { } old) axis.Remove(old);
        layout.Values = [.. values.Select(value => (value.Value, Math.Min(value.Removed ?? 0, value.Value)))];
        axisLayout.Count = values.Count;
        axisLayout.Positions = [.. values.Index().Where(entry => entry.Item.Label is not null).Select(entry => entry.Index)];
        foreach (Bar value in values)
        {
            Gtk.Box removed = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
            removed.AddCssClass("omn-bar-removed");
            Gtk.Box kept = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
            kept.AddCssClass("omn-bar");
            removed.SetTooltipText(value.Tooltip);
            kept.SetTooltipText(value.Tooltip);
            bars.Append(removed);
            bars.Append(kept);
            if (value.Label is null) continue;
            Gtk.Label mark = Gtk.Label.New(value.Label);
            mark.AddCssClass("caption");
            mark.AddCssClass("dim-label");
            axis.Append(mark);
        }

        axis.SetVisible(axisLayout.Positions.Count > 0);
    }

    /// <summary>Two widgets for each bar: the part that goes on top of the part that stays.</summary>
    private sealed class BarsLayout : LayoutRule
    {
        public int BarHeight { get; set; }

        public IReadOnlyList<(double Value, double Removed)> Values { get; set; } = [];

        protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children) => (0, 320);

        protected override int Height(IReadOnlyList<nint> children, int width) => BarHeight;

        protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
        {
            double most = Values.Count == 0 ? 0 : Values.Max(value => value.Value);
            double slot = (double)width / Math.Max(1, Values.Count);
            int gap = slot > 8 ? 3 : slot > 3 ? 1 : 0;
            for (int index = 0; index < Values.Count && (index * 2) + 1 < children.Count; index++)
            {
                (double value, double removed) = Values[index];
                int left = (int)(index * slot);
                int wide = Math.Max(1, (int)((index + 1) * slot) - left - gap);
                int whole = most <= 0 || value <= 0 ? 0 : Math.Max(2, (int)(height * value / most));
                int top = value <= 0 ? 0 : (int)(whole * removed / value);
                place(children[index * 2], left, height - whole, wide, top);
                place(children[(index * 2) + 1], left, height - whole + top, wide, whole - top);
            }
        }
    }

    /// <summary>Labels under their bars. One that would touch the label before it is left out.</summary>
    private sealed class AxisLayout : LayoutRule
    {
        public int Count { get; set; }

        public IReadOnlyList<int> Positions { get; set; } = [];

        protected override (int Minimum, int Natural) Width(IReadOnlyList<nint> children) => (0, 320);

        protected override int Height(IReadOnlyList<nint> children, int width) =>
            children.Count == 0 ? 0 : children.Max(child => Size(child, Vertical).Natural);

        protected override void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place)
        {
            int free = 0;
            for (int index = 0; index < children.Count; index++)
            {
                int wide = Size(children[index], Horizontal).Natural;
                double slot = (double)width / Math.Max(1, Count);
                int left = Math.Min((int)(Positions[index] * slot), width - wide);
                bool fits = left >= free;
                Native.SetChildVisible(children[index], fits);
                if (!fits) continue;
                place(children[index], left, 0, wide, height);
                free = left + wide + 12;
            }
        }
    }
}

internal sealed class DiffView : GtkView<DiffProps>
{
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
    private readonly List<SpanLabel> lines = [];

    public DiffView(Kit kit)
    {
        this.kit = kit;
        box.AddCssClass("omn-diff");
        box.SetOverflow(Gtk.Overflow.Hidden);
        kit.Appearance.Changed += Refresh;
        AtEnd(() => kit.Appearance.Changed -= Refresh);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(DiffProps props, PropertyChanges changes)
    {
        box.SetAccessibleLabel(props.Label);
        if (!changes.Has(nameof(DiffProps.Lines))) return;
        lines.Clear();
        while (box.GetFirstChild() is { } old) box.Remove(old);
        bool numbered = props.Lines.Any(line => line.Before is not null || line.After is not null);
        foreach (DiffLine line in props.Lines)
        {
            (string mark, string name, string? spoken) = line.Kind switch
            {
                DiffKind.Same => ("", "same", null),
                DiffKind.Added => ("+", "added", "Added"),
                DiffKind.Removed => ("−", "removed", "Removed"),
                DiffKind.Gap => ("⋯", "gap", null),
            };
            Gtk.Label sign = Gtk.Label.New(mark);
            sign.SetWidthChars(2);
            sign.SetValign(Gtk.Align.Start);
            sign.AddCssClass("monospace");
            if (spoken is not null) sign.SetAccessibleLabel(spoken);
            SpanLabel text = new(kit.Appearance, _ => { })
            {
                HighlightColor = line.Kind switch
                {
                    DiffKind.Added => "palette_success",
                    DiffKind.Removed => "palette_danger",
                    DiffKind.Same or DiffKind.Gap => "palette_accent",
                },
            };
            text.Label.SetHexpand(true);
            // GTK measures a line of plain and bold parts as narrower than it can draw it.
            text.Label.SetWidthChars(20);
            text.Label.SetSelectable(line.Kind != DiffKind.Gap);
            text.Show([.. line.Spans.Select(span => span.Highlight == true ? span with { Bold = true } : span)]);
            lines.Add(text);
            Gtk.Box row = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
            row.AddCssClass("omn-diff-line");
            row.AddCssClass(name);
            if (numbered && line.Kind != DiffKind.Gap)
            {
                row.Append(Number(line.Before));
                row.Append(Number(line.After));
            }

            row.Append(sign);
            row.Append(text.Label);
            box.Append(row);
        }
    }

    private static Gtk.Label Number(long? line)
    {
        Gtk.Label number = Gtk.Label.New(line?.ToString(CultureInfo.CurrentCulture) ?? "");
        number.SetWidthChars(4);
        number.SetXalign(1);
        number.SetValign(Gtk.Align.Start);
        number.AddCssClass("monospace");
        number.AddCssClass("omn-diff-number");
        return number;
    }

    private void Refresh() => lines.ForEach(line => line.Refresh());
}
