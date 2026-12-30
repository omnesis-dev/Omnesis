// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A document's body shown item by item: each message, note, turn or call the
// document declares is its own block. An item with an author and words shows
// the author, the time and what it answers itself, then the words, then what
// the source wrote after them; any other item shows its text as the source
// wrote it, as a quiet row with its time. Text outside every item renders as
// the markdown it is.

import { html } from "htm/preact";
import { Loading } from "./loading.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime } from "../lib/locale-format.js";
import { renderMarkdown } from "../lib/markdown.js";
import { navigate, replaceRoute } from "../lib/router.js";
import { getDocument } from "../api.js";
import {
  continuationNeighbours,
  documentPath,
  excerptOf,
  itemAnchorId,
  itemNounKey,
  itemParts,
  itemsShareOneDay,
  itemWords,
  resolveParent,
} from "../lib/document-items.js";

/** Items per chunk. A chunk whose inputs are unchanged is not rendered again. */
const CHUNK_SIZE = 100;
/** Chunks on the first paint, and added on each later pass until all are in. */
const CHUNKS_PER_PASS = 2;
/** The room the stylesheet keeps above an item for the sticky page chrome. */
const SCROLL_MARGIN = 96;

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

const itemTimeText = (at, sameDay) => (sameDay ? formatTime(at) : formatDate(at, DAY_AND_TIME));

function ItemTime({ at, sameDay, href, onOpen }) {
  return html`<a class="doc-item-time" href=${href} title=${formatDate(at, FULL_TIMESTAMP)} onClick=${onOpen}>
    <time datetime=${at}>${itemTimeText(at, sameDay)}</time>
  </a>`;
}

/** The name an item's block shows for its author: "You" for the owner. */
function authorName(author) {
  if (!author) return "";
  return author.isSelf ? t("content.document.item.you") : author.name || author.personName || "";
}

function ItemAuthor({ author, automated }) {
  const name = authorName(author);
  const tag = automated
    ? t("content.document.item.bot")
    : author.kind === "agent"
      ? t("content.document.item.agent")
      : null;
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

function CopyItemLink({ path, nounKey }) {
  const [copied, setCopied] = useState(false);
  const label = copied ? t("content.document.item.linkCopied") : t(`content.document.item.copyLink.${nounKey}`);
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

/** A small microphone: the words below were spoken and transcribed. */
function VoiceNoteMark() {
  const label = t("content.document.item.voiceNote");
  return html`<span class="doc-item-voice" role="img" aria-label=${label} title=${label}>
    <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25" /><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0" /><path d="M8 12v2.25" />
    </svg>
  </span>`;
}

/** Whom an item answers, as a sentence: a name, "you", or "an earlier <noun>". */
function replyLabel(item, parent, nounKey) {
  const toSelf = (item.flags ?? []).includes("repliesToSelf");
  if (parent.kind === "document") {
    const title = parent.title || t("content.document.untitled");
    if (toSelf) return t("content.document.item.replyToYouInDocument", { title });
    return parent.authorName
      ? t("content.document.item.replyToNameInDocument", { name: parent.authorName, title })
      : t(`content.document.item.replyToEarlierInDocument.${nounKey}`, { title });
  }
  const author = parent.kind === "local" ? parent.item.author : null;
  if (author?.isSelf || toSelf) return t("content.document.item.replyToYou");
  const name = author?.name || author?.personName || item.parent?.authorName;
  return name
    ? t("content.document.item.replyToName", { name })
    : t(`content.document.item.replyToEarlier.${nounKey}`);
}

function ItemReply({ item, context }) {
  const parent = resolveParent(item, context.itemsById, context.documentId);
  if (!parent) return null;
  const label = replyLabel(item, parent, context.nounKey);
  const arrow = html`<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M6 4L2.5 7.5 6 11" /><path d="M2.5 7.5H9a4.5 4.5 0 0 1 4.5 4.5v.5" />
  </svg>`;
  if (parent.kind === "unknown") {
    return html`<div class="doc-item-reply">
      ${arrow}<span>${label}</span>
      <span class="doc-item-reply-missing">${t("content.document.item.replyNotAvailable")}</span>
    </div>`;
  }
  const local = parent.kind === "local";
  const at = local ? parent.item.at : parent.at;
  const path = local
    ? documentPath(context.documentId, parent.item.id)
    : documentPath(parent.documentId, parent.itemId);
  const onClick = local ? context.openItem(parent.item.id) : followInPortal(path);
  const excerpt = local ? excerptOf(itemWords(context.content, parent.item)) : "";
  return html`<div class="doc-item-reply">
    ${arrow}
    <a href=${path} onClick=${onClick}>${label}</a>
    ${isValidTime(at) &&
    html`<time datetime=${at} title=${formatDate(at, FULL_TIMESTAMP)}>
      ${local && context.sameDay ? formatTime(at) : formatDate(at, DAY_AND_TIME)}
    </time>`}
    ${excerpt !== "" && html`<span class="doc-item-reply-excerpt">${excerpt}</span>`}
  </div>`;
}

/** What a screen reader says when focus lands on an item: author, time, how it was said, words. */
function itemLabel(name, time, mark, text) {
  return [name, time, mark, excerptOf(text, 280)].filter((part) => part !== "").join(", ");
}

function DocumentItem({ item, context, active }) {
  const flags = item.flags ?? [];
  const parts = itemParts(context.content, item);
  const anchor = itemAnchorId(item.id);
  const path = documentPath(context.documentId, item.id);
  const timed = isValidTime(item.at);
  const spoken = (name, text, transcribed = false) =>
    itemLabel(name, timed ? itemTimeText(item.at, context.sameDay) : "", transcribed ? t("content.document.item.voiceNote") : "", text);
  const time = timed && html`<${ItemTime} at=${item.at} sameDay=${context.sameDay} href=${path} onOpen=${context.openItem(item.id)} />`;
  const copy = html`<${CopyItemLink} path=${path} nounKey=${context.nounKey} />`;
  const classes = ["doc-item"];
  if (active) classes.push("is-target");

  // No author to name, or no words of theirs: the source's own line, whole.
  if (parts.kind === "whole") {
    classes.push("doc-item-whole");
    return html`<li id=${anchor} class=${classes.join(" ")} tabindex="-1" aria-current=${active ? "true" : undefined} aria-label=${spoken("", parts.text)}>
      <${ItemReply} item=${item} context=${context} />
      <div class="doc-item-row">
        ${parts.text.trim() !== ""
          ? html`<div class="doc-item-body doc-content" dangerouslySetInnerHTML=${{ __html: renderMarkdown(parts.text) }}></div>`
          : html`<div class="doc-item-body doc-item-empty">${t("content.document.item.noText")}</div>`}
        <div class="doc-item-aside">${time}${copy}</div>
      </div>
    </li>`;
  }

  if (item.author.isSelf) classes.push("doc-item-self");
  // The trail is where a source writes its own edit marker; the block adds
  // one only when the source wrote nothing after the words.
  const showsEdited = flags.includes("edited") && parts.trail === "";
  return html`<li id=${anchor} class=${classes.join(" ")} tabindex="-1" aria-current=${active ? "true" : undefined} aria-label=${spoken(authorName(item.author), itemWords(context.content, item), item.transcribed === true)}>
    <div class="doc-item-head">
      <${ItemAuthor} author=${item.author} automated=${flags.includes("automated")} />
      ${time}
      ${item.transcribed === true && html`<${VoiceNoteMark} />`}
      ${showsEdited && html`<span class="doc-item-marker">${t("content.document.item.edited")}</span>`}
      ${flags.includes("mentionsSelf") && html`<span class="doc-item-marker doc-item-mention">${t("content.document.item.mentionsYou")}</span>`}
      ${copy}
    </div>
    <${ItemReply} item=${item} context=${context} />
    ${parts.literal
      ? html`<div class="doc-item-body doc-item-literal">${parts.words}</div>`
      : html`<div class="doc-item-body doc-content" dangerouslySetInnerHTML=${{ __html: renderMarkdown(parts.words) }}></div>`}
    ${parts.trail !== "" && html`<div class="doc-item-trail doc-content" dangerouslySetInnerHTML=${{ __html: renderMarkdown(parts.trail) }}></div>`}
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

/** The most other parts of a split whole looked through for an item. */
const MAX_PARTS_SEARCHED = 20;

/**
 * Where the address names an item this document does not hold: moves to the
 * part of the same split whole that holds it, or says the item is not here.
 *
 * A link to an item of a split day can name the wrong part — a part written
 * before the source moved the item, or a hand-edited address — and opening
 * the right part is what the link meant. Each part is read through the same
 * document route as any other, so nothing the reader may not open is opened.
 */
export function ItemElsewhere({ doc, itemId }) {
  const held = itemId == null || (Array.isArray(doc.items) && doc.items.some((item) => item?.id === itemId));
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    setMissing(false);
    if (held) return undefined;
    let current = true;
    const others = (Array.isArray(doc.continuation?.documents) ? doc.continuation.documents : [])
      .map((part) => part?.id)
      .filter((id) => typeof id === "string" && id !== doc.id)
      .slice(0, MAX_PARTS_SEARCHED);
    (async () => {
      for (const id of others) {
        let part;
        try {
          part = await getDocument(id);
        } catch {
          continue;
        }
        if (!current) return;
        if (Array.isArray(part?.items) && part.items.some((item) => item?.id === itemId)) {
          replaceRoute(documentPath(id, itemId));
          return;
        }
      }
      if (current) setMissing(true);
    })();
    return () => {
      current = false;
    };
  }, [doc.id, itemId, held]);
  if (!missing) return null;
  return html`<p class="doc-item-missing" role="status">${t(`content.document.item.notHere.${itemNounKey(doc.itemNoun)}`)}</p>`;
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
 * is scrolled into view, marked and given keyboard focus. `itemNoun` is what
 * the document's source calls one item, when the gateway says.
 *
 * Long bodies come in over several passes, a few chunks each, so a day of
 * thousands of messages paints its start at once and stays responsive while
 * the rest arrives. An item far down such a day is revealed when the pass
 * that holds it lands, so no single pass has to render everything above it.
 */
export function DocumentItems({ documentId, content, segments, itemId, itemNoun }) {
  const nounKey = itemNounKey(itemNoun);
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
    // An item already in view stays where it is: centring it would shift a
    // page that has nothing more to scroll.
    const box = block.getBoundingClientRect?.();
    const inView = box && box.height > 0 && box.top >= SCROLL_MARGIN && box.bottom <= window.innerHeight;
    if (!inView) block.scrollIntoView?.({ block: "center" });
    block.focus?.({ preventScroll: true });
  }, [documentId, itemId, targetChunk, shown, revealRequests]);

  const context = useMemo(
    () => ({
      content,
      documentId,
      itemsById,
      sameDay,
      nounKey,
      openItem: (id) => (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
        event.preventDefault();
        if (id === currentItemId.current) setRevealRequests((count) => count + 1);
        else navigate(documentPath(documentId, id));
      },
    }),
    [content, documentId, itemsById, sameDay, nounKey],
  );

  const activeId = targetChunk === -1 ? null : itemId;
  return html`<div class="doc-itemized">
    ${segments.map((segment, segmentIndex) =>
      segment.kind === "text"
        ? html`<div key=${segmentIndex} class="doc-content" dangerouslySetInnerHTML=${{ __html: textHtml[segmentIndex] }}></div>`
        : html`<ol key=${segmentIndex} class="doc-items" aria-label=${t(`content.document.item.listLabel.${nounKey}`)}>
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
    ${shown < chunks.length && html`<${Loading} variant="detail" label=${t("content.document.item.loadingMore")} />`}
  </div>`;
}
