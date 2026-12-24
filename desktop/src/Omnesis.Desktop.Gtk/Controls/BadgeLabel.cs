// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>A short label in a small capsule. Hidden while it has no text.</summary>
internal sealed class BadgeLabel
{
    private static readonly string[] ToneClasses =
        ["omn-tone-accent", "omn-tone-success", "omn-tone-warning", "omn-tone-danger"];

    private readonly Gtk.Label label = Gtk.Label.New(null);

    public BadgeLabel(IconImage? icon = null)
    {
        Widget.AddCssClass("omn-badge");
        Widget.SetValign(Gtk.Align.Center);
        Widget.SetHalign(Gtk.Align.Start);
        Widget.SetVisible(false);
        label.SetEllipsize(Pango.EllipsizeMode.End);
        if (icon is not null) Widget.Append(icon.Widget);
        Widget.Append(label);
    }

    public Gtk.Box Widget { get; } = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);

    public void Show(string? text, TextTone? tone = null)
    {
        Widget.SetVisible(text is not null);
        label.SetText(text ?? "");
        Widget.SetOneClass(ToneClasses, (tone ?? TextTone.Normal) switch
        {
            TextTone.Normal or TextTone.Secondary or TextTone.Tertiary => null,
            TextTone.Accent => "omn-tone-accent",
            TextTone.Success => "omn-tone-success",
            TextTone.Warning => "omn-tone-warning",
            TextTone.Danger => "omn-tone-danger",
        });
    }
}
