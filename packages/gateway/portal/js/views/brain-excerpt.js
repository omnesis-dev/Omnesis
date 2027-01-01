// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h } from "preact";
import { html } from "htm/preact";
import { Marked } from "marked";
import { useMemo } from "preact/hooks";
import { RefLink } from "./brain-links.js";

// The inspector quotes generated writing. Keep HTML, media and unsupported
// syntax inert. Only typed internal references may produce navigation.
function renderTokens(tokens, links, depth = 0) {
  return tokens.map(token => {
    if (depth >= 16) return token.raw;
    const content = () => token.tokens ? renderTokens(token.tokens, links, depth + 1) : token.text;
    switch (token.type) {
      case "space": return null;
      case "text": return content();
      case "escape": return token.text;
      case "br": return h("br", null);
      case "paragraph": return h("p", null, content());
      case "heading": return h(token.depth <= 2 ? "h3" : "h4", null, content());
      case "strong": case "em": case "del": case "blockquote":
        return h(token.type, null, content());
      case "codespan": return h("code", null, token.text);
      case "code": return html`<pre><code>${token.text}</code></pre>`;
      case "list": return h(token.ordered ? "ol" : "ul", token.ordered ? { start: token.start } : null,
        renderTokens(token.items, links, depth + 1));
      case "list_item": return h("li", null, content());
      case "link":
        return links ? html`<${RefLink} target=${token.href} icon=${false}>${content()}<//>` : content();
      default: return token.raw;
    }
  });
}

export function BrainExcerpt({ text, links = true }) {
  const writing = useMemo(() => {
    if (text.length <= 16384) {
      try {
        return renderTokens(new Marked({ breaks: true }).lexer(text), links);
      } catch {
        // Preserve the words of a malformed excerpt without interpreting markup.
      }
    }
    return html`<span class="bi-text">${text}</span>`;
  }, [text, links]);
  return html`<div class="bi-excerpt" dir="auto">${writing}</div>`;
}
