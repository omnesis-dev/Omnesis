// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if AUTOMATION
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Omnesis.Desktop.Shared.Client;

namespace Omnesis.Desktop.Shared.Automation;

/// <summary>A rectangle in logical pixels from the top left corner of the window.</summary>
public sealed record AutomationBounds(double X, double Y, double Width, double Height);

/// <summary>A place inside a node that acts on its own.</summary>
public sealed record AutomationPart(string Id, string? Title, AutomationBounds Bounds, bool Enabled, bool Selected);

public sealed record AutomationState(
    AutomationBounds? Bounds, bool Visible, bool Enabled, bool Focused, IReadOnlyList<AutomationPart> Parts);

/// <param name="State">`normal`, `maximized`, or `hidden` while the application runs without its window.</param>
/// <param name="X">Where the content starts on the screen, for a system that tells. A maximized window needs none.</param>
public sealed record AutomationWindow(
    string State, bool Active, double Width, double Height, double Scale, double ScreenWidth, double ScreenHeight,
    double? X = null, double? Y = null);

/// <summary>What the application told its owner outside the window, and has not taken back.</summary>
public sealed record AutomationNotice(string Title, string Body);

/// <summary>Implemented by every native view of an automation build.</summary>
public interface IAutomationView
{
    AutomationState Describe();
}

public interface IAutomationHost
{
    AutomationWindow Window { get; }

    IReadOnlyList<string> Problems { get; }

    /// <summary>For a desktop that cannot be asked what it shows.</summary>
    IReadOnlyList<AutomationNotice> Notices => [];

    /// <summary>An animation is about to move things that stand still now. A snapshot waits for its end.</summary>
    bool IsMoving => false;

    void Change(string? state, int? width, int? height);
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(AutomationState))]
[JsonSerializable(typeof(AutomationWindow))]
[JsonSerializable(typeof(IReadOnlyList<AutomationNotice>))]
internal sealed partial class AutomationJson : JsonSerializerContext;

/// <summary>Answers the journey suite. See README.md beside this file.</summary>
public sealed class AutomationServer(ViewTree tree, IAutomationHost host, Action<Action> post)
{
    public const string Variable = "OMNESIS_DESKTOP_AUTOMATION";
    private static readonly TimeSpan LongestMove = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan Look = TimeSpan.FromMilliseconds(20);
    private readonly List<JsonObject> events = [];

    /// <summary>Records an event the application reported. Called on the interface thread.</summary>
    public void Record(int node, string name, JsonNode? value)
    {
        NodeDescription? source = tree.Describe().FirstOrDefault(entry => entry.Id == node);
        events.Add(new JsonObject { ["node"] = node, ["kind"] = source?.Kind, ["name"] = name, ["value"] = value?.DeepClone() });
    }

    /// <param name="place">The path of a socket, or `127.0.0.1` and a port, which reaches further through a tunnel.</param>
    public async Task Listen(string place, CancellationToken cancellation)
    {
        using Socket listener = Bind(place);
        listener.Listen();
        while (true)
        {
            Socket client = await listener.AcceptAsync(cancellation).ConfigureAwait(false);
            _ = Serve(client, cancellation);
        }
    }

    private static Socket Bind(string place)
    {
        if (IPEndPoint.TryParse(place, out IPEndPoint? address))
        {
            if (!IPAddress.IsLoopback(address.Address)) throw new ArgumentException("Only this computer may drive the application.", nameof(place));
            Socket network = new(SocketType.Stream, ProtocolType.Tcp);
            network.Bind(address);
            return network;
        }

        File.Delete(place);
        Socket local = new(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        local.Bind(new UnixDomainSocketEndPoint(place));
        return local;
    }

    private async Task Serve(Socket client, CancellationToken cancellation)
    {
        await using NetworkStream stream = new(client, ownsSocket: true);
        using StreamReader reader = new(stream, new UTF8Encoding(false));
        while (await reader.ReadLineAsync(cancellation).ConfigureAwait(false) is { } line)
        {
            JsonObject request = JsonNode.Parse(line)!.AsObject();
            if ((string?)request["method"] == "snapshot") await Settled(cancellation).ConfigureAwait(false);
            JsonObject answer = await OnInterfaceThread(() => Answer(request)).ConfigureAwait(false);
            answer["id"] = request["id"]?.DeepClone();
            await stream.WriteAsync(Encoding.UTF8.GetBytes(answer.ToJsonString() + "\n"), cancellation).ConfigureAwait(false);
        }
    }

    private async Task Settled(CancellationToken cancellation)
    {
        for (TimeSpan waited = TimeSpan.Zero; waited < LongestMove; waited += Look)
        {
            JsonObject moving = await OnInterfaceThread(() => new JsonObject { ["moving"] = host.IsMoving }).ConfigureAwait(false);
            if ((bool?)moving["moving"] != true) return;
            await Task.Delay(Look, cancellation).ConfigureAwait(false);
        }
    }

    private Task<JsonObject> OnInterfaceThread(Func<JsonObject> work)
    {
        TaskCompletionSource<JsonObject> done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        post(() =>
        {
            try
            {
                done.SetResult(work());
            }
            catch (Exception error)
            {
                done.SetResult(new JsonObject { ["error"] = error.Message });
            }
        });
        return done.Task;
    }

    private JsonObject Answer(JsonObject request)
    {
        switch ((string?)request["method"])
        {
            case "snapshot":
                return new JsonObject { ["window"] = Window(), ["nodes"] = new JsonArray([.. tree.Describe().Select(Describe)]) };
            case "events":
                return new JsonObject
                {
                    ["events"] = new JsonArray([.. events.Skip((int?)request["after"] ?? 0).Select(item => item.DeepClone())]),
                };
            case "problems":
                return new JsonObject { ["problems"] = new JsonArray([.. host.Problems.Select(problem => JsonValue.Create(problem))]) };
            case "notices":
                return new JsonObject { ["notices"] = JsonSerializer.SerializeToNode(host.Notices, AutomationJson.Default.IReadOnlyListAutomationNotice) };
            case "window":
                host.Change((string?)request["state"], (int?)request["width"], (int?)request["height"]);
                return new JsonObject { ["window"] = Window() };
            default:
                return new JsonObject { ["error"] = "Unknown method." };
        }
    }

    private JsonNode? Window() => JsonSerializer.SerializeToNode(host.Window, AutomationJson.Default.AutomationWindow);

    private static JsonNode Describe(NodeDescription node)
    {
        AutomationState state = ((IAutomationView)node.View).Describe();
        JsonObject result = JsonSerializer.SerializeToNode(state, AutomationJson.Default.AutomationState)!.AsObject();
        result["id"] = node.Id;
        result["kind"] = node.Kind;
        result["name"] = node.Name;
        result["parent"] = node.Parent;
        result["slot"] = node.Slot;
        result["props"] = node.Properties.DeepClone();
        return result;
    }
}
#endif
