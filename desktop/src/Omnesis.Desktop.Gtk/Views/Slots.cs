// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>Children placed one after another in a box that holds nothing else.</summary>
internal sealed class BoxSlot : ISlot
{
    private readonly List<GtkView> children = [];

    public BoxSlot(Gtk.Box box, bool hideWhenEmpty = true)
    {
        Box = box;
        HidesWhenEmpty = hideWhenEmpty;
        Settle();
    }

    public Gtk.Box Box { get; }

    public IReadOnlyList<GtkView> Children => children;

    /// <summary>Prepares a child before it is placed.</summary>
    public Action<GtkView>? Placing { get; init; }

    public event Action? Changed;

    private bool HidesWhenEmpty { get; }

    public void Insert(int index, GtkView child)
    {
        Placing?.Invoke(child);
        if (HidesWhenEmpty) Box.ShowEmpty();
        Box.InsertChildAfter(child.Widget, index == 0 ? null : children[index - 1].Widget);
        children.Insert(index, child);
        Settle();
    }

    public void Move(int from, int to, GtkView child)
    {
        children.RemoveAt(from);
        Box.ReorderChildAfter(child.Widget, to == 0 ? null : children[to - 1].Widget);
        children.Insert(to, child);
    }

    public void Remove(int index, GtkView child)
    {
        children.RemoveAt(index);
        Box.Remove(child.Widget);
        Settle();
    }

    private void Settle()
    {
        if (HidesWhenEmpty) Box.SetVisible(children.Count > 0);
        Changed?.Invoke();
    }
}

file static class EmptyBoxes
{
    /// <summary>Shows a box that was hidden while it was empty, before its first child goes in.</summary>
    /// <remarks>
    /// GTK asks a hidden box too whether its height depends on its width, and keeps the answer an empty box
    /// gives, "no", until the box is next resized. A box that was never measured already waits for that, so
    /// adding a child changes nothing: text that wraps in it would then get the height of a single line.
    /// Measuring it once lets the first child replace the answer.
    /// </remarks>
    public static void ShowEmpty(this Gtk.Box box)
    {
        if (box.GetVisible()) return;
        box.SetVisible(true);
        box.Measure(Gtk.Orientation.Horizontal, -1, out _, out _, out _, out _);
    }
}

/// <summary>
/// Children one below another, where neighbouring rows share one boxed list. Shared code can put rows
/// straight into a page or a dialog, and GTK only draws and operates a row properly inside a list.
/// </summary>
internal sealed class ListSlot : ISlot
{
    private readonly List<(GtkView View, Gtk.ListBox? List)> children = [];

    public ListSlot(int spacing, bool hideWhenEmpty = false, Func<Gtk.ListBox>? createList = null)
    {
        Box = Gtk.Box.New(Gtk.Orientation.Vertical, spacing);
        this.createList = createList ?? NewList;
        this.hideWhenEmpty = hideWhenEmpty;
        if (hideWhenEmpty) Box.SetVisible(false);
    }

    private readonly Func<Gtk.ListBox> createList;
    private readonly bool hideWhenEmpty;
    private string? listName;

    public Gtk.Box Box { get; }

    public IEnumerable<GtkView> Children => children.Select(child => child.View);

    /// <summary>What a screen reader calls the lists here: the title written above them.</summary>
    public string? ListName
    {
        set
        {
            if (value == listName) return;
            listName = value;
            foreach (Gtk.ListBox list in children.Select(child => child.List).OfType<Gtk.ListBox>().Distinct()) list.SetAccessibleLabel(value ?? "");
        }
    }

    public event Action? Changed;

    public static Gtk.ListBox NewList()
    {
        Gtk.ListBox list = Gtk.ListBox.New();
        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.AddCssClass("boxed-list");
        return list;
    }

    public void Insert(int index, GtkView child)
    {
        if (hideWhenEmpty) Box.ShowEmpty();
        if (child.IsRow) InsertRow(index, child);
        else InsertPlain(index, child);
        Changed?.Invoke();
    }

    public void Move(int from, int to, GtkView child)
    {
        Gtk.Widget? focused = Focus.Inside(child.Widget);
        Take(from);
        Insert(to, child);
        focused?.GrabFocus();
    }

    public void Remove(int index, GtkView child)
    {
        Take(index);
        if (hideWhenEmpty) Box.SetVisible(children.Count > 0);
        Changed?.Invoke();
    }

    private Gtk.ListBox CreateList()
    {
        Gtk.ListBox list = createList();
        if (listName is not null) list.SetAccessibleLabel(listName);
        list.OnRowActivated += (_, activated) => Children.FirstOrDefault(child => child.Widget == activated.Row)?.RowActivated();
        return list;
    }

    private void InsertRow(int index, GtkView child)
    {
        Gtk.ListBox? list = ListAt(index - 1) ?? ListAt(index);
        if (list is null)
        {
            list = CreateList();
            Box.InsertChildAfter(list, PartBefore(index));
        }

        list.Insert(child.Widget, Enumerable.Range(0, index).Count(at => ListAt(at) == list));
        children.Insert(index, (child, list));
    }

    private void InsertPlain(int index, GtkView child)
    {
        if (ListAt(index - 1) is { } list && ListAt(index) == list) Split(index, list);
        Box.InsertChildAfter(child.Widget, PartBefore(index));
        children.Insert(index, (child, null));
    }

    /// <summary>Moves the rows of a list from an index on to a new list below it.</summary>
    private void Split(int index, Gtk.ListBox list)
    {
        Gtk.ListBox rest = CreateList();
        Box.InsertChildAfter(rest, list);
        for (int at = index; at < children.Count && ListAt(at) == list; at++) MoveRow(at, rest);
    }

    private void Take(int index)
    {
        (GtkView view, Gtk.ListBox? list) = children[index];
        children.RemoveAt(index);
        if (list is null)
        {
            Box.Remove(view.Widget);
            if (ListAt(index - 1) is { } before && ListAt(index) is { } after && before != after)
            {
                for (int at = index; at < children.Count && ListAt(at) == after; at++) MoveRow(at, before);
                Box.Remove(after);
            }

            return;
        }

        list.Remove(view.Widget);
        if (children.All(child => child.List != list)) Box.Remove(list);
    }

    private void MoveRow(int index, Gtk.ListBox to)
    {
        (GtkView view, Gtk.ListBox? from) = children[index];
        from!.Remove(view.Widget);
        to.Append(view.Widget);
        children[index] = (view, to);
    }

    private Gtk.ListBox? ListAt(int index) => index >= 0 && index < children.Count ? children[index].List : null;

    private Gtk.Widget? PartBefore(int index) =>
        index == 0 ? null : children[index - 1].List ?? children[index - 1].View.Widget;
}

/// <summary>At most one child, or children that a view places itself.</summary>
internal sealed class CustomSlot(Action<int, GtkView> insert, Action<int, GtkView> remove, Action<int, int, GtkView> move) : ISlot
{
    public void Insert(int index, GtkView child) => insert(index, child);

    public void Move(int from, int to, GtkView child) => move(from, to, child);

    public void Remove(int index, GtkView child) => remove(index, child);
}

internal static class Focus
{
    /// <summary>The focused widget when it is this one or inside it.</summary>
    public static Gtk.Widget? Inside(Gtk.Widget widget)
    {
        if (widget.GetRoot() is not Gtk.Window window || window.GetFocus() is not { } focused) return null;
        return focused == widget || focused.IsAncestor(widget) ? focused : null;
    }

    /// <summary>Gives a widget the keyboard without making it a stop for the Tab key.</summary>
    public static void Rest(Gtk.Widget widget)
    {
        widget.SetFocusable(true);
        widget.GrabFocus();
        widget.SetFocusable(false);
    }

    /// <summary>Takes the keyboard focus once, now or as soon as the widget is on screen.</summary>
    public static void WhenShown(Gtk.Widget widget, Action take)
    {
        bool taken = false;
        if (widget.GetMapped())
        {
            take();
            return;
        }

        widget.OnMap += (_, _) =>
        {
            // A dialog or a page that opens chooses its own first focus before this.
            MainLoop.Soon(() =>
            {
                if (taken || !widget.GetMapped()) return;
                taken = true;
                take();
            });
        };
    }
}
