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
        string parent = Directory.Exists(runtime) ? runtime : Path.GetTempPath();
        string folder = Path.Combine(parent, $"omnesis-desktop-{Environment.ProcessId}");
        Directory.CreateDirectory(folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return folder;
    }

    private static string Base(string variable, string fallback)
    {
        string? chosen = Environment.GetEnvironmentVariable(variable);
        return Path.IsPathRooted(chosen) ? chosen : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), fallback);
    }
}
