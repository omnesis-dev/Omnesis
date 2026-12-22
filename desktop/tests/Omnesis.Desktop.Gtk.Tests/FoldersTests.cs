// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Application;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

public sealed class FoldersTests
{
    private const string Runtime = "XDG_RUNTIME_DIR";

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void TheScratchFolderIsNewAndOnlyForItsUser(bool hasRuntimeFolder)
    {
        string? before = Environment.GetEnvironmentVariable(Runtime);
        string runtime = Directory.CreateTempSubdirectory("omnesis-runtime-").FullName;
        Environment.SetEnvironmentVariable(Runtime, hasRuntimeFolder ? runtime : null);
        try
        {
            string first = Folders.NewScratch();
            string second = Folders.NewScratch();
            Assert.NotEqual(first, second);
            Assert.Equal(hasRuntimeFolder, first.StartsWith(runtime, StringComparison.Ordinal));
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(first));
            Folders.Remove(first);
            Folders.Remove(second);
            Assert.False(Directory.Exists(first));
        }
        finally
        {
            Environment.SetEnvironmentVariable(Runtime, before);
            Directory.Delete(runtime, recursive: true);
        }
    }

    [Fact]
    public void AScratchFolderThatIsAlreadyGoneIsNoError()
    {
        string scratch = Folders.NewScratch();
        Directory.Delete(scratch);
        Folders.Remove(scratch);
    }
}
