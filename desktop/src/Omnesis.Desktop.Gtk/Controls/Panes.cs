// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Controls;

internal static class Panes
{
    /// <summary>
    /// Shows or hides the side pane, sliding once it has a width. libadwaita divides the speed of the slide by
    /// that width, so a pane on screen that was not laid out yet would be placed at a position that is no number.
    /// </summary>
    public static void ShowSide(Adw.OverlaySplitView panes, bool shown)
    {
        if (panes.GetShowSidebar() == shown) return;
        if (panes.GetSidebar()?.GetParent() is not { } side || side.GetWidth() > 0)
        {
            panes.SetShowSidebar(shown);
            return;
        }

        // A pane that is not pinned follows the change between the two shapes, and does so at once.
        bool collapsed = panes.GetCollapsed();
        bool pinned = panes.GetPinSidebar();
        panes.SetPinSidebar(true);
        panes.SetCollapsed(shown);
        panes.SetPinSidebar(false);
        panes.SetCollapsed(!shown);
        panes.SetPinSidebar(true);
        panes.SetCollapsed(collapsed);
        panes.SetPinSidebar(pinned);
    }
}
