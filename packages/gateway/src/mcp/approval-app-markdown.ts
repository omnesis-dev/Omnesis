// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The approval card's Markdown renderer, as the source text the card embeds:
 * the card is one document with no network access, so it carries its own.
 *
 * `markdown(text, openLink)` returns DOM nodes. The text is an answer, so it
 * is untrusted: every piece of it becomes a text node of an element chosen
 * here, and HTML in it shows as the characters it is. An image is named, never
 * loaded. A link shows where it leads beside its words, and only an http(s)
 * one can be followed.
 *
 * Held in `String.raw`, so it must contain no backtick and no dollar-brace;
 * a backtick in a pattern is written \x60.
 */
export const APPROVAL_APP_MARKDOWN = String.raw`
const markdown = (() => {
  const MAX_DEPTH = 6;
  const FENCE = /^\s{0,3}(\x60{3,}|~{3,})/;
  const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^\s{0,3}>\s?/;
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const INLINE = new RegExp([
    /\\([\\\x60*_{}\[\]()#+\-.!|~<>])/,
    /(\x60+)([^\x60]|[^\x60][^\n]{0,2000}?[^\x60])\2(?!\x60)/,
    /(!?)\[([^\[\]\n]{0,1000})\]\(\s*<?([^\s<>()]{1,2048}(?:\([^\s<>()]{0,1024}\)[^\s<>()]{0,1024})?)>?(?:\s+"[^"\n]{0,300}")?\s*\)/,
    /<?(https?:\/\/[^\s<>]{1,2048})>?/,
    /\*\*(?=\S)([^\n]{1,2000}?\S|\S)\*\*(?!\*)/,
    /(?<!\w)__(?=\S)([^\n]{1,2000}?\S|\S)__(?!\w)/,
    /\*(?=[^\s*])([^*\n]{1,2000}?)\*(?!\*)/,
    /(?<!\w)_(?=[^\s_])([^_\n]{1,2000}?)_(?!\w)/,
    /~~(?=\S)([^\n]{1,2000}?)~~/,
  ].map((part) => part.source).join("|"), "g");

  const el = (tag, children, className) => {
    const node = document.createElement(tag);
    if (className) node.setAttribute("class", className);
    for (const child of children) node.appendChild(child);
    return node;
  };
  const textNode = (value) => document.createTextNode(value);
  const shortUrl = (url) => {
    const bare = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
    return bare.length > 60 ? bare.slice(0, 59) + "…" : bare;
  };

  function link(label, url, openLink, depth) {
    const web = /^https?:\/\//i.test(url);
    const named = label !== url;
    const children = named ? inline(label, openLink, depth + 1) : [textNode(shortUrl(url))];
    const shown = web ? el("a", children) : el("span", children);
    if (web) {
      shown.setAttribute("href", url);
      shown.setAttribute("title", url);
      shown.addEventListener("click", (event) => { event.preventDefault(); openLink(url); });
    }
    if (!named) return [shown];
    const target = el("span", [textNode(" (" + shortUrl(url) + ")")], "dest");
    target.setAttribute("title", url);
    return [shown, target];
  }

  function inline(text, openLink, depth) {
    if (depth > MAX_DEPTH) return [textNode(text)];
    const nodes = [];
    const pattern = new RegExp(INLINE.source, "g");
    let from = 0;
    const plain = (value) => {
      value.split("\n").forEach((line, index) => {
        if (index) nodes.push(document.createElement("br"));
        if (line) nodes.push(textNode(line));
      });
    };
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      plain(text.slice(from, match.index));
      from = pattern.lastIndex;
      const [whole, escaped, , code, bang, label, target, bare, strong, strong2, em, em2, struck] = match;
      if (escaped !== undefined) nodes.push(textNode(escaped));
      else if (code !== undefined) nodes.push(el("code", [textNode(code)]));
      else if (target !== undefined) {
        if (bang) nodes.push(textNode("[Image: " + (label || "untitled") + "] (" + shortUrl(target) + ")"));
        else nodes.push(...link(label || target, target, openLink, depth));
      } else if (bare !== undefined) {
        // Closing punctuation belongs to the sentence, not to the address.
        const url = bare.replace(/[.,;:!?'")\]*_]+$/, "");
        nodes.push(...link(url, url, openLink, depth));
        const rest = whole.startsWith("<") ? "" : whole.slice(url.length);
        if (rest) plain(rest);
      } else if ((strong ?? strong2) !== undefined) nodes.push(el("strong", inline(strong ?? strong2, openLink, depth + 1)));
      else if ((em ?? em2) !== undefined) nodes.push(el("em", inline(em ?? em2, openLink, depth + 1)));
      else nodes.push(el("del", inline(struck, openLink, depth + 1)));
    }
    plain(text.slice(from));
    return nodes;
  }

  const cells = (line) => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
  const startsTable = (lines, at) => lines[at].includes("|") && at + 1 < lines.length && lines[at + 1].includes("-") && TABLE_RULE.test(lines[at + 1]) && cells(lines[at]).length === cells(lines[at + 1]).length;
  const startsBlock = (lines, at) => FENCE.test(lines[at]) || HEADING.test(lines[at]) || RULE.test(lines[at]) || QUOTE.test(lines[at]) || ITEM.test(lines[at]) || startsTable(lines, at);

  function list(lines, at, openLink, depth) {
    const first = ITEM.exec(lines[at]);
    const indent = first[1].length;
    const ordered = /\d/.test(first[2]);
    const items = [];
    while (at < lines.length) {
      const item = ITEM.exec(lines[at]);
      if (!item || item[1].length > indent + 1 || item[1].length < indent || /\d/.test(item[2]) !== ordered || RULE.test(lines[at])) break;
      const content = [item[3]];
      at += 1;
      while (at < lines.length) {
        const line = lines[at];
        if (!line.trim()) {
          const next = lines[at + 1];
          if (next === undefined || !/^\s/.test(next) || next.search(/\S/) <= indent) break;
          content.push("");
        } else if (line.search(/\S/) > indent + 1) content.push(line.slice(Math.min(line.search(/\S/), indent + item[2].length + 1)));
        else if (startsBlock(lines, at)) break;
        else content.push(line.trim());
        at += 1;
      }
      // A blank line between two items of one list does not end it.
      const after = ITEM.exec(lines[at + 1] ?? "");
      if (at < lines.length && !lines[at].trim() && after && after[1].length === indent && /\d/.test(after[2]) === ordered) at += 1;
      const inner = blocks(content, openLink, depth + 1);
      // A single paragraph, or one before a nested list, needs no paragraph spacing.
      if (inner[0] && inner[0].tagName === "P") inner.splice(0, 1, ...[...inner[0].childNodes]);
      items.push(el("li", inner));
    }
    const node = el(ordered ? "ol" : "ul", items);
    if (ordered && parseInt(first[2], 10) !== 1) node.setAttribute("start", String(parseInt(first[2], 10)));
    return [node, at];
  }

  function blocks(lines, openLink, depth) {
    if (depth > MAX_DEPTH) return [el("p", [textNode(lines.join("\n"))])];
    const nodes = [];
    let at = 0;
    while (at < lines.length) {
      const line = lines[at];
      if (!line.trim()) { at += 1; continue; }
      const fence = FENCE.exec(line);
      if (fence) {
        const body = [];
        at += 1;
        while (at < lines.length && !lines[at].trim().startsWith(fence[1])) { body.push(lines[at]); at += 1; }
        at += 1;
        nodes.push(el("pre", [el("code", [textNode(body.join("\n"))])]));
        continue;
      }
      const heading = HEADING.exec(line);
      if (heading) { nodes.push(el("p", [el("strong", inline(heading[2], openLink, depth + 1))], "heading")); at += 1; continue; }
      if (RULE.test(line)) { nodes.push(document.createElement("hr")); at += 1; continue; }
      if (QUOTE.test(line)) {
        const body = [];
        while (at < lines.length && QUOTE.test(lines[at])) { body.push(lines[at].replace(QUOTE, "")); at += 1; }
        nodes.push(el("blockquote", blocks(body, openLink, depth + 1)));
        continue;
      }
      if (ITEM.test(line)) {
        const [node, next] = list(lines, at, openLink, depth);
        nodes.push(node);
        at = next;
        continue;
      }
      if (startsTable(lines, at)) {
        const head = cells(line);
        const rows = [];
        at += 2;
        while (at < lines.length && lines[at].includes("|") && lines[at].trim()) { rows.push(cells(lines[at])); at += 1; }
        const row = (tag, values) => el("tr", Array.from({ length: Math.max(head.length, values.length) }, (_, index) => el(tag, inline(values[index] ?? "", openLink, depth + 1))));
        nodes.push(el("div", [el("table", [el("thead", [row("th", head)]), el("tbody", rows.map((values) => row("td", values)))])], "table"));
        continue;
      }
      const body = [line.trim()];
      at += 1;
      while (at < lines.length && lines[at].trim() && !startsBlock(lines, at)) { body.push(lines[at].trim()); at += 1; }
      nodes.push(el("p", inline(body.join("\n"), openLink, depth)));
    }
    return nodes;
  }

  // Characters that reorder the text around them could make an address read as another one.
  const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;
  return (text, openLink) => blocks(text.replace(DIRECTION_CONTROLS, "").replace(/\r\n?/g, "\n").split("\n"), openLink, 0);
})();
`;
