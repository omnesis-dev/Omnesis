// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Xaml.Automation;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>A named place for child views.</summary>
internal interface ISlot
{
    void Insert(int index, WinView child);

    void Move(int from, int to, WinView child);

    void Remove(int index, WinView child);
}

/// <summary>What the views of one kind share: their element, their slots and what to undo at the end.</summary>
internal abstract class WinView : INodeView
#if AUTOMATION
    , IAutomationView
#endif
{
    private readonly List<Action> endings = [];

    public abstract FrameworkElement Element { get; }

    public WinView? Parent { get; private set; }

    /// <summary>The view is a row of a list, which stands close to its neighbours.</summary>
    public virtual bool IsRow => false;

    /// <summary>The row and those next to it make one card, with a line between them.</summary>
    public virtual bool Joins => false;

    /// <summary>The view takes all the height its page has, as an explanation in the middle of it does.</summary>
    public virtual bool FillsPage => false;

    /// <summary>The view takes the width others leave in a line.</summary>
    public virtual bool Grows => false;

    /// <summary>Gives a row the corners of the card it belongs to.</summary>
    /// <param name="first">Nothing of the card is above the row.</param>
    /// <param name="last">Nothing of the card is below it.</param>
    public virtual void Join(bool first, bool last)
    {
    }

    /// <summary>The view an element of a panel belongs to.</summary>
    public static WinView? Of(UIElement element) => (element as FrameworkElement)?.Tag as WinView;

    public virtual void SetName(string name) => AutomationProperties.SetAutomationId(Element, name);

    public void InsertChild(string slot, int index, INodeView child)
    {
        WinView view = (WinView)child;
        view.Parent = this;
        view.Element.Tag = view;
        view.Placed();
        Slot(slot).Insert(index, view);
    }

    public void MoveChild(string slot, int from, int to, INodeView child) => Slot(slot).Move(from, to, (WinView)child);

    public void RemoveChild(string slot, int index, INodeView child) => Slot(slot).Remove(index, (WinView)child);

    public T? Ancestor<T>()
        where T : WinView
    {
        for (WinView? view = Parent; view is not null; view = view.Parent)
        {
            if (view is T found) return found;
        }

        return null;
    }

    public virtual void EventsChanged()
    {
    }

    public virtual void Removed()
    {
        foreach (Action ending in endings) ending();
        endings.Clear();
    }

    /// <summary>The view got its parent, whose own parents are known as well.</summary>
    protected virtual void Placed()
    {
    }

    protected virtual ISlot Slot(string name) => throw new ProtocolException($"{GetType().Name} has no place called {name}.");

    /// <summary>Runs work when the node goes away, such as leaving an event of something that lives longer.</summary>
    protected void AtEnd(Action ending) => endings.Add(ending);

#if AUTOMATION
    protected virtual IEnumerable<AutomationPart> Parts() => [];

    /// <summary>What stands for the node on the screen, when that is not its element.</summary>
    protected virtual FrameworkElement Shown => Element;

    /// <summary>The owner can see and reach the node.</summary>
    protected virtual bool IsVisible => Stage.IsOnScreen(Shown);

    public AutomationState Describe() => new(
        Stage.BoundsOf(Shown), IsVisible, Shown is not Control control || control.IsEnabled, Stage.HasFocusInside(Shown), [.. Parts()]);
#endif
}

internal abstract class WinView<TProps> : WinView, INodeView<TProps>
{
    public abstract void Update(TProps props, PropertyChanges changes);
}

/// <summary>Children in a panel.</summary>
internal sealed class PanelSlot(Panel panel, bool hidesWhenEmpty = true) : ISlot
{
    private readonly List<WinView> children = [];

    public event Action? Changed;

    public Panel Panel { get; } = Hidden(panel, hidesWhenEmpty);

    public IReadOnlyList<WinView> Children => children;

    /// <summary>Prepares a child before it is added.</summary>
    public Action<WinView>? Placing { get; init; }

    public static PanelSlot Column(double gap) => new(new StackingPanel { Gap = gap });

    public static PanelSlot Line(double gap, bool wrap = false) =>
        new(new StackingPanel { Horizontal = true, Gap = gap, Wrap = wrap }) { Placing = child => child.Element.VerticalAlignment = VerticalAlignment.Center };

    public void Insert(int index, WinView child)
    {
        Placing?.Invoke(child);
        children.Insert(index, child);
        Panel.Children.Insert(index, child.Element);
        Report();
    }

    public void Move(int from, int to, WinView child)
    {
        children.RemoveAt(from);
        children.Insert(to, child);
        Panel.Children.Move((uint)from, (uint)to);
        Report();
    }

    public void Remove(int index, WinView child)
    {
        children.RemoveAt(index);
        Panel.Children.RemoveAt(index);
        Report();
    }

    private static Panel Hidden(Panel panel, bool hides)
    {
        if (hides) panel.Show(false);
        return panel;
    }

    private void Report()
    {
        if (hidesWhenEmpty) Panel.Show(children.Count > 0);
        Changed?.Invoke();
    }
}

/// <summary>Children that something else places once the patch is complete.</summary>
internal sealed class ListSlot(Action changed) : ISlot
{
    private readonly List<WinView> children = [];

    public IReadOnlyList<WinView> Children => children;

    public void Insert(int index, WinView child)
    {
        children.Insert(index, child);
        changed();
    }

    public void Move(int from, int to, WinView child)
    {
        children.RemoveAt(from);
        children.Insert(to, child);
        changed();
    }

    public void Remove(int index, WinView child)
    {
        children.RemoveAt(index);
        changed();
    }
}

/// <summary>Children that a control takes in its own way.</summary>
internal sealed class CustomSlot(Action<int, WinView> insert, Action<int, WinView> remove, Action<int, int, WinView> move) : ISlot
{
    public void Insert(int index, WinView child) => insert(index, child);

    public void Move(int from, int to, WinView child) => move(from, to, child);

    public void Remove(int index, WinView child) => remove(index, child);
}
