// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Diagnostics;
using System.Text.Json;

namespace Omnesis.Desktop.Shared.Client;

/// <summary>How to start the shared code.</summary>
public sealed record UiCommand(string Program, IReadOnlyList<string> Arguments)
{
    /// <summary>A JSON array that replaces the command, for development and tests.</summary>
    public const string Override = "OMNESIS_DESKTOP_UI";

    /// <param name="directory">Where the application is installed. Its `runtime` folder holds the bundled command.</param>
    public static UiCommand Find(string directory, string? replacement)
    {
        if (!string.IsNullOrEmpty(replacement))
        {
            string[]? words = JsonSerializer.Deserialize(replacement, UiCommandJson.Default.StringArray);
            if (words is null or []) throw new InvalidOperationException($"{Override} names no program.");
            return new UiCommand(words[0], words[1..]);
        }

        string bundled = Path.Combine(directory, "runtime", OperatingSystem.IsWindows() ? "omnesis.exe" : "omnesis");
        return new UiCommand(File.Exists(bundled) ? bundled : "omnesis", ["desktop", "ui"]);
    }
}

[System.Text.Json.Serialization.JsonSerializable(typeof(string[]))]
internal sealed partial class UiCommandJson : System.Text.Json.Serialization.JsonSerializerContext;

/// <summary>The running shared code, with its two streams and what it wrote to its error stream.</summary>
public sealed class UiProcess : IDisposable
{
    private const int KeptLines = 60;
    private readonly Process process;
    private readonly Queue<string> errors = new();

    private UiProcess(Process process)
    {
        this.process = process;
        process.ErrorDataReceived += (_, line) =>
        {
            if (line.Data is null) return;
            lock (errors)
            {
                errors.Enqueue(line.Data);
                if (errors.Count > KeptLines) errors.Dequeue();
            }

            Console.Error.WriteLine(line.Data);
        };
        process.BeginErrorReadLine();
    }

    /// <summary>What the shared code writes.</summary>
    public Stream Output => process.StandardOutput.BaseStream;

    /// <summary>What the shared code reads.</summary>
    public Stream Input => process.StandardInput.BaseStream;

    public string RecentErrors
    {
        get
        {
            lock (errors) return string.Join('\n', errors);
        }
    }

    public static UiProcess Start(UiCommand command)
    {
        ProcessStartInfo start = new(command.Program)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (string argument in command.Arguments) start.ArgumentList.Add(argument);
        return new UiProcess(Process.Start(start) ?? throw new InvalidOperationException($"{command.Program} did not start."));
    }

    /// <summary>Closes the conversation, waits for the shared code to finish, and ends it when it does not.</summary>
    public async Task Stop(TimeSpan patience)
    {
        try
        {
            process.StandardInput.Close();
        }
        catch (IOException)
        {
            // The process ended first.
        }

        using CancellationTokenSource limit = new(patience);
        try
        {
            await process.WaitForExitAsync(limit.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
        }
    }

    public void Dispose() => process.Dispose();
}
