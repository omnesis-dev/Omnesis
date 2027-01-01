// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using CommunityToolkit.WinUI.Controls;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Input;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.WinUI.Views;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>A row of settings, with an icon that can also be a picture.</summary>
internal sealed partial class RowCard : SettingsCard
{
    // A symbol and a logo take the same room, so the titles of a list line up.
    private const int IconSize = 28;
    private const double LineHeight = 52;
    private const string TitleStyle = "BodyStrongTextBlockStyle";
    private readonly IconImage icon;
    private readonly TextBlock title = Look.NewText(TitleStyle);
    private readonly TextBlock subtitle = new() { TextWrapping = TextWrapping.Wrap, TextTrimming = TextTrimming.CharacterEllipsis };
    private readonly StatusMark sign = new(showsLabel: false);
    private readonly ProgressBar progress = new() { Maximum = 1, Margin = new Thickness(0, 6, 0, 2) };
    private bool hasIcon;
    private bool inCard;
    private bool oneLine;
    private readonly StackPanel words = new();
    private bool hasSign;
    private Viewbox? holder;
    private FrameworkElement? lead;
    private FrameworkElement? explained;

    public RowCard(AssetStore assets)
    {
        icon = new IconImage(assets, IconSize / 2, IconSize, tile: true);
        IsEnabledChanged += (_, _) => icon.Element.Opacity = IsEnabled ? 1 : 0.5;
        HorizontalAlignment = HorizontalAlignment.Stretch;
        subtitle.Wear("CaptionTextBlockStyle");
        words.Children.Add(subtitle);
        words.Children.Add(progress);
        words.Children.Add(Children.Panel);
        Children.Changed += ShowWords;
        Header = title;
        // A row keeps its icon in the narrow cards beside a document too.
        Resources["SettingsCardWrapNoIconThreshold"] = 0.0;
        ShowProgress(null);
        Stand(nested: false);
    }

    /// <summary>What stands at the end is narrow enough to stay there in any window, instead of moving below the title.</summary>
    public void KeepEnd()
    {
        Resources["SettingsCardWrapThreshold"] = 0.0;
    }

    /// <summary>What stands below the words.</summary>
    public PanelSlot Children { get; } = new(new StackingPanel { Gap = 6, Margin = new Thickness(0, 8, 0, 4) });

    /// <summary>The row is the header of an expander, which gives it its room.</summary>
    public bool IsHeader { get; set; }

    /// <summary>What the pointer does anywhere on a row that is not a button itself, unless a control in it took it.</summary>
    public Action? Pressed { get; set; }

    /// <param name="nested">The row belongs to one above it and has no surface of its own.</param>
    public void Stand(bool nested) => Style = Look.Named(nested ? "OmnesisNestedRowStyle" : "OmnesisRowStyle");

    /// <summary>The row lies on a card, whose padding is also the row's.</summary>
    public void StandInCard()
    {
        inCard = true;
        Style = Look.Named("OmnesisCardRowStyle");
        Fit();
    }

    public void Show(string name, string? explanation, Icon? picture)
    {
        title.Text = name;
        subtitle.Text = explanation ?? "";
        subtitle.Show(!string.IsNullOrEmpty(explanation));
        ShowWords();
        ShowIcon(picture);
        AutomationProperties.SetName(this, string.IsNullOrEmpty(explanation) ? name : $"{name}, {explanation}");
    }

    /// <summary>Puts words with links in place of the explanation, or takes them away again.</summary>
    public void Explain(FrameworkElement? linked)
    {
        if (ReferenceEquals(explained, linked)) return;
        if (explained is not null) words.Children.Remove(explained);
        if (linked is not null) words.Children.Insert(0, linked);
        explained = linked;
        ShowWords();
    }

    private void ShowWords()
    {
        oneLine = string.IsNullOrEmpty(subtitle.Text) && Children.Children.Count == 0;
        Description = oneLine && explained is null ? null! : words;
        Fit();
    }

    /// <summary>A line of its own needs less room than one with an explanation.</summary>
    private void Fit()
    {
        if (IsHeader) return;
        if (oneLine)
        {
            MinHeight = LineHeight;
            Padding = new Thickness(inCard ? 0 : 16, 12, inCard ? 0 : 16, 12);
            return;
        }

        ClearValue(MinHeightProperty);
        ClearValue(PaddingProperty);
    }

    public void ShowIcon(Icon? picture)
    {
        icon.Show(picture);
        hasIcon = picture is not null;
        ShowPictures();
    }

    /// <summary>Puts the sign of a state where the icon goes, so the signs of a list stand in one column.</summary>
    public void ShowSign(Status? status)
    {
        sign.Show(status);
        hasSign = status is not null;
        ShowPictures();
    }

    /// <summary>States a fact: its name small above it.</summary>
    public void StateFact(bool fact)
    {
        if (fact) title.Type("CaptionTextBlockStyle", TextTone.Secondary);
        subtitle.Type(fact ? "BodyTextBlockStyle" : "CaptionTextBlockStyle");
    }

    /// <summary>A bar below the explanation, or none.</summary>
    public void ShowProgress(double? share)
    {
        progress.Show(share is not null);
        progress.Value = Math.Clamp(share ?? 0, 0, 1);
    }

    public void LimitLines(int lines) => subtitle.MaxLines = lines;

    /// <summary>What the row does cannot be taken back.</summary>
    public void Warn(bool destructive)
    {
        if (destructive) title.Type(TitleStyle, TextTone.Danger);
        else title.Type(TitleStyle);
        icon.Warns = destructive;
    }

    /// <summary>Puts a control before the icon. Called before the row is first shown.</summary>
    public void Lead(FrameworkElement? control)
    {
        lead = control;
        if (control is not null) control.VerticalAlignment = VerticalAlignment.Center;
    }

    private void ShowPictures()
    {
        // Beside a control before it, a missing picture leaves no gap.
        if (icon.Element.Parent is Grid pictures) pictures.Show(hasIcon || hasSign);
        holder?.Show(hasIcon || hasSign || lead is not null);
    }

    protected override void OnApplyTemplate()
    {
        base.OnApplyTemplate();
        holder = GetTemplateChild("PART_HeaderIconPresenterHolder") as Viewbox;
        if (holder is null) return;
        if (icon.Element.Parent is Grid before) before.Children.Clear();
        // The states of the template colour its own presenter, so that stays beside the picture.
        UIElement presenter = holder.Child;
        holder.Child = null;
        presenter.Show(false);
        Grid pictures = new();
        pictures.Children.Add(presenter);
        pictures.Children.Add(icon.Element);
        pictures.Children.Add(sign.Element);
        holder.Stretch = Stretch.None;
        holder.MaxHeight = IconSize;
        holder.Margin = new Thickness(0, 0, 16, 0);
        if (lead is null)
        {
            holder.Child = pictures;
            holder.MaxWidth = IconSize;
        }
        else
        {
            if (lead.Parent is StackPanel old) old.Children.Clear();
            StackPanel both = new() { Orientation = Orientation.Horizontal, Spacing = 12 };
            both.Children.Add(lead);
            both.Children.Add(pictures);
            holder.Child = both;
            holder.MaxWidth = double.PositiveInfinity;
        }

        ShowPictures();
    }

    protected override void OnTapped(TappedRoutedEventArgs e)
    {
        base.OnTapped(e);
        if (IsClickEnabled || Pressed is null || e.Handled || e.OriginalSource is not DependencyObject source) return;
        for (DependencyObject? at = source; at is not null && at != this; at = VisualTreeHelper.GetParent(at))
        {
            if (at is Control { IsTabStop: true }) return;
        }

        Pressed();
    }
}
