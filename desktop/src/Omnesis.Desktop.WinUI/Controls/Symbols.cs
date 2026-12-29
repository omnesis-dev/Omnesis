// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>The glyph of the system's icon font for each meaning.</summary>
internal static class Symbols
{
    public const string Up = "\uE74A";
    public const string Down = "\uE74B";
    public const string ChevronUp = "\uE70E";
    public const string Circle = "\uEA3A";
    public const string CircleCheck = "\uEC61";
    public const string CircleError = "\uEB90";
    private const string Disc = "\uF136";

    public static string GlyphOf(SymbolName symbol) => symbol switch
    {
        SymbolName.Add => "\uE710",
        SymbolName.Alert => "\uE7BA",
        SymbolName.Answer => "\uE8BD",
        SymbolName.Ask => "\uE8F2",
        SymbolName.Assistants => "\uE99A",
        SymbolName.Attach => "\uE723",
        SymbolName.Audit => "\uEA18",
        SymbolName.Back => "\uE72B",
        SymbolName.Backup => "\uE78C",
        SymbolName.Browser => "\uEB41",
        SymbolName.Calendar => "\uE787",
        SymbolName.Camera => "\uE722",
        SymbolName.Chat => "\uE8F2",
        SymbolName.Check => "\uE73E",
        SymbolName.Checklist => "\uE9D5",
        SymbolName.ChevronDown => "\uE70D",
        SymbolName.ChevronRight => "\uE76C",
        SymbolName.Clock => "\uE823",
        SymbolName.Close => "\uE711",
        SymbolName.Cloud => "\uE753",
        SymbolName.Code => "\uE943",
        SymbolName.Collection => "\uE7B8",
        SymbolName.Compose => "\uE70F",
        SymbolName.Computer => "\uE7F4",
        SymbolName.Connection => "\uE703",
        SymbolName.Copy => "\uE8C8",
        SymbolName.Database => "\uE81E",
        SymbolName.Delete => "\uE74D",
        SymbolName.Devices => "\uE772",
        SymbolName.Disconnect => "\uF384",
        SymbolName.Document => "\uE8A5",
        SymbolName.Download => "\uE896",
        SymbolName.Edit => "\uE70F",
        SymbolName.Error => CircleError,
        SymbolName.External => "\uE8A7",
        SymbolName.Eye => "\uE890",
        SymbolName.EyeOff => "\uED1A",
        SymbolName.Filter => "\uE71C",
        SymbolName.Folder => "\uE8B7",
        SymbolName.Globe => "\uE774",
        SymbolName.History => "\uE81C",
        SymbolName.Home => "\uE80F",
        SymbolName.Hourglass => "\uE916",
        SymbolName.Image => "\uE8B9",
        SymbolName.Inbox => "\uE7B8",
        SymbolName.Info => "\uE946",
        SymbolName.Key => "\uE8D7",
        SymbolName.Laptop => "\uE7F8",
        SymbolName.Library => "\uE8F1",
        SymbolName.Link => "\uE71B",
        SymbolName.Location => "\uE81D",
        SymbolName.Lock => "\uE72E",
        SymbolName.Mail => "\uE715",
        SymbolName.Memory => "\uEA80",
        SymbolName.Message => "\uE8BD",
        SymbolName.Microphone => "\uE720",
        SymbolName.Model => "\uE950",
        SymbolName.More => "\uE712",
        SymbolName.Move => "\uE8DE",
        SymbolName.Network => "\uE968",
        SymbolName.Note => "\uE70B",
        SymbolName.Notification => "\uEA8F",
        SymbolName.Off => "\uECC9",
        SymbolName.Offline => "\uEB5E",
        SymbolName.Pause => "\uF8AE",
        SymbolName.People => "\uE716",
        SymbolName.Performance => "\uEC4A",
        SymbolName.Person => "\uE77B",
        SymbolName.Phone => "\uE8EA",
        SymbolName.Pin => "\uE718",
        SymbolName.Play => "\uE768",
        SymbolName.Power => "\uE7E8",
        SymbolName.Privacy => "\uEA18",
        SymbolName.Puzzle => "\uEA86",
        SymbolName.Qr => "\uED14",
        SymbolName.Quote => "\uE9B2",
        SymbolName.Refresh => "\uE72C",
        SymbolName.Reset => "\uE777",
        SymbolName.Restore => "\uE81C",
        SymbolName.Save => "\uE74E",
        SymbolName.Search => "\uE721",
        SymbolName.Send => "\uE724",
        SymbolName.Server => "\uE839",
        SymbolName.Settings => "\uE713",
        SymbolName.Shield => "\uEA18",
        SymbolName.Source => "\uE81E",
        SymbolName.Sparkle => "\uE794",
        SymbolName.Star => "\uE734",
        SymbolName.Stop => "\uEE95",
        SymbolName.Storage => "\uEDA2",
        SymbolName.Tag => "\uE8EC",
        SymbolName.Terminal => "\uE756",
        SymbolName.ThumbsDown => "\uE8E0",
        SymbolName.ThumbsUp => "\uE8E1",
        SymbolName.Tools => "\uE90F",
        SymbolName.Undo => "\uE7A7",
        SymbolName.Unlock => "\uE785",
        SymbolName.Unpin => "\uE77A",
        SymbolName.Update => "\uE895",
        SymbolName.Upload => "\uE898",
        SymbolName.Video => "\uE714",
        SymbolName.Warning => "\uE7BA",
        SymbolName.Watch => "\uE7B3",
        SymbolName.Work => "\uE821",
    };

    /// <summary>The icon of a place in the navigation pane.</summary>
    public static string PlaceGlyphOf(SymbolName symbol) => symbol switch
    {
        SymbolName.Ask => GlyphOf(SymbolName.Edit),
        SymbolName.Assistants => GlyphOf(SymbolName.Link),
        SymbolName.Source => "\uF0E2",
        _ => GlyphOf(symbol),
    };

    /// <summary>The colour of a tinted icon and of the square under it.</summary>
    public static (string Ink, string Tile) BrushesOf(IconTint tint) => tint switch
    {
        IconTint.Accent => ("AccentTextFillColorPrimaryBrush", "OmnesisTileBrush"),
        IconTint.Violet => ("OmnesisPart3Brush", "OmnesisVioletTileBrush"),
        IconTint.Mint => ("OmnesisPart1Brush", "OmnesisMintTileBrush"),
        IconTint.Rose => ("OmnesisPart4Brush", "OmnesisRoseTileBrush"),
    };

    /// <summary>The square under the mark of a state.</summary>
    public static string TileOf(StatusKind kind) => kind switch
    {
        StatusKind.Ready => "OmnesisMintTileBrush",
        StatusKind.Attention => "OmnesisWarningTileBrush",
        StatusKind.Failed => "OmnesisDangerTileBrush",
        StatusKind.Working or StatusKind.Info or StatusKind.Paused or StatusKind.Off => "OmnesisTileBrush",
    };

    /// <summary>
    /// The mark of a state, or null for work under way, which moves. The icon font has some of the filled circles
    /// only as a disc and a sign to lay on it.
    /// </summary>
    public static (string Glyph, string? Sign)? GlyphOf(StatusKind kind) => kind switch
    {
        StatusKind.Ready => (CircleCheck, null),
        StatusKind.Working => null,
        StatusKind.Attention => (Disc, "\uF13C"),
        StatusKind.Failed => (CircleError, null),
        StatusKind.Paused => (Disc, "\uF8AE"),
        StatusKind.Off => (Disc, "\uE738"),
        StatusKind.Info => (Disc, "\uF13F"),
    };

    /// <summary>How large the sign on a disc is, as a share of it. Some signs are drawn for the whole disc.</summary>
    public static double ScaleOf(StatusKind kind) => kind is StatusKind.Paused or StatusKind.Off ? 0.5 : 1;

    /// <summary>The words of a state, on its tint.</summary>
    public static string WordsOf(StatusKind kind) => Look.WordsOf(ToneOf(kind));

    public static TextTone ToneOf(StatusKind kind) => kind switch
    {
        StatusKind.Ready => TextTone.Success,
        StatusKind.Working or StatusKind.Info => TextTone.Accent,
        StatusKind.Attention => TextTone.Warning,
        StatusKind.Failed => TextTone.Danger,
        StatusKind.Paused or StatusKind.Off => TextTone.Secondary,
    };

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

    public static FontIcon NewIcon(string glyph, double size = 16) => new() { Glyph = glyph, FontSize = size };

    public static FontIcon NewIcon(SymbolName symbol, double size = 16) => NewIcon(GlyphOf(symbol), size);
}
