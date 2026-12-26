// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.CompilerServices;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>
/// A menu of the protocol as a GTK menu. GNOME menus show words and check marks, without icons, so
/// the symbols of the items stay unused here.
/// </summary>
internal sealed class ItemMenu
{
    private const string Group = "item";
    private static readonly ConditionalWeakTable<Gtk.Widget, ItemMenu> menus = [];
    private readonly Gio.SimpleActionGroup actions = Gio.SimpleActionGroup.New();
    private readonly List<string> known = [];
    private readonly Action<string> choose;
    private IReadOnlyList<MenuItem> items = [];

    /// <param name="scope">The menu's actions work inside this widget.</param>
    public ItemMenu(Gtk.Widget scope, Action<string> choose)
    {
        this.choose = choose;
        scope.InsertActionGroup(Group, actions);
        menus.Add(scope, this);
    }

    /// <summary>Drops the menu of a widget that went away. Its actions keep what they do when they are chosen.</summary>
    public static void Drop(Gtk.Widget scope)
    {
        if (menus.Remove(scope, out ItemMenu? menu)) menu.Show(null);
    }

    public Gio.Menu Model { get; } = Gio.Menu.New();

    public IReadOnlyList<MenuItem> Items => items;

    public void Show(IReadOnlyList<MenuItem>? next)
    {
        items = next ?? [];
        foreach (string name in known) actions.RemoveAction(name);
        known.Clear();
        Model.RemoveAll();
        Gio.Menu section = Gio.Menu.New();
        for (int index = 0; index < items.Count; index++)
        {
            MenuItem item = items[index];
            if (item.SectionStart == true && index > 0)
            {
                Model.AppendSection(null, section);
                section = Gio.Menu.New();
            }

            // Identifiers may hold characters that an action name cannot.
            string name = $"choose-{index}";
            Gio.SimpleAction action = item.Checked is { } on
                ? Gio.SimpleAction.NewStateful(name, null, GLib.Variant.NewBoolean(on))
                : Gio.SimpleAction.New(name, null);
            action.SetEnabled(item.Disabled != true);
            action.OnActivate += (_, _) => choose(item.Id);
            actions.AddAction(action);
            known.Add(name);
            section.Append(item.Title.Replace("_", "__", StringComparison.Ordinal), $"{Group}.{name}");
        }

        Model.AppendSection(null, section);
    }

    /// <summary>Marks the destructive entries of an open menu, which a menu model cannot express.</summary>
    public void Decorate(Gtk.Widget popover)
    {
        int index = 0;
        foreach (Gtk.Widget entry in EntriesOf(popover))
        {
            if (index >= items.Count) return;
            entry.SetClass("omn-destructive-item", items[index].Destructive == true);
            index++;
        }
    }

    /// <summary>The entries of an open menu, in the order of its items.</summary>
    public static IEnumerable<Gtk.Widget> EntriesOf(Gtk.Widget widget)
    {
        for (Gtk.Widget? child = widget.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            if (child.GetCssName() == "modelbutton") yield return child;
            else foreach (Gtk.Widget entry in EntriesOf(child)) yield return entry;
        }
    }
}

/// <summary>Opens a menu for a widget on a right click, a long press, the Menu key or Shift+F10.</summary>
internal sealed class ContextMenu
{
    private readonly Gtk.Widget widget;
    private readonly ItemMenu menu;
    private Gtk.PopoverMenu? open;

    /// <param name="yields">
    /// Given for a widget whose text has a menu of its own: says when that one should open instead.
    /// </param>
    public ContextMenu(Gtk.Widget widget, Action<string> choose, Func<bool>? yields = null)
    {
        this.widget = widget;
        menu = new ItemMenu(widget, choose);
        Gtk.PropagationPhase phase = yields is null ? Gtk.PropagationPhase.Bubble : Gtk.PropagationPhase.Capture;
        bool Opens() => menu.Items.Count > 0 && yields?.Invoke() != true;

        Gtk.GestureClick click = Gtk.GestureClick.New();
        click.SetButton(3);
        click.SetPropagationPhase(phase);
        click.OnPressed += (gesture, press) =>
        {
            if (!Opens()) return;
            gesture.SetState(Gtk.EventSequenceState.Claimed);
            Popup(press.X, press.Y);
        };
        widget.AddController(click);

        Gtk.GestureLongPress hold = Gtk.GestureLongPress.New();
        hold.SetTouchOnly(true);
        hold.SetPropagationPhase(phase);
        hold.OnPressed += (gesture, press) =>
        {
            if (!Opens()) return;
            gesture.SetState(Gtk.EventSequenceState.Claimed);
            Popup(press.X, press.Y);
        };
        widget.AddController(hold);

        Gtk.EventControllerKey keys = Gtk.EventControllerKey.New();
        keys.SetPropagationPhase(phase);
        keys.OnKeyPressed += (_, key) =>
        {
            bool wanted = key.Keyval == Gdk.Constants.KEY_Menu
                || (key.Keyval == Gdk.Constants.KEY_F10 && key.State.HasFlag(Gdk.ModifierType.ShiftMask));
            if (!wanted || !Opens()) return false;
            Popup(widget.GetWidth() / 2.0, widget.GetHeight() / 2.0);
            return true;
        };
        widget.AddController(keys);
    }

    public Gtk.PopoverMenu? Open => open;

    public IReadOnlyList<MenuItem> Items => menu.Items;

    public void Show(IReadOnlyList<MenuItem>? items) => menu.Show(items);

    /// <summary>A popover belongs to its widget, which must not go away while it has one.</summary>
    public void Close()
    {
        open?.Unparent();
        open = null;
    }

    private void Popup(double x, double y)
    {
        Close();
        Gtk.PopoverMenu popover = Gtk.PopoverMenu.NewFromModel(menu.Model);
        popover.SetParent(widget);
        popover.SetHasArrow(false);
        popover.SetHalign(Gtk.Align.Start);
        Gdk.Rectangle at = new() { X = (int)x, Y = (int)y, Width = 1, Height = 1 };
        popover.SetPointingTo(at);
        popover.OnClosed += (_, _) => MainLoop.Soon(() =>
        {
            // The chosen action runs after the menu closes, and needs the popover until then.
            if (open == popover) Close();
        });
        open = popover;
        menu.Decorate(popover);
        popover.Popup();
    }
}

/// <summary>Work on the main loop.</summary>
internal static class MainLoop
{
    // Behind input, ahead of drawing, so a patch is on screen in the frame after it arrives.
    private const int BeforeDrawing = 100;

    public static void Post(Action work) => GLib.Functions.IdleAdd(BeforeDrawing, () =>
    {
        work();
        return false;
    });

    public static void Soon(Action work) => GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT_IDLE, () =>
    {
        work();
        return false;
    });

    /// <summary>Runs work once after a while, unless the result is called first.</summary>
    public static Action After(TimeSpan delay, Action work)
    {
        uint source = 0;
        source = GLib.Functions.TimeoutAdd(GLib.Constants.PRIORITY_DEFAULT, (uint)delay.TotalMilliseconds, () =>
        {
            source = 0;
            work();
            return false;
        });
        return () =>
        {
            if (source == 0) return;
            GLib.Functions.SourceRemove(source);
            source = 0;
        };
    }
}
