// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Xaml.Automation;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
#endif

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>A menu of commands with their symbols.</summary>
internal sealed class ItemMenu
{
    private readonly Action<string> choose;
    private readonly List<(MenuItem Item, MenuFlyoutItem Entry)> entries = [];

    public ItemMenu(Action<string> choose)
    {
        this.choose = choose;
        Flyout.Opened += (_, _) => IsOpen = true;
        Flyout.Closed += (_, _) => IsOpen = false;
#if AUTOMATION
        settling.Tick += (_, _) => settling.Stop();
        Flyout.Opened += (_, _) => settling.Start();
        Flyout.Closed += (_, _) => settling.Stop();
#endif
    }

    public MenuFlyout Flyout { get; } = new();

    public bool IsOpen { get; private set; }

    public void Show(IReadOnlyList<MenuItem>? items)
    {
        entries.Clear();
        Flyout.Items.Clear();
        foreach (MenuItem item in items ?? [])
        {
            if (item.SectionStart == true && entries.Count > 0) Flyout.Items.Add(new MenuFlyoutSeparator());
            MenuFlyoutItem entry = item.Checked is { } marked ? new ToggleMenuFlyoutItem { IsChecked = marked } : new MenuFlyoutItem();
            entry.Text = item.Title;
            entry.IsEnabled = item.Disabled != true;
            if (item.Symbol is { } symbol) entry.Icon = Symbols.NewIcon(symbol);
            if (item.Destructive == true)
            {
                entry.Foreground = entry.BrushOf("SystemFillColorCriticalBrush");
                if (entry.Icon is not null) entry.Icon.Foreground = entry.Foreground;
            }

            entry.Click += (_, _) => choose(item.Id);
            entries.Add((item, entry));
            Flyout.Items.Add(entry);
        }
    }

#if AUTOMATION
    // Windows ignores a click on a menu that opened about a tenth of a second ago. No person is that
    // fast, but the journeys are.
    private readonly DispatcherTimer settling = new() { Interval = TimeSpan.FromMilliseconds(300) };

    public IEnumerable<AutomationPart> Parts() =>
        IsOpen && !settling.IsEnabled ? entries.SelectMany(entry => Stage.Part(entry.Entry, entry.Item.Id, entry.Item.Title, entry.Item.Checked == true)) : [];
#endif
}

/// <summary>The commands for one item, behind three dots and behind the right mouse button.</summary>
internal sealed class MoreMenu
{
    private readonly ItemMenu menu;
    private readonly ItemMenu context;
    private readonly FrameworkElement target;

    /// <param name="target">Opens the same menu for the right mouse button and the menu key.</param>
    public MoreMenu(FrameworkElement target, Action<string> choose)
    {
        this.target = target;
        menu = new ItemMenu(choose);
        context = new ItemMenu(choose);
        Button.Wear("SubtleButtonStyle");
        Button.Content = Symbols.NewIcon(SymbolName.More);
        Button.Flyout = menu.Flyout;
        menu.Flyout.Placement = Microsoft.UI.Xaml.Controls.Primitives.FlyoutPlacementMode.BottomEdgeAlignedRight;
        AutomationProperties.SetName(Button, "More");
        ToolTipService.SetToolTip(Button, "More");
        Button.Show(false);
    }

    public Button Button { get; } = new() { Width = 32, Height = 32, Padding = new Thickness(0), VerticalAlignment = VerticalAlignment.Center };

    public bool IsOpen => menu.IsOpen || context.IsOpen;

    /// <summary>Says to a screen reader whose actions these are.</summary>
    public void Describe(string item) => AutomationProperties.SetName(Button, $"More actions for {item}");

    public void Show(IReadOnlyList<MenuItem>? items)
    {
        bool any = items is { Count: > 0 };
        Button.Show(any);
        menu.Show(items);
        context.Show(items);
        target.ContextFlyout = any ? context.Flyout : null;
    }

#if AUTOMATION
    public IEnumerable<AutomationPart> Parts() => [.. Stage.Part(Button, "menu", "More"), .. menu.Parts(), .. context.Parts()];
#endif
}
