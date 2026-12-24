// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>Reports when a scrolled list comes near an edge, once for each length the list has.</summary>
internal sealed class EdgeWatcher
{
    private const double Margin = 600;
    private readonly Action reached;
    private readonly Func<bool> listening;
    private readonly bool atStart;
    private Gtk.Adjustment? adjustment;
    private double reportedLength = -1;

    /// <param name="listening">Whether anything wants to know, asked each time.</param>
    public EdgeWatcher(Func<bool> listening, Action reached, bool atStart = false)
    {
        this.listening = listening;
        this.reached = reached;
        this.atStart = atStart;
    }

    /// <summary>Watches the scrolled window around a widget whenever the widget is on screen.</summary>
    public void WatchAround(Gtk.Widget widget)
    {
        widget.OnMap += (_, _) => Watch((widget.GetAncestor(Gtk.ScrolledWindow.GetGType()) as Gtk.ScrolledWindow)?.GetVadjustment());
        widget.OnUnmap += (_, _) => Watch(null);
    }

    public void Watch(Gtk.Adjustment? next)
    {
        if (adjustment is not null)
        {
            adjustment.OnValueChanged -= Check;
            adjustment.OnChanged -= Check;
        }

        adjustment = next;
        if (next is null) return;
        next.OnValueChanged += Check;
        next.OnChanged += Check;
        Check();
    }

    public void Check()
    {
        if (adjustment is null || !listening()) return;
        double length = adjustment.GetUpper();
        double page = adjustment.GetPageSize();
        if (page <= 0) return;
        double distance = atStart ? adjustment.GetValue() : length - page - adjustment.GetValue();
        if (distance > Margin)
        {
            // Coming back later asks again, in case the first attempt failed.
            reportedLength = -1;
            return;
        }

        if (Math.Abs(length - reportedLength) < 1) return;
        reportedLength = length;
        reached();
    }

    private void Check(Gtk.Adjustment sender, EventArgs change) => Check();
}
