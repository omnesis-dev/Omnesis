// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>Turns formatted spans into Pango markup.</summary>
internal static class Markup
{
    // Pango has no padding, so thin spaces keep a tinted background from touching its text.
    private const char ThinSpace = '\u2009';
    private const char JoinSpace = '\u202f';

    /// <param name="colorOf">Looks a colour of the style sheet up in the current appearance.</param>
    /// <param name="highlight">The colour behind highlighted words.</param>
    public static string From(IReadOnlyList<Span> spans, Func<string, string> colorOf, string highlight = "palette_accent")
    {
        StringBuilder markup = new();
        foreach (Span span in spans) Append(markup, span, colorOf, highlight);
        return markup.ToString();
    }

    public static string PlainText(IReadOnlyList<Span> spans) => string.Concat(spans.Select(span => span.Text));

    public static string Escape(string text)
    {
        StringBuilder escaped = new(text.Length);
        foreach (char character in text)
        {
            switch (character)
            {
                case '&': escaped.Append("&amp;"); break;
                case '<': escaped.Append("&lt;"); break;
                case '>': escaped.Append("&gt;"); break;
                case '"': escaped.Append("&quot;"); break;
                case '\'': escaped.Append("&#39;"); break;
                // The markup parser refuses control characters, even as entities.
                case < ' ' when character is not ('\n' or '\t'): break;
                default: escaped.Append(character); break;
            }
        }

        return escaped.ToString();
    }

    private static void Append(StringBuilder markup, Span span, Func<string, string> colorOf, string highlight)
    {
        bool citation = span.Citation == true;
        List<string> attributes = [];
        if (span.Bold == true) attributes.Add("weight=\"bold\"");
        if (span.Italic == true) attributes.Add("style=\"italic\"");
        if (span.Strike == true) attributes.Add("strikethrough=\"true\"");
        if (span.Code == true) attributes.Add($"font_family=\"monospace\" size=\"92%\" background=\"{colorOf("palette_selected")}\"");
        if (span.Highlight == true) attributes.Add($"background=\"{colorOf(highlight)}\" background_alpha=\"{(highlight == "palette_accent" ? 16 : 28)}%\"");
        if (citation) attributes.Add($"size=\"70%\" rise=\"3pt\" weight=\"bold\" underline=\"none\" background=\"{colorOf("palette_accent")}\" background_alpha=\"10%\"");
        if (span.Tone is { } tone && Tones.ColorOf(tone) is { } name) attributes.Add($"foreground=\"{colorOf(name)}\"");

        string text = Escape(span.Text);
        if (citation) text = $"{ThinSpace}{text}{ThinSpace}";
        else if (span.Code == true) text = $"{JoinSpace}{text}{JoinSpace}";
        if (attributes.Count > 0) text = $"<span {string.Join(' ', attributes)}>{text}</span>";
        if (span.Link is { } link)
        {
            string title = span.Tooltip is { } tooltip ? $" title=\"{Escape(Escape(tooltip))}\"" : "";
            text = $"<a href=\"{Escape(link)}\"{title}>{text}</a>";
        }

        if (citation) markup.Append(JoinSpace);
        markup.Append(text);
    }
}

/// <summary>A label for spans, with their links and the tooltips of spans that are not links.</summary>
internal sealed class SpanLabel
{
    private readonly Appearance appearance;
    private readonly List<(int Start, int End, string Text)> tooltips = [];
    private IReadOnlyList<Span> spans = [];
    private string? shown;

    public SpanLabel(Appearance appearance, Action<string> openLink)
        : this(Gtk.Label.New(null), appearance, openLink)
    {
        Label.SetWrap(true);
        Label.SetWrapMode(Pango.WrapMode.WordChar);
        Label.SetXalign(0);
    }

    public SpanLabel(Gtk.Label label, Appearance appearance, Action<string> openLink)
    {
        this.appearance = appearance;
        Label = label;
        Label.OnActivateLink += (_, link) =>
        {
            openLink(link.Uri);
            return true;
        };
        Label.OnQueryTooltip += ShowTooltip;
    }

    public Gtk.Label Label { get; }

    /// <summary>The style sheet's colour behind highlighted words.</summary>
    public string HighlightColor { get; init; } = "palette_accent";

    public void Show(IReadOnlyList<Span> next)
    {
        spans = next;
        Refresh();
    }

    /// <summary>Draws the same spans again, in colours that may have changed.</summary>
    public void Refresh()
    {
        string markup = Markup.From(spans, appearance.ColorOf, HighlightColor);
        if (markup == shown) return;
        shown = markup;
        Label.SetMarkup(markup);
        FindTooltips();
    }

    private void FindTooltips()
    {
        tooltips.Clear();
        if (spans.All(span => span.Tooltip is null || span.Link is not null))
        {
            Label.SetHasTooltip(spans.Any(span => span.Tooltip is not null));
            return;
        }

        string text = Label.GetText();
        int from = 0;
        foreach (Span span in spans)
        {
            int start = text.IndexOf(span.Text, from, StringComparison.Ordinal);
            if (start < 0) continue;
            from = start + span.Text.Length;
            if (span.Tooltip is { } tooltip && span.Link is null)
            {
                tooltips.Add((Bytes(text, start), Bytes(text, from), tooltip));
            }
        }

        Label.SetHasTooltip(true);
    }

    private static int Bytes(string text, int length) => Encoding.UTF8.GetByteCount(text.AsSpan(0, length));

    private bool ShowTooltip(Gtk.Widget sender, Gtk.Widget.QueryTooltipSignalArgs query)
    {
        if (tooltips.Count == 0) return false;
        Label.GetLayoutOffsets(out int left, out int top);
        if (!Label.GetLayout().XyToIndex((query.X - left) * Pango.Constants.SCALE, (query.Y - top) * Pango.Constants.SCALE, out int index, out _)) return false;
        foreach ((int start, int end, string text) in tooltips)
        {
            if (index < start || index >= end) continue;
            query.Tooltip.SetText(text);
            return true;
        }

        return false;
    }
}
