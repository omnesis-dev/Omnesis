// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>What the views reach outside their own widget.</summary>
internal sealed class Kit
{
    private readonly List<Action> afterPatch = [];
    private WindowLayout layout = WindowLayout.Setup;
    private bool narrow;

    public required Adw.ApplicationWindow Window { get; init; }

    public required Adw.ToastOverlay Toasts { get; init; }

    public required AssetStore Assets { get; init; }

    public required Appearance Appearance { get; init; }

    /// <summary>The recording's loudness, for the composer that asked for it.</summary>
    public event Action<double>? RecordingLevel;

    /// <summary>The window became narrow or wide, or moved between setup and the library.</summary>
    public event Action? ShapeChanged;

    /// <summary>Closing the window only hides it, though no library is open.</summary>
    public bool KeepsWorking { get; set; }

    public WindowLayout Layout
    {
        get => layout;
        set
        {
            if (layout == value) return;
            layout = value;
            ShapeChanged?.Invoke();
        }
    }

    /// <summary>The sidebar and the page take turns instead of standing side by side.</summary>
    public bool Narrow
    {
        get => narrow;
        set
        {
            if (narrow == value) return;
            narrow = value;
            ShapeChanged?.Invoke();
        }
    }

    /// <summary>Shows the page in front of the sidebar in a narrow window.</summary>
    public Action ShowPage { get; set; } = () => { };

    /// <summary>Goes back from the page to the sidebar in a narrow window.</summary>
    public Action ShowSidebar { get; set; } = () => { };

    /// <summary>The destinations of the sidebar in order, for the Alt+number shortcuts.</summary>
    public List<Action> Destinations { get; } = [];

    public List<PageView> Pages { get; } = [];

    /// <summary>Runs work once, when the patch being applied is complete.</summary>
    public void AfterPatch(Action work)
    {
        if (!afterPatch.Contains(work)) afterPatch.Add(work);
    }

    public void PatchApplied()
    {
        // Work can ask for more work of the same kind.
        while (afterPatch.Count > 0)
        {
            Action[] due = [.. afterPatch];
            afterPatch.Clear();
            foreach (Action work in due) work();
        }

        KeepKeyboard();
    }

    /// <summary>
    /// GTK lets go of the keyboard when the control that had it is disabled or leaves, and shortcuts such as
    /// going back or closing a dialog then reach nobody. The page or dialog in front takes it instead.
    /// </summary>
    private void KeepKeyboard()
    {
        if (Window.GetFocus() is not null) return;
        Gtk.Widget? front = Window.GetVisibleDialog() is { } dialog
            ? dialog.GetChild()
            : Pages.FindLast(page => page.Page.GetMapped())?.Page.GetChild();
        if (front is not null) Focus.Rest(front);
    }

    /// <summary>A path for a file that only has to last until the application ends.</summary>
    public string ScratchFile(string name, string extension)
    {
        string folder = Path.Combine(ScratchFolder, Guid.NewGuid().ToString("n"));
        Directory.CreateDirectory(folder);
        return Path.Combine(folder, $"{name}.{extension}");
    }

    public required string ScratchFolder { get; init; }

    public void ReportRecordingLevel(double level) => RecordingLevel?.Invoke(level);

    public void Copy(string text) => Window.GetClipboard().SetText(text);

    public void Say(string text) => Window.Announce(text, Gtk.AccessibleAnnouncementPriority.Medium);
}
