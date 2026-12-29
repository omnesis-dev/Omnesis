// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Diagnostics;
using System.Text.Json;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

/// <summary>Runs the real program, and ends or replaces its parts while it runs.</summary>
public sealed class RelaunchTests : IDisposable
{
    // Writes down each hello, and asks the first program for a new start once its file is replaced.
    private const string SharedCode = """
        read -r hello
        printf '%s\n' "$hello" >> "$0/hellos"
        if [ "$(wc -l < "$0/hellos")" = 1 ]; then
          until [ -e "$0/replaced" ]; do sleep 0.1; done
          echo '{"type":"host","call":1,"method":"relaunch","params":{}}'
        fi
        cat > /dev/null
        """;

    private const string OpensAtLogin = """
        read -r hello
        echo '{"type":"host","call":1,"method":"setOpenAtLogin","params":{"enabled":true}}'
        cat > /dev/null
        """;

    // Ends as soon as the microphone is on.
    private const string EndsWhileRecording = """
        read -r hello
        echo '{"type":"host","call":1,"method":"startRecording","params":{}}'
        until [ -s "$0/microphone" ]; do sleep 0.1; done
        """;

    // Never answers when it is asked to quit, so the application waits a while before it ends.
    private const string QuitsSlowly = """
        read -r hello
        printf '%s\n' "$hello" >> "$0/hellos"
        cat > /dev/null
        """;

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(20);
    private readonly string folder = Directory.CreateTempSubdirectory("omnesis-relaunch-").FullName;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ComesBackAsItWasFromAReplacedFile(bool hidden)
    {
        string program = Install();
        ProcessStartInfo start = StartOf(program, SharedCode);
        if (hidden) start.ArgumentList.Add("--background");
        using Process running = Process.Start(start)!;
        try
        {
            await Hellos(1);
            File.Copy(program, $"{program}.new");
            File.Move($"{program}.new", program, overwrite: true);
            string image = $"/proc/{running.Id}/exe";
            Assert.EndsWith("(deleted)", File.ResolveLinkTarget(image, false)!.FullName);
            await File.WriteAllTextAsync(Path.Combine(folder, "replaced"), "");

            string[] hellos = await Hellos(2);
            Assert.All(hellos, hello => Assert.Equal(hidden, IsHidden(hello)));
            Assert.Equal(program, File.ResolveLinkTarget(image, false)!.FullName);
        }
        finally
        {
            running.Kill(entireProcessTree: true);
            await running.WaitForExitAsync();
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OpensAgainOnlyWhenTheOwnerOpensItAfterQuitting(bool opened)
    {
        string program = Install();
        using Process running = Process.Start(StartOf(program, QuitsSlowly))!;
        try
        {
            await Hellos(1);
            string[] quit = ["call", "--session", "--dest", Program.AppId, "--object-path", $"/{Program.AppId.Replace('.', '/')}", "--method", "org.gtk.Actions.Activate", "quit", "[]", "{}"];
            using (Process asking = Process.Start("gdbus", quit)) await asking.WaitForExitAsync();
            if (opened)
            {
                using Process opening = Process.Start(StartOf(program, QuitsSlowly))!;
                await opening.WaitForExitAsync().WaitAsync(Patience);
                await Hellos(2);
                Assert.False(running.HasExited);
            }
            else
            {
                await running.WaitForExitAsync().WaitAsync(Patience);
                Assert.Single(await Hellos(1));
            }
        }
        finally
        {
            running.Kill(entireProcessTree: true);
            await running.WaitForExitAsync();
        }
    }

    [Fact]
    public async Task TheMicrophoneIsOffOnceTheSharedCodeHasEnded()
    {
        string tools = Directory.CreateDirectory(Path.Combine(folder, "tools")).FullName;
        string recorder = Path.Combine(tools, "parecord");
        await File.WriteAllTextAsync(recorder, $"#!/bin/sh\necho $$ > '{folder}/microphone'\nexec sleep 1000\n");
        File.SetUnixFileMode(recorder, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        ProcessStartInfo start = StartOf(Install(), EndsWhileRecording);
        start.Environment["PATH"] = $"{tools}:{Environment.GetEnvironmentVariable("PATH")}";
        using Process running = Process.Start(start)!;
        try
        {
            string note = Path.Combine(folder, "microphone");
            await Until(() => File.Exists(note) && File.ReadAllText(note).EndsWith('\n'), "The recording did not start.");
            string microphone = $"/proc/{File.ReadAllText(note).Trim()}";
            await Until(() => !Directory.Exists(microphone), "The microphone is still on.");
            Assert.False(running.HasExited);
        }
        finally
        {
            running.Kill(entireProcessTree: true);
            await running.WaitForExitAsync();
        }
    }

    [Fact]
    public async Task TheSessionPassesOverARemovedProgram()
    {
        string program = Install();
        using Process running = Process.Start(StartOf(program, OpensAtLogin))!;
        try
        {
            string autostart = Path.Combine(folder, "autostart");
            await Until(() => Directory.Exists(autostart) && Directory.GetFiles(autostart).Length == 1, "Nothing opens at sign-in.");
            string[] lines = await File.ReadAllLinesAsync(Directory.GetFiles(autostart).Single());
            Assert.Contains($"TryExec={program}", lines);
        }
        finally
        {
            running.Kill(entireProcessTree: true);
            await running.WaitForExitAsync();
        }
    }

    public void Dispose() => Directory.Delete(folder, recursive: true);

    private static bool IsHidden(string hello) =>
        JsonDocument.Parse(hello).RootElement.TryGetProperty("hidden", out JsonElement hidden) && hidden.GetBoolean();

    private static async Task Until(Func<bool> happened, string otherwise)
    {
        for (Stopwatch waited = Stopwatch.StartNew(); !happened(); await Task.Delay(100))
        {
            if (waited.Elapsed > Patience) throw new TimeoutException(otherwise);
        }
    }

    private ProcessStartInfo StartOf(string program, string sharedCode)
    {
        ProcessStartInfo start = new(program) { UseShellExecute = false };
        start.Environment["OMNESIS_DESKTOP_UI"] = JsonSerializer.Serialize<string[]>(["sh", "-c", sharedCode, folder]);
        foreach (string kind in new[] { "STATE", "CONFIG", "CACHE", "DATA" }) start.Environment[$"XDG_{kind}_HOME"] = folder;
        return start;
    }

    private string Install()
    {
        string home = Directory.CreateDirectory(Path.Combine(folder, "program")).FullName;
        foreach (string file in Directory.GetFiles(AppContext.BaseDirectory)) File.Copy(file, Path.Combine(home, Path.GetFileName(file)));
        return Path.Combine(home, "omnesis-desktop");
    }

    private async Task<string[]> Hellos(int count)
    {
        string log = Path.Combine(folder, "hellos");
        await Until(() => File.Exists(log) && File.ReadAllLines(log).Length >= count, $"The program did not start {count} times.");
        return await File.ReadAllLinesAsync(log);
    }
}
