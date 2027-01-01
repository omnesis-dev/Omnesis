// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { KnowledgeIcon } from "../lib/knowledge-link-icons.js";
import { internalKnowledgeHref } from "./knowledge-claim-markdown.js";

// Only the typed internal destinations admitted by chat can become links.
// Quoted markup, external destinations and model-provided HTML stay text.
export function RefLink({ target, children, icon = true }) {
  if (!/^(wiki|loop|source|annotation):[A-Za-z0-9_-]+(?:#(?:claim|field|evidence):[A-Za-z0-9_-]+)?$/.test(target)) return children;
  const href = internalKnowledgeHref(target);
  return href ? html`<a href=${href}>${icon && html`<${KnowledgeIcon} kind=${target.split(":")[0]} />`}${children}</a>` : children;
}

export function LinkedText({ text }) {
  const parts = [];
  let pos = 0;
  for (const match of text.matchAll(/\[([^\]\n]{1,300})\]\(((?:wiki|source|loop|annotation):[^\s()]+)\)/g)) {
    parts.push(text.slice(pos, match.index), html`<${RefLink} key=${match.index} target=${match[2]} icon=${false}>${match[1]}<//>`);
    pos = match.index + match[0].length;
  }
  return html`<span class="bi-text">${parts}${text.slice(pos)}</span>`;
}

// The dispatch view preserves the full string, including JSON punctuation.
// Only decorate complete references, and cap work on untrusted text.
export function ExactText({ text }) {
  const parts = [];
  let pos = 0;
  for (const match of text.matchAll(/(?:^|[\s"(\[])(?:wiki|source|loop|annotation):[A-Za-z0-9_-]{1,256}(?:#(?:claim|field|evidence):[A-Za-z0-9_-]{1,256})?(?=$|[\s"\]),])/g)) {
    const target = match[0].replace(/^[\s"(\[]/, "");
    const end = match.index + match[0].length;
    parts.push(text.slice(pos, end - target.length), html`<${RefLink} key=${end} target=${target} icon=${false}>${target}<//>`);
    pos = end;
    if (parts.length >= 128) break;
  }
  return [...parts, text.slice(pos)];
}
