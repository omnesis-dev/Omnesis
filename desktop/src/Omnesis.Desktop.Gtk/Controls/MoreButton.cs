// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>The three dots that open the actions of one item. Hidden while there are none.</summary>
internal sealed class MoreButton
{
    private readonly ItemMenu menu;

    public MoreButton(Action<string> choose, Gtk.MenuButton? button = null)
    {
        Widget = button ?? Gtk.MenuButton.New();
        if (button is null)
        {
            Widget.SetIconName("view-more-symbolic");
            Widget.SetTooltipText("More actions");
            Widget.AddCssClass("flat");
            Widget.AddCssClass("circular");
            Widget.SetVisible(false);
        }

        Widget.SetValign(Gtk.Align.Center);
        menu = new ItemMenu(Widget, choose);
        // A long table has hundreds of these, and few are ever opened.
        Widget.SetCreatePopupFunc(_ =>
        {
            if (Widget.GetPopover() is not null) return;
            Gtk.PopoverMenu popover = Gtk.PopoverMenu.NewFromModel(menu.Model);
            popover.OnMap += (_, _) => menu.Decorate(popover);
            Widget.SetPopover(popover);
        });
    }

    public Gtk.MenuButton Widget { get; }

    /// <summary>Says to a screen reader whose actions these are.</summary>
    public void Describe(string item)
    {
        // The keyboard goes to the button inside the menu button.
        Widget.SetAccessibleLabel($"More actions for {item}");
        Widget.GetFirstChild()?.SetAccessibleLabel($"More actions for {item}");
    }

    public void Show(IReadOnlyList<MenuItem>? items)
    {
        menu.Show(items);
        Widget.SetVisible(items is { Count: > 0 });
    }

#if AUTOMATION
    public IEnumerable<Shared.Automation.AutomationPart> Parts() => Automation.Geometry.Menu(this);

    public IReadOnlyList<MenuItem> Items => menu.Items;
#endif
}

/// <summary>The application's own menu.</summary>
internal static class PrimaryMenu
{
    public static Gtk.MenuButton NewButton()
    {
        Gio.Menu help = Gio.Menu.New();
        help.Append("_Keyboard Shortcuts", "win.show-help-overlay");
        help.Append("_About Omnesis", "app.about");
        Gio.Menu end = Gio.Menu.New();
        end.Append("_Quit", "app.quit");
        Gio.Menu menu = Gio.Menu.New();
        menu.AppendSection(null, help);
        menu.AppendSection(null, end);

        Gtk.MenuButton button = Gtk.MenuButton.New();
        button.SetIconName("open-menu-symbolic");
        button.SetTooltipText("Main Menu");
        button.SetPrimary(true);
        // Every page has this button. A menu that is made asks its window about each entry, as long as it exists.
        button.SetCreatePopupFunc(_ =>
        {
            if (button.GetPopover() is null) button.SetPopover(Gtk.PopoverMenu.NewFromModel(menu));
        });
        return button;
    }
}
