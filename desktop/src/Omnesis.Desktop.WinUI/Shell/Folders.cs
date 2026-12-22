// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.WinUI.Shell;

internal static class Folders
{
    /// <summary>What this computer remembers about the window.</summary>
    public static string State { get; } =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Omnesis", "Desktop");

    public static string Assets { get; } = Path.Combine(AppContext.BaseDirectory, "Assets");

    /// <summary>
    /// A folder for files that last as long as the application. Only this user can read it. Only one application runs at
    /// a time, so what is in it was left by one that could not end properly.
    /// </summary>
    public static string NewScratch()
    {
        string scratch = Path.Combine(Path.GetTempPath(), "omnesis-desktop");
        if (Directory.Exists(scratch)) Remove(scratch);
        return Directory.CreateDirectory(scratch).FullName;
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
            // Another program still has a file open. Windows empties the folder in its own time.
            Console.Error.WriteLine(error.Message);
        }
    }
}
