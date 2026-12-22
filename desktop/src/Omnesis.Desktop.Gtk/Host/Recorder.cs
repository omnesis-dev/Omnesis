// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Buffers.Binary;
using System.Diagnostics;
using Omnesis.Desktop.Gnome.Controls;

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>16 kHz mono sound in 16 bits, which speech recognition takes as it is.</summary>
internal static class Sound
{
    public const int SampleRate = 16_000;
    public const int HeaderLength = 44;
    private const double Quietest = -50;

    public static byte[] Header(int dataLength)
    {
        byte[] header = new byte[HeaderLength];
        Span<byte> bytes = header;
        "RIFF"u8.CopyTo(bytes);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[4..], dataLength + HeaderLength - 8);
        "WAVEfmt "u8.CopyTo(bytes[8..]);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[16..], 16);
        BinaryPrimitives.WriteInt16LittleEndian(bytes[20..], 1);
        BinaryPrimitives.WriteInt16LittleEndian(bytes[22..], 1);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[24..], SampleRate);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[28..], SampleRate * 2);
        BinaryPrimitives.WriteInt16LittleEndian(bytes[32..], 2);
        BinaryPrimitives.WriteInt16LittleEndian(bytes[34..], 16);
        "data"u8.CopyTo(bytes[36..]);
        BinaryPrimitives.WriteInt32LittleEndian(bytes[40..], dataLength);
        return header;
    }

    /// <summary>Loudness from 0 to 1 on the scale of the ear, where quiet speech is already visible.</summary>
    public static double Level(ReadOnlySpan<byte> samples)
    {
        int count = samples.Length / 2;
        if (count == 0) return 0;
        double sum = 0;
        for (int index = 0; index < count; index++)
        {
            double sample = BinaryPrimitives.ReadInt16LittleEndian(samples[(index * 2)..]) / 32768.0;
            sum += sample * sample;
        }

        double decibels = 10 * Math.Log10(Math.Max(sum / count, 1e-10));
        return Math.Clamp((decibels - Quietest) / -Quietest, 0, 1);
    }
}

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
