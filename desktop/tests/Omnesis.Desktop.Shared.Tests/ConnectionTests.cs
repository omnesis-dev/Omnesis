// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.IO.Pipelines;
using System.Reflection;
using System.Text;
using System.Text.Json.Nodes;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;
using Xunit;

namespace Omnesis.Desktop.Shared.Tests;

/// <summary>A view that records what it is told. The factory is a proxy, so every kind works.</summary>
public class FakeView<TProps> : INodeView<TProps>, IFakeView
{
    public string? Name { get; private set; }
    public TProps? Props { get; private set; }
    public Dictionary<string, List<INodeView>> Slots { get; } = [];
    public object? Events { get; init; }
    public bool IsRemoved { get; private set; }
    public int Updates { get; private set; }
    public PropertyChanges LastChanges { get; private set; }

    public void SetName(string name) => Name = name;

    public void Update(TProps props, PropertyChanges changes)
    {
        Props = props;
        LastChanges = changes;
        Updates++;
    }

    public void InsertChild(string slot, int index, INodeView child)
    {
        if (!Slots.TryGetValue(slot, out List<INodeView>? list)) Slots[slot] = list = [];
        list.Insert(index, child);
    }

    public void MoveChild(string slot, int from, int to, INodeView child)
    {
        Assert.Same(child, Slots[slot][from]);
        Slots[slot].RemoveAt(from);
        Slots[slot].Insert(to, child);
    }

    public void RemoveChild(string slot, int index, INodeView child)
    {
        Assert.Same(child, Slots[slot][index]);
        Slots[slot].RemoveAt(index);
    }

    public void EventsChanged() { }

    public void Removed() => IsRemoved = true;
}

public interface IFakeView
{
    object? Events { get; }
    bool IsRemoved { get; }
}

public class FakeFactory : DispatchProxy
{
    public static INodeViewFactory New() => Create<INodeViewFactory, FakeFactory>();

    protected override object? Invoke(MethodInfo? method, object?[]? arguments)
    {
        Type props = method!.ReturnType.GetGenericArguments()[0];
        Type view = typeof(FakeView<>).MakeGenericType(props);
        object instance = Activator.CreateInstance(view)!;
        view.GetProperty("Events")!.SetValue(instance, arguments!.FirstOrDefault());
        return instance;
    }
}

public class ConnectionTests
{
    private readonly List<(int Node, string Name, string? Value)> sent = [];
    private readonly ViewTree tree;
    private INodeView? root;

    public ConnectionTests()
    {
        tree = new ViewTree(FakeFactory.New(), (node, name, value) =>
        {
            sent.Add((node, name, value?.ToJsonString()));
            return sent.Count;
        });
        tree.RootChanged += view => root = view;
    }

    private void Apply(string operations, long seen = 0) => tree.Apply(JsonNode.Parse(operations)!.AsArray(), seen);

    private const string Group = """
        [{"op":"create","node":1,"kind":"group","props":{"title":"Library"},"events":[],"parent":0,"slot":"children","index":0},
         {"op":"create","node":2,"kind":"row","name":"a","props":{"title":"A","status":{"kind":"ready"}},"events":["activate"],"parent":1,"slot":"children","index":0},
         {"op":"create","node":3,"kind":"textRow","props":{"label":"Name","value":""},"events":["change"],"parent":1,"slot":"children","index":1}]
        """;

    [Fact]
    public void BuildsMovesAndRemoves()
    {
        Apply(Group);
        FakeView<GroupProps> group = Assert.IsType<FakeView<GroupProps>>(root);
        FakeView<RowProps> row = Assert.IsType<FakeView<RowProps>>(group.Slots["children"][0]);
        Assert.Equal("Library", group.Props!.Title);
        Assert.Equal("a", row.Name);
        Assert.Equal(StatusKind.Ready, row.Props!.Status!.Kind);

        Apply("""[{"op":"move","node":2,"index":1}]""");
        Assert.Same(row, group.Slots["children"][1]);

        Apply("""[{"op":"remove","node":1}]""");
        Assert.Null(root);
        Assert.True(row.IsRemoved);
        Assert.Empty(tree.Describe());
    }

    [Fact]
    public void UpdatesOnlyWhatChangedAndClearsWithNull()
    {
        Apply(Group);
        FakeView<RowProps> row = (FakeView<RowProps>)((FakeView<GroupProps>)root!).Slots["children"][0];
        Apply("""[{"op":"update","node":2,"props":{"status":null,"value":"3"}}]""");
        Assert.Null(row.Props!.Status);
        Assert.Equal("3", row.Props.Value);
        Assert.Equal("A", row.Props.Title);
        Assert.True(row.LastChanges.Has(nameof(RowProps.Status)));
        Assert.False(row.LastChanges.Has(nameof(RowProps.Title)));
    }

    [Fact]
    public void RenamesANodeThatStays()
    {
        Apply(Group);
        Apply("""[{"op":"update","node":2,"name":"second"}]""");
        Assert.Equal("second", Assert.Single(tree.Describe(), node => node.Id == 2).Name);
        Apply("""[{"op":"update","node":2,"name":null}]""");
        Assert.Null(Assert.Single(tree.Describe(), node => node.Id == 2).Name);
    }

    [Fact]
    public void KeepsTextTypedAfterTheSenderLastLooked()
    {
        Apply(Group);
        FakeView<TextRowProps> field = (FakeView<TextRowProps>)((FakeView<GroupProps>)root!).Slots["children"][1];
        TextRowEvents events = (TextRowEvents)field.Events!;
        events.Change("a");
        events.Change("ab");
        int updates = field.Updates;

        Apply("""[{"op":"update","node":3,"props":{"value":"A"}}]""", seen: 1);
        Assert.Equal(updates, field.Updates);

        Apply("""[{"op":"update","node":3,"props":{"value":"AB"}}]""", seen: 2);
        Assert.Equal("AB", field.Props!.Value);
    }

    [Fact]
    public void SendsOnlyEventsSomethingListensFor()
    {
        Apply(Group);
        RowEvents events = (RowEvents)((IFakeView)((FakeView<GroupProps>)root!).Slots["children"][0]).Events!;
        events.Menu("delete");
        events.Activate();
        Assert.False(events.HasMenu);
        Assert.Equal([(2, "activate", null)], sent);
        Apply("""[{"op":"update","node":2,"events":["menu"]}]""");
        events.Activate();
        events.Menu("delete");
        Assert.Equal((2, "menu", "\"delete\""), sent[^1]);
        Assert.Equal(2, sent.Count);
    }

    [Fact]
    public void RefusesAnUnknownKind() =>
        Assert.Throws<ProtocolException>(() => Apply(
            """[{"op":"create","node":1,"kind":"hologram","props":{},"events":[],"parent":0,"slot":"children","index":0}]"""));

    [Fact]
    public async Task ExchangesMessagesUntilTheStreamEnds()
    {
        Pipe toApplication = new();
        Pipe fromApplication = new();
        AssetStore assets = new();
        UiConnection connection = new(
            toApplication.Reader.AsStream(), fromApplication.Writer.AsStream(),
            FakeFactory.New(), HostProxy.New(), assets, work => work());
        Task running = connection.Run(
            new Hello
            {
                Protocol = ProtocolVersion.Current,
                Platform = Platform.Linux,
                AppVersion = "1.0.0",
                Locale = "en-GB",
                TimeZone = "Europe/London",
            },
            TestContextToken);
        using StreamReader reader = new(fromApplication.Reader.AsStream());
        JsonNode hello = JsonNode.Parse((await reader.ReadLineAsync(TestContextToken))!)!;
        Assert.Equal("hello", (string?)hello["type"]);
        Assert.Equal("linux", (string?)hello["platform"]);

        await toApplication.Writer.WriteAsync(Encoding.UTF8.GetBytes(
            """
            {"type":"asset","id":"logo","mime":"image/png","data":"AQI="}
            {"type":"asset","id":"photo","mime":"image/png","data":"AQI="}
            {"type":"release","ids":["photo"]}
            {"type":"host","call":1,"method":"pickFolder","params":{"title":"Notes"}}
            {"type":"host","call":2,"method":"openUrl","params":{"url":"https://example.com"}}

            """), TestContextToken);
        JsonNode picked = JsonNode.Parse((await reader.ReadLineAsync(TestContextToken))!)!;
        Assert.Equal("""{"type":"hostResult","call":1,"value":["/srv/notes"]}""", picked.ToJsonString());
        JsonNode failed = JsonNode.Parse((await reader.ReadLineAsync(TestContextToken))!)!;
        Assert.Equal("hostError", (string?)failed["type"]);
        Assert.Equal([1, 2], assets.Find("logo")!.Data);
        Assert.Null(assets.Find("photo"));

        connection.App.Ask("When is the race?");
        Assert.Equal(
            """{"type":"app","name":"ask","value":"When is the race?"}""",
            await reader.ReadLineAsync(TestContextToken));

        await toApplication.Writer.CompleteAsync();
        await running;
    }

    private static CancellationToken TestContextToken => new CancellationTokenSource(TimeSpan.FromSeconds(10)).Token;

    [Fact]
    public async Task EndsQuietlyWhenTheApplicationClosedItsStreamFirst()
    {
        // Leaving closes what the shared code reads before the last answer is written.
        Pipe toApplication = new();
        MemoryStream closed = new();
        await closed.DisposeAsync();
        UiConnection connection = new(
            toApplication.Reader.AsStream(), closed, FakeFactory.New(), null!, new AssetStore(), work => work());
        Task running = connection.Run(
            new Hello { Protocol = 1, Platform = Platform.Windows, AppVersion = "1.0.0", Locale = "en", TimeZone = "Etc/UTC" },
            CancellationToken.None);
        await toApplication.Writer.CompleteAsync();
        await running.WaitAsync(TimeSpan.FromSeconds(5));
    }
}

public class HostProxy : DispatchProxy
{
    public static IHostCalls New() => Create<IHostCalls, HostProxy>();

    protected override object? Invoke(MethodInfo? method, object?[]? arguments) =>
        method!.Name == nameof(IHostCalls.PickFolder)
            ? Task.FromResult<IReadOnlyList<string>>(["/srv/notes"])
            : Task.FromException(new InvalidOperationException("No browser"));
}
