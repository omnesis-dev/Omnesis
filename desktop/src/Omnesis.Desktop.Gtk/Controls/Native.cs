// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>Functions of GTK and libadwaita that the bindings leave out or cannot express.</summary>
internal static unsafe partial class Native
{
    private const string GtkLibrary = "libgtk-4.so.1";
    private const string AdwaitaLibrary = "libadwaita-1.so.0";

    [StructLayout(LayoutKind.Sequential)]
    public struct Allocation
    {
        public int X;
        public int Y;
        public int Width;
        public int Height;
    }

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_custom_layout_new")]
    public static partial nint CustomLayoutNew(
        delegate* unmanaged[Cdecl]<nint, int> requestMode,
        delegate* unmanaged[Cdecl]<nint, int, int, int*, int*, int*, int*, void> measure,
        delegate* unmanaged[Cdecl]<nint, int, int, int, void> allocate);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_set_layout_manager")]
    public static partial void SetLayoutManager(nint widget, nint layout);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_get_first_child")]
    public static partial nint FirstChild(nint widget);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_get_next_sibling")]
    public static partial nint NextSibling(nint widget);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_should_layout")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static partial bool ShouldLayout(nint widget);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_set_child_visible")]
    public static partial void SetChildVisible(nint widget, [MarshalAs(UnmanagedType.Bool)] bool visible);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_get_direction")]
    public static partial int Direction(nint widget);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_measure")]
    public static partial void Measure(
        nint widget, int orientation, int forSize, int* minimum, int* natural, int* minimumBaseline, int* naturalBaseline);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_size_allocate")]
    public static partial void SizeAllocate(nint widget, Allocation* allocation, int baseline);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_widget_observe_controllers")]
    private static partial nint ObserveControllers(nint widget);

    [LibraryImport("libgio-2.0.so.0", EntryPoint = "g_list_model_get_item")]
    private static partial nint ItemOf(nint list, uint index);

    [LibraryImport("libgobject-2.0.so.0", EntryPoint = "g_object_unref")]
    private static partial void Release(nint instance);

    /// <summary>What listens to the input of a widget, for as long as the widget exists.</summary>
    public static IReadOnlyList<nint> ControllersOf(nint widget)
    {
        List<nint> controllers = [];
        nint list = ObserveControllers(widget);
        while (ItemOf(list, (uint)controllers.Count) is not 0 and nint controller)
        {
            controllers.Add(controller);
            // The widget keeps its own reference.
            Release(controller);
        }

        Release(list);
        return controllers;
    }

    /// <summary>A horizontal box that the style sheets know under another name.</summary>
    public static Gtk.Box NewBox(string cssName) =>
        Gtk.Box.NewWithProperties([new GObject.ConstructArgument("css-name", new GObject.Value(cssName))]);

    [LibraryImport(AdwaitaLibrary, EntryPoint = "adw_navigation_view_replace")]
    private static partial void NavigationViewReplace(nint view, nint* pages, int count);

    public static void Replace(Adw.NavigationView view, IReadOnlyList<Adw.NavigationPage> pages)
    {
        nint* handles = stackalloc nint[pages.Count];
        for (int index = 0; index < pages.Count; index++) handles[index] = pages[index].Handle.DangerousGetHandle();
        NavigationViewReplace(view.Handle.DangerousGetHandle(), handles, pages.Count);
    }

    // These are variadic in C. On the Linux ABIs of x86-64 and arm64 pointers and integers travel the
    // same way in both kinds of call, and the list ends with -1.
    [LibraryImport(GtkLibrary, EntryPoint = "gtk_accessible_update_property", StringMarshalling = StringMarshalling.Utf8)]
    private static partial void UpdateProperty(nint accessible, int property, string value, int end);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_accessible_update_state")]
    private static partial void UpdateState(nint accessible, int state, int value, int end);

    /// <summary>The name a screen reader says for a control that shows no text of its own.</summary>
    public static void SetAccessibleLabel(this Gtk.Widget widget, string label) =>
        UpdateProperty(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleProperty.Label, label, -1);

    public static void SetAccessibleDescription(this Gtk.Widget widget, string description) =>
        UpdateProperty(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleProperty.Description, description, -1);

    public static void SetAccessibleSelected(this Gtk.Widget widget, bool selected) =>
        UpdateState(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleState.Selected, selected ? 1 : 0, -1);

    public static void SetAccessiblePressed(this Gtk.Widget widget, bool pressed) =>
        UpdateState(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleState.Pressed, pressed ? 1 : 0, -1);

    public static void SetAccessibleExpanded(this Gtk.Widget widget, bool expanded) =>
        UpdateState(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleState.Expanded, expanded ? 1 : 0, -1);

    public static void SetAccessibleBusy(this Gtk.Widget widget, bool busy) =>
        UpdateState(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleState.Busy, busy ? 1 : 0, -1);

    /// <summary>For decoration that repeats what the text beside it says.</summary>
    public static void SetAccessibleHidden(this Gtk.Widget widget) =>
        UpdateState(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleState.Hidden, 1, -1);

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_file_list_get_files")]
    private static partial nint FileListFiles(nint list);

    [LibraryImport("libgobject-2.0.so.0", EntryPoint = "g_value_get_boxed")]
    private static partial nint BoxedValue(nint value);

    [LibraryImport("libgio-2.0.so.0", EntryPoint = "g_file_get_path")]
    private static partial nint FilePath(nint file);

    [LibraryImport("libglib-2.0.so.0", EntryPoint = "g_free")]
    private static partial void Free(nint memory);

    [LibraryImport("libglib-2.0.so.0", EntryPoint = "g_slist_free")]
    private static partial void FreeList(nint list);

    /// <summary>The local paths in a dropped or pasted list of files.</summary>
    public static List<string> PathsOf(GObject.Value value) => PathsOf(value.Handle.DangerousGetHandle());

    private static List<string> PathsOf(nint value)
    {
        List<string> paths = [];
        nint first = FileListFiles(BoxedValue(value));
        for (nint item = first; item != 0; item = ((nint*)item)[1])
        {
            nint path = FilePath(*(nint*)item);
            if (path == 0) continue;
            paths.Add(Marshal.PtrToStringUTF8(path)!);
            Free(path);
        }

        FreeList(first);
        return paths;
    }

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_clipboard_read_value_async")]
    private static partial void ReadValue(
        nint clipboard, nuint type, int priority, nint cancellable, delegate* unmanaged[Cdecl]<nint, nint, nint, void> done, nint data);

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_clipboard_read_value_finish")]
    private static partial nint ReadValueFinish(nint clipboard, nint result, nint error);

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_clipboard_read_texture_async")]
    private static partial void ReadTexture(
        nint clipboard, nint cancellable, delegate* unmanaged[Cdecl]<nint, nint, nint, void> done, nint data);

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_clipboard_read_texture_finish")]
    private static partial nint ReadTextureFinish(nint clipboard, nint result, nint error);

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_texture_save_to_png", StringMarshalling = StringMarshalling.Utf8)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool SaveTexture(nint texture, string path);

    [LibraryImport("libgobject-2.0.so.0", EntryPoint = "g_object_unref")]
    private static partial void Unref(nint instance);

    /// <summary>Reads the files on the clipboard, and calls back with their paths unless there are none.</summary>
    public static void ReadFiles(Gdk.Clipboard clipboard, Action<IReadOnlyList<string>> use) =>
        ReadValue(clipboard.Handle.DangerousGetHandle(), Gdk.FileList.GetGType().Value, 0, 0, &FilesRead, Keep(use));

    /// <summary>Writes the picture on the clipboard to a PNG file, and calls back when that worked.</summary>
    public static void SavePicture(Gdk.Clipboard clipboard, string path, Action saved) =>
        ReadTexture(clipboard.Handle.DangerousGetHandle(), 0, &PictureRead, Keep((path, saved)));

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_content_provider_new_union")]
    private static partial nint NewUnion(nint* providers, nuint count);

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_content_provider_new_for_bytes", StringMarshalling = StringMarshalling.Utf8)]
    private static partial nint NewForBytes(string type, nint bytes);

    [LibraryImport("libglib-2.0.so.0", EntryPoint = "g_bytes_new")]
    private static partial nint NewBytes(byte* data, nuint length);

    [LibraryImport("libglib-2.0.so.0", EntryPoint = "g_bytes_unref")]
    private static partial void UnrefBytes(nint bytes);

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_clipboard_set_content")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool SetContent(nint clipboard, nint provider);

    /// <summary>Copies text with the mark that keeps it out of the history of clipboard managers.</summary>
    public static void CopySecret(Gdk.Clipboard clipboard, string text)
    {
        nint* parts = stackalloc nint[3];
        parts[0] = Provide("text/plain;charset=utf-8", text);
        parts[1] = Provide("text/plain", text);
        parts[2] = Provide("x-kde-passwordManagerHint", "secret");
        nint all = NewUnion(parts, 3);
        SetContent(clipboard.Handle.DangerousGetHandle(), all);
        Unref(all);
    }

    private static nint Provide(string type, string text)
    {
        byte[] data = System.Text.Encoding.UTF8.GetBytes(text);
        fixed (byte* start = data)
        {
            nint bytes = NewBytes(start, (nuint)data.Length);
            nint provider = NewForBytes(type, bytes);
            UnrefBytes(bytes);
            return provider;
        }
    }

    private static nint Keep(object state) => GCHandle.ToIntPtr(GCHandle.Alloc(state));

    private static T Take<T>(nint data)
    {
        GCHandle handle = GCHandle.FromIntPtr(data);
        T state = (T)handle.Target!;
        handle.Free();
        return state;
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static void FilesRead(nint clipboard, nint result, nint data)
    {
        Action<IReadOnlyList<string>> use = Take<Action<IReadOnlyList<string>>>(data);
        nint value = ReadValueFinish(clipboard, result, 0);
        if (value != 0 && PathsOf(value) is { Count: > 0 } paths) use(paths);
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static void PictureRead(nint clipboard, nint result, nint data)
    {
        (string path, Action saved) = Take<(string, Action)>(data);
        nint texture = ReadTextureFinish(clipboard, result, 0);
        if (texture == 0) return;
        bool written = SaveTexture(texture, path);
        Unref(texture);
        if (written) saved();
    }
}

/// <summary>
/// Places the children of a widget by rules written here. GTK's own custom layout takes plain
/// functions, so the rule of each widget is looked up by its address.
/// </summary>
internal abstract unsafe class LayoutRule
{
    protected const int Horizontal = (int)Gtk.Orientation.Horizontal;
    protected const int Vertical = (int)Gtk.Orientation.Vertical;

    /// <summary>The width at which GTK checks the height a widget gives without one.</summary>
    private const int Widest = 1 << 20;
    private static readonly Dictionary<nint, LayoutRule> Rules = [];

    public void Attach(Gtk.Widget widget)
    {
        nint handle = widget.Handle.DangerousGetHandle();
        Rules[handle] = this;
        widget.OnDestroy += (_, _) => Rules.Remove(handle);
        Native.SetLayoutManager(handle, Native.CustomLayoutNew(&RequestMode, &Measure, &Allocate));
    }

    protected abstract (int Minimum, int Natural) Width(IReadOnlyList<nint> children);

    protected abstract int Height(IReadOnlyList<nint> children, int width);

    /// <summary>Calls <paramref name="place"/> for each child, with positions from the leading edge.</summary>
    protected abstract void Place(IReadOnlyList<nint> children, int width, int height, Action<nint, int, int, int, int> place);

    protected static (int Minimum, int Natural) Size(nint widget, int orientation, int forSize = -1)
    {
        int minimum, natural;
        Native.Measure(widget, orientation, forSize, &minimum, &natural, null, null);
        return (minimum, natural);
    }

    /// <summary>The height of a child at a width, which is never less than the child accepts.</summary>
    protected static int HeightAt(nint widget, int width) =>
        Size(widget, Vertical, Math.Max(width, Size(widget, Horizontal).Minimum)).Natural;

    private static List<nint> ChildrenOf(nint widget)
    {
        List<nint> children = [];
        for (nint child = Native.FirstChild(widget); child != 0; child = Native.NextSibling(child))
        {
            if (Native.ShouldLayout(child)) children.Add(child);
        }

        return children;
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static int RequestMode(nint widget) => (int)Gtk.SizeRequestMode.HeightForWidth;

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static void Measure(
        nint widget, int orientation, int forSize, int* minimum, int* natural, int* minimumBaseline, int* naturalBaseline)
    {
        *minimum = *natural = 0;
        *minimumBaseline = *naturalBaseline = -1;
        if (!Rules.TryGetValue(widget, out LayoutRule? rule)) return;
        List<nint> children = ChildrenOf(widget);
        if (orientation == Horizontal)
        {
            (*minimum, *natural) = rule.Width(children);
            return;
        }

        // Without a width, the answer must do for every width from the natural one up: GTK compares it with the
        // height at the widest, and pictures are higher where they are wider.
        *minimum = *natural = forSize >= 0
            ? rule.Height(children, forSize)
            : Math.Max(rule.Height(children, rule.Width(children).Natural), rule.Height(children, Widest));
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static void Allocate(nint widget, int width, int height, int baseline)
    {
        if (!Rules.TryGetValue(widget, out LayoutRule? rule)) return;
        bool mirrored = Native.Direction(widget) == (int)Gtk.TextDirection.Rtl;
        rule.Place(ChildrenOf(widget), width, height, (child, x, y, childWidth, childHeight) =>
        {
            Native.Allocation allocation = new()
            {
                X = mirrored ? width - x - childWidth : x,
                Y = y,
                Width = childWidth,
                Height = childHeight,
            };
            Native.SizeAllocate(child, &allocation, -1);
        });
    }
}
