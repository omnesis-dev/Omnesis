// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if AUTOMATION
using Microsoft.UI.Xaml.Input;
using Omnesis.Desktop.Shared.Automation;
using Windows.Foundation;

namespace Omnesis.Desktop.WinUI.Automation;

/// <summary>Where things are on the screen, for the journey suite.</summary>
internal static class Stage
{
    public static AutomationBounds? BoundsOf(FrameworkElement element)
    {
        if (!element.IsLoaded || element.XamlRoot is null || element.ActualWidth <= 0 || element.ActualHeight <= 0) return null;
        Rect bounds = element.TransformToVisual(null).TransformBounds(new Rect(0, 0, element.ActualWidth, element.ActualHeight));
        return new AutomationBounds(bounds.X, bounds.Y, bounds.Width, bounds.Height);
    }

    /// <summary>A pointer at the middle of the element would reach it.</summary>
    public static bool IsOnScreen(FrameworkElement element)
    {
        if (BoundsOf(element) is not { } bounds) return false;
        Point middle = new(bounds.X + (bounds.Width / 2), bounds.Y + (bounds.Height / 2));
        Size window = element.XamlRoot.Size;
        if (middle.X < 0 || middle.Y < 0 || middle.X >= window.Width || middle.Y >= window.Height) return false;
        // The highest open popup under the point gets the pointer, then the window itself.
        foreach (UIElement surface in VisualTreeHelper.GetOpenPopupsForXamlRoot(element.XamlRoot).Select(popup => popup.Child).Append(element.XamlRoot.Content))
        {
            if (surface is null) continue;
            UIElement? hit = VisualTreeHelper.FindElementsInHostCoordinates(middle, surface, includeAllElements: false)
                .FirstOrDefault(candidate => Takes(candidate, middle, window));
            if (hit is null)
            {
                if (IsInside(element, surface)) return true;
                continue;
            }

            return IsInside(hit, element) || IsInside(element, hit);
        }

        return false;
    }

    public static bool HasFocusInside(FrameworkElement element) =>
        element.XamlRoot is { } root && FocusManager.GetFocusedElement(root) is DependencyObject focused && IsInside(focused, element);

    /// <summary>A part, when it is on the screen.</summary>
    public static IEnumerable<AutomationPart> Part(FrameworkElement element, string id, string? title, bool selected = false) =>
        IsOnScreen(element) && BoundsOf(element) is { } bounds
            ? [new AutomationPart(id, title, bounds, element is not Control control || control.IsEnabled, selected)]
            : [];

    /// <summary>
    /// What an open menu lays over the window to notice a press outside does not count, nor does the
    /// menu for being its parent. The page behind them is still the one in front.
    /// </summary>
    private static bool Takes(UIElement candidate, Point point, Size window)
    {
        if (candidate is not FrameworkElement element || BoundsOf(element) is not { } bounds) return false;
        if (element is Canvas && bounds.Width >= window.Width && bounds.Height >= window.Height) return false;
        return point.X >= bounds.X && point.Y >= bounds.Y && point.X <= bounds.X + bounds.Width && point.Y <= bounds.Y + bounds.Height;
    }

    private static bool IsInside(DependencyObject element, DependencyObject container) => Views.Elements.IsInside(element, container);
}
#endif
