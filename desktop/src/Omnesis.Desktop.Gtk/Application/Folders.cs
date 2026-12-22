// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Application;

/// <summary>Where the desktop's conventions put this application's own files.</summary>
internal static class Folders
{
    public static string Config => Base("XDG_CONFIG_HOME", ".config");

    public static string State => Path.Combine(Base("XDG_STATE_HOME", ".local/state"), "omnesis-desktop");

    /// <summary>A folder only this user can read, for files that last as long as the application.</summary>
    public static string NewScratch()
    {
        string? runtime = Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR");
        // The runtime folder is this user's own. Anybody can write to the temporary one, so there the name is made up
        // and the folder is certain to be new.
        if (!Directory.Exists(runtime)) return Directory.CreateTempSubdirectory("omnesis-desktop-").FullName;
        string folder = Path.Combine(runtime, $"omnesis-desktop-{Guid.NewGuid():n}");
        return Directory.CreateDirectory(folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute).FullName;
    }

    /// <summary>Removes a scratch folder. What cannot be removed must not keep the application from ending.</summary>
    public static void Remove(string scratch)
    {
        try
        {
            Directory.Delete(scratch, recursive: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Console.Error.WriteLine(error.Message);
        }
    }

    private static string Base(string variable, string fallback)
    {
        string? chosen = Environment.GetEnvironmentVariable(variable);
        return Path.IsPathRooted(chosen) ? chosen : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), fallback);
    }
}
