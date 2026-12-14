// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A document's body shown item by item: each message, note, turn or call the
// document declares is its own block with its author, time, flags and what it
// answers, around the text the source wrote for it. Text outside every item
// renders as the markdown it is.

import { html } from "htm/preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime } from "../lib/locale-format.js";
import { renderMarkdown } from "../lib/markdown.js";
import { navigate } from "../lib/router.js";
import {
  continuationNeighbours,
  documentPath,
  itemAnchorId,
  itemBody,
  itemsShareOneDay,
  resolveParent,
  textAroundWords,
} from "../lib/document-items.js";

/** Items per chunk. A chunk whose inputs are unchanged is not rendered again. */
const CHUNK_SIZE = 100;
/** Chunks on the first paint, and added on each later pass until all are in. */
const CHUNKS_PER_PASS = 2;

const FULL_TIMESTAMP = {
  weekday: "long",
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
};
const DAY_AND_TIME = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };

const isValidTime = (value) => typeof value === "string" && !Number.isNaN(Date.parse(value));

function followInPortal(path) {
  return (event) => {
    // A modified click opens the address the browser's own way (a new tab).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
    event.preventDefault();
    navigate(path);
  };
}

function ItemTime({ at, sameDay, href, onOpen }) {
  return html`<a class="doc-item-time" href=${href} title=${formatDate(at, FULL_TIMESTAMP)} onClick=${onOpen}>
    <time datetime=${at}>${sameDay ? formatTime(at) : formatDate(at, DAY_AND_TIME)}</time>
  </a>`;
}

/**
 * The name an item's block shows for its author, and the tag beside it. A
 * name the item's own text already states (`named`) is not shown again.
 */
function authorLabel(author, automated, named) {
  if (!author) return { name: "", tag: null };
  const name = author.isSelf ? t("content.document.item.you") : author.name || author.personName || "";
  return {
    name: named ? "" : name,
    tag: automated
      ? t("content.document.item.bot")
      : author.kind === "agent"
        ? t("content.document.item.agent")
        : null,
  };
}

const hasAuthorLabel = (author, automated, named) => {
  const { name, tag } = authorLabel(author, automated, named);
  return name !== "" || tag !== null;
};

function ItemAuthor({ author, automated, named }) {
  const { name, tag } = authorLabel(author, automated, named);
  if (name === "" && tag === null) return null;
  const sourceName = author.isSelf && author.name ? author.name : undefined;
  const personPath = author.personId
    ? `/portal/people/${encodeURIComponent(author.personId)}`
    : null;
  return html`
    ${name !== "" &&
    (personPath
      ? html`<a class="doc-item-author" href=${personPath} title=${sourceName} onClick=${followInPortal(personPath)}>${name}</a>`
      : html`<span class="doc-item-author" title=${sourceName}>${name}</span>`)}
    ${tag !== null && html`<span class="doc-item-tag">${tag}</span>`}
  `;
}

function CopyItemLink({ path }) {
  const [copied, setCopied] = useState(false);
  const label = copied ? t("content.document.item.linkCopied") : t("content.document.item.copyLink");
  const onClick = async () => {
    try {
      await navigator.clipboard.writeText(new URL(path, location.origin).href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* no clipboard: the time beside it is the same link */ }
  };
  return html`<button type="button" class=${`doc-item-copy ${copied ? "is-copied" : ""}`} aria-label=${label} title=${label} onClick=${onClick}>
    <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      ${copied
        ? html`<path d="M3 8.5l3.2 3.2L13 5" />`
        : html`<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9" /><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.9-.9" />`}
    </svg>
  </button>`;
}

function replyLabel(item, parent) {
  const toSelf = (item.flags ?? []).includes("repliesToSelf");
  if (parent.kind === "local") {
    const author = parent.item.author;
    if (author?.isSelf || toSelf) return t("content.document.item.replyToYou");
    const name = author?.name || author?.personName;
    return name
      ? t("content.document.item.replyToName", { name })
      : t("content.document.item.replyToMessage");
  }
  if (parent.kind === "document") {
    const title = parent.title || t("content.document.untitled");
    return toSelf
      ? t("content.document.item.replyToYouInDocument", { title })
      : t("content.document.item.replyInDocument", { title });
  }
  return toSelf
    ? t("content.document.item.replyToYouEarlier")
    : t("content.document.item.replyEarlier");
}

function ItemReply({ item, context }) {
  const parent = resolveParent(item, context.itemsById, context.documentId);
  if (!parent) return null;
  const label = replyLabel(item, parent);
  const arrow = html`<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M6 4L2.5 7.5 6 11" /><path d="M2.5 7.5H9a4.5 4.5 0 0 1 4.5 4.5v.5" />
  </svg>`;
  if (parent.kind === "unknown") {
    return html`<div class="doc-item-reply">${arrow}<span>${label}</span></div>`;
  }
  const local = parent.kind === "local";
  const at = local ? parent.item.at : parent.at;
  const path = local
    ? documentPath(context.documentId, parent.item.id)
    : documentPath(parent.documentId, parent.itemId);
  const onClick = local ? context.openItem(parent.item.id) : followInPortal(path);
  return html`<div class="doc-item-reply">
    ${arrow}
    <a href=${path} onClick=${onClick}>${label}</a>
    ${isValidTime(at) &&
    html`<time datetime=${at} title=${formatDate(at, FULL_TIMESTAMP)}>
      ${local && context.sameDay ? formatTime(at) : formatDate(at, DAY_AND_TIME)}
    </time>`}
  </div>`;
}

function DocumentItem({ item, context, active }) {
  const flags = item.flags ?? [];
  const { quote, body, attributed, namesTime, ...stated } = itemBody(context.content, item);
  // A line kept whole is the source's own account of the item. The owner's
  // name is not set above it: a day of their notes or calls would repeat "You"
  // on every entry.
  const namesAuthor = stated.namesAuthor || (!attributed && item.author?.isSelf === true);
  const anchor = itemAnchorId(item.id);
  const path = documentPath(context.documentId, item.id);
  const classes = ["doc-item"];
  if (active) classes.push("is-target");

  if (flags.includes("system")) {
    classes.push("doc-item-system");
    return html`<li id=${anchor} class=${classes.join(" ")} tabindex="-1" aria-current=${active ? "true" : undefined}>
      <div class="doc-item-body doc-content" dangerouslySetInnerHTML=${{ __html: renderMarkdown(quote + body) }}></div>
    </li>`;
  }

  if (item.author?.isSelf) classes.push("doc-item-self");
  // The block says only what the text below it does not: a source line kept
  // whole already names its author and time, and may carry its own edit marker.
  const showsTime = !namesTime && isValidTime(item.at);
  const showsEdited = flags.includes("edited") && !/\bedited\b/i.test(textAroundWords(context.content, item));
  const mentionsSelf = flags.includes("mentionsSelf");
  const automated = flags.includes("automated");
  const bare = !showsTime && !showsEdited && !mentionsSelf && !hasAuthorLabel(item.author, automated, namesAuthor);
  const hasBody = body.trim() !== "";
  return html`<li id=${anchor} class=${classes.join(" ")} tabindex="-1" aria-current=${active ? "true" : undefined}>
    <div class=${bare ? "doc-item-head is-bare" : "doc-item-head"}>
      <${ItemAuthor} author=${item.author} automated=${automated} named=${namesAuthor} />
      ${showsTime && html`<${ItemTime} at=${item.at} sameDay=${context.sameDay} href=${path} onOpen=${context.openItem(item.id)} />`}
      ${showsEdited && html`<span class="doc-item-marker">${t("content.document.item.edited")}</span>`}
      ${mentionsSelf && html`<span class="doc-item-marker doc-item-mention">${t("content.document.item.mentionsYou")}</span>`}
      <${CopyItemLink} path=${path} />
    </div>
    <${ItemReply} item=${item} context=${context} />
    ${quote !== "" && html`<div class="doc-item-quote doc-content" dangerouslySetInnerHTML=${{ __html: renderMarkdown(quote) }}></div>`}
    ${hasBody
      ? html`<div class="doc-item-body doc-content" dangerouslySetInnerHTML=${{ __html: renderMarkdown(body) }}></div>`
      : attributed && html`<div class="doc-item-body doc-item-empty">${t("content.document.item.noText")}</div>`}
  </li>`;
}

/**
 * One chunk of a run of items. Its output is kept while its inputs are the
 * same values, so adding later chunks or moving the highlight elsewhere costs
 * this chunk nothing.
 */
function ItemChunk({ items, context, activeId }) {
  return useMemo(
    () => items.map((item) => html`<${DocumentItem} key=${item.id} item=${item} context=${context} active=${item.id === activeId} />`),
    [items, context, activeId],
  );
}

/** "Part 2 of 3" with links to the parts on either side. Nothing for a whole document. */
export function ContinuationNav({ continuation }) {
  const neighbours = continuationNeighbours(continuation);
  if (!neighbours) return null;
  const link = (id, label, direction) =>
    id === null
      ? html`<span class=${`doc-parts-link doc-parts-${direction} is-unavailable`} aria-hidden="true">${label}</span>`
      : html`<a class=${`doc-parts-link doc-parts-${direction}`} href=${documentPath(id)} onClick=${followInPortal(documentPath(id))}>${label}</a>`;
  return html`<nav class="doc-parts" aria-label=${t("content.document.parts.label")}>
    ${link(neighbours.previousId, t("content.document.parts.previous"), "previous")}
    <span class="doc-parts-position">${t("content.document.parts.position", { part: neighbours.part, parts: neighbours.parts })}</span>
    ${link(neighbours.nextId, t("content.document.parts.next"), "next")}
  </nav>`;
}

/**
 * The body of a document whose items describe it, from the `segments` of
 * `segmentDocument`. `itemId` names the item the address points at: its block
 * is scrolled into view, marked and given keyboard focus.
 *
 * Long bodies come in over several passes, a few chunks each, so a day of
 * thousands of messages paints its start at once and stays responsive while
 * the rest arrives. An item far down such a day is revealed when the pass
 * that holds it lands, so no single pass has to render everything above it.
 */
export function DocumentItems({ documentId, content, segments, itemId }) {
  const { chunks, itemsById, sameDay } = useMemo(() => {
    const all = segments.flatMap((segment) => (segment.kind === "items" ? segment.items : []));
    const chunked = [];
    segments.forEach((segment, segmentIndex) => {
      if (segment.kind !== "items") return;
      for (let offset = 0; offset < segment.items.length; offset += CHUNK_SIZE) {
        chunked.push({ segmentIndex, items: segment.items.slice(offset, offset + CHUNK_SIZE) });
      }
    });
    return {
      chunks: chunked,
      itemsById: new Map(all.map((item) => [item.id, item])),
      sameDay: itemsShareOneDay(all),
    };
  }, [segments]);
  const textHtml = useMemo(
    () => segments.map((segment) => (segment.kind === "text" ? renderMarkdown(segment.text) : null)),
    [segments],
  );

  const chunkOf = (id) => chunks.findIndex((chunk) => chunk.items.some((item) => item.id === id));
  const targetChunk = itemId == null ? -1 : chunkOf(itemId);
  const [shown, setShown] = useState(CHUNKS_PER_PASS);
  // Counts requests to reveal the item the address already points at, which
  // change no prop.
  const [revealRequests, setRevealRequests] = useState(0);
  const revealed = useRef(null);
  // Read by the handlers in `context`, which stays one value while the
  // highlight moves so that no chunk renders again for it.
  const currentItemId = useRef(itemId);
  currentItemId.current = itemId;

  useEffect(() => {
    if (shown >= chunks.length) return undefined;
    const timer = setTimeout(() => setShown((count) => count + CHUNKS_PER_PASS), 16);
    return () => clearTimeout(timer);
  }, [shown, chunks.length]);

  useEffect(() => {
    // An item in a chunk still to come is revealed by the pass that brings it.
    if (targetChunk === -1 || targetChunk >= shown) return;
    const key = `${documentId}\n${itemId}\n${revealRequests}`;
    if (revealed.current === key) return;
    revealed.current = key;
    const block = document.getElementById(itemAnchorId(itemId));
    if (!block) return;
    block.scrollIntoView?.({ block: "center" });
    block.focus?.({ preventScroll: true });
  }, [documentId, itemId, targetChunk, shown, revealRequests]);

  const context = useMemo(
    () => ({
      content,
      documentId,
      itemsById,
      sameDay,
      openItem: (id) => (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
        event.preventDefault();
        if (id === currentItemId.current) setRevealRequests((count) => count + 1);
        else navigate(documentPath(documentId, id));
      },
    }),
    [content, documentId, itemsById, sameDay],
  );

  const activeId = targetChunk === -1 ? null : itemId;
  return html`<div class="doc-itemized">
    ${segments.map((segment, segmentIndex) =>
      segment.kind === "text"
        ? html`<div key=${segmentIndex} class="doc-content" dangerouslySetInnerHTML=${{ __html: textHtml[segmentIndex] }}></div>`
        : html`<ol key=${segmentIndex} class="doc-items" aria-label=${t("content.document.item.listLabel")}>
            ${chunks.map((chunk, chunkIndex) =>
              chunk.segmentIndex === segmentIndex && chunkIndex < shown
                ? html`<${ItemChunk}
                    key=${chunkIndex}
                    items=${chunk.items}
                    context=${context}
                    activeId=${chunkIndex === targetChunk ? activeId : null}
                  />`
                : null,
            )}
          </ol>`,
    )}
    ${shown < chunks.length && html`<div class="doc-items-pending" role="status">${t("content.document.item.loadingMore")}</div>`}
  </div>`;
}
