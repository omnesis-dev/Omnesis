// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Input;
using Windows.System;

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>
/// A text field under its label. In a group it is a row of the card the group makes; a field for several
/// lines on a card takes the card for its frame.
/// </summary>
internal sealed class TextRowView : WinView<TextRowProps>
{
    /// <summary>Enough for a number, a date or a time.</summary>
    private const double ShortWidth = 240;
    private readonly TextRowEvents events;
    private readonly ContentControl holder = Look.NewHolder();
    private readonly TextBlock label = Look.NewText("BodyStrongTextBlockStyle");
    private readonly TextBlock note = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
    private readonly BusyMark busy = new();
    private readonly Grid line = new();
    private readonly StackPanel form = new() { Spacing = 6 };
    private Border? surface;
    private CardView? writing;
    private readonly PanelSlot trailing = PanelSlot.Line(8);
    private TextField? field;
    private TextRowProps? shown;
    private readonly TypedText typed = new();

    public TextRowView(TextRowEvents events)
    {
        this.events = events;
        line.ColumnDefinitions.Add(new ColumnDefinition());
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(busy.Element, 1);
        Grid.SetColumn(trailing.Panel, 2);
        busy.Element.Margin = trailing.Panel.Margin = new Thickness(8, 0, 0, 0);
        line.Children.Add(busy.Element);
        line.Children.Add(trailing.Panel);
        form.Children.Add(label);
        form.Children.Add(line);
        form.Children.Add(note);
        holder.Content = form;
    }

    public override FrameworkElement Element => holder;

    public override bool IsRow => surface is not null;

    public override bool Joins => surface is not null;

    public override void Join(bool first, bool last)
    {
        if (surface is not null) surface.CornerRadius = Corners.Of(first, last);
    }

    public override bool Grows => true;

    public override void Update(TextRowProps props, PropertyChanges changes)
    {
        shown = props;
        if (field is null) Create(props);
        if (typed.Show(props.Value, field!.Text) is { } text) field.Text = text;
        // Written on a card there is no label above it, so the field itself says what it is for.
        field.Placeholder = props.Placeholder ?? (props.Bare == true ? props.Label : "");
        AutomationProperties.SetName(field.Input, props.Label);
        AutomationProperties.SetHelpText(field.Input, props.Error ?? props.Help ?? "");
        label.Text = props.Label;
        note.Type("CaptionTextBlockStyle", props.Error is null ? TextTone.Secondary : TextTone.Danger);
        note.Show(props.Error ?? props.Help);
        holder.IsEnabled = props.Disabled != true;
        busy.Show(props.Busy == true);
        if (changes.Has(nameof(TextRowProps.Focus)) && props.Focus == true) field.Input.FocusWhenShown();
    }

    protected override void Placed()
    {
        bool several = shown?.Input == TextInput.Multiline;
        bool dialog = Ancestor<DialogView>() is not null;
        writing = shown?.Bare == true ? Ancestor<CardView>() : null;
        if (several && writing is not null && field is ParagraphField paragraph)
        {
            paragraph.TakeSurfaceOf(writing);
            label.Show(false);
        }

        if (several) trailing.Panel.VerticalAlignment = VerticalAlignment.Top;
        // A whole text has a frame of its own, which a card would only repeat.
        if (Parent is not GroupView || dialog || Ancestor<CardView>() is not null || shown?.Document == true) return;
        surface = new Border { CornerRadius = Corners.Of(), BorderThickness = new Thickness(1), Padding = new Thickness(16, 12, 16, 16) };
        surface.Wear(null, ("Background", "OmnesisRowBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));
        holder.Content = null;
        surface.Child = form;
        holder.Content = surface;
    }

#if AUTOMATION
    /// <summary>A short field ends well before its row does.</summary>
    protected override FrameworkElement Shown =>
        this.field is not null && !double.IsInfinity(line.ColumnDefinitions[0].MaxWidth) ? this.field.Input : holder;
#endif

    protected override ISlot Slot(string slot) => slot == Slots.Trailing ? trailing : base.Slot(slot);

    private void Create(TextRowProps props)
    {
        TextInput input = props.Input ?? TextInput.Text;
        field = input switch
        {
            TextInput.Text or TextInput.Email or TextInput.Url or TextInput.Number or TextInput.Time => new LineField(input),
            TextInput.Secret => new SecretField(),
            TextInput.Date => new DateField(),
            TextInput.Multiline => new ParagraphField(whole: props.Document == true),
        };
        line.Children.Insert(0, field.Element);
        if (input is TextInput.Number or TextInput.Date or TextInput.Time)
        {
            line.ColumnDefinitions[0].MaxWidth = ShortWidth;
        }

        field.Changed += TakeText;
        field.Input.LostFocus += (_, _) => events.Blur();
        // A field for several lines takes every Enter for itself before it reports the key, so its shortcut is read ahead of it.
        if (input == TextInput.Multiline) field.Input.PreviewKeyDown += (_, key) => SubmitOn(key, Keys.IsDown(VirtualKey.Control));
        else field.Input.KeyDown += (_, key) => SubmitOn(key, true);

        void SubmitOn(KeyRoutedEventArgs key, bool meant)
        {
            if (key.Key != VirtualKey.Enter || !meant || !events.HasSubmit) return;
            key.Handled = true;
            // The field reports a change a little later than the key that made it, which can be after this one.
            TakeText();
            events.Submit(field.Text);
        }

        void TakeText()
        {
            if (typed.Take(field.Text)) events.Change(typed.Agreed);
        }
    }
}

internal static class Keys
{
    public static bool IsDown(VirtualKey key) =>
        Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(key).HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);
}

/// <summary>A field for one kind of text.</summary>
internal abstract class TextField
{
    public event Action? Changed;

    public virtual FrameworkElement Element => Input;

    /// <summary>The part with the text, which has the keyboard focus.</summary>
    public abstract Control Input { get; }

    public abstract string Text { get; set; }

    public abstract string Placeholder { set; }

    protected void RaiseChanged() => Changed?.Invoke();
}

internal class LineField : TextField
{
    public LineField(TextInput input)
    {
        Box.IsSpellCheckEnabled = input == TextInput.Text;
        Box.InputScope = new InputScope
        {
            Names =
            {
                new InputScopeName(input switch
                {
                    TextInput.Email => InputScopeNameValue.EmailSmtpAddress,
                    TextInput.Url => InputScopeNameValue.Url,
                    TextInput.Number => InputScopeNameValue.Number,
                    TextInput.Text or TextInput.Secret or TextInput.Date or TextInput.Time or TextInput.Multiline => InputScopeNameValue.Default,
                }),
            },
        };
        Box.TextChanged += (_, _) => RaiseChanged();
    }

    public override Control Input => Box;

    /// <summary>Lines end with a line feed, as everywhere outside this control.</summary>
    public override string Text
    {
        get => Box.Text.Replace("\r\n", "\n").Replace('\r', '\n');
        set
        {
            int caret = Box.SelectionStart;
            Box.Text = value;
            Box.SelectionStart = Math.Min(caret, Box.Text.Length);
        }
    }

    public override string Placeholder
    {
        set => Box.PlaceholderText = value;
    }

    protected TextBox Box { get; } = new();
}

internal sealed class SecretField : TextField
{
    private readonly PasswordBox box = new();

    public SecretField() => box.PasswordChanged += (_, _) => RaiseChanged();

    public override Control Input => box;

    public override string Text
    {
        get => box.Password;
        set => box.Password = value;
    }

    public override string Placeholder
    {
        set => box.PlaceholderText = value;
    }
}

/// <summary>A date as 2030-03-12, typed or picked from a calendar.</summary>
internal sealed class DateField : LineField
{
    private readonly Grid grid = new() { ColumnSpacing = 4 };

    public DateField()
        : base(TextInput.Date)
    {
        CalendarView calendar = new() { SelectionMode = CalendarViewSelectionMode.Single };
        Flyout flyout = new() { Content = calendar };
        Button button = new() { Content = Symbols.NewIcon(SymbolName.Calendar), Flyout = flyout };
        AutomationProperties.SetName(button, "Choose a Date");
        ToolTipService.SetToolTip(button, "Choose a Date");
        grid.ColumnDefinitions.Add(new ColumnDefinition());
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(button, 1);
        grid.Children.Add(Box);
        grid.Children.Add(button);
        bool filling = false;
        flyout.Opening += (_, _) =>
        {
            if (!DateOnly.TryParseExact(Text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out DateOnly date)) return;
            DateTimeOffset day = new(date.ToDateTime(new TimeOnly(12, 0)));
            filling = true;
            calendar.SelectedDates.Clear();
            calendar.SelectedDates.Add(day);
            calendar.SetDisplayDate(day);
            filling = false;
        };
        calendar.SelectedDatesChanged += (_, change) =>
        {
            if (filling || change.AddedDates.Count == 0) return;
            Text = change.AddedDates[0].ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            flyout.Hide();
        };
    }

    public override FrameworkElement Element => grid;
}

internal sealed class ParagraphField : LineField
{
    /// <param name="whole">The field holds a whole text, not a remark.</param>
    public ParagraphField(bool whole)
        : base(TextInput.Text)
    {
        Box.AcceptsReturn = true;
        Box.TextWrapping = TextWrapping.Wrap;
        Box.MinHeight = whole ? 320 : 88;
        Box.MaxHeight = whole ? 560 : 260;
        if (whole) Box.FontFamily = Look.Resource<FontFamily>("OmnesisMonospace");
        ScrollViewer.SetVerticalScrollBarVisibility(Box, ScrollBarVisibility.Auto);
    }

    /// <summary>The card is the frame of the field, also while the keyboard is in it.</summary>
    public void TakeSurfaceOf(CardView card)
    {
        SolidColorBrush clear = new(Microsoft.UI.Colors.Transparent);
        foreach (string state in new[] { "", "PointerOver", "Focused", "Disabled" }) Box.Resources[$"TextControlBackground{state}"] = clear;
        Box.Resources["TextControlBorderThemeThicknessFocused"] = new Thickness(0);
        Box.Resources["TextControlBorderThemeThickness"] = new Thickness(0);
        Box.BorderThickness = new Thickness(0);
        Box.Padding = new Thickness(0, 2, 0, 2);
        Box.GotFocus += (_, _) => card.Writing(true);
        Box.LostFocus += (_, _) => card.Writing(false);
    }
}
