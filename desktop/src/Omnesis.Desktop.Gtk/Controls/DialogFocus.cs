// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>
/// Gives an open dialog the keyboard. One that opens while another window has it, as the system's file
/// chooser does, is left without, and Enter would press the button of the page behind the dialog.
/// </summary>
internal static class DialogFocus
{
    public static void Keep(Adw.ApplicationWindow window) => window.OnNotify += (_, change) =>
    {
        if (change.Pspec.GetName() is "is-active" or "focus-widget" or "visible-dialog") MainLoop.Soon(() => Give(window));
    };

    private static void Give(Adw.ApplicationWindow window)
    {
        if (window.GetVisibleDialog() is not { } dialog || !dialog.GetMapped()) return;
        if (window.GetFocus() is { } focus && (focus == dialog || focus.IsAncestor(dialog))) return;
        if (dialog.GetDefaultWidget()?.GrabFocus() != true) dialog.ChildFocus(Gtk.DirectionType.TabForward);
    }
}
