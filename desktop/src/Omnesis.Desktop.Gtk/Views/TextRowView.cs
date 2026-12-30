// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class TextRowView : GtkView<TextRowProps>
{
    private readonly TextRowEvents events;
    private readonly BusyMark busy = new();
    private readonly BoxSlot trailing = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 6));
    private TextField? shownField;
    private bool updating;

    public TextRowView(TextRowEvents events)
    {
        this.events = events;
        trailing.Box.SetValign(Gtk.Align.Center);
    }

    public override Gtk.Widget Widget => Field.Row;

    public override bool IsRow => true;

    private TextField Field => shownField ?? throw new InvalidOperationException("A text row is drawn after its first update.");

    // The kind of field decides which row GTK needs, and only the properties say it.
    private string? name;

    public override void SetName(string value)
    {
        name = value;
        shownField?.Row.SetName(value);
    }

    public override void EventsChanged() => shownField?.SubmitsItself(events.HasSubmit);

    public override void Update(TextRowProps props, PropertyChanges changes)
    {
        if (shownField is null) Create(props);
        TextField current = Field;
        updating = true;
        if (current.Text != props.Value) current.Text = props.Value;
        updating = false;
        current.Label = props.Label;
        current.Placeholder = props.Placeholder;
        current.Bare = props.Bare == true;
        current.Note.SetVisible(props.Error is not null || props.Help is not null);
        current.Note.SetText(props.Error ?? props.Help ?? "");
        current.Note.SetClass("error", props.Error is not null);
        current.Note.SetClass("dim-label", props.Error is null);
        current.Frame.SetClass("error", props.Error is not null);
        if ((props.Error ?? props.Help) is { } note) current.Input.SetAccessibleDescription(note);
        current.Row.SetSensitive(props.Disabled != true);
        busy.Show(props.Busy == true);
        if (changes.Has(nameof(TextRowProps.Focus)) && props.Focus == true) Focus.WhenShown(current.Row, current.TakeFocus);
    }

#if AUTOMATION
    protected override Gtk.Widget Aim => Field.Aim;
#endif

    protected override ISlot Slot(string slot) => slot == Slots.Trailing ? trailing : base.Slot(slot);

    private void Create(TextRowProps props)
    {
        TextInput input = props.Input ?? TextInput.Text;
        shownField = input switch
        {
            TextInput.Text or TextInput.Email or TextInput.Url or TextInput.Number or TextInput.Time => new LineField(input),
            TextInput.Secret => new LineField(input),
            TextInput.Date => new DateField(),
            TextInput.Multiline => new ParagraphField(whole: props.Document == true),
        };
        if (name is not null) shownField.Row.SetName(name);
        shownField.AddSuffix(busy.Widget);
        shownField.AddSuffix(trailing.Box);
        shownField.SubmitsItself(events.HasSubmit);
        shownField.Changed += () =>
        {
            if (!updating) events.Change(Field.Text);
        };
        shownField.Submitted += () => events.Submit(Field.Text);
        Gtk.EventControllerFocus focus = Gtk.EventControllerFocus.New();
        focus.OnLeave += (_, _) => events.Blur();
        shownField.Input.AddController(focus);
    }
}

/// <summary>A row for one kind of text.</summary>
internal abstract class TextField
{
    protected TextField()
    {
        Row.SetActivatable(false);
        Row.SetFocusable(false);
        Row.AddCssClass("omn-field-holder");
        Row.SetChild(Lines);
        Lines.AddCssClass("omn-field-row");
        Note.SetXalign(0);
        Note.SetWrap(true);
        Note.SetWrapMode(Pango.WrapMode.WordChar);
        Note.AddCssClass("caption");
        Note.SetVisible(false);
    }

    public event Action? Changed;

    public event Action? Submitted;

    public Adw.PreferencesRow Row { get; } = Adw.PreferencesRow.New();

    /// <summary>The label, the field and the note below it.</summary>
    protected Gtk.Box Lines { get; } = Gtk.Box.New(Gtk.Orientation.Vertical, 5);

    /// <summary>What draws the edge of the field.</summary>
    public abstract Gtk.Widget Frame { get; }

    /// <summary>The part with the text, which has the keyboard focus.</summary>
    public abstract Gtk.Widget Input { get; }

    /// <summary>What a pointer finds where the text is.</summary>
    public virtual Gtk.Widget Aim => Input;

    /// <summary>Help, or what is wrong with the text.</summary>
    public Gtk.Label Note { get; } = Gtk.Label.New(null);

    public abstract string Text { get; set; }

    public abstract string Label { set; }

    public abstract string? Placeholder { set; }

    /// <summary>The card around the field is its frame, and the label is only spoken.</summary>
    public virtual bool Bare { get; set; }

    public abstract void AddSuffix(Gtk.Widget widget);

    /// <param name="submits">Enter reports the text here instead of pressing the default button.</param>
    public abstract void SubmitsItself(bool submits);

    public abstract void TakeFocus();

    protected void RaiseChanged() => Changed?.Invoke();

    protected void RaiseSubmitted() => Submitted?.Invoke();
}

internal class LineField : TextField
{
    /// <summary>Enough for a number, a date or a time.</summary>
    private const int ShortWidth = 180;
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Widget control;
    private readonly Gtk.Editable editable;
    private readonly Gtk.Text text;
    private readonly Gtk.Box line = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
    private bool submits;

    public LineField(TextInput input)
    {
        if (input == TextInput.Secret)
        {
            Gtk.PasswordEntry secret = Gtk.PasswordEntry.New();
            secret.SetShowPeekIcon(true);
            secret.OnActivate += (_, _) => Entered();
            (control, editable) = (secret, secret);
        }
        else
        {
            Gtk.Entry entry = Gtk.Entry.New();
            entry.SetInputPurpose(input switch
            {
                TextInput.Email => Gtk.InputPurpose.Email,
                TextInput.Url => Gtk.InputPurpose.Url,
                TextInput.Number => Gtk.InputPurpose.Number,
                TextInput.Text or TextInput.Secret or TextInput.Date or TextInput.Time or TextInput.Multiline => Gtk.InputPurpose.FreeForm,
            });
            entry.OnActivate += (_, _) => Entered();
            (control, editable) = (entry, entry);
        }

        text = (Gtk.Text)editable.GetDelegate()!;
        bool small = input is TextInput.Number or TextInput.Date or TextInput.Time;
        control.SetHexpand(!small);
        control.SetValign(Gtk.Align.Center);
        if (small)
        {
            control.SetSizeRequest(ShortWidth, -1);
            editable.SetWidthChars(1);
        }

        title.SetXalign(0);
        title.SetWrap(true);
        title.SetWrapMode(Pango.WrapMode.WordChar);
        title.SetMnemonicWidget(text);
        line.Append(control);
        Lines.Append(title);
        Lines.Append(line);
        Lines.Append(Note);
        editable.OnChanged += (_, _) => RaiseChanged();

        void Entered()
        {
            if (submits) RaiseSubmitted();
        }
    }

    public override Gtk.Widget Frame => control;

    public override Gtk.Widget Input => text;

    public override string Text
    {
        get => editable.GetText();
        set
        {
            int caret = editable.GetPosition();
            editable.SetText(value);
            editable.SetPosition(Math.Min(caret, new StringInfo(value).LengthInTextElements));
        }
    }

    public override string Label
    {
        set
        {
            title.SetText(value);
            text.SetAccessibleLabel(value);
        }
    }

    public override string? Placeholder
    {
        set => text.SetPlaceholderText(value);
    }

    public override void AddSuffix(Gtk.Widget widget) => line.Append(widget);

    public override void SubmitsItself(bool value)
    {
        submits = value;
        text.SetActivatesDefault(!value);
    }

    public override void TakeFocus() => text.GrabFocusWithoutSelecting();
}

/// <summary>A date as 2030-03-12, typed or picked from a calendar.</summary>
internal sealed class DateField : LineField
{
    private readonly Gtk.Calendar calendar = Gtk.Calendar.New();

    public DateField()
        : base(TextInput.Date)
    {
        Gtk.Popover popover = Gtk.Popover.New();
        popover.SetChild(calendar);
        Gtk.MenuButton button = Gtk.MenuButton.New();
        button.ShowIcon("x-office-calendar-symbolic");
        button.SetTooltipText("Choose a Date");
        button.SetValign(Gtk.Align.Center);
        button.AddCssClass("flat");
        button.SetPopover(popover);
        AddSuffix(button);
        popover.OnMap += (_, _) =>
        {
            if (!DateOnly.TryParseExact(Text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out DateOnly date)) return;
            calendar.SelectDay(GLib.DateTime.NewLocal(date.Year, date.Month, date.Day, 0, 0, 0)!);
        };
        calendar.OnDaySelected += (_, _) =>
        {
            if (!popover.GetMapped()) return;
            GLib.DateTime chosen = calendar.GetDate();
            Text = new DateOnly(chosen.GetYear(), chosen.GetMonth(), chosen.GetDayOfMonth()).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        };
    }
}

internal sealed class ParagraphField : TextField
{
    private readonly Gtk.Widget frame;
    private readonly Gtk.Overlay overlay = Gtk.Overlay.New();
    private readonly Gtk.Label title = Gtk.Label.New(null);
    private readonly Gtk.Box heading = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
    private readonly Gtk.TextView view = Gtk.TextView.New();
    private readonly Gtk.Label placeholder = Gtk.Label.New(null);
    private string? hint;

    /// <param name="whole">The field holds a whole text, not a remark.</param>
    public ParagraphField(bool whole)
    {
        view.SetMonospace(whole);
        title.SetXalign(0);
        title.SetHexpand(true);
        title.AddCssClass("omn-field-title");
        heading.Append(title);
        view.SetWrapMode(Gtk.WrapMode.WordChar);
        view.SetAcceptsTab(false);
        view.AddCssClass("omn-paragraph");
        placeholder.SetXalign(0);
        placeholder.SetYalign(0);
        placeholder.SetCanTarget(false);
        placeholder.AddCssClass("dim-label");
        placeholder.SetWrap(true);

        frame = TextLayout.Scroll(view, minimumHeight: whole ? 320 : 72, maximumHeight: whole ? 560 : 260);
        overlay.SetChild(frame);
        overlay.AddOverlay(placeholder);

        Lines.Append(heading);
        Lines.Append(overlay);
        Lines.Append(Note);

        view.GetBuffer().OnChanged += (_, _) =>
        {
            placeholder.SetVisible(view.GetBuffer().GetCharCount() == 0);
            RaiseChanged();
        };
        Gtk.EventControllerKey keys = Gtk.EventControllerKey.New();
        keys.OnKeyPressed += (_, key) =>
        {
            if (key.Keyval is not (Gdk.Constants.KEY_Return or Gdk.Constants.KEY_KP_Enter) || !key.State.HasFlag(Gdk.ModifierType.ControlMask)) return false;
            RaiseSubmitted();
            return true;
        };
        view.AddController(keys);

        // A card that is written on shows it, as a field would.
        Gtk.EventControllerFocus focus = Gtk.EventControllerFocus.New();
        focus.OnEnter += (_, _) => (Bare ? Card() : null)?.AddCssClass("omn-writing");
        focus.OnLeave += (_, _) => Card()?.RemoveCssClass("omn-writing");
        view.AddController(focus);
    }

    /// <summary>The card whose surface is that of the field, if it stands on one.</summary>
    private Gtk.Widget? Card()
    {
        for (Gtk.Widget? above = Row.GetParent(); above is not null; above = above.GetParent())
        {
            if (above.HasCssClass("omn-card-padding")) return above.GetParent();
        }

        return null;
    }

    public override Gtk.Widget Frame => frame;

    public override Gtk.Widget Input => view;

    public override Gtk.Widget Aim => overlay;

    public override string Text
    {
        get => view.GetBuffer().Read();
        set => view.GetBuffer().Replace(value);
    }

    public override string Label
    {
        set
        {
            title.SetText(value);
            view.SetAccessibleLabel(value);
            ShowLabel();
        }
    }

    public override string? Placeholder
    {
        set
        {
            hint = value;
            ShowLabel();
        }
    }

    public override bool Bare
    {
        get;
        set
        {
            field = value;
            ShowLabel();
        }
    }

    public override void AddSuffix(Gtk.Widget widget) => heading.Append(widget);

    private void ShowLabel()
    {
        heading.SetVisible(!Bare);
        frame.SetClass("omn-field-area", !Bare);
        placeholder.SetClass("omn-field-hint", !Bare);
        placeholder.SetText(hint ?? (Bare ? title.GetText() : ""));
    }

    public override void SubmitsItself(bool submits)
    {
        // Enter starts a new line here, and Ctrl+Enter reports the text either way.
    }

    public override void TakeFocus() => view.GrabFocus();
}

internal static class TextBuffers
{
    public static string Read(this Gtk.TextBuffer buffer)
    {
        buffer.GetBounds(out Gtk.TextIter start, out Gtk.TextIter end);
        return buffer.GetText(start, end, includeHiddenChars: true);
    }

    /// <summary>Changes only the part that differs, so the caret and undo survive.</summary>
    public static void Replace(this Gtk.TextBuffer buffer, string next)
    {
        string old = buffer.Read();
        if (old == next) return;
        int start = 0;
        while (start < old.Length && start < next.Length && old[start] == next[start]) start++;
        int same = 0;
        while (same < old.Length - start && same < next.Length - start && old[^(same + 1)] == next[^(same + 1)]) same++;
        // Half of a surrogate pair is not a character GTK can count.
        if (start > 0 && char.IsHighSurrogate(old[start - 1])) start--;
        if (same > 0 && char.IsLowSurrogate(old[^same])) same--;
        buffer.BeginUserAction();
        buffer.GetIterAtOffset(out Gtk.TextIter from, Characters(old.AsSpan(0, start)));
        buffer.GetIterAtOffset(out Gtk.TextIter to, Characters(old.AsSpan(0, old.Length - same)));
        buffer.Delete(from, to);
        buffer.GetIterAtOffset(out Gtk.TextIter at, Characters(old.AsSpan(0, start)));
        string added = next[start..(next.Length - same)];
        if (added.Length > 0) buffer.Insert(at, added, -1);
        buffer.EndUserAction();
    }

    private static int Characters(ReadOnlySpan<char> text)
    {
        int count = 0;
        foreach (char unit in text)
        {
            if (!char.IsLowSurrogate(unit)) count++;
        }

        return count;
    }
}
