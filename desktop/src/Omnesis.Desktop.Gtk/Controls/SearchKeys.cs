// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Controls;

internal static class SearchKeys
{
    /// <summary>
    /// What Escape does in a search field, instead of GTK's own signal for it: a key binding hands
    /// that signal a result it cannot hold, and GObject logs an error on every press.
    /// </summary>
    public static void OnEscape(this Gtk.SearchEntry entry, Action leave)
    {
        Gtk.EventControllerKey keys = Gtk.EventControllerKey.New();
        keys.SetPropagationPhase(Gtk.PropagationPhase.Capture);
        keys.OnKeyPressed += (_, key) =>
        {
            if (key.Keyval != Gdk.Constants.KEY_Escape) return false;
            leave();
            return true;
        };
        entry.AddController(keys);
    }
}
