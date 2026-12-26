// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using CommunityToolkit.WinUI.Controls;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Input;
using Omnesis.Desktop.Shared.Client;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>A row as in the settings of the system, with an icon that can also be a picture.</summary>
internal sealed partial class RowCard : SettingsCard
{
    // A symbol and a logo take the same room, so the titles of a list line up.
    private const int IconSize = 28;
    private readonly IconImage icon;
    private readonly TextBlock title = new() { TextWrapping = TextWrapping.WrapWholeWords };
    private readonly TextBlock subtitle = new() { TextWrapping = TextWrapping.WrapWholeWords, TextTrimming = TextTrimming.CharacterEllipsis };
    private readonly StatusMark sign = new(showsLabel: false);
    private bool hasIcon;
    private bool hasSign;
    private Viewbox? holder;

    public RowCard(AssetStore assets)
    {
        icon = new IconImage(assets, IconSize / 2, IconSize, tile: true);
        IsEnabledChanged += (_, _) => icon.Element.Opacity = IsEnabled ? 1 : 0.5;
        HorizontalAlignment = HorizontalAlignment.Stretch;
        subtitle.Wear("CaptionTextBlockStyle");
        Header = title;
        Stand(nested: false);
    }

    /// <summary>What stands at the end is narrow enough to stay there in any window, instead of moving below the title.</summary>
    public void KeepEnd()
    {
        Resources["SettingsCardWrapThreshold"] = 0.0;
        Resources["SettingsCardWrapNoIconThreshold"] = 0.0;
    }

    /// <summary>What the pointer does anywhere on a row that is not a button itself, unless a control in it took it.</summary>
    public Action? Pressed { get; set; }

    /// <param name="nested">The row belongs to one above it and has no surface of its own.</param>
    public void Stand(bool nested) => Style = Look.Named(nested ? "OmnesisNestedRowStyle" : "OmnesisRowStyle");

    public void Show(string name, string? explanation, Icon? picture)
    {
        title.Text = name;
        subtitle.Text = explanation ?? "";
        Description = string.IsNullOrEmpty(explanation) ? null! : subtitle;
        ShowIcon(picture);
        AutomationProperties.SetName(this, string.IsNullOrEmpty(explanation) ? name : $"{name}, {explanation}");
    }

    public void ShowIcon(Icon? picture)
    {
        icon.Show(picture);
        hasIcon = picture is not null;
        holder?.Show(hasIcon || hasSign);
    }

    /// <summary>Puts the sign of a state where the icon goes, so the signs of a list stand in one column.</summary>
    public void ShowSign(Status? status)
    {
        sign.Show(status);
        hasSign = status is not null;
        holder?.Show(hasIcon || hasSign);
    }

    /// <summary>States a fact: its name small above it.</summary>
    public void StateFact(bool fact)
    {
        if (fact) title.Type("CaptionTextBlockStyle", TextTone.Secondary);
        subtitle.Type(fact ? "BodyTextBlockStyle" : "CaptionTextBlockStyle");
    }

    public void LimitLines(int lines) => subtitle.MaxLines = lines;

    public void TitleTone(TextTone? tone)
    {
        if (tone is null) title.ClearValue(StyleProperty);
        else title.Type("BodyTextBlockStyle", tone);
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
        holder.Child = pictures;
        holder.Stretch = Stretch.None;
        holder.MaxWidth = holder.MaxHeight = IconSize;
        holder.Margin = new Thickness(0, 0, 16, 0);
        holder.Show(hasIcon || hasSign);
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
