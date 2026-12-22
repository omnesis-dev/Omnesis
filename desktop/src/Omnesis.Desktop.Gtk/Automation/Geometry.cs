// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if AUTOMATION
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Automation;

namespace Omnesis.Desktop.Gnome.Automation;

/// <summary>Where widgets are, from the top left corner of the window.</summary>
internal static class Geometry
{
    public static AutomationBounds? BoundsOf(Gtk.Widget widget)
    {
        if (!widget.GetMapped() || widget.GetNative() is not { } native || Within(widget, native) is not { } area) return null;
        (double x, double y) = OriginOf(native);
        return new AutomationBounds(area.X + x, area.Y + y, area.Width, area.Height);
    }

    /// <summary>The middle of the widget can be seen and reached: nothing covers it or scrolled it away.</summary>
    public static bool IsOnScreen(Gtk.Widget widget)
    {
        if (!widget.GetMapped() || widget.GetNative() is not { } native || Within(widget, native) is not { } area) return false;
        Gtk.Widget root = (Gtk.Widget)native;
        Gtk.Widget? front = root.Pick(area.X + (area.Width / 2), area.Y + (area.Height / 2), Gtk.PickFlags.Insensitive | Gtk.PickFlags.NonTargetable);
        return front is not null && (Same(front, widget) || front.IsAncestor(widget));
    }

    public static bool HasFocusInside(Gtk.Widget widget) => widget.GetStateFlags().HasFlag(Gtk.StateFlags.FocusWithin);

    public static IEnumerable<AutomationPart> Part(Gtk.Widget widget, string id, string? title, bool selected)
    {
        if (IsOnScreen(widget) && BoundsOf(widget) is { } bounds) yield return new AutomationPart(id, title, bounds, widget.IsSensitive(), selected);
    }

    public static IEnumerable<AutomationPart> Menu(ContextMenu menu) => menu.Open is { } popover ? Entries(popover, menu.Items) : [];

    /// <summary>The button that opens the menu is the part `menu`.</summary>
    public static IEnumerable<AutomationPart> Menu(MoreButton button) =>
        [.. Part(button.Widget, "menu", null, false), .. button.Widget.GetPopover() is { } popover ? Entries(popover, button.Items) : []];

    public static IEnumerable<AutomationPart> Responses(Adw.AlertDialog dialog, IReadOnlyList<string> known)
    {
        if (!dialog.GetMapped()) return [];
        List<Gtk.Button> buttons = [.. ButtonsIn(dialog)];
        return known.SelectMany(id =>
        {
            string label = dialog.GetResponseLabel(id);
            return buttons.Where(button => button.GetLabel() == label).Take(1).SelectMany(button => Part(button, id, label, false));
        });
    }

    private static IEnumerable<AutomationPart> Entries(Gtk.Widget popover, IReadOnlyList<Shared.Protocol.MenuItem> items) =>
        popover.GetMapped()
            ? ItemMenu.EntriesOf(popover).Zip(items).SelectMany(pair => Part(pair.First, pair.Second.Id, pair.Second.Title, pair.Second.Checked == true))
            : [];

    private static IEnumerable<Gtk.Button> ButtonsIn(Gtk.Widget widget)
    {
        for (Gtk.Widget? child = widget.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            if (child is Gtk.Button button && button.GetMapped()) yield return button;
            foreach (Gtk.Button inner in ButtonsIn(child)) yield return inner;
        }
    }

    private static (double X, double Y, double Width, double Height)? Within(Gtk.Widget widget, Gtk.Native native) =>
        widget.ComputeBounds((Gtk.Widget)native, out Graphene.Rect bounds) && bounds.GetWidth() > 0 && bounds.GetHeight() > 0
            ? (bounds.GetX(), bounds.GetY(), bounds.GetWidth(), bounds.GetHeight())
            : null;

    /// <summary>A menu has a surface of its own, placed on the surface of the window.</summary>
    private static (double X, double Y) OriginOf(Gtk.Native native)
    {
        if (native is not Gtk.Popover popover || native.GetSurface() is not Gdk.Popup surface) return (0, 0);
        Gtk.Native parent = popover.GetParent()!.GetNative()!;
        native.GetSurfaceTransform(out double x, out double y);
        parent.GetSurfaceTransform(out double parentX, out double parentY);
        (double left, double top) = OriginOf(parent);
        return (left + surface.GetPositionX() + x - parentX, top + surface.GetPositionY() + y - parentY);
    }

    private static bool Same(Gtk.Widget one, Gtk.Widget other) => one.Handle.DangerousGetHandle() == other.Handle.DangerousGetHandle();
}
#endif
