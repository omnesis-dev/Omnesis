// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;
using Omnesis.Desktop.Gnome.Host;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

/// <summary>An application that stays open for days gives back every page and control the owner has left.</summary>
[Collection(Toolkit.Name)]
public sealed class LeavingTests : IDisposable
{
    private const int Rounds = 5;

    private readonly bool animated = Gtk.Settings.GetDefault()!.GtkEnableAnimations;

    public LeavingTests() => Gtk.Settings.GetDefault()!.GtkEnableAnimations = false;

    public void Dispose() => Gtk.Settings.GetDefault()!.GtkEnableAnimations = animated;

    public static TheoryData<string, string, string> Controls => new()
    {
        { "stack", "{}", "" },
        { "group", """{"title":"Your library"}""", "" },
        { "row", """{"title":"On this computer","subtitle":"Kept encrypted."}""", "activate" },
        { "expander", """{"title":"More","expanded":true}""", "toggle" },
        { "switchRow", """{"title":"Open at sign-in","value":true}""", "change" },
        { "checkRow", """{"title":"Notes","value":true}""", "change" },
        { "selectRow", """{"title":"Colors","value":"a","options":[{"value":"a","title":"Light"},{"value":"b","title":"Dark"}]}""", "change" },
        { "radioGroup", """{"label":"Colors","value":"a","options":[{"value":"a","title":"Light"},{"value":"b","title":"Dark"}]}""", "change" },
        { "textRow", """{"label":"Name","value":"River"}""", "change" },
        { "button", """{"title":"Continue"}""", "activate" },
        { "menuButton", """{"title":"Merges","items":[{"id":"a","title":"Merge"}]}""", "select" },
        { "tile", """{"title":"Notes","menu":[{"id":"a","title":"Pause"}]}""", "menu" },
        { "row", """{"title":"Notes","menu":[{"id":"a","title":"Pause"}]}""", "menu" },
        { "searchField", """{"placeholder":"Search","value":""}""", "change" },
        { "chips", """{"label":"Filters","items":[{"id":"a","title":"From me"}]}""", "select" },
        { "thumbnails", """{"label":"Attachments","items":[{"id":"a","title":"Entry form.pdf","symbol":"document"},{"id":"rest","title":"3 more attachments","more":"+3"}]}""", "select" },
        { "tabs", """{"selected":"a","items":[{"id":"a","title":"General"},{"id":"b","title":"AI"}]}""", "select" },
        { "tile", """{"title":"Connect your phone","icon":{"symbol":"phone"}}""", "activate" },
        { "text", """{"text":"Nothing has left your library"}""", "" },
        { "table", """{"label":"Sources","columns":[{"id":"a","title":"Source"}],"rows":[{"id":"r","cells":[{"text":"Local Files"}]}]}""", "activate" },
        { "answer", """{"blocks":[],"thinking":true}""", "link" },
        { "composer", """{"placeholder":"Ask Omnesis…","value":""}""", "change send" },
    };

    [Theory]
    [MemberData(nameof(Controls))]
    public void GivesBackAControl(string kind, string props, string events) =>
        AssertGivenBack([Create(2, kind, 1, "children", props, events)], 2);

    [Fact]
    public void GivesBackAPage() => AssertGivenBack(
        [
            Create(2, "page", 1, "children", """{"title":"Settings","subtitle":"Your library"}"""),
            Create(3, "group", 2, "children", """{"title":"This computer"}"""),
            Create(4, "row", 3, "children", """{"title":"Recovery key"}""", "activate"),
            Create(5, "button", 2, "actions", """{"title":"Add a source"}""", "activate"),
        ],
        2,
        "pageStack");

    private static JsonObject Create(int node, string kind, int parent, string slot, string props, string events = "") => new()
    {
        ["op"] = "create",
        ["node"] = node,
        ["kind"] = kind,
        ["parent"] = parent,
        ["slot"] = slot,
        ["index"] = 0,
        ["props"] = JsonNode.Parse(props),
        ["events"] = new JsonArray([.. events.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(name => (JsonNode)name)]),
    };

    private static void AssertGivenBack(JsonObject[] nodes, int remove, string container = "stack")
    {
        (Kit kit, GtkViewFactory factory) = WindowTests.Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Toasts.SetChild(((GtkView?)view)?.Widget);
        tree.Apply([Create(1, container, 0, "children", "{}")], 0);
        // A page stays on show until another takes its place.
        if (container == "pageStack") tree.Apply([Create(9, "page", 1, "children", """{"title":"Ask"}""")], 0);
        List<WeakReference> left = [];
        for (int round = 0; round < Rounds; round++) ShowAndLeave(tree, nodes, remove, left);

        // The newest round may still be held by the last frame that was drawn.
        bool GivenBack()
        {
            Turn();
            GC.Collect();
            Turn();
            return left.Take(left.Count - (left.Count / Rounds)).All(view => !view.IsAlive);
        }

        bool done = false;
        for (int attempt = 0; attempt < 8 && !done; attempt++) done = GivenBack();
        string[] kept = [.. left.Select(view => view.Target).OfType<object>().Select(view => view.GetType().Name)];
        kit.Window.Destroy();
        Assert.True(done, $"Still held of {left.Count}: {string.Join(", ", kept)}.");
    }

    private static void Turn()
    {
        long end = Environment.TickCount64 + 80;
        while (Environment.TickCount64 < end)
        {
            if (!GLib.MainContext.Default().Iteration(false)) Thread.Sleep(2);
        }
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void ShowAndLeave(ViewTree tree, JsonObject[] nodes, int remove, List<WeakReference> left)
    {
        tree.Apply([.. nodes.Select(node => node.DeepClone())], 0);
        Turn();
        foreach (NodeDescription node in tree.Describe().Where(node => node.Id is > 1 and < 9)) left.Add(new WeakReference(node.View));
        tree.Apply([new JsonObject { ["op"] = "remove", ["node"] = remove }], 0);
        Turn();
    }
}
