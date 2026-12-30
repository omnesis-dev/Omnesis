// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>A named place for child views.</summary>
internal interface ISlot
{
    void Insert(int index, GtkView child);

    void Move(int from, int to, GtkView child);

    void Remove(int index, GtkView child);
}

/// <summary>What the views of one kind share: their widget, their slots and what to undo at the end.</summary>
internal abstract class GtkView : INodeView
#if AUTOMATION
    , IAutomationView
#endif
{
    private readonly List<Action> endings = [];

    public abstract Gtk.Widget Widget { get; }

    /// <summary>The widget is a list row, which its container puts in a list with its neighbours.</summary>
    public virtual bool IsRow => false;

    /// <summary>The view takes all the height its page has, as an explanation in the middle of it does.</summary>
    public virtual bool FillsPage => false;

    public virtual void SetName(string name) => Widget.SetName(name);

    public void InsertChild(string slot, int index, INodeView child) => Slot(slot).Insert(index, (GtkView)child);

    public void MoveChild(string slot, int from, int to, INodeView child) => Slot(slot).Move(from, to, (GtkView)child);

    public void RemoveChild(string slot, int index, INodeView child) => Slot(slot).Remove(index, (GtkView)child);

    /// <summary>The owner chose this row in its list.</summary>
    public virtual void RowActivated()
    {
    }

    public virtual void EventsChanged()
    {
    }

    public virtual void Removed()
    {
        foreach (Action ending in endings) ending();
        endings.Clear();
        Leaving.Add(Widget);
    }

    protected virtual ISlot Slot(string name) => throw new ProtocolException($"{GetType().Name} has no place called {name}.");

    /// <summary>Runs work when the node goes away, such as leaving an event of something that lives longer.</summary>
    protected void AtEnd(Action ending) => endings.Add(ending);

#if AUTOMATION
    /// <summary>The part an owner would aim at.</summary>
    protected virtual Gtk.Widget Aim => Widget;

    protected virtual IEnumerable<AutomationPart> Parts() => [];

    public AutomationState Describe() => new(
        Automation.Geometry.BoundsOf(Aim),
        Automation.Geometry.IsOnScreen(Aim),
        Widget.IsSensitive(),
        Automation.Geometry.HasFocusInside(Widget),
        [.. Parts()]);
#endif
}

internal abstract class GtkView<TProps> : GtkView, INodeView<TProps>
{
    public abstract void Update(TProps props, PropertyChanges changes);
}
