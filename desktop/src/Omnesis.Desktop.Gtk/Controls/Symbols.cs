// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>
/// The icon for each meaning. Names without the omnesis prefix come from the owner's icon theme and
/// exist in both Adwaita and Yaru; the others are drawn in the same style and ship with the application.
/// </summary>
internal static class Symbols
{
    public static string NameOf(SymbolName symbol) => symbol switch
    {
        SymbolName.Add => "list-add-symbolic",
        SymbolName.Alert => "dialog-warning-symbolic",
        SymbolName.Answer => "omnesis-answer-symbolic",
        SymbolName.Ask => "omnesis-ask-symbolic",
        SymbolName.Assistants => "omnesis-assistants-symbolic",
        SymbolName.Attach => "mail-attachment-symbolic",
        SymbolName.Audit => "omnesis-shield-symbolic",
        SymbolName.Back => "go-previous-symbolic",
        SymbolName.Backup => "omnesis-backup-symbolic",
        SymbolName.Browser => "omnesis-browser-symbolic",
        SymbolName.Calendar => "x-office-calendar-symbolic",
        SymbolName.Camera => "camera-photo-symbolic",
        SymbolName.Chat => "omnesis-answer-symbolic",
        SymbolName.Check => "object-select-symbolic",
        SymbolName.Checklist => "omnesis-checklist-symbolic",
        SymbolName.ChevronDown => "pan-down-symbolic",
        SymbolName.ChevronRight => "go-next-symbolic",
        SymbolName.Clock => "document-open-recent-symbolic",
        SymbolName.Close => "window-close-symbolic",
        SymbolName.Cloud => "omnesis-cloud-symbolic",
        SymbolName.Code => "omnesis-code-symbolic",
        SymbolName.Collection => "omnesis-collection-symbolic",
        SymbolName.Compose => "omnesis-place-ask-symbolic",
        SymbolName.Computer => "computer-symbolic",
        SymbolName.Connection => "omnesis-connection-symbolic",
        SymbolName.Copy => "edit-copy-symbolic",
        SymbolName.Database => "omnesis-database-symbolic",
        SymbolName.Delete => "user-trash-symbolic",
        SymbolName.Devices => "omnesis-devices-symbolic",
        SymbolName.Disconnect => "omnesis-disconnect-symbolic",
        SymbolName.Document => "x-office-document-symbolic",
        SymbolName.Download => "folder-download-symbolic",
        SymbolName.Edit => "document-edit-symbolic",
        SymbolName.Error => "omnesis-failed-circle-symbolic",
        SymbolName.External => "omnesis-external-symbolic",
        SymbolName.Eye => "view-reveal-symbolic",
        SymbolName.EyeOff => "view-conceal-symbolic",
        SymbolName.Filter => "omnesis-filter-symbolic",
        SymbolName.Folder => "folder-symbolic",
        SymbolName.Globe => "omnesis-globe-symbolic",
        SymbolName.History => "document-open-recent-symbolic",
        SymbolName.Home => "go-home-symbolic",
        SymbolName.Hourglass => "omnesis-hourglass-symbolic",
        SymbolName.Image => "image-x-generic-symbolic",
        SymbolName.Inbox => "omnesis-inbox-symbolic",
        SymbolName.Info => "omnesis-info-circle-symbolic",
        SymbolName.Key => "dialog-password-symbolic",
        SymbolName.Laptop => "omnesis-laptop-symbolic",
        SymbolName.Library => "omnesis-library-symbolic",
        SymbolName.Link => "omnesis-connection-symbolic",
        SymbolName.Location => "mark-location-symbolic",
        SymbolName.Lock => "system-lock-screen-symbolic",
        SymbolName.Mail => "mail-unread-symbolic",
        SymbolName.Memory => "omnesis-memory-symbolic",
        SymbolName.Message => "chat-message-new-symbolic",
        SymbolName.Microphone => "audio-input-microphone-symbolic",
        SymbolName.Model => "omnesis-model-symbolic",
        SymbolName.More => "view-more-symbolic",
        SymbolName.Move => "omnesis-move-symbolic",
        SymbolName.Network => "network-wired-symbolic",
        SymbolName.Note => "omnesis-note-symbolic",
        SymbolName.Notification => "preferences-system-notifications-symbolic",
        SymbolName.Off => "omnesis-off-symbolic",
        SymbolName.Offline => "omnesis-offline-symbolic",
        SymbolName.Pause => "media-playback-pause-symbolic",
        SymbolName.People => "omnesis-people-symbolic",
        SymbolName.Performance => "omnesis-performance-symbolic",
        SymbolName.Person => "avatar-default-symbolic",
        SymbolName.Phone => "phone-symbolic",
        SymbolName.Pin => "omnesis-pin-symbolic",
        SymbolName.Play => "media-playback-start-symbolic",
        SymbolName.Power => "system-shutdown-symbolic",
        SymbolName.Privacy => "omnesis-privacy-symbolic",
        SymbolName.Puzzle => "omnesis-puzzle-symbolic",
        SymbolName.Qr => "omnesis-qr-symbolic",
        SymbolName.Quote => "omnesis-quote-symbolic",
        SymbolName.Refresh => "view-refresh-symbolic",
        SymbolName.Reset => "view-refresh-symbolic",
        SymbolName.Restore => "document-revert-symbolic",
        SymbolName.Save => "document-save-symbolic",
        SymbolName.Search => "system-search-symbolic",
        SymbolName.Send => "omnesis-send-symbolic",
        SymbolName.Server => "omnesis-server-symbolic",
        SymbolName.Settings => "emblem-system-symbolic",
        SymbolName.Shield => "omnesis-shield-symbolic",
        SymbolName.Source => "omnesis-source-symbolic",
        SymbolName.Sparkle => "omnesis-sparkle-symbolic",
        SymbolName.Star => "starred-symbolic",
        SymbolName.Stop => "media-playback-stop-symbolic",
        SymbolName.Storage => "drive-harddisk-symbolic",
        SymbolName.Tag => "omnesis-tag-symbolic",
        SymbolName.Terminal => "utilities-terminal-symbolic",
        SymbolName.ThumbsDown => "omnesis-thumbs-down-symbolic",
        SymbolName.ThumbsUp => "omnesis-thumbs-up-symbolic",
        SymbolName.Tools => "omnesis-tools-symbolic",
        SymbolName.Undo => "edit-undo-symbolic",
        SymbolName.Unlock => "changes-allow-symbolic",
        SymbolName.Unpin => "omnesis-unpin-symbolic",
        SymbolName.Update => "software-update-available-symbolic",
        SymbolName.Upload => "document-send-symbolic",
        SymbolName.Video => "video-x-generic-symbolic",
        SymbolName.Warning => "dialog-warning-symbolic",
        SymbolName.Watch => "omnesis-watch-symbolic",
        SymbolName.Work => "omnesis-work-symbolic",
    };

    /// <summary>The thin outline of a place in the sidebar.</summary>
    public static string PlaceNameOf(SymbolName symbol) => symbol switch
    {
        SymbolName.Ask => "omnesis-place-ask-symbolic",
        SymbolName.Search => "omnesis-place-search-symbolic",
        SymbolName.Source => "omnesis-place-sources-symbolic",
        SymbolName.People => "omnesis-place-people-symbolic",
        SymbolName.Microphone => "omnesis-place-notes-symbolic",
        SymbolName.Devices => "omnesis-place-devices-symbolic",
        SymbolName.Assistants => "omnesis-place-assistants-symbolic",
        SymbolName.Audit => "omnesis-place-audit-symbolic",
        SymbolName.Checklist => "omnesis-place-setup-symbolic",
        SymbolName.Settings => "omnesis-place-settings-symbolic",
        _ => NameOf(symbol),
    };

    /// <summary>The icon of a state. Work under way has a spinner instead.</summary>
    public static string? NameOf(StatusKind kind) => kind switch
    {
        StatusKind.Ready => "omnesis-check-circle-symbolic",
        StatusKind.Working => null,
        StatusKind.Attention => "omnesis-attention-circle-symbolic",
        StatusKind.Failed => "omnesis-failed-circle-symbolic",
        StatusKind.Paused => "omnesis-pause-circle-symbolic",
        StatusKind.Off => "omnesis-off-symbolic",
        StatusKind.Info => "omnesis-info-circle-symbolic",
    };

    public static string ToneClass(StatusKind kind) => kind switch
    {
        StatusKind.Ready => "success",
        StatusKind.Working => "accent",
        StatusKind.Attention => "warning",
        StatusKind.Failed => "error",
        StatusKind.Paused or StatusKind.Off => "dim-label",
        StatusKind.Info => "accent",
    };

    /// <summary>What a screen reader says for a state shown without words.</summary>
    public static string Describe(StatusKind kind) => kind switch
    {
        StatusKind.Ready => "Ready",
        StatusKind.Working => "Working",
        StatusKind.Attention => "Needs attention",
        StatusKind.Failed => "Failed",
        StatusKind.Paused => "Paused",
        StatusKind.Off => "Off",
        StatusKind.Info => "Information",
    };
}

internal static class Tones
{
    private static readonly string[] Grounds =
        ["omn-tone-secondary", "omn-tone-accent", "omn-tone-success", "omn-tone-warning", "omn-tone-danger"];

    private static readonly string[] All = ["dim-label", "omn-tertiary", "accent", "success", "warning", "error"];

    public static string? ClassOf(TextTone tone) => tone switch
    {
        TextTone.Normal => null,
        TextTone.Secondary => "dim-label",
        TextTone.Tertiary => "omn-tertiary",
        TextTone.Accent => "accent",
        TextTone.Success => "success",
        TextTone.Warning => "warning",
        TextTone.Danger => "error",
    };

    /// <summary>The style sheet's colour of a tone, or null for that of the text around it.</summary>
    public static string? ColorOf(TextTone tone) => tone switch
    {
        TextTone.Normal => null,
        TextTone.Secondary => "palette_secondary",
        TextTone.Tertiary => "palette_tertiary",
        TextTone.Accent => "palette_accent",
        TextTone.Success => "palette_success",
        TextTone.Warning => "palette_warning",
        TextTone.Danger => "palette_danger",
    };

    /// <summary>Draws a card or a capsule in the soft colour of a state, or in none.</summary>
    public static void SetGround(this Gtk.Widget widget, StatusKind? kind) => widget.SetOneClass(Grounds, kind is { } state ? GroundOf(state) : null);

    private static string GroundOf(StatusKind kind) => kind switch
    {
        StatusKind.Ready => "omn-tone-success",
        StatusKind.Attention => "omn-tone-warning",
        StatusKind.Failed => "omn-tone-danger",
        StatusKind.Working or StatusKind.Info => "omn-tone-accent",
        StatusKind.Paused or StatusKind.Off => "omn-tone-secondary",
    };

    public static void SetTone(this Gtk.Widget widget, TextTone? tone) =>
        widget.SetOneClass(All, tone is { } value ? ClassOf(value) : null);

    private static readonly string[] Tints = ["omn-tint-accent", "omn-tint-violet", "omn-tint-mint", "omn-tint-rose"];

    public static void SetTint(this Gtk.Widget widget, IconTint? tint) =>
        widget.SetOneClass(Tints, tint is { } value ? Tints[(int)value] : null);

    /// <summary>Gives a widget one style class out of several that exclude each other.</summary>
    public static void SetOneClass(this Gtk.Widget widget, ReadOnlySpan<string> classes, string? chosen)
    {
        foreach (string name in classes)
        {
            if (name != chosen) widget.RemoveCssClass(name);
        }

        if (chosen is not null) widget.AddCssClass(chosen);
    }

    /// <summary>Shows the whole text in a tooltip, but only while the label has no room for it.</summary>
    public static void TellWhenCut(this Gtk.Label label)
    {
        label.SetHasTooltip(true);
        label.OnQueryTooltip += (_, asked) =>
        {
            if (!label.GetLayout().IsEllipsized()) return false;
            asked.Tooltip.SetText(label.GetText());
            return true;
        };
    }

    public static void SetClass(this Gtk.Widget widget, string name, bool present)
    {
        if (present) widget.AddCssClass(name);
        else widget.RemoveCssClass(name);
    }
}
