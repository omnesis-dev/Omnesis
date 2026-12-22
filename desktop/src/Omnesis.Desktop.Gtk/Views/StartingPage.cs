// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text.Json.Nodes;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>
/// What the window shows until the shared code draws its first page. That page is the first step of
/// packages/desktop-ui/src/screens/setup/setup.ts, so this one is made of the same nodes with the same
/// words: nothing moves when the real one takes over.
/// </summary>
internal sealed class StartingPage : IDisposable
{
    private readonly ViewTree tree;

    public StartingPage(Kit kit, INodeViewFactory factory)
    {
        tree = new ViewTree(factory, (_, _, _) => 0);
        tree.RootChanged += view => Widget = ((GtkView?)view)?.Widget ?? Widget;
        tree.Applied += kit.PatchApplied;
        tree.Apply(
            [
                Create(1, "page", 0, new() { ["title"] = "Omnesis is starting…", ["hidesTitle"] = true, ["width"] = "reading" }),
                Create(2, "landing", 1, new() { ["title"] = "Omnesis is starting…" }),
                Create(3, "stack", 2, new() { ["gap"] = "loose" }),
                Create(4, "progress", 3, new() { ["label"] = "Opening your library…" }),
            ],
            seen: 0);
    }

    public Gtk.Widget Widget { get; private set; } = null!;

    public void Dispose() => tree.Clear();

    private static JsonObject Create(int node, string kind, int parent, JsonObject properties) => new()
    {
        ["op"] = "create",
        ["node"] = node,
        ["kind"] = kind,
        ["parent"] = parent,
        ["slot"] = "children",
        ["index"] = 0,
        ["props"] = properties,
    };
}
