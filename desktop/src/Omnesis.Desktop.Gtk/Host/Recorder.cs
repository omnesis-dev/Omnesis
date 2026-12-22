// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Diagnostics;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Client;

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>
/// Records the default microphone with the tool of the running sound system, whose own settings then
/// decide which microphone that is.
/// </summary>
internal sealed class Recorder(Action<double> level, Action<string> failed)
{
    // Every tenth of a second, which is often enough for a moving bar.
    private const int ChunkLength = Sound.SampleRate * 2 / 10;

    private static readonly (string Program, string[] Arguments)[] Tools =
    [
        ("parecord", ["--raw", "--format=s16le", $"--rate={Sound.SampleRate}", "--channels=1", "--latency-msec=50", "--client-name=Omnesis"]),
        ("arecord", ["--quiet", "--file-type=raw", "--format=S16_LE", $"--rate={Sound.SampleRate}", "--channels=1"]),
    ];

    private Process? process;
    private Task<string>? recording;

    public void Start(string path)
    {
        if (process is not null) throw new InvalidOperationException("A recording is already under way.");
        process = StartTool() ?? throw new InvalidOperationException("This computer has no program that records sound. Install pulseaudio-utils and try again.");
        recording = Record(process, path);
    }

    /// <returns>The path of the recording.</returns>
    public async Task<string> Stop()
    {
        if (process is not { } tool || recording is not { } result) throw new InvalidOperationException("Nothing is being recorded.");
        process = null;
        recording = null;
        // The tool ends when nothing reads what it writes; ending it here is quicker.
        tool.Kill();
        return await result;
    }

    /// <summary>Ends a recording nobody asks for any more, and keeps nothing of it.</summary>
    public async Task Discard()
    {
        if (process is null) return;
        try
        {
            File.Delete(await Stop());
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // The scratch folder is removed with whatever is left in it.
            Console.Error.WriteLine(error.Message);
        }
    }

    private static Process? StartTool()
    {
        foreach ((string program, string[] arguments) in Tools)
        {
            ProcessStartInfo start = new(program) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
            foreach (string argument in arguments) start.ArgumentList.Add(argument);
            try
            {
                return Process.Start(start);
            }
            catch (System.ComponentModel.Win32Exception)
            {
                // Not installed.
            }
        }

        return null;
    }

    private async Task<string> Record(Process tool, string path)
    {
        Task<string> errors = tool.StandardError.ReadToEndAsync();
        Stream sound = tool.StandardOutput.BaseStream;
        byte[] chunk = new byte[ChunkLength];
        int length = 0;
        await using (FileStream file = File.Create(path))
        {
            file.Write(Sound.Header(0));
            int read;
            while ((read = await sound.ReadAtLeastAsync(chunk, ChunkLength, throwOnEndOfStream: false).ConfigureAwait(false)) > 0)
            {
                await file.WriteAsync(chunk.AsMemory(0, read)).ConfigureAwait(false);
                length += read;
                double loudness = Sound.Level(chunk.AsSpan(0, read));
                MainLoop.Post(() =>
                {
                    if (process == tool) level(loudness);
                });
            }

            file.Position = 0;
            file.Write(Sound.Header(length));
        }

        string problem = (await errors.ConfigureAwait(false)).Trim();
        MainLoop.Post(() =>
        {
            if (process != tool) return;
            process = null;
            recording = null;
            failed(problem.Length > 0 ? problem : "The microphone stopped.");
        });
        tool.Dispose();
        return path;
    }
}
