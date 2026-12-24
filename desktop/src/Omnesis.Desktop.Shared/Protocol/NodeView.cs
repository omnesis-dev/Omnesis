// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization.Metadata;

namespace Omnesis.Desktop.Shared.Protocol;

public sealed class ProtocolException(string message) : Exception(message);

/// <summary>The property the user edits directly, with the event that reports the edit.</summary>
public sealed record NodeEdit(string Property, string Event);

/// <summary>Which properties an update touches. Ask with nameof: <c>changes.Has(nameof(RowProps.Title))</c>.</summary>
public readonly struct PropertyChanges
{
    private readonly HashSet<string>? names;

    private PropertyChanges(HashSet<string>? names) => this.names = names;

    /// <summary>A new node, where everything counts as changed.</summary>
    public static PropertyChanges All => new(null);

    public static PropertyChanges Of(IEnumerable<string> wireNames) =>
        new([.. wireNames.Select(name => char.ToUpperInvariant(name[0]) + name[1..])]);

    public bool Has(string property) => names is null || names.Contains(property);

    public bool HasAny(params ReadOnlySpan<string> properties)
    {
        foreach (string property in properties)
        {
            if (Has(property)) return true;
        }

        return false;
    }
}

/// <summary>A native control that shows one node.</summary>
public interface INodeView
{
    /// <summary>The stable name for tests and assistive technology, set before the first update and whenever it changes. Empty for none.</summary>
    void SetName(string name);

    void InsertChild(string slot, int index, INodeView child);

    void MoveChild(string slot, int from, int to, INodeView child);

    void RemoveChild(string slot, int index, INodeView child);

    /// <summary>The set of events something listens for changed.</summary>
    void EventsChanged();

    /// <summary>The node is gone. Its children are removed with it and get their own call.</summary>
    void Removed();
}

public interface INodeView<in TProps> : INodeView
{
    /// <summary>
    /// Shows the properties. A control the user edits compares the edited property with what it shows
    /// and leaves itself alone when they agree, so the caret and the animation survive.
    /// </summary>
    void Update(TProps props, PropertyChanges changes);
}

/// <summary>Reports what the user does to one node.</summary>
public sealed class NodeEvents
{
    private readonly Func<string, JsonNode?, long> send;
    private HashSet<string> listened;

    internal NodeEvents(IEnumerable<string> listened, Func<string, JsonNode?, long> send)
    {
        this.listened = [.. listened];
        this.send = send;
    }

    internal event Action<string, JsonNode?, long>? Raised;

    public bool Has(string name) => listened.Contains(name);

    internal void Raise(string name, JsonNode? value)
    {
        if (!Has(name)) return;
        long sequence = send(name, value?.DeepClone());
        Raised?.Invoke(name, value, sequence);
    }

    internal void Listen(IEnumerable<string> names) => listened = [.. names];
}

/// <summary>Keeps the properties of one node and passes changes to its view.</summary>
public abstract class NodeBinding(NodeEvents events, INodeView view, NodeEdit? edit)
{
    private long lastEdit;

    public INodeView View { get; } = view;

    /// <summary>What the view shows, including edits the user made there.</summary>
    internal JsonObject Properties { get; private set; } = [];

    internal void Initialize(JsonObject properties)
    {
        Properties = properties;
        events.Raised += (name, value, sequence) =>
        {
            if (edit is null || edit.Event != name) return;
            lastEdit = sequence;
            Properties[edit.Property] = value;
        };
        Apply(PropertyChanges.All);
    }

    /// <param name="seen">The last event the sender had handled when it made this change.</param>
    internal void Update(JsonObject? delta, IEnumerable<string>? listened, long seen)
    {
        if (listened is not null)
        {
            events.Listen(listened);
            View.EventsChanged();
        }

        if (delta is null) return;
        List<string> changed = [];
        foreach ((string name, JsonNode? value) in delta)
        {
            // The user has edited again since; the sender will answer that edit as well.
            if (name == edit?.Property && seen < lastEdit) continue;
            changed.Add(name);
            if (value is null) Properties.Remove(name);
            else Properties[name] = value.DeepClone();
        }

        if (changed.Count > 0) Apply(PropertyChanges.Of(changed));
    }

    protected abstract void Apply(PropertyChanges changes);
}

public sealed class NodeBinding<TProps>(
    NodeEvents events, INodeView<TProps> view, JsonTypeInfo<TProps> type, NodeEdit? edit)
    : NodeBinding(events, view, edit)
{
    protected override void Apply(PropertyChanges changes) =>
        view.Update(
            Properties.Deserialize(type) ?? throw new ProtocolException("A node came without properties."),
            changes);
}
