// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text.Json.Nodes;

namespace Omnesis.Desktop.Shared.Client;

/// <summary>
/// What a window shows until the shared code draws its first page. That page is the first step of
/// packages/desktop-ui/src/screens/setup/setup.ts, so this one is made of the same nodes with the same
/// words: nothing moves when the real one takes over.
/// </summary>
public static class StartingPatch
{
    public const string Title = "Omnesis is starting…";

    public const string Progress = "Opening Omnesis…";

    public const string Message = "This usually takes a moment.";

    /// <summary>The nodes, for a tree of their own.</summary>
    public static JsonArray Create() =>
    [
        Node(1, "page", 0, new() { ["title"] = Title, ["hidesTitle"] = true, ["width"] = "reading" }),
        Node(2, "landing", 1, new() { ["title"] = Title, ["align"] = "start", ["quiet"] = true }),
        Node(3, "stack", 2, new() { ["gap"] = "loose" }),
        Node(4, "statusCard", 3, new() { ["kind"] = "working", ["title"] = Progress, ["message"] = Message }),
    ];

    private static JsonObject Node(int node, string kind, int parent, JsonObject properties) => new()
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
