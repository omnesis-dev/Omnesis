// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Text;
using Microsoft.UI.Xaml.Automation;
using Omnesis.Desktop.Shared.Client;
using Windows.Foundation;
using Windows.UI.ViewManagement;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>What an answer used, in order, on one line in the colours of the sources.</summary>
internal sealed class TrailView : WinView<TrailProps>
{
    /// <summary>The words of a trail are a little smaller than those of the page it stands beside.</summary>
    public const double SmallText = 12;
    private readonly Kit kit;
    private readonly PanelSlot items;

    public TrailView(Kit kit)
    {
        this.kit = kit;
        items = new PanelSlot(new StackPanel(), hidesWhenEmpty: false)
        {
            Placing = child => ((TrailItemView)child).LineChanged = Arrange,
        };
        items.Changed += () => kit.AfterPatch(Arrange);
    }

    public override FrameworkElement Element => items.Panel;

    public override bool Grows => true;

    public override void Update(TrailProps props, PropertyChanges changes) => AutomationProperties.SetName(items.Panel, props.Label);

    protected override ISlot Slot(string name) => name == Slots.Children ? items : base.Slot(name);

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
internal sealed class TrailItemView : WinView<TrailItemProps>
{
    private const int IconSide = 15;
    private const int SquareSide = 19;
    /// <summary>Where the middle of the icon lies: beside the first line of the title.</summary>
    private const int IconMiddle = 15;
    /// <summary>Between two cards, and around a day.</summary>
    private const double Space = 22;
    private readonly TrailItemEvents events;
    private readonly Kit kit;
    private readonly Grid grid = new();
    private readonly TextBlock heading = Look.NewText("CaptionTextBlockStyle", TextTone.Tertiary);
    private readonly TrailLine headingLine = new(null);
    private readonly TrailLine line = new((IconMiddle - 11, IconMiddle + 11));
    private readonly IconImage icon;
    private readonly IconImage kind;
    private readonly Button button = new();
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle", maxLines: 2);
    private readonly TextBlock subtitle = Look.NewText("CaptionTextBlockStyle", TextTone.Tertiary);
    private readonly PanelSlot actions = PanelSlot.Line(2);
    private readonly PanelSlot children = PanelSlot.Column(8);
    private string? color;

    public TrailItemView(TrailItemEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        icon = new IconImage(kit.Assets, IconSide, IconSide);
        kind = new IconImage(kit.Assets, 12, 12);
        AutomationProperties.SetHeadingLevel(heading, Microsoft.UI.Xaml.Automation.Peers.AutomationHeadingLevel.Level3);
        heading.FontSize = 11;
        heading.FontWeight = FontWeights.SemiBold;
        heading.CharacterSpacing = 60;

        Grid place = new() { Height = 2 * IconMiddle, VerticalAlignment = VerticalAlignment.Top };
        place.Children.Add(icon.Element);

        title.FontSize = 13;
        kind.Element.VerticalAlignment = VerticalAlignment.Top;
        kind.Element.Margin = new Thickness(0, 4, 6, 0);
        Grid named = new();
        named.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        named.ColumnDefinitions.Add(new ColumnDefinition());
        Put(named, kind.Element, 0, 0);
        Put(named, title, 0, 1);
        button.Content = named;
        button.Wear("OmnesisLineButtonStyle");
        button.Padding = new Thickness(4, 1, 4, 1);
        button.Margin = new Thickness(-4, -1, 0, -1);
        button.HorizontalAlignment = HorizontalAlignment.Left;
        button.Click += (_, _) => events.Activate();

        actions.Panel.VerticalAlignment = VerticalAlignment.Top;
        // Its buttons are taller than a line, and the title stays beside its icon.
        actions.Panel.Margin = new Thickness(0, -7, 0, -7);
        button.VerticalAlignment = VerticalAlignment.Top;
        StackingPanel first = new() { Horizontal = true, Gap = 4 };
        first.Children.Add(button);
        first.Children.Add(actions.Panel);

        StackingPanel words = new() { Gap = 3 };
        words.Children.Add(first);
        words.Children.Add(subtitle);
        words.Children.Add(children.Panel);
        Border card = new() { Child = words, CornerRadius = new CornerRadius(6), Padding = new Thickness(8, 6, 8, 6), Margin = new Thickness(0, 0, 0, Space) };
        card.Wear(null, ("Background", "OmnesisChoiceBrush"));

        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(TrailLine.Width) });
        grid.ColumnDefinitions.Add(new ColumnDefinition());
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        Put(grid, headingLine.Element, 0, 0);
        Put(grid, heading, 0, 1);
        Put(grid, line.Element, 1, 0);
        Put(grid, place, 1, 0);
        Put(grid, card, 1, 1);
    }

    public override FrameworkElement Element => grid;

    public Action? LineChanged { get; set; }

    private string? Group { get; set; }

    /// <summary>Shows the day where it changes, and carries the line on to the next item.</summary>
    public void Join(TrailItemView? before, TrailItemView? after)
    {
        bool starts = Group is not null && Group != before?.Group;
        Look.Show(heading, starts);
        heading.Margin = new Thickness(0, before is null ? Space : 0, 0, Space);
        headingLine.Element.Show(starts);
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
            heading.Text = props.Group?.ToUpperInvariant() ?? "";
            AutomationProperties.SetName(heading, props.Group ?? "");
            if (LineChanged is { } changed) kit.AfterPatch(changed);
        }

        // A square around a logo takes room of its own.
        icon.Resize(IconSide, props.Icon.Background is null ? IconSide : SquareSide);
        icon.Show(props.Icon);
        kind.Show(props.Kind);
        title.Text = props.Title;
        AutomationProperties.SetName(button, props.Title);
        subtitle.Show(props.Subtitle);
        ShowButton();
    }

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };

    private static void Put(Grid grid, FrameworkElement part, int row, int column)
    {
        Grid.SetRow(part, row);
        Grid.SetColumn(part, column);
        grid.Children.Add(part);
    }

    private void ShowButton() => button.IsHitTestVisible = button.IsTabStop = events.HasActivate;

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Part(button, "activate", title.Text);
#endif
}

/// <summary>
/// The stretch of a trail beside one item, in the colour of its source. It blends into the next
/// colour just before the next item, and fades in and out at the two ends of the trail.
/// </summary>
internal sealed class TrailLine
{
    public const double Width = 28;
    private const double Thickness = 1.5;
    private const double Strength = 0.55;
    private const double Blend = 20;
    private static readonly AccessibilitySettings Contrast = new();
    private readonly (int From, int To)? gap;
    private string? color;
    private string? next;
    private bool starts;
    private bool ends;

    /// <param name="gap">Where the line leaves room for an icon.</param>
    public TrailLine((int From, int To)? gap)
    {
        this.gap = gap;
        Element.SizeChanged += (_, _) => Draw();
        Element.ActualThemeChanged += (_, _) => Draw();
        AutomationProperties.SetAccessibilityView(Element, Microsoft.UI.Xaml.Automation.Peers.AccessibilityView.Raw);
    }

    public Border Element { get; } = new() { Width = Thickness, HorizontalAlignment = HorizontalAlignment.Center };

    /// <param name="color">Nothing is a quiet grey.</param>
    public void Show(string? color, string? next, bool starts, bool ends)
    {
        if ((this.color, this.next, this.starts, this.ends) == (color, next, starts, ends)) return;
        (this.color, this.next, this.starts, this.ends) = (color, next, starts, ends);
        Draw();
    }

    private void Draw()
    {
        double height = Element.ActualHeight;
        if (height <= 0) return;
        double strength = Contrast.HighContrast ? 1 : Strength;
        double blend = Math.Min(Blend, height / 2) / height;
        Windows.UI.Color own = Shade(color);
        LinearGradientBrush ink = new() { StartPoint = new Point(0, 0), EndPoint = new Point(0, 1) };
        Stop(0, own, starts ? 0 : strength);
        if (starts) Stop(blend, own, strength);
        if (gap is { } room && room.To / height < 1 - blend)
        {
            // Two stops at one place are an edge.
            Stop(room.From / height, own, starts ? Math.Min(1, room.From / (blend * height)) * strength : strength);
            Stop(room.From / height, own, 0);
            Stop(room.To / height, own, 0);
            Stop(room.To / height, own, strength);
        }

        Stop(1 - blend, own, strength);
        Stop(1, Shade(next), ends ? 0 : strength);
        Element.Background = ink;

        void Stop(double place, Windows.UI.Color shade, double opacity) =>
            ink.GradientStops.Add(new GradientStop { Offset = place, Color = shade with { A = (byte)Math.Round(255 * opacity) } });
    }

    private Windows.UI.Color Shade(string? shade)
    {
        if (shade is not null) return Pictures.ColorFrom(shade);
        uint quiet = Element.ActualTheme == ElementTheme.Dark ? Palette.Decorative.Dark : Palette.Decorative.Light;
        return Pictures.ColorFrom($"#{quiet:x6}");
    }
}

/// <summary>The assistant's own words, small and slanted beside its star.</summary>
internal sealed class RemarkView : WinView<RemarkProps>
{
    private readonly RemarkLine line;

    public RemarkView(RemarkEvents events) => line = new RemarkLine(events.Link, italic: true);

    public override FrameworkElement Element => line.Element;

    public override bool Grows => true;

    public override void Update(RemarkProps props, PropertyChanges changes) => line.Show(props.Spans ?? [new Span { Text = props.Text }]);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Links(Element);
#endif
}

internal sealed class RemarkLine
{
    private readonly SpanLabel words;

    public RemarkLine(Action<string> openLink, bool italic)
    {
        words = new SpanLabel(openLink, selectable: false);
        TextView.Dress(words.Element, TextStyle.Caption, TextTone.Tertiary);
        if (italic) words.Element.FontStyle = Windows.UI.Text.FontStyle.Italic;
        FontIcon star = new() { Glyph = "\u2726", FontFamily = new FontFamily("Segoe UI Symbol"), FontSize = 9 };
        star.Wear(null, ("Foreground", "TextFillColorTertiaryBrush"));
        star.VerticalAlignment = VerticalAlignment.Top;
        star.Margin = new Thickness(0, 4, 0, 0);
        AutomationProperties.SetAccessibilityView(star, Microsoft.UI.Xaml.Automation.Peers.AccessibilityView.Raw);
        Element.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Element.ColumnDefinitions.Add(new ColumnDefinition());
        Grid.SetColumn(words.Element, 1);
        Element.Children.Add(star);
        Element.Children.Add(words.Element);
    }

    public Grid Element { get; } = new() { ColumnSpacing = 4 };

    public void Show(IReadOnlyList<Span> spans) => words.Show(spans);
}

/// <summary>Words of someone: a chat bubble when they were said in a conversation, a barred passage otherwise.</summary>
internal sealed class QuotationView : WinView<QuotationProps>
{
    private static readonly AccessibilitySettings Contrast = new();
    private readonly StackingPanel panel = new() { Gap = 3 };
    private readonly Grid frame = new() { MaxWidth = 560 };
    // A shape in a canvas asks for no room, so the words alone decide how large the bubble is.
    private readonly Canvas ground = new();
    private readonly Microsoft.UI.Xaml.Shapes.Path bubble = new();
    private readonly Border words = new();
    private readonly TextBlock speaker = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
    private readonly TextBlock writer = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
    private readonly SpanLabel text;
    private readonly RemarkLine note;
    private string? color;
    private string? darkColor;
    private bool own;

    public QuotationView(QuotationEvents events)
    {
        text = new SpanLabel(events.Link);
        note = new RemarkLine(events.Link, italic: false);
        speaker.FontWeight = FontWeights.SemiBold;
        writer.FontStyle = Windows.UI.Text.FontStyle.Italic;
        StackingPanel lines = new() { Gap = 2 };
        lines.Children.Add(speaker);
        lines.Children.Add(text.Element);
        lines.Children.Add(writer);
        words.Child = lines;
        ground.Children.Add(bubble);
        frame.Children.Add(ground);
        frame.Children.Add(words);
        frame.SizeChanged += (_, _) => DrawBubble();
        panel.ActualThemeChanged += (_, _) => PaintSpeaker();
        // Only now is the theme of the window known.
        panel.Loaded += (_, _) => PaintSpeaker();
        panel.Children.Add(frame);
        panel.Children.Add(note.Element);
    }

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void Update(QuotationProps props, PropertyChanges changes)
    {
        own = props.Own == true;
        bool spoken = props.Spoken == true;
        TextView.Dress(text.Element, TextStyle.Body, spoken ? null : TextTone.Secondary);
        text.Element.FontStyle = spoken ? Windows.UI.Text.FontStyle.Normal : Windows.UI.Text.FontStyle.Italic;
        Shrink();
        speaker.Show(spoken ? props.Author : null);
        writer.Show(!spoken && props.Author is { } author ? $"— {author}" : null);
        color = props.AuthorColor;
        darkColor = props.AuthorDarkColor;
        PaintSpeaker();
        text.Show(props.Spans ?? [new Span { Text = props.Text }]);
        note.Show(props.NoteSpans ?? [new Span { Text = props.Note ?? "" }]);
        note.Element.Show(!string.IsNullOrEmpty(props.Note));

        ground.Show(spoken);
        bubble.Wear(null, ("Fill", own ? "OmnesisOwnBubbleBrush" : "OmnesisSelectedBrush"));
        words.Wear(null, ("BorderBrush", "ControlStrongStrokeColorDisabledBrush"));
        words.BorderThickness = new Thickness(spoken ? 0 : 3, 0, 0, 0);
        // Beside the words is room for the tail of the bubble.
        words.Padding = !spoken ? new Thickness(7, 0, 0, 0) : own ? new Thickness(10, 6, 10 + ChatBubble.Tail, 7) : new Thickness(10 + ChatBubble.Tail, 6, 10, 7);
        HorizontalAlignment side = !spoken ? HorizontalAlignment.Stretch : own ? HorizontalAlignment.Right : HorizontalAlignment.Left;
        frame.HorizontalAlignment = side;
        frame.MaxWidth = spoken ? 560 : double.PositiveInfinity;
        note.Element.HorizontalAlignment = side;
        DrawBubble();
    }

    protected override void Placed() => Shrink();

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Stage.Links(Element);
#endif

    private void Shrink()
    {
        if (Parent is not null && Ancestor<TrailView>() is not null) text.Element.FontSize = TrailView.SmallText;
    }

    private void PaintSpeaker()
    {
        // A contrast theme has colours of its own for words, whichever theme it counts as.
        if (!Contrast.HighContrast && (panel.ActualTheme == ElementTheme.Dark ? darkColor ?? color : color) is { } ink) speaker.Foreground = new SolidColorBrush(Pictures.ColorFrom(ink));
        else speaker.ClearValue(TextBlock.ForegroundProperty);
    }

    private void DrawBubble()
    {
        if (ground.Visibility == Visibility.Collapsed || frame.ActualWidth <= 0 || frame.ActualHeight <= 0) return;
        ChatBubble.Outline outline = new(frame.ActualWidth, frame.ActualHeight, own);
        PathFigure figure = new() { StartPoint = At(outline.Start), IsClosed = true };
        foreach (ChatBubble.Curve curve in outline.Curves)
        {
            figure.Segments.Add(new BezierSegment { Point1 = At(curve.First), Point2 = At(curve.Second), Point3 = At(curve.End) });
        }

        PathGeometry shape = new();
        shape.Figures.Add(figure);
        bubble.Data = shape;

        static Point At(ChatBubble.Point point) => new(point.X, point.Y);
    }
}
