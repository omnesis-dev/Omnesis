// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Globalization;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Application;

internal sealed class MainWindow
{
    private const int MinimumWidth = 360;
    private const int MinimumHeight = 400;
    private const string NarrowCondition = "max-width: 720sp";

    // A start that is quicker than this shows no sign of waiting.
    private static readonly TimeSpan QuickStart = TimeSpan.FromMilliseconds(400);
    private readonly DesktopApplication application;
    private readonly Adw.ApplicationWindow window;
    private readonly Adw.Bin content = Adw.Bin.New();
    private Action? pendingWait;

    public MainWindow(DesktopApplication application, AssetStore assets, string scratch)
    {
        this.application = application;
        window = Adw.ApplicationWindow.New(application.Toolkit);
        window.SetTitle("Omnesis");
        window.SetSizeRequest(MinimumWidth, MinimumHeight);
        Restore();

        Adw.ToastOverlay toasts = Adw.ToastOverlay.New();
        toasts.SetChild(content);
        window.SetContent(toasts);
        Kit = new Kit
        {
            Window = window,
            Toasts = toasts,
            Assets = assets,
            Appearance = new Appearance(window),
            ScratchFolder = scratch,
        };

        Adw.Breakpoint narrow = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse(NarrowCondition)!);
        narrow.OnApply += (_, _) => Kit.Narrow = true;
        narrow.OnUnapply += (_, _) => Kit.Narrow = false;
        window.AddBreakpoint(narrow);

        Adw.StyleManager style = Adw.StyleManager.GetDefault();
        FollowContrast();
        style.OnNotify += (_, change) =>
        {
            if (change.Pspec.GetName() == "high-contrast") FollowContrast();
        };

        Gio.SimpleAction close = Gio.SimpleAction.New("close", null);
        close.OnActivate += (_, _) => window.Close();
        window.AddAction(close);
        window.SetHelpOverlay((Gtk.ShortcutsWindow)Gtk.Builder.NewFromString(Look.Read("shortcuts.ui"), -1).GetObject("shortcuts")!);
        window.OnCloseRequest += (_, _) => Closing();
        window.OnNotify += (_, change) =>
        {
            if (change.Pspec.GetName() == "is-active") application.Send(app => app.Focus(window.GetIsActive()));
        };

        void FollowContrast() => window.SetClass("hc", style.GetHighContrast());
    }

    public Kit Kit { get; }

    public bool IsShown => window.GetVisible();

    public void Show()
    {
        bool wasShown = IsShown;
        window.Present();
        if (!wasShown) application.Send(app => app.Visibility(true));
    }

    public void ShowRoot(Gtk.Widget? root)
    {
        pendingWait?.Invoke();
        content.SetChild(root);
    }

    public void ShowStarting()
    {
        content.SetChild(Framed(null));
        pendingWait = MainLoop.After(QuickStart, () =>
        {
            Gtk.Spinner spinner = Gtk.Spinner.New();
            spinner.SetSpinning(true);
            spinner.SetSizeRequest(32, 32);
            Adw.StatusPage page = Adw.StatusPage.New();
            page.SetTitle("Opening Omnesis");
            page.SetChild(spinner);
            content.SetChild(Framed(page));
        });
    }

    public void ShowFailure(string details)
    {
        pendingWait?.Invoke();
        Gtk.Button again = NewButton("_Try Again", application.TryAgain);
        again.AddCssClass("suggested-action");
        Gtk.Box buttons = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        buttons.SetHalign(Gtk.Align.Center);
        buttons.Append(NewButton("_Quit", () => application.Leave(startAgain: false)));
        buttons.Append(again);
        Gtk.Box box = Gtk.Box.New(Gtk.Orientation.Vertical, 24);
        box.Append(buttons);
        if (details.Trim().Length > 0)
        {
            Gtk.Label text = Gtk.Label.New(details.Trim());
            text.SetSelectable(true);
            text.SetWrap(true);
            text.SetWrapMode(Pango.WrapMode.WordChar);
            text.SetXalign(0);
            text.AddCssClass("monospace");
            text.AddCssClass("omn-code");
            Gtk.Expander expander = Gtk.Expander.NewWithMnemonic("_Details");
            expander.SetChild(text);
            box.Append(expander);
        }

        Adw.Clamp clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(560);
        clamp.SetChild(box);
        Adw.StatusPage page = Adw.StatusPage.New();
        page.SetIconName("dialog-warning-symbolic");
        page.SetTitle("Omnesis Could Not Start");
        page.SetDescription("Your library is not affected.");
        page.SetChild(clamp);
        content.SetChild(Framed(page));
        window.SetVisible(true);
    }

    public void ShowAbout()
    {
        Adw.AboutDialog about = Adw.AboutDialog.New();
        about.SetApplicationName("Omnesis");
        about.SetApplicationIcon(Program.AppId);
        about.SetVersion(DesktopApplication.Version);
        about.SetDeveloperName("Adrien Conrath");
        about.SetCopyright("© 2026 Adrien Conrath");
        about.SetLicenseType(Gtk.License.Agpl30);
        about.SetWebsite("https://omnesis.dev");
        about.SetIssueUrl("https://github.com/omnesis-dev/Omnesis/issues");
        about.Present(window);
    }

    public void Leave()
    {
        Remember();
        window.SetVisible(false);
    }

    private static Gtk.Button NewButton(string title, Action work)
    {
        Gtk.Button button = Gtk.Button.NewWithMnemonic(title);
        button.AddCssClass("pill");
        button.OnClicked += (_, _) => work();
        return button;
    }

    /// <summary>A page under a bare title bar, so the window can always be moved and closed.</summary>
    private static Adw.ToolbarView Framed(Gtk.Widget? page)
    {
        Adw.HeaderBar header = Adw.HeaderBar.New();
        header.SetShowTitle(false);
        Adw.ToolbarView view = Adw.ToolbarView.New();
        view.AddTopBar(header);
        view.SetContent(page);
        return view;
    }

    /// <returns>Whether the window stays.</returns>
    private bool Closing()
    {
        if (Kit.Layout != WindowLayout.Library)
        {
            application.Leave(startAgain: false);
            return true;
        }

        // Omnesis keeps collecting. Starting it again shows this window.
        Leave();
        application.Send(app => app.Visibility(false));
        return true;
    }

    private static string SizeFile => Path.Combine(Folders.State, "window");

    private void Remember()
    {
        window.GetDefaultSize(out int width, out int height);
        Directory.CreateDirectory(Folders.State);
        File.WriteAllText(SizeFile, string.Create(CultureInfo.InvariantCulture, $"{width} {height} {(window.IsMaximized() ? 1 : 0)}\n"));
    }

    private void Restore()
    {
        (int width, int height, bool maximized) = (1100, 760, false);
        if (File.Exists(SizeFile))
        {
            string[] words = File.ReadAllText(SizeFile).Split(' ', StringSplitOptions.TrimEntries);
            if (words.Length == 3 && int.TryParse(words[0], out int savedWidth) && int.TryParse(words[1], out int savedHeight))
            {
                (width, height, maximized) = (Math.Max(savedWidth, MinimumWidth), Math.Max(savedHeight, MinimumHeight), words[2] == "1");
            }
        }

        window.SetDefaultSize(width, height);
        if (maximized) window.Maximize();
    }
}
