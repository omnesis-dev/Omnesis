// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text.Json.Nodes;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Shared.Client;

/// <summary>A node as an automation build describes it to the journey suite.</summary>
public sealed record NodeDescription(
    int Id, string Kind, string? Name, int Parent, string Slot, JsonObject Properties, INodeView View);

/// <summary>Applies patches to a tree of native views. Used from the interface thread only.</summary>
public sealed class ViewTree(INodeViewFactory factory, Func<int, string, JsonNode?, long> sendEvent)
{
    private readonly Dictionary<int, Entry> entries = [];

    /// <summary>The root view was created or replaced. Null while there is none.</summary>
    public event Action<INodeView?>? RootChanged;

    /// <summary>
    /// A patch was applied in full. Work that needs the final tree, such as showing the page that ended
    /// up in front, waits for this instead of reacting to each operation.
    /// </summary>
    public event Action? Applied;

    public IEnumerable<NodeDescription> Describe() =>
        entries.Values.Select(entry =>
            new NodeDescription(entry.Id, entry.Kind, entry.Name, entry.Parent?.Id ?? 0, entry.Slot, entry.Binding.Properties, entry.Binding.View));

    public void Apply(JsonArray operations, long seen)
    {
        foreach (JsonNode? item in operations)
        {
            JsonObject operation = item as JsonObject ?? throw new ProtocolException("A patch holds a value that is not an operation.");
            int id = Integer(operation, "node");
            string name = Text(operation, "op");
            switch (name)
            {
                case "create":
                    Create(id, operation);
                    break;
                case "update":
                    Entry changed = Find(id);
                    if (operation.ContainsKey("name")) changed.Rename((string?)operation["name"]);
                    changed.Binding.Update(operation["props"] as JsonObject, Names(operation["events"]), seen);
                    break;
                case "move":
                    Move(Find(id), Integer(operation, "index"));
                    break;
                case "remove":
                    Remove(Find(id));
                    break;
                default:
                    throw new ProtocolException($"Unknown operation {name}.");
            }
        }

        Applied?.Invoke();
    }

    /// <summary>Drops every view, for a connection that starts again.</summary>
    public void Clear()
    {
        Entry[] all = [.. entries.Values];
        entries.Clear();
        RootChanged?.Invoke(null);
        foreach (Entry entry in all) entry.Binding.View.Removed();
    }

    private void Create(int id, JsonObject operation)
    {
        string kind = Text(operation, "kind");
        string slot = Text(operation, "slot");
        int parentId = Integer(operation, "parent");
        NodeEvents events = new(Names(operation["events"]) ?? [], (name, value) => sendEvent(id, name, value));
        NodeBinding binding = NodeBindings.Create(kind, factory, events);
        Entry entry = new(id, kind, (string?)operation["name"], parentId == 0 ? null : Find(parentId), slot, binding);
        if (entry.Name is not null) entry.Rename(entry.Name);
        binding.Initialize(operation["props"]?.DeepClone() as JsonObject ?? []);
        entries.Add(id, entry);
        if (entry.Parent is null)
        {
            RootChanged?.Invoke(binding.View);
            return;
        }

        int index = Integer(operation, "index");
        entry.Parent.Children(slot).Insert(index, entry);
        entry.Parent.Binding.View.InsertChild(slot, index, binding.View);
    }

    private static void Move(Entry entry, int to)
    {
        Entry parent = entry.Parent ?? throw new ProtocolException("The root cannot move.");
        List<Entry> siblings = parent.Children(entry.Slot);
        int from = siblings.IndexOf(entry);
        siblings.RemoveAt(from);
        siblings.Insert(to, entry);
        parent.Binding.View.MoveChild(entry.Slot, from, to, entry.Binding.View);
    }

    private void Remove(Entry entry)
    {
        if (entry.Parent is null)
        {
            RootChanged?.Invoke(null);
        }
        else
        {
            List<Entry> siblings = entry.Parent.Children(entry.Slot);
            int index = siblings.IndexOf(entry);
            siblings.RemoveAt(index);
            entry.Parent.Binding.View.RemoveChild(entry.Slot, index, entry.Binding.View);
        }

        Forget(entry);
    }

    private void Forget(Entry entry)
    {
        entries.Remove(entry.Id);
        foreach (Entry child in entry.AllChildren) Forget(child);
        entry.Binding.View.Removed();
    }

    private Entry Find(int id) =>
        entries.TryGetValue(id, out Entry? entry) ? entry : throw new ProtocolException($"Node {id} does not exist.");

    private static string Text(JsonObject source, string name) =>
        (string?)source[name] ?? throw new ProtocolException($"An operation has no {name}.");

    private static int Integer(JsonObject source, string name) =>
        (int?)source[name] ?? throw new ProtocolException($"An operation has no {name}.");

    private static IEnumerable<string>? Names(JsonNode? value) =>
        (value as JsonArray)?.Select(item => (string?)item ?? throw new ProtocolException("An event has no name."));

    private sealed record Entry(int Id, string Kind, string? Name, Entry? Parent, string Slot, NodeBinding Binding)
    {
        private readonly Dictionary<string, List<Entry>> slots = [];

        public string? Name { get; private set; } = Name;

        public void Rename(string? name)
        {
            Name = name;
            Binding.View.SetName(name ?? "");
        }

        public IEnumerable<Entry> AllChildren => slots.Values.SelectMany(children => children);

        public List<Entry> Children(string slot)
        {
            if (!slots.TryGetValue(slot, out List<Entry>? children)) slots[slot] = children = [];
            return children;
        }
    }
}
