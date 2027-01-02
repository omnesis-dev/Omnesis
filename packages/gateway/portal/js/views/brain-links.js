// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { sourceIconResolves, sourceLabel } from "../lib/format.js";
import { sourceTypeOf } from "../lib/source-id.js";
import { KnowledgeIcon } from "../lib/knowledge-link-icons.js";
import { internalKnowledgeHref } from "./knowledge-claim-markdown.js";

// Only the typed internal destinations admitted by chat can become links.
// Quoted markup, external destinations and model-provided HTML stay text.
export function RefLink({ target, children, icon = true, sources }) {
  if (!/^(wiki|loop|source|annotation):[A-Za-z0-9_-]+(?:#(?:claim|field|evidence):[A-Za-z0-9_-]+)?$/.test(target)) return children;
  const kind = target.split(":", 1)[0];
  if (icon && kind === "source")
    return html`<${BrainSourceLink} target=${target} sourceId=${sources?.get(target.split("#", 1)[0])}>${children}</${BrainSourceLink}>`;
  const href = internalKnowledgeHref(target);
  if (!href) return children;
  return html`<a href=${href}>${icon && html`<${KnowledgeIcon} kind=${kind} />`}${children}</a>`;
}

export function BrainSourceLink({ target, sourceId: id, children }) {
  const href = internalKnowledgeHref(target);
  if (!href) return children;
  const family = sourceTypeOf(id);
  // Some accounts have a label but inherit their family's artwork.
  // Keep account identifiers out of the link if no logo is registered.
  const artwork = sourceIconResolves(id) ? id : sourceIconResolves(family) ? family : null;
  const label = /^[a-zA-Z0-9_-]+$/.test(family) ? sourceLabel(family) : null;
  return html`<a href=${href} title=${label}>
    ${artwork && html`<${KnowledgeIcon} kind="source" sourceId=${artwork} />`}
    ${label && html`<span class=${artwork ? "sr-only" : "bi-origin"}>${label} · </span>`}${children}
  </a>`;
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
