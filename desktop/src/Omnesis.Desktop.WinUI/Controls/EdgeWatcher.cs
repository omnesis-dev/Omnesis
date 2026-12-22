// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>Asks for more content shortly before the reader reaches an edge, once for each length of the content.</summary>
internal sealed class EdgeWatcher(Func<bool> wanted, Action reached, bool atStart = false)
{
    private const double Margin = 600;
    private double asked = -1;

    public void Watch(ScrollViewer scroller)
    {
        scroller.ViewChanged += (_, _) => Look(scroller);
        scroller.LayoutUpdated += (_, _) => Look(scroller);
    }

    /// <summary>Watches whatever scrolls around an element.</summary>
    public void WatchAround(FrameworkElement element) => element.Loaded += (_, _) =>
    {
        for (DependencyObject? at = element; at is not null; at = VisualTreeHelper.GetParent(at))
        {
            if (at is not ScrollViewer scroller || scroller == watched) continue;
            watched = scroller;
            Watch(scroller);
            return;
        }
    };

    private ScrollViewer? watched;

    private void Look(ScrollViewer scroller)
    {
        if (!wanted() || scroller.ViewportHeight <= 0 || scroller.ExtentHeight == asked) return;
        double left = atStart ? scroller.VerticalOffset : scroller.ScrollableHeight - scroller.VerticalOffset;
        if (left > Margin) return;
        asked = scroller.ExtentHeight;
        reached();
    }
}
