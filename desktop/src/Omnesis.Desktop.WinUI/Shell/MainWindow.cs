// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Input;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.WinUI.Host;
using Omnesis.Desktop.WinUI.Views;
using Windows.Graphics;
using Windows.System;

namespace Omnesis.Desktop.WinUI.Shell;

/// <summary>The window with its title bar. What is below it comes from the shared code.</summary>
internal sealed class MainWindow
{
    private const int MinimumWidth = 400;
    private const int MinimumHeight = 440;

    // A start that is quicker than this shows no sign of waiting.
    private readonly DesktopApplication application;
    private readonly Window window = new() { Title = "Omnesis", ExtendsContentIntoTitleBar = true };
    private readonly Grid root = new();
    private readonly Border content = new();
    private readonly TitleBar bar = new() { Title = "Omnesis", IsBackButtonVisible = false, IsPaneToggleButtonVisible = false };
    private readonly MenuFlyout menu = new();
    private readonly Dictionary<(VirtualKey Key, VirtualKeyModifiers Modifiers), Action> shortcuts = [];
    private ViewTree? starting;
    private bool maximized;

    public MainWindow(DesktopApplication application, AssetStore assets, string scratch)
    {
        this.application = application;
        OverlayLayer overlays = new();
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition());
        Grid.SetRow(content, 1);
        Grid.SetRowSpan(overlays, 2);
        // The light of a start page reaches under the title bar.
        Canvas.SetZIndex(bar, 1);
        Canvas.SetZIndex(overlays, 2);
        root.Children.Add(bar);
        root.Children.Add(content);
        root.Children.Add(overlays);
        root.KeyboardAcceleratorPlacementMode = KeyboardAcceleratorPlacementMode.Hidden;
        root.Wear(null, ("Background", "OmnesisWindowBrush"));
        window.Content = root;
        root.ActualThemeChanged += (_, _) => PaintCaptionButtons();
        root.Loaded += (_, _) => PaintCaptionButtons();
        window.SetTitleBar(bar);
        window.AppWindow.TitleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        window.AppWindow.SetIcon(Path.Combine(Folders.Assets, "Omnesis.ico"));
        Handle = Win32Interop.GetWindowFromWindowId(window.AppWindow.Id);
        Kit = new Kit { Window = window, Bar = bar, Overlays = overlays, Assets = assets, ScratchFolder = scratch };

        bar.IconSource = new ImageIconSource { ImageSource = new Microsoft.UI.Xaml.Media.Imaging.BitmapImage(new Uri(Path.Combine(Folders.Assets, "Omnesis.png"))) };
        bar.BackRequested += (_, _) => Kit.GoBack?.Invoke();
        Button more = new() { Content = Symbols.NewIcon(SymbolName.More), Width = 40, Height = 32, Padding = new Thickness(0), Flyout = menu, VerticalAlignment = VerticalAlignment.Center };
        more.Wear("SubtleButtonStyle");
        more.AccessKey = "M";
        AutomationProperties.SetName(more, "Menu");
        ToolTipService.SetToolTip(more, "Menu");
        menu.Placement = Microsoft.UI.Xaml.Controls.Primitives.FlyoutPlacementMode.BottomEdgeAlignedRight;
        bar.RightHeader = more;
        FillMenu();
        Kit.ShapeChanged += FillMenu;

        AddShortcuts();
        root.SizeChanged += (_, change) => Kit.Narrow = change.NewSize.Width < SidebarView.WideWindow;
        // Before the control with the focus, because some take every arrow key and a text box starts a cedilla with Ctrl+comma.
        root.PreviewKeyDown += (_, key) =>
        {
            if (shortcuts.TryGetValue((key.Key, Modifiers()), out Action? work))
            {
                key.Handled = true;
                if (!key.KeyStatus.WasKeyDown) work();
                return;
            }

            if (key.Key != VirtualKey.Left || !key.KeyStatus.IsMenuKeyDown || Kit.Overlays.Front is not null || Kit.GoBack is not { } back) return;
            key.Handled = true;
            back();
        };
        root.KeyDown += (_, key) => key.Handled = key.Handled || Pressed(key.Key);
        root.PointerPressed += (_, press) =>
        {
            if (!press.GetCurrentPoint(root).Properties.IsXButton1Pressed || Kit.Overlays.Front is not null) return;
            Kit.GoBack?.Invoke();
        };
        window.AppWindow.Closing += (_, closing) =>
        {
            closing.Cancel = true;
            Close();
        };
        window.Activated += (_, change) => application.Send(app => app.Focus(change.WindowActivationState != WindowActivationState.Deactivated));
        Restore();
    }

    public Kit Kit { get; }

    public Window Window => window;

    public nint Handle { get; }

    public bool IsShown => window.AppWindow.IsVisible;

    public void Show()
    {
        bool wasShown = IsShown;
        if (window.AppWindow.Presenter is OverlappedPresenter presenter)
        {
            if (!wasShown && maximized) presenter.Maximize();
            else if (presenter.State == OverlappedPresenterState.Minimized) presenter.Restore();
        }

        window.AppWindow.Show();
        Native.SetForegroundWindow(Handle);
        window.Activate();
        if (!wasShown) application.Send(app => app.Visibility(true));
    }

    public void Leave()
    {
        if (IsShown) Remember();
        window.AppWindow.Hide();
        Native.MovePointerOffButtons(Handle);
    }

    public void Follow(Theme theme)
    {
        root.RequestedTheme = theme switch
        {
            Theme.System => ElementTheme.Default,
            Theme.Light => ElementTheme.Light,
            Theme.Dark => ElementTheme.Dark,
        };
    }

    // The buttons that Windows draws do not follow a change of the system's theme by themselves.
    private void PaintCaptionButtons() =>
        window.AppWindow.TitleBar.PreferredTheme = root.ActualTheme == ElementTheme.Dark ? TitleBarTheme.Dark : TitleBarTheme.Light;

    public void ShowRoot(UIElement? element)
    {
        if (element is null) return;
        content.Child = element;
        EndStarting();
    }

    /// <summary>Shows the first page before the shared code can draw it.</summary>
    public void ShowStarting(INodeViewFactory factory)
    {
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += Kit.PatchApplied;
        tree.RootChanged += view =>
        {
            if (view is WinView page) Reset(page.Element);
        };
        tree.Apply(StartingPatch.Create(), seen: 0);
        starting = tree;
    }

    public void ShowFailure(string details)
    {
        StackPanel page = new() { Spacing = 8, VerticalAlignment = VerticalAlignment.Center, MaxWidth = 560, Padding = new Thickness(24) };
        FontIcon sign = Symbols.NewIcon(SymbolName.Warning, 40);
        sign.Wear(null, ("Foreground", "SystemFillColorCautionBrush"));
        sign.Margin = new Thickness(0, 0, 0, 8);
        TextBlock title = Look.NewText("SubtitleTextBlockStyle");
        title.Text = "Omnesis Could Not Start";
        TextBlock message = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
        message.Text = "Your library is not affected.";
        title.TextAlignment = message.TextAlignment = TextAlignment.Center;
        StackPanel buttons = new() { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 16, 0, 16) };
        Button again = new() { Content = "Try Again", MinWidth = 120, AccessKey = "T", Style = Look.Named("AccentButtonStyle") };
        again.Click += (_, _) => application.TryAgain();
        Button quit = new() { Content = "Quit", MinWidth = 120, AccessKey = "Q" };
        quit.Click += (_, _) => application.Leave(startAgain: false);
        buttons.Children.Add(again);
        buttons.Children.Add(quit);
        foreach (UIElement part in new UIElement[] { sign, title, message, buttons }) page.Children.Add(part);
        if (details.Trim().Length > 0)
        {
            TextBlock text = Look.NewText("CaptionTextBlockStyle");
            text.Text = details.Trim();
            text.FontFamily = new FontFamily("Cascadia Mono, Consolas");
            text.IsTextSelectionEnabled = true;
            text.TextWrapping = TextWrapping.Wrap;
            page.Children.Add(new Expander { Header = "Details", Content = new ScrollViewer { Content = text, MaxHeight = 240 }, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left });
        }

        Reset(page);
        EndStarting();
        again.FocusWhenShown();
        Show();
    }

    private void EndStarting()
    {
        starting?.Clear();
        starting = null;
    }

    /// <summary>Shows a page of the application's own, with a title bar that offers nothing it cannot do.</summary>
    private void Reset(UIElement page)
    {
        Kit.Layout = WindowLayout.Setup;
        Kit.GoBack = null;
        bar.Wear(null, ("Background", "SubtleFillColorTransparentBrush"));
        bar.IsPaneToggleButtonVisible = false;
        bar.Title = "Omnesis";
        bar.Subtitle = "";
        content.Child = page;
    }

    private void Close()
    {
        // Omnesis keeps collecting. Starting it again, or its icon beside the clock, shows this window.
        if (Kit.Layout != WindowLayout.Library)
        {
            application.Leave(startAgain: false);
            return;
        }

        Leave();
        application.Send(app => app.Visibility(false));
    }

    private bool Pressed(VirtualKey key)
    {
        switch (key)
        {
            case VirtualKey.Escape when Kit.Overlays.Front is { } front:
                front.Dismiss();
                return true;
            case VirtualKey.GoBack when Kit.Overlays.Front is null && Kit.GoBack is { } back:
                back();
                return true;
            default:
                return false;
        }
    }

    private void FillMenu()
    {
        menu.Items.Clear();
        if (Kit.Layout == WindowLayout.Library)
        {
            Add("New Conversation", SymbolName.Edit, "Ctrl+N", () => application.Command(AppCommand.NewConversation));
            Add("Tell Omnesis", SymbolName.Note, "Ctrl+Shift+N", () => application.Command(AppCommand.TellOmnesis));
            Add("Settings", SymbolName.Settings, "Ctrl+,", () => application.Command(AppCommand.Settings));
            menu.Items.Add(new MenuFlyoutSeparator());
        }

        Add("About Omnesis", SymbolName.Info, "", ShowAbout);
        Add("Quit Omnesis", SymbolName.Power, "Ctrl+Q", application.AskToQuit);

        void Add(string title, SymbolName symbol, string keys, Action work)
        {
            MenuFlyoutItem item = new() { Text = title, Icon = Symbols.NewIcon(symbol), KeyboardAcceleratorTextOverride = keys };
            item.Click += (_, _) => work();
            menu.Items.Add(item);
        }
    }

    private async void ShowAbout()
    {
        StackPanel about = new() { Spacing = 12 };
        TextBlock version = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
        version.Text = $"Version {DesktopApplication.Version}";
        TextBlock rights = Look.NewText("BodyTextBlockStyle", TextTone.Secondary);
        rights.Text = "© 2026 Adrien Conrath. Free software under the GNU Affero General Public License, version 3 or later.";
        about.Children.Add(version);
        about.Children.Add(rights);
        StackPanel links = new() { Orientation = Orientation.Horizontal, Spacing = 8, Margin = new Thickness(-12, 0, 0, 0) };
        links.Children.Add(new HyperlinkButton { Content = "Website", NavigateUri = new Uri("https://omnesis.dev") });
        links.Children.Add(new HyperlinkButton { Content = "Report a Problem", NavigateUri = new Uri("https://github.com/omnesis-dev/Omnesis/issues") });
        about.Children.Add(links);
        await new ContentDialog
        {
            XamlRoot = root.XamlRoot,
            RequestedTheme = root.ActualTheme,
            Title = "Omnesis",
            Content = about,
            CloseButtonText = "Close",
            DefaultButton = ContentDialogButton.Close,
        }.ShowAsync();
    }

    private static VirtualKeyModifiers Modifiers()
    {
        return Held(VirtualKey.Control, VirtualKeyModifiers.Control) | Held(VirtualKey.Shift, VirtualKeyModifiers.Shift) | Held(VirtualKey.Menu, VirtualKeyModifiers.Menu);

        static VirtualKeyModifiers Held(VirtualKey key, VirtualKeyModifiers modifier) =>
            Keys.IsDown(key) ? modifier : VirtualKeyModifiers.None;
    }

    private void AddShortcuts()
    {
        AddCommand(VirtualKey.N, VirtualKeyModifiers.Control, AppCommand.NewConversation);
        AddCommand(VirtualKey.F, VirtualKeyModifiers.Control, AppCommand.Find);
        AddCommand(Native.CommaKey, VirtualKeyModifiers.Control, AppCommand.Settings);
        AddCommand(VirtualKey.N, VirtualKeyModifiers.Control | VirtualKeyModifiers.Shift, AppCommand.TellOmnesis);
        AddCommand(VirtualKey.F5, VirtualKeyModifiers.None, AppCommand.Refresh);
        AddCommand(VirtualKey.R, VirtualKeyModifiers.Control, AppCommand.Refresh);
        for (int number = 1; number <= 9; number++)
        {
            int index = number - 1;
            Add(VirtualKey.Number0 + number, VirtualKeyModifiers.Menu, () =>
            {
                if (index < Kit.Destinations.Count) Kit.Destinations[index]();
            });
        }

        Add(VirtualKey.Q, VirtualKeyModifiers.Control, application.AskToQuit);
        Add(VirtualKey.W, VirtualKeyModifiers.Control, Close);

        void AddCommand(VirtualKey key, VirtualKeyModifiers modifiers, AppCommand command) => Add(key, modifiers, () =>
        {
            // During setup there is no library these could act on.
            if (Kit.Layout == WindowLayout.Library) application.Command(command);
        });

        void Add(VirtualKey key, VirtualKeyModifiers modifiers, Action work)
        {
            shortcuts.Add((key, modifiers), work);
            // Also where the focus is outside the page, as in an open menu.
            KeyboardAccelerator shortcut = new() { Key = key, Modifiers = modifiers };
            shortcut.Invoked += (_, invoked) =>
            {
                invoked.Handled = true;
                work();
            };
            root.KeyboardAccelerators.Add(shortcut);
        }
    }

    private static string PlaceFile => Path.Combine(Folders.State, "window");

    private void Remember()
    {
        maximized = window.AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Maximized };
        RectInt32 place = Native.RestoredPlace(Handle);
        Directory.CreateDirectory(Folders.State);
        File.WriteAllText(PlaceFile, string.Create(CultureInfo.InvariantCulture, $"{place.X} {place.Y} {place.Width} {place.Height} {(maximized ? 1 : 0)}\n"));
    }

    /// <summary>Opens the window where it was, or in the middle when that is on no screen any more.</summary>
    private void Restore()
    {
        double scale = Native.GetDpiForWindow(Handle) / 96.0;
        if (window.AppWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.PreferredMinimumWidth = (int)(MinimumWidth * scale);
            presenter.PreferredMinimumHeight = (int)(MinimumHeight * scale);
        }

        int[] words = File.Exists(PlaceFile)
            ? [.. File.ReadAllText(PlaceFile).Split(' ', StringSplitOptions.TrimEntries).Select(word => int.TryParse(word, CultureInfo.InvariantCulture, out int number) ? number : 0)]
            : [];
        if (words.Length == 5 && words[2] >= MinimumWidth && words[3] >= MinimumHeight)
        {
            RectInt32 wanted = new(words[0], words[1], words[2], words[3]);
            RectInt32 screen = DisplayArea.GetFromRect(wanted, DisplayAreaFallback.Nearest).WorkArea;
            int width = Math.Min(wanted.Width, screen.Width);
            int height = Math.Min(wanted.Height, screen.Height);
            window.AppWindow.MoveAndResize(new RectInt32(
                Math.Clamp(wanted.X, screen.X, screen.X + screen.Width - width), Math.Clamp(wanted.Y, screen.Y, screen.Y + screen.Height - height), width, height));
            maximized = words[4] == 1;
            return;
        }

        RectInt32 area = DisplayArea.GetFromWindowId(window.AppWindow.Id, DisplayAreaFallback.Primary).WorkArea;
        SizeInt32 size = new(Math.Min((int)(1180 * scale), area.Width), Math.Min((int)(800 * scale), area.Height));
        window.AppWindow.MoveAndResize(new RectInt32(area.X + ((area.Width - size.Width) / 2), area.Y + ((area.Height - size.Height) / 2), size.Width, size.Height));
    }
}
