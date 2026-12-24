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
        if (element.ActualWidth <= 0 || element.ActualHeight <= 0) return null;
        return BoundsOf(element, new Rect(0, 0, element.ActualWidth, element.ActualHeight));
    }

    /// <summary>A pointer at the middle of the element would reach it.</summary>
    public static bool IsOnScreen(FrameworkElement element) => BoundsOf(element) is { } bounds && Reaches(element, bounds);

    /// <summary>A place inside an element, when it is on the screen.</summary>
    public static AutomationBounds? Place(FrameworkElement element, Rect place) =>
        BoundsOf(element, place) is { } bounds && Reaches(element, bounds) ? bounds : null;

    /// <summary>A part of a control's template.</summary>
    public static FrameworkElement? Named(DependencyObject root, string name)
    {
        if (root is FrameworkElement element && element.Name == name) return element;
        return Enumerable.Range(0, VisualTreeHelper.GetChildrenCount(root)).Select(index => Named(VisualTreeHelper.GetChild(root, index), name)).FirstOrDefault(found => found is not null);
    }

    /// <summary>The links of all texts inside an element.</summary>
    public static IEnumerable<AutomationPart> Links(DependencyObject root)
    {
        if (root is RichTextBlock text) return SpanLabel.Of(text)?.Links() ?? [];
        return Enumerable.Range(0, VisualTreeHelper.GetChildrenCount(root)).SelectMany(index => Links(VisualTreeHelper.GetChild(root, index)));
    }

    private static AutomationBounds? BoundsOf(FrameworkElement element, Rect place)
    {
        if (!element.IsLoaded || element.XamlRoot is null) return null;
        Rect bounds = element.TransformToVisual(null).TransformBounds(place);
        return new AutomationBounds(bounds.X, bounds.Y, bounds.Width, bounds.Height);
    }

    private static bool Reaches(FrameworkElement element, AutomationBounds bounds)
    {
        Point middle = new(bounds.X + (bounds.Width / 2), bounds.Y + (bounds.Height / 2));
        Size window = element.XamlRoot.Size;
        if (middle.X < 0 || middle.Y < 0 || middle.X >= window.Width || middle.Y >= window.Height) return false;
        // The search below also finds what a scroller or the pane of a split cuts off.
        for (DependencyObject? at = VisualTreeHelper.GetParent(element); at is not null; at = VisualTreeHelper.GetParent(at))
        {
            if (at is ScrollViewer or SplitView && BoundsOf((FrameworkElement)at) is { } view && !new Rect(view.X, view.Y, view.Width, view.Height).Contains(middle)) return false;
            // A pane that is unfolding has its full size from the start and shows a growing part of it.
            if (at is FrameworkElement { Clip: { } clip } cut && BoundsOf(cut, clip.Transform?.TransformBounds(clip.Rect) ?? clip.Rect) is { } part && !new Rect(part.X, part.Y, part.Width, part.Height).Contains(middle)) return false;
        }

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

    /// <summary>Whether an expander below here is closing. It gives its height back only when its animation ends.</summary>
    public static bool IsMoving(DependencyObject at)
    {
        if (at is Expander { IsExpanded: false, Content: FrameworkElement { IsLoaded: true, ActualHeight: > 0 } content } && IsLaidOut(content, at)) return true;
        return Enumerable.Range(0, VisualTreeHelper.GetChildrenCount(at)).Any(index => IsMoving(VisualTreeHelper.GetChild(at, index)));
    }

    private static bool IsLaidOut(DependencyObject content, DependencyObject within)
    {
        for (DependencyObject? at = content; at is not null && at != within; at = VisualTreeHelper.GetParent(at))
        {
            if (at is UIElement { Visibility: Visibility.Collapsed }) return false;
        }

        return true;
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
