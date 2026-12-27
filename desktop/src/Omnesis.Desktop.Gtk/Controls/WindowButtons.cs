// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>The buttons of one corner of the window, which the desktop's settings choose and order.</summary>
/// <remarks>
/// GTK's own (`GtkWindowControls`, which every `AdwHeaderBar` adds) reach the window through named actions.
/// Each one that appears makes every container around it listen to its parent once more, and only one of
/// those is taken back when the button goes. GTK calls all of them for every later button, container by
/// container, so that after a few hundred pages a dialog takes many seconds to open. These buttons call
/// the window themselves, and leave nothing behind.
/// </remarks>
internal sealed class WindowButtons : IDisposable
{
    private const string LayoutProperty = "gtk-decoration-layout";
    private readonly Gtk.Settings settings = Gtk.Settings.GetDefault()!;
    private readonly Adw.ApplicationWindow window;
    private readonly bool atStart;
    private readonly Action? close;
    private bool shown = true;

    /// <param name="close">Closes a dialog, which has no other button; without it the buttons are the window's.</param>
    public WindowButtons(Adw.ApplicationWindow window, Gtk.PackType side, Action? close = null)
    {
        this.window = window;
        this.close = close;
        atStart = side == Gtk.PackType.Start;
        // The names under which the style of the desktop knows them.
        Widget.AddCssClass(atStart ? "start" : "end");
        settings.OnNotify += Follow;
        if (close is null) window.OnNotify += Follow;
        Fill();
    }

    public Gtk.Box Widget { get; } = Native.NewBox("windowcontrols");

    /// <summary>Whether this corner is one of the window's. It stays empty when the desktop has no button there.</summary>
    public void Show(bool wanted)
    {
        shown = wanted;
        Widget.SetVisible(shown && Widget.GetFirstChild() is not null);
    }

    public void Dispose()
    {
        settings.OnNotify -= Follow;
        window.OnNotify -= Follow;
    }

    /// <summary>The buttons of one side, in order. A dialog has one, on the side where a window has it.</summary>
    /// <param name="layout">As the desktop writes it, such as `icon:minimize,maximize,close`.</param>
    public static IReadOnlyList<string> Chosen(string layout, bool atStart, bool dialog)
    {
        string[] sides = layout.Split(':', 2);
        string[] start = sides[0].Split(',', StringSplitOptions.TrimEntries);
        if (dialog) return start.Contains("close") == atStart ? ["close"] : [];
        string[] side = atStart ? start : sides.Length > 1 ? sides[1].Split(',', StringSplitOptions.TrimEntries) : [];
        return [.. side.Where(name => name is "minimize" or "maximize" or "close")];
    }

    private void Follow(GObject.Object sender, GObject.Object.NotifySignalArgs change)
    {
        if (change.Pspec.GetName() is LayoutProperty or "maximized") Fill();
    }

    private void Fill()
    {
        while (Widget.GetFirstChild() is { } old) Widget.Remove(old);
        IReadOnlyList<string> names = Chosen(settings.GtkDecorationLayout ?? "", atStart, close is not null);
        foreach (string name in names) Widget.Append(NewButton(name));
        Widget.SetClass("empty", names.Count == 0);
        Show(shown);
    }

    private Gtk.Button NewButton(string name)
    {
        bool maximized = window.IsMaximized();
        (string icon, string label, Action work) = name switch
        {
            "minimize" => ("window-minimize-symbolic", "Minimize", window.Minimize),
            "maximize" when maximized => ("window-restore-symbolic", "Restore", window.Unmaximize),
            "maximize" => ("window-maximize-symbolic", "Maximize", (Action)window.Maximize),
            _ => ("window-close-symbolic", "Close", close ?? window.Close),
        };
        Gtk.Button button = Gtk.Button.NewFromIconName(icon);
        button.AddCssClass(name);
        // As GTK's own: the keyboard has the shortcuts of the desktop for these.
        button.SetCanFocus(false);
        button.SetAccessibleLabel(label);
        button.OnClicked += (_, _) => work();
        return button;
    }
}
