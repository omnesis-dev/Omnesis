// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>
/// The end of a row: badge, state, value, controls and what a click does. In a narrow window, what
/// would be cut there goes below the row's words instead.
/// </summary>
internal sealed class RowSuffix
{
    /// <summary>The characters that fit beside the words of a row in a narrow window.</summary>
    private const int Room = 14;

    /// <summary>In place of the arrow of the row that is chosen.</summary>
    public const string Chosen = "object-select-symbolic";

    private readonly BadgeLabel badge = new();
    private readonly StatusMark status = new();
    private readonly Gtk.Label value = Gtk.Label.New(null);
    private readonly BusyMark busy = new();
    private readonly Gtk.Image arrow = Gtk.Image.New();
    private readonly Gtk.Box below = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
    private readonly Gtk.Widget row;
    private readonly Kit kit;
    private int statusLength;
    private int valueLength;

    public RowSuffix(Gtk.Widget row, Kit kit, Action<string>? menu = null)
    {
        this.row = row;
        this.kit = kit;
        value.AddCssClass("dim-label");
        value.SetMaxWidthChars(48);
        arrow.SetAccessibleHidden();
        new WrapLayout(10, 6).Attach(below);
        below.SetMarginTop(4);
        Trailing = new BoxSlot(Gtk.Box.New(Gtk.Orientation.Horizontal, 6))
        {
            Placing = child => (child as ITitledButton)?.KeepWhole(),
        };
        Trailing.Changed += () => kit.AfterPatch(Arrange);
        Trailing.Box.SetValign(Gtk.Align.Center);
        Widget.SetValign(Gtk.Align.Center);
        Widget.Append(badge.Widget);
        Widget.Append(status.Widget);
        Widget.Append(value);
        Widget.Append(Trailing.Box);
        Widget.Append(busy.Widget);
        if (menu is not null)
        {
            More = new MoreButton(menu);
            Widget.Append(More.Widget);
        }

        Widget.Append(arrow);
    }

    public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);

    public BoxSlot Trailing { get; }

    public MoreButton? More { get; }

    /// <param name="signed">Draws the sign of the state beside its words, which another place may hold.</param>
    public void Show(string? badgeText, Status? state, string? valueText, bool working, string? arrowName, bool signed = true)
    {
        badge.Show(badgeText);
        status.Show(signed || state?.Label is not null ? state : null, signed);
        statusLength = state is null ? 0 : (state.Label?.Length ?? 0) + 2;
        value.SetVisible(valueText is not null);
        value.SetText(valueText ?? "");
        value.SetTooltipText(valueText is { Length: > 48 } ? valueText : null);
        valueLength = valueText?.Length ?? 0;
        busy.Show(working);
        arrow.SetVisible(arrowName is not null && !working);
        if (arrowName is not null) arrow.ShowIcon(arrowName);
        arrow.SetClass("dim-label", arrowName != Chosen);
        arrow.SetClass("omn-chosen-sign", arrowName == Chosen);
        Arrange();
    }

    public void Arrange()
    {
        int taken = 0;
        bool valueBelow = !Fits(valueLength);
        bool statusBelow = !Fits(statusLength);
        int titles = Trailing.Children.OfType<ITitledButton>().Sum(button => button.ShownTitle is { } title ? title.Length + 4 : 0);
        // What is below needs the room that a button would take beside it.
        bool controlsBelow = titles > 0 && (valueBelow || statusBelow || !Fits(titles));
        // A date or a number says nothing when it is cut.
        value.SetEllipsize(valueLength > 16 && !valueBelow ? Pango.EllipsizeMode.End : Pango.EllipsizeMode.None);
        value.SetWrap(valueBelow);
        value.SetXalign(valueBelow ? 0 : 1);
        status.KeepWhole(kit.Narrow && !statusBelow);
        Place(status.Widget, statusBelow, badge.Widget, null);
        Place(value, valueBelow, status.Widget, status.Widget);
        Place(Trailing.Box, controlsBelow, value, value);
        if (below.GetParent() is null && RowWords.SubtitleOf(row)?.GetParent() is Gtk.Box words) words.Append(below);
        below.SetVisible(valueBelow || controlsBelow || statusBelow);

        bool Fits(int length)
        {
            if (kit.Narrow && taken + length > Room) return false;
            taken += length;
            return true;
        }
    }

    /// <summary>Puts a part of the end after the others that are in the same place.</summary>
    private void Place(Gtk.Widget part, bool lower, Gtk.Widget before, Gtk.Widget? beforeBelow)
    {
        Gtk.Box place = lower ? below : Widget;
        if (part.GetParent() is Gtk.Box now)
        {
            if (now == place) return;
            now.Remove(part);
        }

        Gtk.Widget? previous = lower ? beforeBelow : before;
        while (previous is not null && previous.GetParent() != place)
        {
            previous = previous == value ? status.Widget : lower ? null : badge.Widget;
        }

        place.InsertChildAfter(part, previous);
    }
}

/// <summary>The parts a libadwaita row makes for itself.</summary>
internal static class RowWords
{
    public static Gtk.Label? SubtitleOf(Gtk.Widget widget) => Find<Gtk.Label>(widget, "subtitle");

    public static Gtk.Image? ArrowOf(Gtk.Widget widget) => Find<Gtk.Image>(widget, "expander-row-arrow");

    private static T? Find<T>(Gtk.Widget widget, string cssClass)
        where T : Gtk.Widget
    {
        if (widget is T part && part.HasCssClass(cssClass)) return part;
        for (Gtk.Widget? child = widget.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            if (Find<T>(child, cssClass) is { } found) return found;
        }

        return null;
    }
}

internal sealed class RowView : GtkView<RowProps>
{
    private readonly RowEvents events;
    private readonly Kit kit;
    private readonly Adw.ActionRow row = Adw.ActionRow.New();
    private readonly IconImage icon;
    private readonly StatusMark sign = new(showsLabel: false, size: 18);
    private readonly RowSuffix suffix;
    private readonly ContextMenu context;
    private RowProps? shown;
    private readonly Gtk.ProgressBar progress = Gtk.ProgressBar.New();
    private readonly BoxSlot children = new(Gtk.Box.New(Gtk.Orientation.Vertical, 6));
    private bool linked;

    public RowView(RowEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        icon = IconImage.ForRow(kit);
        AtEnd(icon.Dispose);
        suffix = new RowSuffix(row, kit, events.Menu);
        kit.ShapeChanged += suffix.Arrange;
        AtEnd(() => kit.ShapeChanged -= suffix.Arrange);
        context = new ContextMenu(row, events.Menu);
        AtEnd(context.Close);
        kit.Appearance.Changed += ShowSubtitle;
        AtEnd(() => kit.Appearance.Changed -= ShowSubtitle);
        row.AddPrefix(icon.Widget);
        row.AddPrefix(sign.Widget);
        row.AddSuffix(suffix.Widget);
        children.Box.SetMarginTop(8);
        children.Box.SetMarginBottom(4);
        (RowWords.SubtitleOf(row)?.GetParent() as Gtk.Box)?.Append(children.Box);
    }

    public override Gtk.Widget Widget => row;

    public override bool IsRow => true;

    public override void RowActivated() => events.Activate();

    public override void EventsChanged() => ShowEnd();

    public override void Update(RowProps props, PropertyChanges changes)
    {
        shown = props;
        row.SetTitle(Markup.Escape(props.Title));
        // Before the icon is drawn, which leaves no gap for a place that shows nothing.
        sign.Show(props.StatusLeads == true ? props.Status : null);
        icon.Show(props.Icon);
        row.SetClass("property", props.Property == true);
        row.SetSubtitleLines(props.MaxLines ?? 0);
        ShowSubtitle();
        ShowProgress(props.Progress);
        row.SetSensitive(props.Disabled != true);
        row.SetClass("omn-destructive", props.Destructive == true);
        row.SetAccessibleSelected(props.Selected == true);
        ShowEnd();
        suffix.More!.Describe(props.Title);
        if (!changes.Has(nameof(RowProps.Menu))) return;
        suffix.More!.Show(props.Menu);
        context.Show(props.Menu);
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Trailing => suffix.Trailing,
        _ => base.Slot(name),
    };

    private void ShowProgress(double? share)
    {
        progress.SetVisible(share is not null);
        if (share is null) return;
        progress.SetFraction(Math.Clamp(share.Value, 0, 1));
        if (progress.GetParent() is not null || RowWords.SubtitleOf(row)?.GetParent() is not Gtk.Box words) return;
        progress.SetMarginTop(6);
        progress.SetMarginBottom(2);
        words.InsertChildAfter(progress, RowWords.SubtitleOf(row));
    }

    private void ShowSubtitle()
    {
        if (shown is null) return;
        row.SetSubtitle(shown.SubtitleSpans is { } spans
            ? Markup.From(spans, kit.Appearance.ColorOf)
            : Markup.Escape(shown.Subtitle ?? ""));
        if (linked || shown.SubtitleSpans?.Any(span => span.Link is not null) != true || RowWords.SubtitleOf(row) is not { } label) return;
        linked = true;
        label.OnActivateLink += (_, link) =>
        {
            events.Link(link.Uri);
            return true;
        };
    }

    private void ShowEnd()
    {
        if (shown is null) return;
        bool opens = events.HasActivate && shown.Disabled != true;
        row.SetActivatable(opens);
        string? arrow = shown.Selected is { } chosen ? chosen ? RowSuffix.Chosen : null
            : !events.HasActivate || shown.Destructive == true ? null
            : shown.External == true ? "omnesis-external-symbolic"
            : shown.Expanded is { } open ? open ? "pan-up-symbolic" : "pan-down-symbolic" : "go-next-symbolic";
        suffix.Show(shown.Badge, shown.Status, shown.Value, shown.Busy == true, arrow, signed: shown.StatusLeads != true);
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        [.. suffix.More!.Parts(), .. Automation.Geometry.Menu(context), .. Automation.Geometry.Links(row)];
#endif
}

internal sealed class ExpanderView : GtkView<ExpanderProps>
{
    private readonly Adw.ExpanderRow row = Adw.ExpanderRow.New();
    private readonly IconImage icon;
    private readonly RowSuffix suffix;
    private readonly List<(GtkView View, Gtk.Widget Row)> rows = [];
    private readonly CustomSlot children;
    private readonly Gtk.CheckButton check = Gtk.CheckButton.New();
    private bool updating;

    public ExpanderView(ExpanderEvents events, Kit kit)
    {
        icon = IconImage.ForRow(kit);
        AtEnd(icon.Dispose);
        suffix = new RowSuffix(row, kit);
        kit.ShapeChanged += suffix.Arrange;
        AtEnd(() => kit.ShapeChanged -= suffix.Arrange);
        row.AddPrefix(check);
        row.AddPrefix(icon.Widget);
        check.SetValign(Gtk.Align.Center);
        check.OnToggled += (_, _) =>
        {
            if (!updating) events.Check(check.GetActive());
        };
        row.AddSuffix(suffix.Widget);
        // Themes disagree on the direction of the arrow that the toolkit turns.
        RowWords.ArrowOf(row)?.ShowIcon("omnesis-unfold-symbolic");
        row.OnNotify += (_, change) =>
        {
            if (!updating && change.Pspec.GetName() == "expanded") events.Toggle(row.GetExpanded());
        };
        children = new CustomSlot(
            (index, child) => Rearrange(index, () => rows.Insert(index, (child, AsRow(child)))),
            (index, _) => Rearrange(index, () =>
            {
                Gtk.Widget gone = rows[index].Row;
                rows.RemoveAt(index);
                if (gone.HasCssClass("omn-holder")) ((Gtk.ListBoxRow)gone).SetChild(null);
            }),
            (from, to, _) => Rearrange(Math.Min(from, to), () =>
            {
                (GtkView, Gtk.Widget) moved = rows[from];
                rows.RemoveAt(from);
                rows.Insert(to, moved);
            }));
    }

    public override Gtk.Widget Widget => row;

    public override bool IsRow => true;

    public override void Update(ExpanderProps props, PropertyChanges changes)
    {
        row.SetTitle(Markup.Escape(props.Title));
        row.SetSubtitle(Markup.Escape(props.Subtitle ?? ""));
        check.SetVisible(props.Checked is not null);
        check.SetAccessibleLabel(props.Title);
        icon.Show(props.Icon);
        suffix.Show(null, props.Status, props.Value, working: false, arrowName: null);
        updating = true;
        check.SetActive(props.Checked == true);
        if (row.GetExpanded() != props.Expanded) row.SetExpanded(props.Expanded);
        updating = false;
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Trailing => suffix.Trailing,
        _ => base.Slot(name),
    };

    /// <summary>The row only adds at its end, so the rows after a change are added again.</summary>
    private void Rearrange(int from, Action change)
    {
        foreach ((_, Gtk.Widget old) in rows.Skip(from)) row.Remove(old);
        change();
        foreach ((_, Gtk.Widget next) in rows.Skip(from)) row.AddRow(next);
    }

    private static Gtk.Widget AsRow(GtkView child)
    {
        if (child.IsRow)
        {
            if (child.Widget is Adw.ActionRow inner) inner.OnActivated += (_, _) => child.RowActivated();
            return child.Widget;
        }

        Gtk.ListBoxRow holder = Gtk.ListBoxRow.New();
        holder.SetActivatable(false);
        holder.SetFocusable(false);
        holder.AddCssClass("omn-holder");
        holder.SetChild(child.Widget);
        return holder;
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
    [
        .. Automation.Geometry.Find(row, "header") is { } header ? Automation.Geometry.Part(header, "toggle", null, row.GetExpanded()) : [],
        .. Automation.Geometry.Part(check, "check", null, check.GetActive()),
    ];
#endif
}

internal sealed class SwitchRowView : GtkView<SwitchRowProps>
{
    private readonly Adw.SwitchRow row = Adw.SwitchRow.New();
    private readonly IconImage icon;
    private readonly BusyMark busy = new();
    private bool updating;

    public SwitchRowView(SwitchRowEvents events, Kit kit)
    {
        icon = IconImage.ForRow(kit);
        AtEnd(icon.Dispose);
        row.AddPrefix(icon.Widget);
        row.AddSuffix(busy.Widget);
        row.OnNotify += (_, change) =>
        {
            if (!updating && change.Pspec.GetName() == "active") events.Change(row.GetActive());
        };
    }

    public override Gtk.Widget Widget => row;

    public override bool IsRow => true;

    public override void Update(SwitchRowProps props, PropertyChanges changes)
    {
        row.SetTitle(Markup.Escape(props.Title));
        row.SetSubtitle(Markup.Escape(props.Subtitle ?? ""));
        icon.Show(props.Icon);
        row.SetSensitive(props.Disabled != true);
        busy.Show(props.Busy == true);
        updating = true;
        if (row.GetActive() != props.Value) row.SetActive(props.Value);
        updating = false;
    }
}

internal sealed class CheckRowView : GtkView<CheckRowProps>
{
    private readonly Adw.ActionRow row = Adw.ActionRow.New();
    private readonly Gtk.CheckButton check = Gtk.CheckButton.New();
    private readonly IconImage icon;
    private (Gtk.Label Title, Gtk.Label Subtitle)? plain;
    private bool updating;

    public CheckRowView(CheckRowEvents events, Kit kit)
    {
        icon = IconImage.ForRow(kit);
        AtEnd(icon.Dispose);
        check.SetValign(Gtk.Align.Center);
        row.AddPrefix(icon.Widget);
        row.AddPrefix(check);
        row.SetActivatableWidget(check);
        check.OnToggled += (_, _) =>
        {
            if (!updating) events.Change(check.GetActive());
        };
    }

    public override Gtk.Widget Widget => plain is null ? row : check;

    public override bool IsRow => plain is null;

    public override void Update(CheckRowProps props, PropertyChanges changes)
    {
        // Said once, before the row is placed.
        if (props.Plain == true && plain is null)
        {
            row.SetActivatableWidget(null);
            row.Remove(check);
            plain = (Text(), Text("caption", "dim-label"));
            Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
            words.Append(plain.Value.Title);
            words.Append(plain.Value.Subtitle);
            check.SetChild(words);
        }

        if (plain is { } shown)
        {
            shown.Title.SetText(props.Title);
            shown.Subtitle.SetVisible(props.Subtitle is not null);
            shown.Subtitle.SetText(props.Subtitle ?? "");
            check.SetSensitive(props.Disabled != true);
        }

        row.SetTitle(Markup.Escape(props.Title));
        row.SetSubtitle(Markup.Escape(props.Subtitle ?? ""));
        check.SetAccessibleLabel(props.Title);
        icon.Show(props.Icon);
        row.SetSensitive(props.Disabled != true);
        updating = true;
        if (check.GetActive() != props.Value) check.SetActive(props.Value);
        updating = false;
    }

    private static Gtk.Label Text(params string[] classes)
    {
        Gtk.Label label = Gtk.Label.New(null);
        label.SetXalign(0);
        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        foreach (string name in classes) label.AddCssClass(name);
        return label;
    }
}

/// <summary>
/// A combo row whose options can carry an explanation, an icon and a heading, and can be disabled,
/// which the one of libadwaita cannot show.
/// </summary>
internal sealed class SelectRowView : GtkView<SelectRowProps>
{
    private readonly SelectRowEvents events;
    private readonly Kit kit;
    private readonly Adw.ActionRow row = Adw.ActionRow.New();
    private readonly IconImage icon;
    private readonly Gtk.Label value = Gtk.Label.New(null);
    private readonly BusyMark busy = new();
    private readonly Gtk.Image arrow = ThemeIcons.Image("pan-down-symbolic");
    private readonly Gtk.Popover popover = Gtk.Popover.New();
    private readonly Gtk.SearchEntry search = Gtk.SearchEntry.New();
    private readonly Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
    private readonly Gtk.ListBox list = Gtk.ListBox.New();
    private readonly List<(Option Option, Gtk.ListBoxRow Row, IconImage Icon, Gtk.Image Check)> choices = [];
    private SelectRowProps? shown;

    public SelectRowView(SelectRowEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        icon = IconImage.ForRow(kit);
        AtEnd(icon.Dispose);
        value.SetEllipsize(Pango.EllipsizeMode.End);
        value.SetMaxWidthChars(44);
        value.SetXalign(1);
        row.AddPrefix(icon.Widget);
        row.AddSuffix(value);
        row.AddSuffix(busy.Widget);
        row.AddSuffix(arrow);
        row.SetActivatable(true);

        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.AddCssClass("omn-options");
        list.OnRowActivated += (_, activated) =>
        {
            Option? option = choices.Find(choice => choice.Row == activated.Row).Option;
            popover.Popdown();
            if (option is null || shown is null || option.Value == shown.Value) return;
            shown = shown with { Value = option.Value };
            ShowValue(shown);
            events.Change(option.Value);
        };
        list.SetFilterFunc(candidate => choices.Find(choice => choice.Row == candidate).Option is not { } option || Matches(option));
        list.SetHeaderFunc(ShowHeading);

        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetPropagateNaturalHeight(true);
        scroller.SetPropagateNaturalWidth(true);
        scroller.SetMaxContentHeight(360);
        scroller.SetChild(list);
        search.OnSearchChanged += (_, _) => list.InvalidateFilter();
        search.OnActivate += (_, _) => choices.Find(choice => choice.Option.Disabled != true && Matches(choice.Option)).Row?.Activate();
        search.OnEscape(popover.Popdown);
        search.SetPlaceholderText("Search");
        Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
        content.Append(search);
        content.Append(scroller);
        popover.SetChild(content);
        popover.AddCssClass("omn-options-popover");
        popover.SetParent(arrow);
        popover.OnClosed += (_, _) => row.RemoveCssClass("has-open-popup");
        AtEnd(() =>
        {
            popover.Unparent();
            DropChoices();
            // GTK keeps these functions, and what they use, until the list is freed.
            list.SetFilterFunc(null);
            list.SetHeaderFunc(null);
            Leaving.Add(popover);
        });
    }

    public override Gtk.Widget Widget => row;

    public override bool IsRow => true;

    public override void RowActivated()
    {
        search.SetText("");
        row.AddCssClass("has-open-popup");
        popover.Popup();
        if (shown?.Searchable == true) search.GrabFocus();
        else choices.Find(choice => choice.Option.Value == shown?.Value).Row?.GrabFocus();
    }

    public override void Update(SelectRowProps props, PropertyChanges changes)
    {
        shown = props;
        row.SetTitle(Markup.Escape(props.Title));
        row.SetSubtitle(Markup.Escape(props.Subtitle ?? ""));
        icon.Show(props.Icon);
        row.SetSensitive(props.Disabled != true);
        busy.Show(props.Busy == true);
        search.SetVisible(props.Searchable == true);
        if (changes.Has(nameof(SelectRowProps.Options))) ShowChoices(props);
        ShowValue(props);
    }

    private void ShowValue(SelectRowProps props)
    {
        string? chosen = props.Options.FirstOrDefault(option => option.Value == props.Value)?.Title;
        value.SetText(chosen ?? props.Placeholder ?? "");
        value.SetClass("dim-label", chosen is null);
        if (chosen is not null || props.Placeholder is not null) row.SetAccessibleDescription(chosen ?? props.Placeholder!);
        foreach ((Option option, Gtk.ListBoxRow candidate, _, Gtk.Image check) in choices)
        {
            check.SetOpacity(option.Value == props.Value ? 1 : 0);
            candidate.SetAccessibleSelected(option.Value == props.Value);
        }
    }

    private bool Matches(Option option)
    {
        string query = search.GetText().Trim();
        return option.Title.Contains(query, StringComparison.CurrentCultureIgnoreCase)
            || option.Detail?.Contains(query, StringComparison.CurrentCultureIgnoreCase) == true;
    }

    private void ShowHeading(Gtk.ListBoxRow candidate, Gtk.ListBoxRow? before)
    {
        string? group = choices.Find(choice => choice.Row == candidate).Option?.Group;
        string? previous = before is null ? null : choices.Find(choice => choice.Row == before).Option?.Group;
        if (group is null || group == previous)
        {
            candidate.SetHeader(null);
            return;
        }

        Gtk.Label heading = Gtk.Label.New(group);
        heading.SetXalign(0);
        heading.AddCssClass("caption-heading");
        heading.AddCssClass("dim-label");
        heading.AddCssClass("omn-option-heading");
        candidate.SetHeader(heading);
    }

    private void ShowChoices(SelectRowProps props)
    {
        DropChoices();
        foreach (Option option in props.Options)
        {
            (Gtk.Box content, IconImage picture) = OptionContent.New(option, kit);
            Gtk.Image check = ThemeIcons.Image("object-select-symbolic");
            content.Append(check);
            Gtk.ListBoxRow candidate = Gtk.ListBoxRow.New();
            candidate.SetChild(content);
            candidate.SetSensitive(option.Disabled != true);
            choices.Add((option, candidate, picture, check));
            list.Append(candidate);
        }
    }

    private void DropChoices()
    {
        (Option, Gtk.ListBoxRow, IconImage, Gtk.Image)[] old = [.. choices];
        choices.Clear();
        foreach ((_, Gtk.ListBoxRow candidate, IconImage picture, _) in old)
        {
            picture.Dispose();
            list.Remove(candidate);
        }
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        choices.SelectMany(choice => Automation.Geometry.Part(choice.Row, choice.Option.Value, choice.Option.Title, choice.Option.Value == shown?.Value));
#endif
}

internal static class OptionContent
{
    public static (Gtk.Box Content, IconImage Icon) New(Option option, Kit kit)
    {
        IconImage icon = new(kit.Assets, kit.Appearance, 16, 20);
        icon.Show(option.Icon);
        Gtk.Box words = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        words.SetHexpand(true);
        words.SetValign(Gtk.Align.Center);
        Gtk.Label title = Gtk.Label.New(option.Title);
        title.SetXalign(0);
        title.SetEllipsize(Pango.EllipsizeMode.End);
        words.Append(title);
        if (option.Detail is not null)
        {
            Gtk.Label detail = Gtk.Label.New(option.Detail);
            detail.SetXalign(0);
            detail.SetWrap(true);
            detail.SetMaxWidthChars(40);
            detail.AddCssClass("caption");
            detail.AddCssClass("dim-label");
            words.Append(detail);
        }

        BadgeLabel badge = new();
        badge.Show(option.Badge);
        Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        content.Append(icon.Widget);
        content.Append(words);
        content.Append(badge.Widget);
        return (content, icon);
    }
}

internal sealed class RadioGroupView : GtkView<RadioGroupProps>
{
    private readonly RadioGroupEvents events;
    private readonly Kit kit;
    private readonly Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
    private readonly List<Choice> choices = [];
    private RadioStyle style;
    private bool updating;

    public RadioGroupView(RadioGroupEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        AtEnd(DropChoices);
    }

    public override Gtk.Widget Widget => box;

    public override void Update(RadioGroupProps props, PropertyChanges changes)
    {
        box.SetAccessibleLabel(props.Label);
        box.SetSensitive(props.Disabled != true);
        updating = true;
        RadioStyle wanted = props.Style ?? RadioStyle.Rows;
        if (style != wanted || !props.Options.Select(Shape).SequenceEqual(choices.Select(choice => Shape(choice.Option))))
        {
            style = wanted;
            Build(props.Options);
        }

        foreach ((Choice choice, Option option) in choices.Zip(props.Options)) choice.Show(option, option.Value == props.Value);

        updating = false;
    }

    private static (string, string?) Shape(Option option) => (option.Value, option.Group);

    private void Build(IReadOnlyList<Option> options)
    {
        DropChoices();
        while (box.GetFirstChild() is { } old) box.Remove(old);
        Adw.PreferencesGroup? group = null;
        Gtk.Box? plain = null;
        Gtk.Box? cards = null;
        if (style == RadioStyle.Cards)
        {
            cards = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
            new TileLayout { MinimumTileWidth = 240, MaximumColumns = Math.Max(1, options.Count) }.Attach(cards);
            box.Append(cards);
        }

        // Without a chosen value no button may be on, and only buttons in a group look like radio buttons.
        Gtk.CheckButton none = Gtk.CheckButton.New();
        foreach (Option option in options)
        {
            Choice choice = style switch
            {
                RadioStyle.Rows => new RowChoice(option, IconImage.ForRow(kit), none),
                RadioStyle.Cards => new CardChoice(option, new IconImage(kit.Assets, kit.Appearance, 24, 48, badgesSymbols: true), none),
                RadioStyle.Plain => new PlainChoice(option, new IconImage(kit.Assets, kit.Appearance, 16, 20), none),
            };
            if (cards is not null) cards.Append(choice.Widget);
            else if (style == RadioStyle.Plain)
            {
                if (plain is null)
                {
                    plain = Gtk.Box.New(Gtk.Orientation.Vertical, 10);
                    box.Append(plain);
                }

                plain.Append(choice.Widget);
            }
            else if (group is null || option.Group != choices[^1].Option.Group)
            {
                group = Adw.PreferencesGroup.New();
                if (option.Group is not null) group.SetTitle(Markup.Escape(option.Group));
                box.Append(group);
            }

            choice.Check.OnToggled += (_, _) =>
            {
                if (!updating && choice.Check.GetActive()) events.Change(option.Value);
            };
            choices.Add(choice);
            if (style == RadioStyle.Rows) group!.Add(choice.Widget);
        }
    }

    private void DropChoices()
    {
        foreach (Choice choice in choices) choice.Icon.Dispose();
        choices.Clear();
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        choices.SelectMany(choice => Automation.Geometry.Part(choice.Widget, choice.Option.Value, choice.Option.Title, choice.Check.GetActive()));
#endif

    private abstract class Choice
    {
        protected Choice(Option option, IconImage icon, Gtk.CheckButton group)
        {
            Option = option;
            Icon = icon;
            Check.SetGroup(group);
        }

        public Option Option { get; }

        public IconImage Icon { get; }

        public abstract Gtk.Widget Widget { get; }

        public Gtk.CheckButton Check { get; } = Gtk.CheckButton.New();

        protected BadgeLabel Badge { get; } = new();

        public virtual void Show(Option option, bool chosen)
        {
            Widget.SetSensitive(option.Disabled != true);
            Icon.Show(option.Icon);
            Badge.Show(option.Badge);
            Check.SetAccessibleLabel(option.Title);
            Check.SetActive(chosen);
            Widget.SetClass("omn-destructive", option.Destructive == true && chosen);
        }
    }

    private sealed class RowChoice : Choice
    {
        private readonly Adw.ActionRow row = Adw.ActionRow.New();

        public RowChoice(Option option, IconImage icon, Gtk.CheckButton group)
            : base(option, icon, group)
        {
            Check.SetValign(Gtk.Align.Center);
            row.AddPrefix(icon.Widget);
            row.AddPrefix(Check);
            row.AddSuffix(Badge.Widget);
            row.SetActivatableWidget(Check);
        }

        public override Gtk.Widget Widget => row;

        public override void Show(Option option, bool chosen)
        {
            row.SetTitle(Markup.Escape(option.Title));
            row.SetSubtitle(Markup.Escape(option.Detail ?? ""));
            base.Show(option, chosen);
        }
    }

    /// <summary>The title of a choice over what it means.</summary>
    private sealed class ChoiceWords
    {
        private readonly Gtk.Label title = Gtk.Label.New(null);
        private readonly Gtk.Label detail = Gtk.Label.New(null);

        public ChoiceWords(BadgeLabel badge)
        {
            title.AddCssClass("heading");
            detail.AddCssClass("dim-label");
            foreach (Gtk.Label label in new[] { title, detail })
            {
                label.SetXalign(0);
                label.SetWrap(true);
                label.SetWrapMode(Pango.WrapMode.WordChar);
            }

            Gtk.Box line = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
            line.Append(title);
            line.Append(badge.Widget);
            Widget.Append(line);
            Widget.Append(detail);
        }

        public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Vertical, 3);

        public void Show(Option option)
        {
            title.SetText(option.Title);
            detail.SetVisible(!string.IsNullOrEmpty(option.Detail));
            detail.SetText(option.Detail ?? "");
        }
    }

    /// <summary>A choice on the ground of the page.</summary>
    private sealed class PlainChoice : Choice
    {
        private readonly ChoiceWords words;

        public PlainChoice(Option option, IconImage icon, Gtk.CheckButton group)
            : base(option, icon, group)
        {
            words = new ChoiceWords(Badge);
            Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
            content.Append(icon.Widget);
            content.Append(words.Widget);
            Check.SetChild(content);
            Check.AddCssClass("omn-plain-choice");
        }

        public override Gtk.Widget Widget => Check;

        public override void Show(Option option, bool chosen)
        {
            words.Show(option);
            base.Show(option, chosen);
        }
    }

    /// <summary>A card with a large icon above its words and the ring in its corner. All of it chooses.</summary>
    private sealed class CardChoice : Choice
    {
        private readonly Gtk.Overlay card = Gtk.Overlay.New();
        private readonly ChoiceWords words;

        public CardChoice(Option option, IconImage icon, Gtk.CheckButton group)
            : base(option, icon, group)
        {
            words = new ChoiceWords(Badge);
            icon.Widget.SetHalign(Gtk.Align.Start);
            icon.Widget.SetMarginBottom(12);
            Gtk.Box content = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
            content.AddCssClass("omn-choice-card");
            content.Append(icon.Widget);
            content.Append(words.Widget);
            card.AddCssClass("card");
            card.SetChild(content);
            Check.SetHalign(Gtk.Align.End);
            Check.SetValign(Gtk.Align.Start);
            Check.AddCssClass("omn-choice-ring");
            card.AddOverlay(Check);
            Gtk.GestureClick click = Gtk.GestureClick.New();
            click.OnReleased += (_, _) => Check.SetActive(true);
            card.AddController(click);
        }

        public override Gtk.Widget Widget => card;

        public override void Show(Option option, bool chosen)
        {
            words.Show(option);
            card.SetClass("omn-chosen", chosen);
            base.Show(option, chosen);
        }
    }
}

internal sealed class SliderRowView : GtkView<SliderRowProps>
{
    private static readonly TimeSpan Pause = TimeSpan.FromMilliseconds(500);
    private readonly SliderRowEvents events;
    private readonly Adw.ActionRow row = Adw.ActionRow.New();
    private readonly Gtk.Label value = Gtk.Label.New(null);
    private readonly Gtk.Scale scale = Gtk.Scale.NewWithRange(Gtk.Orientation.Horizontal, 0, 1, 1);
    private SliderRowProps? shown;
    private Action? pending;
    private bool held;
    private bool updating;

    public SliderRowView(SliderRowEvents events, Kit kit)
    {
        this.events = events;
        value.AddCssClass("dim-label");
        value.AddCssClass("numeric");
        scale.SetValign(Gtk.Align.Center);
        scale.SetDrawValue(false);
        scale.OnValueChanged += (_, _) => Change();
        Gtk.EventControllerLegacy pointer = Gtk.EventControllerLegacy.New();
        pointer.SetPropagationPhase(Gtk.PropagationPhase.Capture);
        pointer.OnEvent += (_, _) =>
        {
            Gdk.EventType? kind = pointer.GetCurrentEvent()?.GetEventType();
            if (kind is Gdk.EventType.ButtonPress or Gdk.EventType.TouchBegin) held = true;
            if (kind is Gdk.EventType.ButtonRelease or Gdk.EventType.TouchEnd or Gdk.EventType.TouchCancel)
            {
                held = false;
                // The scale handles the release after this.
                if (pending is not null) MainLoop.Soon(Commit);
            }

            return false;
        };
        scale.AddController(pointer);
        row.AddSuffix(value);
        row.AddSuffix(scale);

        // The words beside it need the room more in a narrow window.
        void Follow() => scale.SetSizeRequest(kit.Narrow ? 110 : 200, -1);
        kit.ShapeChanged += Follow;
        AtEnd(() => kit.ShapeChanged -= Follow);
        Follow();
        AtEnd(() => pending?.Invoke());
    }

    public override Gtk.Widget Widget => row;

    public override bool IsRow => true;

    public override void Update(SliderRowProps props, PropertyChanges changes)
    {
        shown = props;
        row.SetTitle(Markup.Escape(props.Title));
        row.SetSubtitle(Markup.Escape(props.Subtitle ?? ""));
        row.SetSensitive(props.Disabled != true);
        value.SetVisible(props.ValueLabel is not null);
        value.SetText(props.ValueLabel ?? "");
        scale.SetAccessibleLabel(props.Title);
        updating = true;
        if (changes.HasAny(nameof(SliderRowProps.Min), nameof(SliderRowProps.Max), nameof(SliderRowProps.Step)))
        {
            scale.SetRange(props.Min, Math.Max(props.Max, props.Min + double.Epsilon));
            scale.SetIncrements(props.Step, Math.Max(props.Step, (props.Max - props.Min) / 10));
        }

        if (Math.Abs(scale.GetValue() - props.Value) > 1e-9) scale.SetValue(props.Value);
        updating = false;
    }

    private double Current()
    {
        double step = shown!.Step;
        return step <= 0 ? scale.GetValue() : Math.Clamp(shown.Min + (Math.Round((scale.GetValue() - shown.Min) / step) * step), shown.Min, shown.Max);
    }

    private void Change()
    {
        if (updating || shown is null) return;
        double current = Current();
        if (Math.Abs(current - scale.GetValue()) > 1e-9)
        {
            updating = true;
            scale.SetValue(current);
            updating = false;
        }

        if (Math.Abs(current - shown.Value) > 1e-9)
        {
            shown = shown with { Value = current };
            events.Change(current);
        }

        pending?.Invoke();
        pending = MainLoop.After(Pause, () =>
        {
            if (!held) Commit();
        });
    }

    private void Commit()
    {
        if (pending is null) return;
        pending();
        pending = null;
        events.Commit(Current());
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Automation.Geometry.Part(scale, "slider", null, false);
#endif
}
