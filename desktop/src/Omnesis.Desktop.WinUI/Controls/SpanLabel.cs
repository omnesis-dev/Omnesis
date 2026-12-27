// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI.Text;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Input;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
using Omnesis.Desktop.WinUI.Automation;
using Windows.Foundation;
#endif

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>
/// One paragraph of formatted text. Text that grows at its end changes the last piece only, so the
/// rest is not drawn again.
/// </summary>
internal sealed class SpanLabel
{
    // Inline code gets a little air inside its background.
    private const string Thin = "\u2009";
    private readonly Action<string> openLink;
    private readonly Docs.Paragraph paragraph = new();
    private readonly List<(Span Span, Docs.Inline Inline)> pieces = [];
    private readonly FontFamily monospace = Look.Resource<FontFamily>("OmnesisMonospace");

    public SpanLabel(Action<string> openLink, bool selectable = true, string ramp = "BodyRichTextBlockStyle", TextTone? tone = null)
    {
        this.openLink = openLink;
        Element = new RichTextBlock { IsTextSelectionEnabled = selectable, TextWrapping = TextWrapping.WrapWholeWords, IsTabStop = false };
        Element.Type(ramp, tone);
        Element.Blocks.Add(paragraph);
        Element.ActualThemeChanged += (_, _) => Highlight();
#if AUTOMATION
        Labels.Add(Element, this);
#endif
    }

    public RichTextBlock Element { get; }

    /// <summary>The brush behind highlighted words.</summary>
    public string HighlightBrush { get; init; } = "OmnesisHighlightBrush";

    /// <summary>The letters of a program, for text whose columns matter.</summary>
    public bool Monospaced { init => Element.FontFamily = value ? monospace : Element.FontFamily; }

    public void Show(IReadOnlyList<Span> next)
    {
        int same = 0;
        while (same < pieces.Count && same < next.Count && pieces[same].Span == next[same]) same++;
        if (same == pieces.Count && same == next.Count) return;
        if (same < pieces.Count && same < next.Count && pieces[same].Inline is Docs.Run grown && pieces[same].Span with { Text = next[same].Text } == next[same])
        {
            grown.Text = TextOf(next[same]);
            pieces[same] = (next[same], grown);
            same++;
        }

        while (pieces.Count > same)
        {
            // A tooltip that is open or about to open would look for the place of a link that is gone.
            if (pieces[^1].Inline is Docs.Hyperlink link) ToolTipService.SetToolTip(link, null);
            paragraph.Inlines.Remove(pieces[^1].Inline);
            pieces.RemoveAt(pieces.Count - 1);
        }

        foreach (Span span in next.Skip(same))
        {
            Docs.Inline inline = Create(span);
            paragraph.Inlines.Add(inline);
            pieces.Add((span, inline));
        }

        Highlight();
        AutomationProperties.SetName(Element, string.Concat(next.Select(span => span.Text)));
    }

#if AUTOMATION
    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<RichTextBlock, SpanLabel> Labels = [];

    public static SpanLabel? Of(RichTextBlock element) => Labels.TryGetValue(element, out SpanLabel? label) ? label : null;

    /// <summary>Where each link starts, as `link:` and what it opens.</summary>
    public IEnumerable<AutomationPart> Links()
    {
        foreach ((Span span, Docs.Inline inline) in pieces)
        {
            if (span.Link is not { } link) continue;
            if (inline is Docs.InlineUIContainer { Child: FrameworkElement citation })
            {
                foreach (AutomationPart part in Stage.Part(citation, $"link:{link}", span.Text)) yield return part;
                continue;
            }

            Rect first = inline.ContentStart.GetCharacterRect(Docs.LogicalDirection.Forward);
            Rect last = inline.ContentEnd.GetCharacterRect(Docs.LogicalDirection.Backward);
            // A link that goes on in the next line is reached on its first characters.
            double width = last.Y == first.Y ? last.Right - first.X : Math.Min(Element.FontSize, Element.ActualWidth - first.X);
            if (width > 0 && Stage.Place(Element, new Rect(first.X, first.Y, width, first.Height)) is { } bounds)
            {
                yield return new AutomationPart($"link:{link}", span.Text, bounds, true, false);
            }
        }
    }
#endif

    public static string PlainText(IReadOnlyList<Span> spans) => string.Concat(spans.Select(span => span.Text));

    private static string TextOf(Span span) => span.Code == true ? $"{Thin}{span.Text}{Thin}" : span.Text;

    private Docs.Inline Create(Span span)
    {
        if (span.Citation == true) return NewCitation(span);
        Docs.Run run = Look.NewRun(span.Tone);
        run.Text = TextOf(span);
        if (span.Bold == true) run.FontWeight = FontWeights.SemiBold;
        if (span.Italic == true) run.FontStyle = Windows.UI.Text.FontStyle.Italic;
        if (span.Strike == true) run.TextDecorations = Windows.UI.Text.TextDecorations.Strikethrough;
        if (span.Code == true)
        {
            run.FontFamily = monospace;
            run.FontSize = Element.FontSize - 1;
        }

        if (span.Link is not { } link) return run;
        Docs.Hyperlink hyperlink = new();
        hyperlink.Inlines.Add(run);
        hyperlink.Click += (_, _) => openLink(link);
        if (span.Tooltip is { } tooltip) ToolTipService.SetToolTip(hyperlink, tooltip);
        return hyperlink;
    }

    /// <summary>The number of a source, small and round, with the source's name when the pointer rests on it.</summary>
    private Docs.InlineUIContainer NewCitation(Span span)
    {
        TextBlock number = Look.NewText("CaptionTextBlockStyle", TextTone.Accent, wrap: false);
        number.Text = span.Text;
        number.FontSize = 11;
        Button button = new()
        {
            Content = number,
            Padding = new Thickness(5, 0, 5, 1),
            MinWidth = 18,
            MinHeight = 0,
            CornerRadius = new CornerRadius(8),
            BorderThickness = new Thickness(0),
            Margin = new Thickness(2, 0, 2, 0),
            RenderTransform = new TranslateTransform { Y = 3 },
        };
        button.Wear("OmnesisLineButtonStyle", ("Background", "SystemFillColorAttentionBackgroundBrush"));
        button.HorizontalAlignment = HorizontalAlignment.Left;
        AutomationProperties.SetName(button, span.Tooltip is null ? $"Source {span.Text}" : $"Source {span.Text}, {span.Tooltip}");
        if (span.Tooltip is { } tooltip) ToolTipService.SetToolTip(button, tooltip);
        if (span.Link is { } link) button.Click += (_, _) => openLink(link);
        else button.IsHitTestVisible = span.Tooltip is not null;
        return new Docs.InlineUIContainer { Child = button };
    }

    private void Highlight()
    {
        Element.TextHighlighters.Clear();
        AddHighlighter(span => span.Code == true, "OmnesisSelectedBrush");
        AddHighlighter(span => span.Highlight == true, HighlightBrush);
    }

    private void AddHighlighter(Func<Span, bool> wanted, string resource)
    {
        if (!pieces.Any(piece => wanted(piece.Span))) return;
        Docs.TextHighlighter highlighter = new() { Background = Element.BrushOf(resource), Foreground = Element.BrushOf("TextFillColorPrimaryBrush") };
        int at = 0;
        foreach ((Span span, Docs.Inline inline) in pieces)
        {
            int length = inline is Docs.InlineUIContainer ? 1 : TextOf(span).Length;
            if (wanted(span)) highlighter.Ranges.Add(new Docs.TextRange { StartIndex = at, Length = length });
            at += length;
        }

        Element.TextHighlighters.Add(highlighter);
    }
}
