// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text.Json.Nodes;
using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Shared.Tests;

public class StartingPatchTests
{
    [Fact]
    public void ItSaysWhatTheFirstPageOfSetupSays()
    {
        string folder = AppContext.BaseDirectory;
        while (!Directory.Exists(Path.Combine(folder, "packages/desktop-ui"))) folder = Path.GetDirectoryName(folder)!;
        string setup = File.ReadAllText(Path.Combine(folder, "packages/desktop-ui/src/screens/setup/setup.ts"));
        Assert.Contains($"title = \"{StartingPatch.Title}\"", setup, StringComparison.Ordinal);
        Assert.Contains($"#starting(\"{StartingPatch.Progress}\")", setup, StringComparison.Ordinal);
        Assert.Contains($"message: \"{StartingPatch.Message}\"", setup, StringComparison.Ordinal);
    }

    [Fact]
    public void ItStandsWhereTheFirstPageOfSetupStands()
    {
        JsonNode landing = StartingPatch.Create().Single(node => (string?)node!["kind"] == "landing")!;
        Assert.Equal("start", (string?)landing["props"]!["align"]);
        Assert.True((bool?)landing["props"]!["quiet"]);
    }
}
