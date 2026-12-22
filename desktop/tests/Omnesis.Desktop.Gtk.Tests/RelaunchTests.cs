// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Diagnostics;
using System.Text.Json;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

/// <summary>Runs the real program and replaces its file while it runs, as a package upgrade does.</summary>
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

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(20);
    private readonly string folder = Directory.CreateTempSubdirectory("omnesis-relaunch-").FullName;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ComesBackAsItWasFromAReplacedFile(bool hidden)
    {
        string program = Install();
        ProcessStartInfo start = new(program) { UseShellExecute = false };
        if (hidden) start.ArgumentList.Add("--background");
        start.Environment["OMNESIS_DESKTOP_UI"] = JsonSerializer.Serialize<string[]>(["sh", "-c", SharedCode, folder]);
        foreach (string kind in new[] { "STATE", "CONFIG", "CACHE", "DATA" }) start.Environment[$"XDG_{kind}_HOME"] = folder;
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

    public void Dispose() => Directory.Delete(folder, recursive: true);

    private static bool IsHidden(string hello) =>
        JsonDocument.Parse(hello).RootElement.TryGetProperty("hidden", out JsonElement hidden) && hidden.GetBoolean();

    private string Install()
    {
        string home = Directory.CreateDirectory(Path.Combine(folder, "program")).FullName;
        foreach (string file in Directory.GetFiles(AppContext.BaseDirectory)) File.Copy(file, Path.Combine(home, Path.GetFileName(file)));
        return Path.Combine(home, "omnesis-desktop");
    }

    private async Task<string[]> Hellos(int count)
    {
        string log = Path.Combine(folder, "hellos");
        for (Stopwatch waited = Stopwatch.StartNew(); waited.Elapsed < Patience; await Task.Delay(100))
        {
            if (File.Exists(log) && await File.ReadAllLinesAsync(log) is { } lines && lines.Length >= count) return lines;
        }

        throw new TimeoutException($"The program did not start {count} times.");
    }
}
