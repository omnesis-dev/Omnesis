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
        recorder = new Recorder(_ => { }, failures.Add, checks: TimeSpan.FromMilliseconds(50));
        Environment.SetEnvironmentVariable("PATH", $"{folder}:{path}");
        SourceIs("alsa_input.usb-desk");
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

    [Fact]
    public void AnUnpluggedMicrophoneEndsTheRecording()
    {
        // The sound system goes on with what the computer plays.
        MicrophoneIs($"head -c {OneSecond} /dev/zero\nexec sleep 60");
        string file = Path.Combine(folder, "cut.wav");
        Finish(recorder.Start(file));
        Until(() => new FileInfo(file).Length > OneSecond / 2);
        SourceIs("alsa_output.pci-speakers.monitor");
        Until(() => failures.Count > 0);
        Assert.Equal(["The microphone stopped."], failures);
        Assert.Equal(file, Finish(recorder.Stop()));
        Assert.Equal(Sound.HeaderLength + OneSecond, new FileInfo(file).Length);
    }

    [Theory]
    [InlineData("auto_null.monitor")]
    [InlineData("@DEFAULT_SOURCE@")]
    public void WithoutAMicrophoneNothingIsRecorded(string source)
    {
        SourceIs(source);
        string file = Path.Combine(folder, "none.wav");
        InvalidOperationException refusal = Assert.Throws<InvalidOperationException>(() => Finish(recorder.Start(file)));
        Assert.Equal("No microphone is connected.", refusal.Message);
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

    private void MicrophoneGivesUpAfter(int bytes) => MicrophoneIs($"head -c {bytes} /dev/zero\necho unplugged >&2\nexit 1");

    private void MicrophoneIs(string script) => Program("parecord", script);

    private void SourceIs(string name) => Program("pactl", $"echo {name}");

    private void Program(string name, string script)
    {
        string next = Path.Combine(folder, $"{name}.next");
        File.WriteAllText(next, $"#!/bin/sh\n{script}\n");
        File.SetUnixFileMode(next, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        // In one step, because the recorder may be starting it at this moment.
        File.Move(next, Path.Combine(folder, name), overwrite: true);
    }
}
