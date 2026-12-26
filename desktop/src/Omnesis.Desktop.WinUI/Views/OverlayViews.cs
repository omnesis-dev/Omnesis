// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Input;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>A view that opens over the window instead of standing in it.</summary>
internal interface IOverlay
{
    void Open();

    void Close();
}

/// <summary>
/// Everything over the pages. The dialog of the toolkit allows one at a time; here a question can
/// come up while a dialog is open.
/// </summary>
internal sealed partial class OverlayLayer : Grid
{
    private static readonly TimeSpan ToastTime = TimeSpan.FromSeconds(3);
    private readonly Border toast = new()
    {
        HorizontalAlignment = HorizontalAlignment.Center,
        VerticalAlignment = VerticalAlignment.Bottom,
        Margin = new Thickness(24, 0, 24, 32),
        Padding = new Thickness(16, 10, 16, 11),
        CornerRadius = new CornerRadius(8),
        BorderThickness = new Thickness(1),
        MaxWidth = 480,
        Visibility = Visibility.Collapsed,
    };

    private readonly TextBlock toastText = Look.NewText("BodyTextBlockStyle", maxLines: 3);
    private readonly List<OverlaySurface> open = [];
    private Action? hideToast;

    public OverlayLayer()
    {
        toast.Wear(null, ("Background", "SolidBackgroundFillColorQuarternaryBrush"), ("BorderBrush", "SurfaceStrokeColorFlyoutBrush"));
        toast.Child = toastText;
        toast.Shadow = new ThemeShadow();
        toast.Translation = new System.Numerics.Vector3(0, 0, 32);
        Canvas.SetZIndex(toast, 1000);
        Children.Add(toast);
    }

    public OverlaySurface? Front => open.LastOrDefault();

    public void Open(OverlaySurface surface)
    {
        if (open.Contains(surface)) return;
        open.Add(surface);
        surface.Before = XamlRoot is null ? null : FocusManager.GetFocusedElement(XamlRoot) as Control;
        Children.Add(surface);
        surface.Arrive();
    }

    public void Close(OverlaySurface surface)
    {
        if (!open.Remove(surface)) return;
        bool hadFocus = XamlRoot is null || FocusManager.GetFocusedElement(XamlRoot) is not DependencyObject focused || focused.IsInside(surface);
        Children.Remove(surface);
        if (!hadFocus) return;
        if (Front is { } front) front.TakeFocus();
        else if (surface.Before is { IsLoaded: true } before) before.Focus(FocusState.Programmatic);
    }

    public void Toast(string text)
    {
        hideToast?.Invoke();
        toastText.Text = text;
        toast.Show(true);
        Motion.Enter(toast, y: 16);
        hideToast = Kit.After(ToastTime, () => toast.Show(false));
    }
}

/// <summary>A dialog with the look of the system's: content on top, commands on a strip below it.</summary>
internal sealed partial class OverlaySurface : ContentControl
{
    private readonly Kit kit;
    private readonly Action dismiss;
    private readonly Border box = new()
    {
        VerticalAlignment = VerticalAlignment.Center,
        Margin = new Thickness(16, 48, 16, 24),
        BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(8),
        BackgroundSizing = BackgroundSizing.InnerBorderEdge,
    };

    private readonly Grid head = new() { Padding = new Thickness(24, 24, 16, 0) };
    private readonly TextBlock title = Look.NewText("SubtitleTextBlockStyle");
    private readonly TextBlock subtitle = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
    private readonly ScrollViewer scroller = new() { HorizontalScrollMode = ScrollMode.Disabled, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };
    private readonly Border strip = new() { Padding = new Thickness(24, 20, 24, 20), BorderThickness = new Thickness(0, 1, 0, 0), CornerRadius = new CornerRadius(0, 0, 8, 8) };
    private readonly Button close = new() { Content = Symbols.NewIcon(SymbolName.Close, 12), Width = 32, Height = 32, Padding = new Thickness(0), VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(8, 0, 0, 0) };

    /// <param name="dismiss">What Escape and the close button ask for.</param>
    public OverlaySurface(Kit kit, UIElement content, FrameworkElement commands, Action dismiss)
    {
        this.kit = kit;
        this.dismiss = dismiss;
        IsTabStop = false;
        HorizontalAlignment = HorizontalContentAlignment = HorizontalAlignment.Stretch;
        VerticalAlignment = VerticalContentAlignment = VerticalAlignment.Stretch;
        TabFocusNavigation = KeyboardNavigationMode.Cycle;

        head.ColumnDefinitions.Add(new ColumnDefinition());
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        StackPanel titles = new() { Spacing = 8 };
        titles.Children.Add(title);
        titles.Children.Add(subtitle);
        AutomationProperties.SetHeadingLevel(title, AutomationHeadingLevel.Level1);
        AutomationProperties.SetName(close, "Close");
        ToolTipService.SetToolTip(close, "Close");
        close.Wear("SubtleButtonStyle");
        close.Click += (_, _) => dismiss();
        Grid.SetColumn(close, 1);
        head.Children.Add(titles);
        head.Children.Add(close);

        scroller.Content = new Border { Child = content, Padding = new Thickness(24, 16, 24, 24) };
        strip.Child = commands;
        commands.HorizontalAlignment = HorizontalAlignment.Right;
        strip.Wear(null, ("Background", "ContentDialogBackground"), ("BorderBrush", "ContentDialogSeparatorBorderBrush"));

        Grid grid = new() { CornerRadius = new CornerRadius(7) };
        grid.Wear(null, ("Background", "ContentDialogTopOverlay"));
        FrameworkElement[] rows = [head, scroller, strip];
        for (int row = 0; row < rows.Length; row++)
        {
            grid.RowDefinitions.Add(new RowDefinition { Height = rows[row] == scroller ? new GridLength(1, GridUnitType.Star) : GridLength.Auto });
            Grid.SetRow(rows[row], row);
            grid.Children.Add(rows[row]);
        }

        box.Wear(null, ("Background", "ContentDialogBackground"), ("BorderBrush", "ContentDialogBorderBrush"));
        box.Child = grid;
        box.Shadow = new ThemeShadow();
        box.Translation = new System.Numerics.Vector3(0, 0, 128);

        Border smoke = new();
        smoke.Wear(null, ("Background", "ContentDialogSmokeFill"));
        smoke.PointerPressed += (_, press) => press.Handled = true;
        Grid all = new();
        all.Children.Add(smoke);
        all.Children.Add(box);
        Content = all;

        KeyDown += (_, key) =>
        {
            if (!key.Handled && key.Key == Windows.System.VirtualKey.Enter) key.Handled = kit.PressDefault(this);
        };
    }

    /// <summary>What had the keyboard before.</summary>
    public Control? Before { get; set; }

    /// <summary>The visible box, without the dimmed window around it.</summary>
    public FrameworkElement Box => box;

    public void Describe(string heading, string? text, double width, bool closable)
    {
        title.Text = heading;
        subtitle.Show(text);
        box.MaxWidth = width;
        close.Show(closable);
        AutomationProperties.SetName(this, heading);
    }

    public void ShowCommands(bool any) => strip.Show(any);

    public void ShowContent(bool any)
    {
        scroller.Show(any);
        head.Padding = new Thickness(24, 24, 16, any ? 0 : 24);
    }

    public void Dismiss() => dismiss();

    public void Arrive()
    {
        Motion.Enter(this);
        Motion.Enter(box, y: 12);
        Loaded += Focus;

        void Focus(object sender, RoutedEventArgs arguments)
        {
            Loaded -= Focus;
            TakeFocus();
        }
    }

    public void TakeFocus()
    {
        if (XamlRoot is null || (FocusManager.GetFocusedElement(XamlRoot) is DependencyObject focused && focused.IsInside(this))) return;
        // The commands come last on the screen, but a question without fields starts at them.
        Control? first = FocusManager.FindFirstFocusableElement(scroller.Visibility == Visibility.Visible ? scroller : strip) as Control
            ?? FocusManager.FindFirstFocusableElement(strip) as Control
            ?? FocusManager.FindFirstFocusableElement(this) as Control;
        first?.Focus(FocusState.Programmatic);
    }

    protected override AutomationPeer OnCreateAutomationPeer() => new Peer(this);

    private sealed partial class Peer(OverlaySurface owner) : FrameworkElementAutomationPeer(owner)
    {
        protected override AutomationControlType GetAutomationControlTypeCore() => AutomationControlType.Window;

        protected override string GetClassNameCore() => "Dialog";

        protected override bool IsDialogCore() => true;
    }
}

internal sealed class DialogView : WinView<DialogProps>, IOverlay
{
    private readonly DialogEvents events;
    private readonly Kit kit;
    private readonly OverlaySurface surface;
    private readonly PanelSlot children = PanelSlot.Column(24);
    private readonly StackingPanel commands = new() { Horizontal = true, Gap = 8, Wrap = true, Justify = Alignment.End };
    private readonly ListSlot actions;
    private DialogProps? shown;

    public DialogView(DialogEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        actions = new ListSlot(() => kit.AfterPatch(PlaceCommands));
        surface = new OverlaySurface(kit, children.Panel, commands, () =>
        {
            // The shared code closes the dialog, because it may still have to ask something first.
            if (events.HasClose) events.Close();
        });
        surface.ShowCommands(false);
    }

    public override FrameworkElement Element => surface;

    public override void EventsChanged() => ShowTitle();

    public override void Update(DialogProps props, PropertyChanges changes)
    {
        shown = props;
        ShowTitle();
    }

    public void Open() => kit.Overlays.Open(surface);

    public void Close() => kit.Overlays.Close(surface);

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };

#if AUTOMATION
    protected override FrameworkElement Shown => surface.Box;
#endif

    private void ShowTitle()
    {
        if (shown is null) return;
        double width = (shown.Size ?? DialogSize.Medium) switch
        {
            DialogSize.Small => 420,
            DialogSize.Medium => 560,
            DialogSize.Large => 800,
        };
        surface.Describe(shown.Title, shown.Subtitle, width, events.HasClose);
    }

    /// <summary>The main command comes first and what leaves everything as it is comes last, as everywhere on Windows.</summary>
    private void PlaceCommands()
    {
        UIElement[] wanted = [.. actions.Children.OrderBy(child => child is ButtonView { IsMain: true } ? 0 : 1).Select(child => child.Element)];
        surface.ShowCommands(wanted.Length > 0);
        if (wanted.SequenceEqual(commands.Children)) return;
        commands.Children.Clear();
        foreach (UIElement command in wanted)
        {
            ((FrameworkElement)command).MinWidth = 96;
            commands.Children.Add(command);
        }
    }
}

internal sealed class AlertView : WinView<AlertProps>, IOverlay
{
    // A question that is still asked this long after an answer needs another one.
    private static readonly TimeSpan LeaveTime = TimeSpan.FromSeconds(1);
    private readonly AlertEvents events;
    private readonly Kit kit;
    private readonly OverlaySurface surface;
    private readonly PanelSlot children = PanelSlot.Column(12);
    private readonly StackingPanel commands = new() { Horizontal = true, Gap = 8, Wrap = true, Justify = Alignment.End };
    private readonly Dictionary<string, Button> buttons = [];
    private AlertProps? asked;
    private bool ended;

    public AlertView(AlertEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        surface = new OverlaySurface(kit, children.Panel, commands, () =>
        {
            if (CancelAction is { Disabled: not true } cancel) Choose(cancel.Id);
        });
        surface.ShowContent(false);
        children.Changed += () => surface.ShowContent(children.Children.Count > 0);
        surface.KeyDown += (_, key) =>
        {
            if (key.Handled || key.Key != Windows.System.VirtualKey.Enter || DefaultAction is not { Disabled: not true } action) return;
            key.Handled = true;
            Choose(action.Id);
        };
    }

    public override FrameworkElement Element => surface;

    private AlertAction? CancelAction =>
        asked?.Actions.FirstOrDefault(action => action.Style == AlertActionStyle.Cancel) ?? (asked?.Actions.Count == 1 ? asked.Actions[0] : null);

    private AlertAction? DefaultAction => asked?.Actions.FirstOrDefault(action => action.Style == AlertActionStyle.Suggested) ?? CancelAction;

    public override void Update(AlertProps props, PropertyChanges changes)
    {
        asked = props;
        // Three answers need the room to stay on one line.
        surface.Describe(props.Title, props.Message, props.Actions.Count > 2 ? 560 : 460, closable: false);
        if (changes.Has(nameof(AlertProps.Actions))) ShowActions(props.Actions);
    }

    public void Open()
    {
        kit.Overlays.Open(surface);
        // The answer Enter stands for is marked by the focus, so that nothing is chosen by surprise.
        if (children.Children.Count == 0 && DefaultAction is { } action) buttons[action.Id].FocusWhenShown();
    }

    public void Close()
    {
        ended = true;
        kit.Overlays.Close(surface);
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

#if AUTOMATION
    protected override FrameworkElement Shown => surface.Box;

    protected override IEnumerable<AutomationPart> Parts() =>
        asked?.Actions.SelectMany(action => Stage.Part(buttons[action.Id], action.Id, action.Title)) ?? [];
#endif

    private void ShowActions(IReadOnlyList<AlertAction> actions)
    {
        foreach (string gone in buttons.Keys.Except(actions.Select(action => action.Id)).ToArray()) buttons.Remove(gone);
        foreach (AlertAction action in actions)
        {
            if (!buttons.TryGetValue(action.Id, out Button? button))
            {
                button = new Button { MinWidth = 96 };
                button.Click += (_, _) => Choose(action.Id);
                buttons[action.Id] = button;
            }

            button.Content = action.Title;
            button.IsEnabled = action.Disabled != true;
            button.Style = Look.Named((action.Style ?? AlertActionStyle.Default) switch
            {
                AlertActionStyle.Default or AlertActionStyle.Cancel => "DefaultButtonStyle",
                AlertActionStyle.Suggested => "AccentButtonStyle",
                AlertActionStyle.Destructive => "OmnesisDestructiveButtonStyle",
            });
        }

        UIElement[] wanted = [.. actions.OrderBy(Rank).Select(action => buttons[action.Id])];
        if (wanted.SequenceEqual(commands.Children)) return;
        commands.Children.Clear();
        foreach (UIElement command in wanted) commands.Children.Add(command);

        static int Rank(AlertAction action) => (action.Style ?? AlertActionStyle.Default) switch
        {
            AlertActionStyle.Suggested or AlertActionStyle.Destructive => 0,
            AlertActionStyle.Default => 1,
            AlertActionStyle.Cancel => 2,
        };
    }

    private void Choose(string action)
    {
        kit.Overlays.Close(surface);
        events.Choose(action);
        Kit.After(LeaveTime, () =>
        {
            if (!ended) Open();
        });
    }
}
