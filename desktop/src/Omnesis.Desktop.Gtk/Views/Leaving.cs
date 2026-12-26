// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.CompilerServices;
using GObject.Internal;
using Omnesis.Desktop.Gnome.Controls;

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>Disconnects the signal handlers of removed views, so that their memory comes back.</summary>
/// <remarks>
/// GirCore keeps the managed half of a widget alive for as long as GTK holds the widget too, as a parent
/// holds its children. A child whose signal handler reaches its parent therefore keeps the parent, which
/// keeps the child, and the garbage collector sees both in use forever.
/// </remarks>
internal static class Leaving
{
    // About as long as a page or a dialog takes to slide away.
    private static readonly TimeSpan LookAgain = TimeSpan.FromMilliseconds(300);
    private static readonly List<Gtk.Widget> widgets = [];
    private static bool waiting;

    /// <summary>Disconnects a widget and those inside it as soon as no window has it any more.</summary>
    public static void Add(Gtk.Widget widget)
    {
        widgets.Add(widget);
        if (waiting) return;
        waiting = true;
        MainLoop.Soon(LookForGone);
    }

    private static void LookForGone()
    {
        Gtk.Widget[] gone = [.. widgets.Where(widget => widget.GetRoot() is null)];
        widgets.RemoveAll(gone.Contains);
        foreach (Gtk.Widget widget in gone) DisconnectAll(widget.Handle.DangerousGetHandle());
        waiting = widgets.Count > 0;
        if (waiting) MainLoop.After(LookAgain, LookForGone);
    }

    private static void DisconnectAll(nint widget)
    {
        // Without a managed half it has no handler of this application.
        if (InstanceCache.TryGetObject(widget, out GObject.Object? known))
        {
            Disconnect(known);
            if (known is Gtk.Widget scope) ItemMenu.Drop(scope);
            // The button keeps the function that makes its menu, and what it uses.
            if (known is Gtk.MenuButton button) button.SetCreatePopupFunc(null);
            foreach (GObject.Object? part in PartsOf(known)) if (part is not null) Disconnect(part);
        }

        foreach (nint controller in Native.ControllersOf(widget))
        {
            if (InstanceCache.TryGetObject(controller, out GObject.Object? listening)) Disconnect(listening);
        }

        for (nint child = Native.FirstChild(widget); child != 0; child = Native.NextSibling(child)) DisconnectAll(child);
    }

    /// <summary>What a widget holds beside its children, and this application listens to.</summary>
    private static IEnumerable<GObject.Object?> PartsOf(GObject.Object widget)
    {
        switch (widget)
        {
            case Gtk.ScrolledWindow scroller:
                yield return scroller.GetVadjustment();
                break;
            case Gtk.TextView text:
                yield return text.GetBuffer();
                break;
        }
    }

    private static void Disconnect(GObject.Object instance)
    {
        ref Dictionary<Delegate, GObject.Closure> handlers = ref HandlersOf((ObjectHandle)instance.Handle);
        foreach (GObject.Closure handler in handlers.Values) handler.Invalidate();
        handlers.Clear();
    }

    [UnsafeAccessor(UnsafeAccessorKind.Field, Name = "closures")]
    private static extern ref Dictionary<Delegate, GObject.Closure> HandlersOf(ObjectHandle handle);
}
