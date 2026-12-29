// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml.Automation.Peers;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.WinUI.Shell;
using Windows.ApplicationModel.DataTransfer;

namespace Omnesis.Desktop.WinUI.Views;

/// <summary>What the views reach outside their own element.</summary>
internal sealed class Kit
{
    /// <summary>
    /// The timers that still have to run. Windows keeps a running timer but not its .NET side, and the
    /// application ends with an error when one goes off after that side was collected.
    /// </summary>
    private static readonly HashSet<DispatcherQueueTimer> Waiting = [];

    /// <summary>Kept, because an image that is loaded anew each time shows a moment late.</summary>
    private readonly Microsoft.UI.Xaml.Media.Imaging.BitmapImage mark = new(new Uri(Path.Combine(Folders.Assets, "Omnesis.png")));
    private readonly List<Action> afterPatch = [];
    private WindowLayout layout = WindowLayout.Setup;
    private bool narrow;
    private Action? goBack;

    public required Window Window { get; init; }

    public required TitleBar Bar { get; init; }

    public required AssetStore Assets { get; init; }

    public required string ScratchFolder { get; init; }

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

    /// <summary>There is no room for a side pane beside a page.</summary>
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

    /// <summary>Surfaces over the page, the last one in front.</summary>
    public required OverlayLayer Overlays { get; init; }

    public List<ButtonView> Buttons { get; } = [];

    /// <summary>Leaves the page in front. Nothing while it is the first one.</summary>
    public Action? GoBack
    {
        get => goBack;
        set
        {
            goBack = value;
            Bar.IsBackButtonVisible = value is not null;
        }
    }

    /// <summary>Puts the mark and the name in the title bar, or leaves them to the navigation pane.</summary>
    public void ShowName(bool shown)
    {
        Bar.Title = shown ? "Omnesis" : "";
        Bar.IconSource = shown
            ? new ImageIconSource { ImageSource = mark }
            : null;
    }

    /// <summary>What the numbers on the keyboard open, in the order of the navigation pane.</summary>
    public IReadOnlyList<Action> Destinations { get; set; } = [];

    /// <summary>Runs work once, when the patch being applied is complete.</summary>
    public void AfterPatch(Action work)
    {
        if (!afterPatch.Contains(work)) afterPatch.Add(work);
    }

    /// <summary>Forgets work of the patch being applied.</summary>
    public void NotAfterPatch(Action work) => afterPatch.Remove(work);

    public void PatchApplied()
    {
        // Work can ask for more work of the same kind.
        while (afterPatch.Count > 0)
        {
            Action[] due = [.. afterPatch];
            afterPatch.Clear();
            foreach (Action work in due) work();
        }
    }

    /// <summary>Runs work after a time. The result cancels it.</summary>
    public static Action After(TimeSpan time, Action work)
    {
        DispatcherQueueTimer timer = DispatcherQueue.GetForCurrentThread().CreateTimer();
        timer.Interval = time;
        timer.IsRepeating = false;
        timer.Tick += (_, _) =>
        {
            Waiting.Remove(timer);
            work();
        };
        Waiting.Add(timer);
        timer.Start();
        return () =>
        {
            timer.Stop();
            Waiting.Remove(timer);
        };
    }

    /// <summary>A path for a file that only has to last until the application ends.</summary>
    public string ScratchFile(string name, string extension)
    {
        string folder = Path.Combine(ScratchFolder, Guid.NewGuid().ToString("n"));
        Directory.CreateDirectory(folder);
        return Path.Combine(folder, $"{name}.{extension}");
    }

    public void ReportRecordingLevel(double level) => RecordingLevel?.Invoke(level);

    public void Copy(string text, bool sensitive = false)
    {
        DataPackage data = new();
        data.SetText(text);
        ClipboardContentOptions options = new() { IsAllowedInHistory = !sensitive, IsRoamable = !sensitive };
        if (!Clipboard.SetContentWithOptions(data, options)) return;
        // Without this the text would go away with the application.
        Clipboard.Flush();
        Say("Copied");
    }

    public void Say(string text)
    {
        // A panel, such as the content of the window, cannot speak. The title bar is a control and always there.
        AutomationPeer? peer = FrameworkElementAutomationPeer.FromElement(Bar) ?? FrameworkElementAutomationPeer.CreatePeerForElement(Bar);
        peer?.RaiseNotificationEvent(AutomationNotificationKind.ActionCompleted, AutomationNotificationProcessing.ImportantMostRecent, text, "omnesis");
    }

    /// <summary>Gives every button with words a letter of its own that Alt shows.</summary>
    public void AssignAccessKeys()
    {
        HashSet<char> taken = [];
        // The last button is in front, for example in a dialog.
        foreach (ButtonView button in Buttons.AsEnumerable().Reverse())
        {
            char key = button.Title.ToUpperInvariant().FirstOrDefault(letter => letter is >= 'A' and <= 'Z' && taken.Add(letter));
            button.Element.AccessKey = key == default ? "" : key.ToString();
        }
    }

    /// <summary>Presses the button that Enter stands for inside a part of the window.</summary>
    public bool PressDefault(DependencyObject inside)
    {
        ButtonView? button = Buttons.FindLast(candidate => candidate.IsDefault && candidate.Element.IsInside(inside));
        button?.Press();
        return button is not null;
    }
}

internal static class Elements
{
    public static bool IsInside(this DependencyObject element, DependencyObject container)
    {
        for (DependencyObject? at = element; at is not null; at = VisualTreeHelper.GetParent(at))
        {
            if (at == container) return true;
        }

        return false;
    }

    /// <summary>Takes the keyboard focus as soon as the control can have it.</summary>
    public static void FocusWhenShown(this Control control)
    {
        if (control.IsLoaded)
        {
            Take();
            return;
        }

        control.Loaded += Loaded;

        void Loaded(object sender, RoutedEventArgs arguments)
        {
            control.Loaded -= Loaded;
            Take();
        }

        void Take() => control.DispatcherQueue.TryEnqueue(DispatcherQueuePriority.Low, () => control.Focus(FocusState.Programmatic));
    }
}
