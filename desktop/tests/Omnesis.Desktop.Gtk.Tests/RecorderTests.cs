// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Diagnostics;
using Omnesis.Desktop.Gnome.Host;
using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

/// <summary>Records from a program that stands in for the microphone.</summary>
[Collection(Toolkit.Name)]
public sealed class RecorderTests : IDisposable
{
    private const int OneSecond = Sound.SampleRate * 2;
    private readonly string folder = Directory.CreateTempSubdirectory("omnesis-recorder-").FullName;
    private readonly string? path = Environment.GetEnvironmentVariable("PATH");
    private readonly List<string> failures = [];
    private readonly Recorder recorder;

    public RecorderTests()
    {
        recorder = new Recorder(_ => { }, failures.Add);
        Environment.SetEnvironmentVariable("PATH", $"{folder}:{path}");
    }

    [Fact]
    public void ARecordingThatEndedByItselfWaitsToBeAskedFor()
    {
        MicrophoneGivesUpAfter(OneSecond);
        string file = Record("first.wav");
        Assert.Equal(["unplugged"], failures);
        Assert.Equal(file, Finish(recorder.Stop()));
        Assert.Equal(Sound.HeaderLength + OneSecond, new FileInfo(file).Length);
    }

    [Fact]
    public void ARecordingNobodyAskedForGoesWhenTheNextOneStarts()
    {
        MicrophoneGivesUpAfter(OneSecond);
        string first = Record("first.wav");
        string second = Record("second.wav");
        Assert.False(File.Exists(first));
        Assert.True(File.Exists(second));
        Finish(recorder.Discard());
        Assert.False(File.Exists(second));
    }

    [Fact]
    public void ARecordingTooShortToHoldAWordIsNone()
    {
        MicrophoneGivesUpAfter(OneSecond / 4);
        string file = Record("short.wav");
        Assert.Null(Finish(recorder.Stop()));
        Assert.False(File.Exists(file));
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("PATH", path);
        Directory.Delete(folder, recursive: true);
    }

    private static void Until(Func<bool> happened)
    {
        for (Stopwatch waited = Stopwatch.StartNew(); !happened();)
        {
            if (waited.Elapsed > TimeSpan.FromSeconds(10)) throw new TimeoutException();
            if (!GLib.MainContext.Default().Iteration(false)) Thread.Sleep(5);
        }
    }

    private static T Finish<T>(Task<T> work)
    {
        Until(() => work.IsCompleted);
        return work.GetAwaiter().GetResult();
    }

    private static void Finish(Task work)
    {
        Until(() => work.IsCompleted);
        work.GetAwaiter().GetResult();
    }

    private string Record(string name)
    {
        int before = failures.Count;
        string file = Path.Combine(folder, name);
        Finish(recorder.Start(file));
        Until(() => failures.Count > before);
        return file;
    }

    private void MicrophoneGivesUpAfter(int bytes)
    {
        string program = Path.Combine(folder, "parecord");
        File.WriteAllText(program, $"#!/bin/sh\nhead -c {bytes} /dev/zero\necho unplugged >&2\nexit 1\n");
        File.SetUnixFileMode(program, UnixFileMode.UserRead | UnixFileMode.UserExecute);
    }
}
