// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { Modal } from "../components/modal.js";
import { TimeIndexPills } from "../components/time-index-pills.js";
import { CALENDAR_KINDS, ORIGIN_LABELS } from "../lib/time-index-labels.js";
import { DevAnnotateButton } from "../components/dev-annotate-button.js";
import { sourceIconUrl } from "../lib/format.js";
import { t } from "../lib/i18n.js";
import {
  calendarDateLabel,
  evidenceDocumentIds,
} from "./calendar-model.js";

const PRECISION_LABELS = {
  get instant() { return t("content.calendarDetail.precisionInstant"); },
  get day() { return t("content.calendarDetail.precisionDay"); },
  get month() { return t("content.calendarDetail.precisionMonth"); },
  get year() { return t("content.calendarDetail.precisionYear"); },
  get range() { return t("content.calendarDetail.precisionRange"); },
};

export function evidenceSourceId(document) {
  return document?.sourceId ?? document?.source_id ?? document?.sourceType ?? null;
}

function EvidenceLink({ evidence }) {
  const doc = evidence.document;
  const icon = sourceIconUrl(evidenceSourceId(doc));
  return html`<a class="calendar-evidence" href=${`/portal/doc/${encodeURIComponent(evidence.id)}`}>
    ${icon
      ? html`<img class="source-icon" src=${icon} alt="" />`
      : html`<span class="calendar-evidence-fallback" aria-hidden="true">▤</span>`}
    <span>${doc?.title ?? t("content.calendarDetail.openSupportingDoc")}</span>
  </a>`;
}

function whyHere(entry, timeZone) {
  const date = calendarDateLabel(entry, timeZone);
  if (entry.origin === "mention") {
    return t("content.calendarDetail.whyMention", { date });
  }
  if (entry.origin === "annotation") {
    return t("content.calendarDetail.whyAnnotation", { date });
  }
  return null;
}

export function CalendarEntryDetail({
  entry,
  documents = {},
  timeZone = "UTC",
  developer = false,
  evidenceQuotes = [],
  evidenceLoading = false,
  evidenceError = null,
  relatedEntries = [],
  onOpenRelated,
  onClose,
}) {
  if (!entry) return null;
  const evidence = evidenceDocumentIds(entry).map((id) => ({
    id,
    document: documents[id] ?? null,
  }));
  const showSourceTitle = !evidence.some((item) => item.document?.title === entry.label);
  const showProvenance = entry.origin !== "projection" || showSourceTitle;
  const annotation = entry.annotation;
  const mention = entry.mention;
  const origin = ORIGIN_LABELS[entry.origin] ?? { row: entry.origin, heading: entry.origin };
  return html`<${Modal} open=${true} onClose=${onClose} ariaLabel=${origin.row} size="lg">
    <div class=${`calendar-detail calendar-detail--${entry.origin}`}>
      <div class="calendar-detail-summary">
        <${TimeIndexPills} origin=${entry.origin} kind=${entry.kind} />
        <span>${
          entry.allDay || entry.origin === "mention"
            ? calendarDateLabel(entry, timeZone)
            : new Date(entry.start).toLocaleString([], { timeZone })
        }</span>
        <span>${PRECISION_LABELS[entry.precision] ?? entry.precision}</span>
        ${entry.allDay && html`<span>${entry.origin === "mention" ? t("content.calendarDetail.dateOnly") : t("content.calendarDetail.allDay")}</span>`}
        <span>${entry.status}</span>
        ${
          developer &&
          entry.origin === "annotation" &&
          html`<${DevAnnotateButton}
            target=${{ targetType: "temporal_annotation", targetId: entry.id, label: entry.label }}
            developer=${true}
          />`
        }
        <button type="button" class="modal-close calendar-detail-close" aria-label=${t("content.calendarDetail.closeLabel")} onClick=${onClose}>✕</button>
      </div>
      ${showProvenance && html`<section class="calendar-provenance">
        ${entry.origin === "annotation"
          ? html`<blockquote class="calendar-agent-quote">
              <span class="calendar-agent-quote-icon" aria-hidden="true">${origin.icon}</span>
              <span>${entry.label}</span>
            </blockquote>`
          : entry.origin === "projection" ? html`<p class="calendar-record-label">${entry.label}</p>` : null}
        ${entry.origin !== "projection" && html`<p>${whyHere(entry, timeZone)}</p>`}
        ${mention && html`<blockquote class="calendar-mentioned-quote">${mention.text}</blockquote>`}
        ${mention?.relative && html`<p class="debug-sub">${t("content.calendarDetail.relativeResolvedNote")}</p>`}
        ${annotation?.rationale && annotation.rationale !== entry.label && html`<p>${annotation.rationale}</p>`}
      </section>`}
      ${annotation?.confidence != null && html`<p class="debug-sub">${t("content.calendarDetail.agentConfidence", { pct: Math.round(annotation.confidence * 100) })}</p>`}
      ${
        evidence.length > 0
          ? html`<section>
              <h3>
                ${entry.origin === "mention"
                  ? t("content.calendarDetail.docContainingPhrase")
                  : t("content.calendarDetail.supportingDocsHeading")}
              </h3>
              <div class="calendar-evidence-list">
                ${evidence.map(
                  (item) =>
                    html`<div key=${item.id}>
                      <${EvidenceLink} evidence=${item} />
                      ${evidenceQuotes
                        .filter((quote) => quote.documentId === item.id && quote.quote)
                        .map(
                          (quote) =>
                            html`<blockquote class="calendar-evidence-quote">
                              ${quote.quote}
                            </blockquote>`,
                        )}
                    </div>`,
                )}
              </div>
              ${evidenceLoading &&
              html`<${Loading} variant="compact" count=${2} label=${t("content.calendarDetail.loadingPassages")} />`}
              ${evidenceError &&
              html`<p class="debug-sub" role="status">${t("content.calendarDetail.passagesLoadError")}</p>`}
            </section>`
          : html`<p class="debug-sub">${t("content.calendarDetail.noSupportingDoc")}</p>`
      }
      ${
        relatedEntries.length > 0 &&
        html`<section class="calendar-related-entries">
          <h3>${t("content.calendarDetail.relatedEntriesHeading")}</h3>
          <p class="debug-sub">${t("content.calendarDetail.relatedHint")}</p>
          ${relatedEntries.map(
            (related) =>
              html`<button
                type="button"
                key=${related.id}
                class="calendar-related-entry"
                onClick=${() => onOpenRelated?.(related)}
              >
                <strong>${related.label}</strong>
                <span
                  >${CALENDAR_KINDS[related.kind]?.label ?? related.kind} ·
                  ${ORIGIN_LABELS[related.origin]?.row ?? related.origin}</span
                >
              </button>`,
          )}
        </section>`
      }
    </div>
  </${Modal}>`;
}
