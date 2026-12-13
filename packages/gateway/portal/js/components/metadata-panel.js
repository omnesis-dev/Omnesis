// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { sourceLabel, timeAgo } from "../lib/format.js";
import { sourceAccountOf } from "../lib/source-id.js";
import { AnnotationList, OmnesisSparkle } from "./annotation-list.js";
import { cursorPageBoundaryState, LoadMore } from "./load-more.js";
import { DocumentFilterDetails } from "./document-filter-details.js";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime } from "../lib/locale-format.js";

export function MetadataPanel({
  document: doc,
  extractedDates = [],
  annotations = [],
  annotationPage = null,
  filterDetails = null,
}) {
  if (!doc) return null;

  let meta = doc.metadata;
  if (typeof meta === "string") {
    try { meta = JSON.parse(meta); } catch { meta = {}; }
  }
  meta = meta || {};

  function copyId() {
    navigator.clipboard.writeText(doc.id).catch(() => {});
  }

  // Gather extra fields. Skip keys that are surfaced by dedicated side panels
  // — `attachments` has its own AttachmentsPanel, dumping the raw array here
  // would show a redundant JSON blob.
  const HIDE_EXTRA_KEYS = new Set(["attachments"]);
  const extraFields = meta.extra
    ? Object.entries(meta.extra).filter(([k]) => !HIDE_EXTRA_KEYS.has(k))
    : [];
  const annotationBoundary = cursorPageBoundaryState(annotationPage);
  const account = sourceAccountOf(doc.source_id);

  return html`
    <div class="meta-panel">
      <div class="meta-panel-title">${t("content.metadata.title")}</div>

      <section class="meta-section" aria-label=${t("content.metadata.sectionDocument")}>
        <div class="meta-section-title">${t("content.metadata.sectionDocument")}</div>
        ${meta.documentType && html`
          <div class="meta-row">
            <span class="meta-key">${t("content.metadata.type")}</span>
            <span class="meta-value meta-value-text">${documentTypeLabel(meta.documentType)}</span>
          </div>
        `}
        ${doc.source_id && html`
          <div class="meta-row">
            <span class="meta-key">${t("content.metadata.source")}</span>
            <span class="meta-value meta-value-text" title=${doc.source_id}
              >${[sourceLabel(doc.source_id), account].filter(Boolean).join(" · ")}</span
            >
          </div>
        `}
        ${doc.stream_id && html`
          <div class="meta-row meta-row-block meta-row-device">
            <span class="meta-key">${t("content.metadata.device")}</span>
            <span class="meta-value meta-value-text" title=${doc.stream_id}>${doc.device_name || doc.stream_id}</span>
          </div>
        `}
        ${meta.sourceUrl && html`
          <div class="meta-row meta-row-block">
            <span class="meta-key">${t("content.metadata.url")}</span>
            <span class="meta-value meta-value-text" title=${meta.sourceUrl}>${truncateUrl(meta.sourceUrl)}</span>
          </div>
        `}
        ${meta.relevanceScore != null && html`
          <div class="meta-row">
            <span class="meta-key">${t("content.metadata.relevance")}</span>
            <span class="meta-value meta-value-text">${(meta.relevanceScore * 100).toFixed(0)}%</span>
          </div>
        `}
        ${meta.tags && meta.tags.length > 0 && html`
          <div class="meta-row meta-row-block">
            <span class="meta-key">${t("content.metadata.tags")}</span>
            <div>${meta.tags.map((tag) => html`<span class="tag-pill">${tag}</span>`)}</div>
          </div>
        `}
        ${groupByRole(meta.people ?? []).map(([role, persons]) => html`
          <div class="meta-row meta-row-block">
            <span class="meta-key">${roleLabel(role)}</span>
            <div class="people-list">
              ${persons.map((p) => html`<span class="people-person">${formatPerson(p)}</span>`)}
            </div>
          </div>
        `)}
      </section>

      <${DocumentFilterDetails} details=${filterDetails} />

      ${(doc.source_created_at || doc.source_updated_at) && html`
        <section class="meta-section" aria-label=${t("content.metadata.sectionTimestamps")}>
          <div class="meta-section-title">${t("content.metadata.sectionTimestamps")}</div>
          ${doc.source_created_at && html`
            <div class="meta-row">
              <span class="meta-key">${t("content.metadata.created")}</span>
              <span class="meta-value meta-value-text" title=${timeAgo(doc.source_created_at)}>${formatTimestamp(doc.source_created_at)}</span>
            </div>
          `}
          ${doc.source_updated_at && html`
            <div class="meta-row">
              <span class="meta-key">${t("content.metadata.updated")}</span>
              <span class="meta-value meta-value-text" title=${timeAgo(doc.source_updated_at)}>${formatTimestamp(doc.source_updated_at)}</span>
            </div>
          `}
        </section>
      `}

      <section class="meta-section" aria-label=${t("content.metadata.sectionIdentifiers")}>
        <div class="meta-section-title">${t("content.metadata.sectionIdentifiers")}</div>
        <div class="meta-row meta-row-block">
          <span class="meta-key">${t("content.metadata.documentId")}</span>
          <span class="meta-value doc-id-copy" onClick=${copyId} title=${t("content.metadata.copyTitle")}>${doc.id}</span>
        </div>
        ${doc.external_id && html`
          <div class="meta-row meta-row-block">
            <span class="meta-key">${t("content.metadata.externalId")}</span>
            <span class="meta-value">${doc.external_id}</span>
          </div>
        `}
      </section>

      ${extraFields.length > 0 && html`
        <section class="meta-section" aria-label=${t("content.metadata.sectionExtras")}>
          <div class="meta-section-title">${t("content.metadata.sectionExtras")}</div>
          ${extraFields.map(([k, v]) => html`
            <div class="meta-row meta-row-block">
              <span class="meta-key">${k}</span>
              <span class="meta-value">${typeof v === "object" ? JSON.stringify(v) : String(v)}</span>
            </div>
          `)}
        </section>
      `}

      ${(
        (extractedDates && extractedDates.length > 0) ||
        (annotations && annotations.length > 0) ||
        annotationBoundary.visible
      ) && html`
        <div class="meta-enriched">
          <div class="meta-enriched-title">
            ${OmnesisSparkle}
            <span>${t("content.metadata.enrichedBy")}</span>
          </div>
          ${(extractedDates ?? []).map((d) => html`
            <div class="meta-enriched-date">
              <span class="meta-enriched-value">${formatExtractedDate(d)}</span>
              <span class="meta-enriched-phrase" title=${d.text}>“${d.text}”</span>
            </div>
          `)}
          <${AnnotationList} annotations=${annotations} store="doc" />
          <${LoadMore}
            hasMore=${annotationBoundary.hasMore}
            loading=${annotationBoundary.loading}
            error=${annotationBoundary.error}
            onLoadMore=${annotationBoundary.onLoadMore}
            label=${t("content.metadata.loadMoreObservations")}
          />
        </div>
      `}
    </div>
  `;
}

const MOD_LABELS = { get before() { return t("content.metadata.modBefore"); }, get after() { return t("content.metadata.modAfter"); }, get since() { return t("content.metadata.modSince"); }, get until() { return t("content.metadata.modUntil"); } };
const MONTH_KEYS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m) => `content.knowledge.month${m}`);

/**
 * Render a canonical extracted date — "YYYY", "YYYY-MM", or "YYYY-MM-DD" — at
 * its own granularity: "2026", "Aug 2026", or "Aug 4, 2026".
 */
export function formatIsoDate(v) {
  if (!v) return "";
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(v);
  if (!m) return v;
  const [, y, mo, d] = m;
  if (!mo) return y;
  const monthKey = MONTH_KEYS[parseInt(mo, 10) - 1];
  const monName = monthKey ? t(monthKey) : mo;
  if (!d) return `${monName} ${y}`;
  return `${monName} ${parseInt(d, 10)}, ${y}`;
}

/** Human-readable resolved value for one extracted date (point or range). */
export function formatExtractedDate(d) {
  if (d.kind === "range") {
    const mod = d.mod ? MOD_LABELS[d.mod] || d.mod : null;
    if (mod && d.resolvedEnd && !d.resolvedStart) return `${mod} ${formatIsoDate(d.resolvedEnd)}`;
    if (mod && d.resolvedStart && !d.resolvedEnd) return `${mod} ${formatIsoDate(d.resolvedStart)}`;
    if (d.resolvedStart && d.resolvedEnd) {
      return `${formatIsoDate(d.resolvedStart)} – ${formatIsoDate(d.resolvedEnd)}`;
    }
    return formatIsoDate(d.resolvedStart || d.resolvedEnd);
  }
  return formatIsoDate(d.resolvedStart);
}

function groupByRole(people) {
  const map = new Map();
  for (const p of people) {
    if (!map.has(p.role)) map.set(p.role, []);
    map.get(p.role).push(p);
  }
  return Array.from(map.entries());
}

function roleLabel(role) {
  const keys = {
    sender: "content.metadata.roleSender", author: "content.metadata.roleAuthor", recipient: "content.metadata.roleRecipient",
    attendee: "content.metadata.roleAttendee", participant: "content.metadata.roleParticipant", owner: "content.metadata.roleOwner",
    contact: "content.metadata.roleContact", mentioned: "content.metadata.roleMentioned",
  };
  return keys[role] ? t(keys[role]) : role;
}

function formatPerson(p) {
  const parts = [];
  if (p.name) parts.push(p.name);
  if (p.emails && p.emails.length) parts.push("<" + p.emails.join(", ") + ">");
  if (p.phones && p.phones.length) parts.push(p.phones.join(", "));
  if (p.lids && p.lids.length) parts.push("lid:" + p.lids.join(", "));
  return parts.join(" ") || t("content.metadata.unknownPerson");
}

/** "Conversation" for a stored "conversation" or "chat-day": a type in words, capitalised. */
export function documentTypeLabel(type) {
  const words = String(type).replace(/[-_]+/g, " ").trim();
  return words ? `${words.charAt(0).toLocaleUpperCase()}${words.slice(1)}` : "";
}

/** "March 14, 2026, 09:12" in English: a moment the owner reads exactly, in local time and the active language. */
export function formatTimestamp(value) {
  const date = new Date(typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value);
  if (Number.isNaN(date.getTime())) return String(value);
  const day = formatDate(date, { day: "numeric", month: "long", year: "numeric" });
  const time = formatTime(date, { hour: "2-digit", minute: "2-digit", hour12: false });
  return t("content.metadata.timestamp", { day, time });
}

function truncateUrl(url) {
  if (url.length <= 50) return url;
  return url.slice(0, 47) + "...";
}
