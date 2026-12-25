// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Shared.Client;

/// <summary>
/// The conversation with the shared code over one pair of streams, one JSON object for each line.
/// Messages are read in the background and handled in order on the interface thread.
/// </summary>
public sealed class UiConnection
{
    private readonly Stream input;
    private readonly Stream output;
    private readonly IHostCalls host;
    private readonly Action<Action> post;
    private readonly Channel<string> outgoing = Channel.CreateUnbounded<string>(new() { SingleReader = true });
    private long sequence;

#if AUTOMATION
    /// <summary>An event left for the shared code: its node, name and value.</summary>
    public event Action<int, string, JsonNode?>? EventSent;
#endif

    /// <param name="input">What the shared code writes.</param>
    /// <param name="output">What the shared code reads.</param>
    /// <param name="post">Runs work on the interface thread, in order.</param>
    public UiConnection(Stream input, Stream output, INodeViewFactory factory, IHostCalls host, AssetStore assets, Action<Action> post)
    {
        this.input = input;
        this.output = output;
        this.host = host;
        this.post = post;
        Assets = assets;
        Tree = new ViewTree(factory, SendEvent);
        App = new AppEvents((name, value) => Send(new JsonObject { ["type"] = "app", ["name"] = name, ["value"] = value }));
    }

    public ViewTree Tree { get; }

    public AssetStore Assets { get; }

    public AppEvents App { get; }

    /// <summary>
    /// Runs until the shared code closes its stream. Throws when a message cannot be handled, because
    /// the views no longer match the tree after that.
    /// </summary>
    public async Task Run(Hello hello, CancellationToken cancellation)
    {
        JsonObject greeting = JsonSerializer.SerializeToNode(hello, ProtocolJson.Default.Hello)!.AsObject();
        greeting["type"] = "hello";
        Send(greeting);
        using CancellationTokenSource stop = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        Task writing = Write(stop.Token);
        try
        {
            using StreamReader reader = new(input, new UTF8Encoding(false), leaveOpen: true);
            while (await reader.ReadLineAsync(stop.Token).ConfigureAwait(false) is { } line)
            {
                if (line.Length == 0) continue;
                JsonObject message = JsonNode.Parse(line) as JsonObject
                    ?? throw new ProtocolException("A message is not an object.");
                await OnInterfaceThread(() => Handle(message)).ConfigureAwait(false);
            }
        }
        finally
        {
            outgoing.Writer.TryComplete();
            await stop.CancelAsync().ConfigureAwait(false);
            await writing.ConfigureAwait(false);
        }
    }

    private Task OnInterfaceThread(Action work)
    {
        TaskCompletionSource done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        post(() =>
        {
            try
            {
                work();
                done.SetResult();
            }
            catch (Exception error)
            {
                done.SetException(error);
            }
        });
        return done.Task;
    }

    private void Handle(JsonObject message)
    {
        switch ((string?)message["type"])
        {
            case "patch":
                Tree.Apply(
                    message["operations"] as JsonArray ?? throw new ProtocolException("A patch has no operations."),
                    (long?)message["seen"] ?? 0);
                break;
            case "asset":
                Assets.Add(
                    Required(message, "id"),
                    new Asset(Required(message, "mime"), Convert.FromBase64String(Required(message, "data"))));
                break;
            case "release":
                foreach (JsonNode? id in message["ids"] as JsonArray ?? throw new ProtocolException("A release names no images."))
                    Assets.Remove((string?)id ?? throw new ProtocolException("A released image has no name."));
                break;
            case "host":
                _ = Invoke((int?)message["call"] ?? 0, Required(message, "method"), message["params"]);
                break;
            default:
                throw new ProtocolException("A message has an unknown type.");
        }
    }

    private async Task Invoke(int call, string method, JsonNode? parameters)
    {
        try
        {
            JsonNode? value = await HostDispatcher.Invoke(host, method, parameters);
            Send(new JsonObject { ["type"] = "hostResult", ["call"] = call, ["value"] = value });
        }
        catch (Exception error)
        {
            Send(new JsonObject { ["type"] = "hostError", ["call"] = call, ["message"] = error.Message });
        }
    }

    private long SendEvent(int node, string name, JsonNode? value)
    {
        long current = ++sequence;
        JsonObject message = new() { ["type"] = "event", ["seq"] = current, ["node"] = node, ["name"] = name };
        if (value is not null) message["value"] = value;
        Send(message);
#if AUTOMATION
        EventSent?.Invoke(node, name, value);
#endif
        return current;
    }

    private void Send(JsonObject message) => outgoing.Writer.TryWrite(message.ToJsonString());

    private async Task Write(CancellationToken cancellation)
    {
        try
        {
            await foreach (string line in outgoing.Reader.ReadAllAsync(cancellation).ConfigureAwait(false))
            {
                await output.WriteAsync(Encoding.UTF8.GetBytes(line + "\n"), cancellation).ConfigureAwait(false);
                await output.FlushAsync(cancellation).ConfigureAwait(false);
            }
        }
        catch (Exception error) when (error is OperationCanceledException or IOException or ObjectDisposedException)
        {
            // The reader reports the end of the conversation.
        }
    }

    private static string Required(JsonObject message, string name) =>
        (string?)message[name] ?? throw new ProtocolException($"A message has no {name}.");
}
