// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml.Automation;
using Windows.Foundation;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>What an info bar says, with room for the details, controls and commands one has no place for.</summary>
internal sealed class StatusCardView : WinView<StatusCardProps>
{
    private readonly StatusCardEvents events;
    private readonly Kit kit;
    private readonly Border card = new() { CornerRadius = new CornerRadius(12), BorderThickness = new Thickness(1), Padding = new Thickness(16) };
    private readonly Border tile = new() { Width = 40, Height = 40, CornerRadius = new CornerRadius(8), VerticalAlignment = VerticalAlignment.Center };
    private readonly Grid grid = new();
    private readonly StatusMark mark = new(showsLabel: false, size: 22);
    private readonly IconImage icon;
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle");
    private readonly TextBlock message = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
    private readonly Button toggle = new() { Padding = new Thickness(4, 2, 8, 3), Margin = new Thickness(-4, 0, 0, 0), MinHeight = 0 };
    private readonly TextBlock toggleTitle = new();
    private readonly FontIcon toggleArrow = Symbols.NewIcon(SymbolName.ChevronRight, 10);
    private readonly Button close = new() { Content = Symbols.NewIcon(SymbolName.Close, 12), Width = 32, Height = 32, Padding = new Thickness(0), Margin = new Thickness(12, -6, 0, -6), VerticalAlignment = VerticalAlignment.Top };
    private readonly PanelSlot children = PanelSlot.Column(8);
    private readonly PanelSlot details = PanelSlot.Column(8);
    private readonly Border detailsFrame = new();
    private readonly PanelSlot actions = PanelSlot.Line(8, wrap: true);
    private readonly StackPanel body = new() { Spacing = 10, Margin = new Thickness(12, 0, 0, 0) };
    private bool expanded;
    private bool strip;
    private bool floats;
    private bool beside;
    private StatusKind kind;

    public StatusCardView(StatusCardEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        actions.Changed += () => kit.AfterPatch(PlaceActions);
        children.Changed += () => kit.AfterPatch(PlaceActions);
        kit.ShapeChanged += PlaceActions;
        AtEnd(() => kit.ShapeChanged -= PlaceActions);
        foreach (GridLength width in new[] { GridLength.Auto, new GridLength(1, GridUnitType.Star), GridLength.Auto, GridLength.Auto })
        {
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
        }

        mark.Element.HorizontalAlignment = HorizontalAlignment.Center;
        icon = new IconImage(kit.Assets, 24, 36);
        Grid sign = new();
        sign.Children.Add(mark.Element);
        sign.Children.Add(icon.Element);
        tile.Child = sign;
        body.VerticalAlignment = VerticalAlignment.Center;
        StackPanel words = new() { Spacing = 2 };
        words.Children.Add(title);
        words.Children.Add(message);
        StackPanel toggleContent = new() { Orientation = Orientation.Horizontal, Spacing = 8 };
        toggleContent.Children.Add(toggleArrow);
        toggleContent.Children.Add(toggleTitle);
        toggle.Content = toggleContent;
        toggle.Wear("SubtleButtonStyle");
        toggle.Click += (_, _) =>
        {
            Expand(!expanded);
            events.Toggle(expanded);
        };
        close.Wear("SubtleButtonStyle");
        AutomationProperties.SetName(close, "Close");
        ToolTipService.SetToolTip(close, "Close");
        close.Click += (_, _) => events.Close();

        body.Children.Add(words);
        body.Children.Add(children.Panel);
        body.Children.Add(toggle);
        // The panel hides itself while it is empty; its frame hides it while the details are closed.
        detailsFrame.Child = details.Panel;
        body.Children.Add(detailsFrame);
        body.Children.Add(actions.Panel);
        Grid.SetColumn(body, 1);
        Grid.SetColumn(close, 3);
        grid.Children.Add(tile);
        grid.Children.Add(body);
        grid.Children.Add(close);
        card.Child = grid;
        EventsChanged();
    }

    public override FrameworkElement Element => card;

    public override bool Grows => true;

    /// <summary>Stands above a page, on one line where the window allows it.</summary>
    public void BecomeStrip()
    {
        if (strip) return;
        strip = true;
        close.VerticalAlignment = VerticalAlignment.Center;
        close.Margin = new Thickness(12, 0, 0, 0);
        tile.Width = tile.Height = 24;
        card.Padding = new Thickness(12, 6, 12, 6);
        card.Margin = new Thickness(16, 8, 16, 0);
        PlaceActions();
    }

    /// <summary>One thing to do stands beside the words, with the menu of the rest. More than one stand below them, as does one inside another card, which can be narrow.</summary>
    private void PlaceActions()
    {
        bool wanted = strip || (!floats && !kit.Narrow && Ancestor<CardView>() is null && actions.Children.Count(action => action is not MenuButtonView { ShowsOnlyIcon: true }) == 1 && children.Children.Count == 0 && toggle.Visibility != Visibility.Visible);
        // The sign stands beside the middle of words alone, and at the top of a card with more in it.
        bool wordsOnly = strip || (toggle.Visibility != Visibility.Visible && children.Children.Count == 0 && (wanted || actions.Children.Count == 0));
        tile.VerticalAlignment = wordsOnly ? VerticalAlignment.Center : VerticalAlignment.Top;
        if (wanted == beside) return;
        beside = wanted;
        if (wanted)
        {
            body.Children.Remove(actions.Panel);
            Grid.SetColumn(actions.Panel, 2);
            grid.Children.Add(actions.Panel);
        }
        else
        {
            grid.Children.Remove(actions.Panel);
            body.Children.Add(actions.Panel);
        }

        actions.Panel.Margin = new Thickness(wanted ? 12 : 0, 0, 0, 0);
        actions.Panel.VerticalAlignment = wanted ? VerticalAlignment.Center : VerticalAlignment.Top;
    }

    /// <summary>Lies over a page, apart from what is on it.</summary>
    public void Float()
    {
        floats = true;
        card.Width = 320;
        card.Shadow = new ThemeShadow();
        card.Translation = new System.Numerics.Vector3(0, 0, 32);
        Paint();
    }

    public override void EventsChanged() => close.Show(events.HasClose);

    public override void Update(StatusCardProps props, PropertyChanges changes)
    {
        icon.Show(props.Icon);
        mark.Element.Show(props.Icon is null);
        if (props.Symbol is { } symbol) mark.Show(symbol);
        else mark.Show(new Status { Kind = props.Kind });
        title.Text = props.Title;
        message.Show(props.Message);
        toggle.Show(props.DetailsTitle is not null);
        toggleTitle.Text = props.DetailsTitle ?? "";
        Expand(props.Expanded == true);
        AutomationProperties.SetName(card, props.Title);
        AutomationProperties.SetLiveSetting(title, Microsoft.UI.Xaml.Automation.Peers.AutomationLiveSetting.Polite);
        kind = props.Kind;
        tile.Wear(null, ("Background", strip || props.Icon is not null ? "SubtleFillColorTransparentBrush" : props.Symbol is null ? Symbols.TileOf(kind) : "OmnesisTileBrush"));
        Paint();
        kit.AfterPatch(PlaceActions);
        if (changes.Has(nameof(StatusCardProps.Reveal)) && props.Reveal == true) Reveal();
    }

    private void Paint() => card.Wear(null, ("Background", kind switch
    {
        StatusKind.Attention => "SystemFillColorCautionBackgroundBrush",
        // What lies under a card over the page must not show through it.
        StatusKind.Ready or StatusKind.Working or StatusKind.Info or StatusKind.Failed or StatusKind.Paused or StatusKind.Off =>
            floats ? "SolidBackgroundFillColorQuarternaryBrush" : "CardBackgroundFillColorDefaultBrush",
    }), ("BorderBrush", kind switch
    {
        StatusKind.Failed => "OmnesisDangerBorderBrush",
        StatusKind.Working when !floats => "OmnesisAccentBorderBrush",
        StatusKind.Attention => "OmnesisWarningBorderBrush",
        _ => floats ? "SurfaceStrokeColorFlyoutBrush" : "CardStrokeColorDefaultBrush",
    }));

    /// <summary>Scrolls the page to the card, once it has its place on it.</summary>
    private void Reveal()
    {
        if (card.IsLoaded) card.StartBringIntoView();
        else card.Loaded += Loaded;

        void Loaded(object sender, RoutedEventArgs arguments)
        {
            card.Loaded -= Loaded;
            card.StartBringIntoView();
        }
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
        detailsFrame.Show(open);
        toggleArrow.Glyph = Symbols.GlyphOf(open ? SymbolName.ChevronDown : SymbolName.ChevronRight);
        AutomationProperties.SetItemStatus(toggle, open ? "Expanded" : "Collapsed");
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() =>
        [.. Stage.Part(toggle, "toggle", toggleTitle.Text, expanded), .. Stage.Part(close, "close", "Close")];
#endif
}

/// <summary>A bar for a share that is known; a small ring beside the words for everything else.</summary>
internal sealed class ProgressView : WinView<ProgressProps>
{
    private readonly StackPanel panel = new() { Spacing = 8 };
    private readonly Grid words = new();
    private readonly TextBlock label = Look.NewText("BodyTextBlockStyle", wrap: false);
    private readonly TextBlock detail = Look.NewText("BodyTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly ProgressBar bar = new() { Maximum = 1 };
    private readonly BusyMark busy = new();

    public ProgressView()
    {
        words.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        words.ColumnDefinitions.Add(new ColumnDefinition());
        words.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        words.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        words.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        busy.Element.Margin = new Thickness(0, 0, 10, 0);
        Grid.SetColumn(label, 1);
        words.Children.Add(busy.Element);
        words.Children.Add(label);
        words.Children.Add(detail);
        panel.Children.Add(words);
        panel.Children.Add(bar);
    }

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void Update(ProgressProps props, PropertyChanges changes)
    {
        bool known = props.Value is not null;
        label.Text = props.Label ?? "";
        detail.Text = props.Detail ?? "";
        detail.Show(props.Detail is not null);
        // Numbers stand at the end of a bar's line; a sentence goes under the words it explains.
        Grid.SetColumn(detail, known ? 2 : 1);
        Grid.SetRow(detail, known ? 0 : 1);
        detail.Margin = known ? new Thickness(12, 0, 0, 0) : new Thickness(0, 2, 0, 0);
        label.TextWrapping = detail.TextWrapping = known ? TextWrapping.NoWrap : TextWrapping.Wrap;
        words.Show(!known || props.Label is not null || props.Detail is not null);
        busy.Show(!known);
        bar.Show(known);
        AutomationProperties.SetName(known ? bar : busy.Element, props.Label ?? "Progress");
        bar.Value = Math.Clamp(props.Value ?? 0, 0, 1);
    }
}

/// <summary>Steps of work under way, as the rows of one card.</summary>
internal sealed class StepsView : WinView<StepsProps>
{
    private readonly StackPanel panel = new();
    private readonly TextBlock title = Look.NewText("BodyStrongTextBlockStyle");
    private readonly Border card = new() { CornerRadius = Corners.Of(), BorderThickness = new Thickness(1) };
    private readonly List<StepLine> steps = [];

    public StepsView()
    {
        StackPanel all = new();
        all.Children.Add(title);
        all.Children.Add(panel);
        card.Child = all;
    }

    public override FrameworkElement Element => card;

    public override bool Grows => true;

    public override void Update(StepsProps props, PropertyChanges changes)
    {
        bool plan = props.Plan == true;
        card.Wear(null, ("Background", plan ? "OmnesisChoiceBrush" : "OmnesisRowBrush"), ("BorderBrush", plan ? "SubtleFillColorTransparentBrush" : "CardStrokeColorDefaultBrush"));
        card.Padding = plan ? new Thickness(0, 10, 0, 10) : default;
        title.Show(props.Title);
        title.Type(plan ? "CaptionTextBlockStyle" : "BodyStrongTextBlockStyle", plan ? TextTone.Secondary : null);
        if (plan) title.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
        title.Margin = plan ? new Thickness(12, 0, 12, 4) : new Thickness(16, 12, 16, 4);
        while (steps.Count > props.Items.Count)
        {
            panel.Children.RemoveAt(steps.Count - 1);
            steps.RemoveAt(steps.Count - 1);
        }

        for (int index = 0; index < props.Items.Count; index++)
        {
            if (index == steps.Count)
            {
                steps.Add(new StepLine());
                Border row = new() { Child = steps[index].Element, Margin = plan ? new Thickness(12, 0, 12, 0) : new Thickness(16, 0, 16, 0), Padding = plan ? new Thickness(0, 3, 0, 3) : new Thickness(0, 12, 0, 12), BorderThickness = new Thickness(0, index == 0 || plan ? 0 : 1, 0, 0) };
                row.Wear(null, ("BorderBrush", "CardStrokeColorDefaultBrush"));
                panel.Children.Add(row);
            }

            steps[index].Show(props.Items[index], plan);
        }
    }

    private sealed class StepLine
    {
        private readonly FontIcon icon = Symbols.NewIcon("");
        private readonly BusyMark busy = new();
        private readonly TextBlock title = Look.NewText("BodyTextBlockStyle");
        private readonly TextBlock detail = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary);
        private readonly ProgressBar bar = new() { Maximum = 1, Margin = new Thickness(0, 6, 0, 0) };

        public StepLine()
        {
            Element.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(16) });
            Element.ColumnDefinitions.Add(new ColumnDefinition());
            foreach (FrameworkElement mark in new FrameworkElement[] { icon, busy.Element })
            {
                mark.VerticalAlignment = VerticalAlignment.Top;
                mark.Margin = new Thickness(0, 2, 0, 0);
                Element.Children.Add(mark);
            }

            StackPanel words = new() { Spacing = 2 };
            words.Children.Add(title);
            words.Children.Add(detail);
            words.Children.Add(bar);
            Grid.SetColumn(words, 1);
            Element.Children.Add(words);
        }

        public Grid Element { get; } = new() { ColumnSpacing = 12 };

        /// <param name="plan">What is done is crossed out, as on a list of one's own.</param>
        public void Show(Step step, bool plan)
        {
            (string glyph, TextTone tone, string state) = step.State switch
            {
                StepState.Pending => (Symbols.Circle, TextTone.Tertiary, "Waiting"),
                StepState.Active => (Symbols.Circle, TextTone.Accent, "Under way"),
                StepState.Done => (Symbols.CircleCheck, TextTone.Success, "Done"),
                StepState.Failed => (Symbols.CircleError, TextTone.Danger, "Failed"),
                StepState.Skipped => (Symbols.GlyphOf(SymbolName.Off), TextTone.Tertiary, "Skipped"),
            };
            bool active = step.State == StepState.Active;
            icon.Show(!active);
            icon.Glyph = glyph;
            icon.Wear(null, ("Foreground", Look.ColorOf(tone)!));
            busy.Show(active);
            title.Text = step.Title;
            bool crossed = plan && step.State == StepState.Done;
            title.Type(active && !plan ? "BodyStrongTextBlockStyle" : "BodyTextBlockStyle", crossed ? TextTone.Tertiary : step.State is StepState.Pending or StepState.Skipped ? TextTone.Secondary : null);
            title.TextDecorations = crossed ? Windows.UI.Text.TextDecorations.Strikethrough : Windows.UI.Text.TextDecorations.None;
            if (plan) title.FontSize = 13;
            detail.Show(step.Detail);
            Look.Show(bar, step.Progress is not null);
            bar.Value = Math.Clamp(step.Progress ?? 0, 0, 1);
            AutomationProperties.SetName(title, $"{step.Title}, {state}");
        }
    }
}

/// <summary>A name and a value on each line, the values in one column.</summary>
internal sealed class FactsView : WinView<FactsProps>
{
    private readonly Grid grid = new() { ColumnSpacing = 16, RowSpacing = 6 };

    public FactsView()
    {
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition());
    }

    public override FrameworkElement Element => grid;

    public override bool Grows => true;

    public override void Update(FactsProps props, PropertyChanges changes)
    {
        grid.Children.Clear();
        grid.RowDefinitions.Clear();
        foreach (Fact fact in props.Items)
        {
            TextBlock label = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
            label.Text = fact.Label;
            label.MaxWidth = 200;
            TextBlock value = Look.NewText("BodyTextBlockStyle");
            value.Text = fact.Value;
            value.IsTextSelectionEnabled = true;
            StatusMark mark = new(showsLabel: false, size: 14);
            mark.Show(fact.Status is { } kind ? new Status { Kind = kind } : null);
            mark.Element.VerticalAlignment = VerticalAlignment.Top;
            mark.Element.Margin = new Thickness(0, 3, 0, 0);
            Grid words = new() { ColumnSpacing = 8 };
            words.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            words.ColumnDefinitions.Add(new ColumnDefinition());
            Grid.SetColumn(value, 1);
            words.Children.Add(mark.Element);
            words.Children.Add(value);
            if (fact.Status is null) words.ColumnSpacing = 0;
            int row = grid.RowDefinitions.Count;
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            Grid.SetRow(label, row);
            Grid.SetRow(words, row);
            Grid.SetColumn(words, 1);
            AutomationProperties.SetName(value, $"{fact.Label}, {fact.Value}");
            grid.Children.Add(label);
            grid.Children.Add(words);
        }
    }
}

internal sealed class SkeletonView : WinView<SkeletonProps>
{
    private static readonly TimeSpan Period = TimeSpan.FromSeconds(1.6);
    private readonly ContentControl holder = Look.NewHolder();

    public SkeletonView()
    {
        AutomationProperties.SetName(holder, "Loading");
        // Every bone dims together, so one animation for the whole outline is enough.
        holder.Loaded += (_, _) => Motion.Pulse(holder, 0.45f, Period);
    }

    public override FrameworkElement Element => holder;

    public override bool Grows => true;

    public override void Update(SkeletonProps props, PropertyChanges changes)
    {
        int count = Math.Clamp(props.Count ?? 3, 1, 24);
        holder.Content = props.Shape switch
        {
            SkeletonShape.Rows => Rows(count),
            SkeletonShape.Tiles => Tiles(count),
            SkeletonShape.Text => Lines(count),
            // Keeps to the column in which a conversation is read.
            SkeletonShape.Conversation => new Border { Child = Conversation(count), MaxWidth = PageView.ReadingWidth, Padding = PageView.SideMargin },
            SkeletonShape.Chart => Chart(),
            SkeletonShape.Image => Bone(double.NaN, 180, 8),
        };
    }

    private static Border Bone(double width, double height, double corner = 4)
    {
        Border bone = new()
        {
            Width = width,
            Height = height,
            CornerRadius = new CornerRadius(Math.Min(corner, height / 2)),
            HorizontalAlignment = double.IsNaN(width) ? HorizontalAlignment.Stretch : HorizontalAlignment.Left,
            VerticalAlignment = VerticalAlignment.Center,
        };
        bone.Wear(null, ("Background", "OmnesisSelectedBrush"));
        return bone;
    }

    private static Border Rows(int count)
    {
        StackPanel rows = new();
        for (int index = 0; index < count; index++)
        {
            StackPanel words = new() { Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
            words.Children.Add(Bone(200 - (index % 3 * 30), 10));
            words.Children.Add(Bone(130 + (index % 2 * 40), 8));
            StackPanel content = new() { Orientation = Orientation.Horizontal, Spacing = 20 };
            content.Children.Add(Bone(20, 20));
            content.Children.Add(words);
            Border row = new() { Child = content, MinHeight = 68, Margin = new Thickness(16, 0, 16, 0), Padding = new Thickness(0, 16, 0, 16), BorderThickness = new Thickness(0, index == 0 ? 0 : 1, 0, 0) };
            row.Wear(null, ("BorderBrush", "CardStrokeColorDefaultBrush"));
            rows.Children.Add(row);
        }

        Border card = new() { Child = rows, CornerRadius = Corners.Of(), BorderThickness = new Thickness(1) };
        card.Wear(null, ("Background", "OmnesisRowBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));
        return card;
    }

    private static TilePanel Tiles(int count)
    {
        TilePanel tiles = new();
        for (int index = 0; index < count; index++) tiles.Children.Add(Bone(double.NaN, 120));
        return tiles;
    }

    private static StackPanel Lines(int count)
    {
        StackPanel lines = new() { Spacing = 12 };
        for (int index = 0; index < count; index++) lines.Children.Add(index == count - 1 ? Bone(220, 10) : Bone(double.NaN, 10));
        return lines;
    }

    private static StackPanel Conversation(int count)
    {
        StackPanel turns = new() { Spacing = 28 };
        for (int index = 0; index < count; index++)
        {
            Border question = Bone(220, 36, 12);
            question.HorizontalAlignment = HorizontalAlignment.Right;
            turns.Children.Add(question);
            turns.Children.Add(Lines(3));
        }

        return turns;
    }

    private static Grid Chart()
    {
        Grid bars = new() { Height = 140, ColumnSpacing = 6 };
        for (int index = 0; index < 18; index++)
        {
            Border bar = Bone(double.NaN, 30 + (index * 37 % 100), 2);
            bar.VerticalAlignment = VerticalAlignment.Bottom;
            bars.ColumnDefinitions.Add(new ColumnDefinition());
            Grid.SetColumn(bar, index);
            bars.Children.Add(bar);
        }

        return bars;
    }
}

internal sealed class MeterView : WinView<MeterProps>
{
    private const int PaletteSize = 8;
    private readonly MeterEvents events;
    private readonly StackPanel panel = new() { Spacing = 8 };
    private readonly TextBlock label = Look.NewText("BodyStrongTextBlockStyle");
    private readonly TextBlock total = Look.NewText("BodyTextBlockStyle", TextTone.Secondary, wrap: false);
    private readonly Grid bar = new() { Height = 12, CornerRadius = new CornerRadius(4), ColumnSpacing = 2 };
    private readonly StackingPanel legend = new() { Horizontal = true, Wrap = true, Gap = 4, Margin = new Thickness(-8, 0, 0, 0) };
    private readonly List<(Segment Segment, Button Button)> entries = [];
    private IReadOnlyList<Segment> shown = [];

    public MeterView(MeterEvents events)
    {
        this.events = events;
        Grid heading = new() { ColumnSpacing = 12 };
        heading.ColumnDefinitions.Add(new ColumnDefinition());
        heading.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(total, 1);
        heading.Children.Add(label);
        heading.Children.Add(total);
        bar.Wear(null, ("Background", "OmnesisSelectedBrush"));
        panel.Children.Add(heading);
        panel.Children.Add(bar);
        panel.Children.Add(legend);
    }

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void EventsChanged() => entries.ForEach(entry => MakeSelectable(entry.Button));

    public override void Update(MeterProps props, PropertyChanges changes)
    {
        label.Text = props.Label;
        total.Text = props.TotalLabel ?? "";
        legend.Show(props.Legend != false);
        if (!shown.SequenceEqual(props.Segments) || changes.Has(nameof(MeterProps.Total)))
        {
            shown = props.Segments;
            Build(Math.Max(0, props.Total - shown.Sum(segment => segment.Value)));
        }

        AutomationProperties.SetName(bar, string.Join(", ", shown.Select(segment => $"{segment.Label} {segment.ValueLabel}")));
    }

    private void Build(double free)
    {
        entries.Clear();
        bar.Children.Clear();
        bar.ColumnDefinitions.Clear();
        legend.Children.Clear();
        for (int index = 0; index < shown.Count; index++)
        {
            Segment segment = shown[index];
            Border part = new();
            Paint(part, segment, index);
            ToolTipService.SetToolTip(part, segment.ValueLabel is null ? segment.Label : $"{segment.Label}: {segment.ValueLabel}");
            part.Tapped += (_, _) => events.Select(segment.Id);
            bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(0, segment.Value), GridUnitType.Star), MinWidth = segment.Value > 0 ? 2 : 0 });
            Grid.SetColumn(part, index);
            bar.Children.Add(part);

            Border dot = new() { Width = 10, Height = 10, CornerRadius = new CornerRadius(3), VerticalAlignment = VerticalAlignment.Center };
            Paint(dot, segment, index);
            TextBlock value = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
            value.Text = segment.ValueLabel ?? segment.Value.ToString(CultureInfo.CurrentCulture);
            TextBlock name = Look.NewText("CaptionTextBlockStyle", wrap: false);
            name.Text = segment.Label;
            StackPanel content = new() { Orientation = Orientation.Horizontal, Spacing = 6 };
            content.Children.Add(dot);
            content.Children.Add(name);
            content.Children.Add(value);
            Button entry = new() { Content = content, Padding = new Thickness(8, 4, 8, 4), MinHeight = 0 };
            entry.Wear("SubtleButtonStyle");
            AutomationProperties.SetName(entry, $"{segment.Label}, {value.Text}");
            entry.Click += (_, _) => events.Select(segment.Id);
            MakeSelectable(entry);
            legend.Children.Add(entry);
            entries.Add((segment, entry));
        }

        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(free, GridUnitType.Star) });
    }

    private void MakeSelectable(Button entry)
    {
        entry.IsHitTestVisible = events.HasSelect;
        entry.IsTabStop = events.HasSelect;
    }

    private static void Paint(Border part, Segment segment, int index)
    {
        if (segment.Color is { } color)
        {
            part.Background = new SolidColorBrush(Pictures.ColorFrom(color));
            return;
        }

        part.Wear(null, ("Background", (segment.Tone ?? TextTone.Normal) switch
        {
            TextTone.Normal => $"OmnesisPart{index % PaletteSize}Brush",
            TextTone.Secondary or TextTone.Tertiary => "ControlStrongFillColorDefaultBrush",
            TextTone.Accent => "OmnesisAccentEdgeBrush",
            TextTone.Success => "SystemFillColorSuccessBrush",
            TextTone.Warning => "SystemFillColorCautionBrush",
            TextTone.Danger => "SystemFillColorCriticalBrush",
        }));
    }

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => entries.SelectMany(entry => Stage.Part(entry.Button, entry.Segment.Id, entry.Segment.Label));
#endif
}

internal sealed class HistogramView : WinView<HistogramProps>
{
    private readonly StackPanel panel = new() { Spacing = 8 };
    private readonly TextBlock label = Look.NewText("BodyStrongTextBlockStyle");
    private readonly BarsPanel bars = new();
    private readonly AxisPanel axis = new();

    public HistogramView()
    {
        panel.Children.Add(label);
        panel.Children.Add(bars);
        panel.Children.Add(axis);
    }

    public override FrameworkElement Element => panel;

    public override bool Grows => true;

    public override void Update(HistogramProps props, PropertyChanges changes)
    {
        label.Text = props.Label;
        AutomationProperties.SetName(bars, props.Label);
        bars.Height = props.Height ?? 140;
        if (changes.Has(nameof(HistogramProps.Bars))) Build(props.Bars);
    }

    private void Build(IReadOnlyList<Bar> values)
    {
        bars.Children.Clear();
        axis.Children.Clear();
        bars.Values = [.. values.Select(value => (value.Value, Math.Min(value.Removed ?? 0, value.Value)))];
        axis.Count = values.Count;
        axis.Positions = [.. values.Index().Where(entry => entry.Item.Label is not null).Select(entry => entry.Index)];
        foreach (Bar value in values)
        {
            Border removed = new();
            Border kept = new();
            removed.Wear(null, ("Background", "SystemFillColorCriticalBrush"));
            kept.Wear(null, ("Background", "OmnesisAccentEdgeBrush"));
            foreach (Border part in new[] { removed, kept })
            {
                ToolTipService.SetToolTip(part, value.Tooltip);
                bars.Children.Add(part);
            }

            if (value.Label is null) continue;
            TextBlock mark = Look.NewText("CaptionTextBlockStyle", TextTone.Secondary, wrap: false);
            mark.Text = value.Label;
            axis.Children.Add(mark);
        }

        bars.InvalidateMeasure();
        axis.InvalidateMeasure();
    }
}

/// <summary>Two elements for each bar: the part that goes on top of the part that stays.</summary>
internal sealed partial class BarsPanel : Panel
{
    public IReadOnlyList<(double Value, double Removed)> Values { get; set; } = [];

    protected override Size MeasureOverride(Size available)
    {
        foreach (UIElement child in Children) child.Measure(available);
        return new Size(double.IsInfinity(available.Width) ? 320 : available.Width, double.IsInfinity(available.Height) ? 140 : available.Height);
    }

    protected override Size ArrangeOverride(Size final)
    {
        double most = Values.Count == 0 ? 0 : Values.Max(value => value.Value);
        double slot = final.Width / Math.Max(1, Values.Count);
        double gap = slot > 8 ? 3 : slot > 3 ? 1 : 0;
        for (int index = 0; index < Values.Count; index++)
        {
            (double value, double removed) = Values[index];
            double left = Math.Floor(index * slot);
            double wide = Math.Max(1, Math.Floor((index + 1) * slot) - left - gap);
            double whole = most <= 0 || value <= 0 ? 0 : Math.Max(2, Math.Round(final.Height * value / most));
            double top = value <= 0 ? 0 : Math.Round(whole * removed / value);
            Children[index * 2].Arrange(new Rect(left, final.Height - whole, wide, top));
            Children[(index * 2) + 1].Arrange(new Rect(left, final.Height - whole + top, wide, whole - top));
        }

        return final;
    }
}

/// <summary>Labels under their bars. One that would touch the label before it is left out.</summary>
internal sealed partial class AxisPanel : Panel
{
    public int Count { get; set; }

    public IReadOnlyList<int> Positions { get; set; } = [];

    protected override Size MeasureOverride(Size available)
    {
        foreach (UIElement child in Children) child.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
        return new Size(double.IsInfinity(available.Width) ? 320 : available.Width, Children.Select(child => child.DesiredSize.Height).DefaultIfEmpty().Max());
    }

    protected override Size ArrangeOverride(Size final)
    {
        double free = 0;
        double slot = final.Width / Math.Max(1, Count);
        for (int index = 0; index < Children.Count; index++)
        {
            double wide = Children[index].DesiredSize.Width;
            double left = Math.Max(0, Math.Min(Positions[index] * slot, final.Width - wide));
            bool fits = left >= free;
            Children[index].Opacity = fits ? 1 : 0;
            Children[index].Arrange(new Rect(left, 0, wide, final.Height));
            if (fits) free = left + wide + 12;
        }

        return final;
    }
}

internal sealed class DiffView : WinView<DiffProps>
{
    private readonly Border frame = new() { CornerRadius = Corners.Of(), BorderThickness = new Thickness(1) };
    private readonly StackPanel lines = new() { Padding = new Thickness(0, 6, 0, 6) };

    public DiffView()
    {
        frame.Child = lines;
        frame.Wear(null, ("Background", "CardBackgroundFillColorDefaultBrush"), ("BorderBrush", "CardStrokeColorDefaultBrush"));
    }

    public override FrameworkElement Element => frame;

    public override bool Grows => true;

    public override void Update(DiffProps props, PropertyChanges changes)
    {
        AutomationProperties.SetName(lines, props.Label);
        if (!changes.Has(nameof(DiffProps.Lines))) return;
        lines.Children.Clear();
        bool numbered = props.Lines.Any(line => line.Before is not null || line.After is not null);
        foreach (DiffLine line in props.Lines)
        {
            (string mark, string background, TextTone? tone, string? spoken) = line.Kind switch
            {
                DiffKind.Same => ("", "SubtleFillColorTransparentBrush", (TextTone?)null, (string?)null),
                DiffKind.Added => ("+", "SystemFillColorSuccessBackgroundBrush", (TextTone?)null, (string?)"Added"),
                DiffKind.Removed => ("−", "SystemFillColorCriticalBackgroundBrush", (TextTone?)null, (string?)"Removed"),
                DiffKind.Gap => ("⋯", "SubtleFillColorTransparentBrush", (TextTone?)TextTone.Secondary, (string?)null),
            };
            TextBlock sign = Look.NewText("BodyTextBlockStyle", tone, wrap: false);
            sign.Text = mark;
            sign.FontFamily = Look.Resource<FontFamily>("OmnesisMonospace");
            sign.HorizontalAlignment = HorizontalAlignment.Center;
            if (spoken is not null) AutomationProperties.SetName(sign, spoken);
            SpanLabel text = new(_ => { }, selectable: line.Kind != DiffKind.Gap, tone: line.Kind == DiffKind.Gap ? TextTone.Secondary : null)
            {
                Monospaced = true,
                HighlightBrush = line.Kind switch
                {
                    DiffKind.Added => "OmnesisAddedBrush",
                    DiffKind.Removed => "OmnesisRemovedBrush",
                    DiffKind.Same or DiffKind.Gap => "OmnesisHighlightBrush",
                },
            };
            text.Show([.. line.Spans.Select(span => span.Highlight == true ? span with { Bold = true } : span)]);
            Grid row = new() { Padding = new Thickness(8, 3, 12, 3), ColumnSpacing = 8 };
            row.Wear(null, ("Background", background));
            if (numbered && line.Kind != DiffKind.Gap)
            {
                Append(row, Number(line.Before), new GridLength(36));
                Append(row, Number(line.After), new GridLength(36));
            }

            Append(row, sign, new GridLength(20));
            Append(row, text.Element, new GridLength(1, GridUnitType.Star));
            lines.Children.Add(row);
        }
    }

    private static TextBlock Number(long? line)
    {
        TextBlock number = Look.NewText("BodyTextBlockStyle", TextTone.Tertiary, wrap: false);
        number.Text = line?.ToString(CultureInfo.CurrentCulture) ?? "";
        number.FontFamily = Look.Resource<FontFamily>("OmnesisMonospace");
        number.HorizontalAlignment = HorizontalAlignment.Right;
        return number;
    }

    private static void Append(Grid row, FrameworkElement cell, GridLength width)
    {
        Grid.SetColumn(cell, row.ColumnDefinitions.Count);
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
        row.Children.Add(cell);
    }
}
