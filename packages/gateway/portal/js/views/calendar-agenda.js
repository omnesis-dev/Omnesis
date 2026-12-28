// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { sourceIconUrl } from "../lib/format.js";
import { MOMENT_KINDS, kindMeta } from "../lib/time-index-labels.js";
import { TimeIndexPills } from "../components/time-index-pills.js";
import { t } from "../lib/i18n.js";
import {
  formatTime,
  dayKeyInTimeZone,
  entryStartMs,
  entryDayKeys,
  isMomentWindow,
  evidenceDocumentIds,
  localDayKey,
  groupDayEntries,
  groupMentionDocuments,
} from "./calendar-model.js";

export function CalendarEntryRow({
  entry,
  documents = {},
  showDate = false,
  timeZone = "UTC",
  onOpen,
}) {
  const meta = kindMeta(entry.kind);
  const ids = evidenceDocumentIds(entry);
  const document = ids.map((id) => documents[id]).find(Boolean);
  const sourceId =
    entry.projection?.sourceId ??
    entry.mention?.sourceId ??
    document?.sourceId ??
    document?.source_id ??
    document?.sourceType;
  const icon = sourceIconUrl(sourceId);
  const date = !showDate ? null : isMomentWindow(entry)
    ? entryDayKeys(entry, null, timeZone)[0]
    : dayKeyInTimeZone(entryStartMs(entry), timeZone);
  const mention = entry.origin === "mention";
  const time = formatTime(entry, timeZone);
  const showMetadata = showDate || time || (!mention && (icon || ids.length > 0));
  return html`<div
    class=${`calendar-item calendar-item--${entry.origin}`}
    style=${`--calendar-kind:${meta.color}`}
    onClick=${() => onOpen?.(entry)}
  >
    <button
      type="button"
      class=${`calendar-entry${MOMENT_KINDS.has(entry.kind) && !mention ? " actionable" : ""}`}
      onClick=${(event) => {
        event.stopPropagation();
        onOpen?.(entry);
      }}
    >
      <span class="calendar-entry-spine" aria-hidden="true"></span>
      <span class="calendar-entry-body">
        <span class="calendar-entry-title"
          >${mention ? html`<q>${entry.mention?.text ?? entry.label}</q>` : entry.label}</span
        >
        ${showMetadata && html`<span class="calendar-entry-meta">
          ${showDate && html`<span>${date}</span>`}
          ${time && html`<span>${time}</span>`}
          ${!mention && icon && html`<img class="source-icon" src=${icon} alt="" />`}
          ${!mention && ids.length > 0 &&
          html`<span title=${t("content.calendarAgenda.linkedDocsTitle")}>▤ ${ids.length}</span>`}
        </span>`}
      </span>
    </button>
    <${TimeIndexPills} class="calendar-entry-pills" origin=${entry.origin} kind=${entry.kind} />
  </div>`;
}

export function CalendarFilters({ preferences, onChange }) {
  return html`<div class="calendar-filters">
    <div class="calendar-origin-filters" role="group" aria-label=${t("content.calendarAgenda.filterAria")}>
      ${[
        { value: "all", label: t("content.calendarAgenda.originAll") },
        { value: "projection", label: t("content.calendarAgenda.originSource") },
        { value: "annotation", label: t("content.calendarAgenda.originAgent") },
        { value: "mention", label: t("content.calendarAgenda.originMentions") },
      ].map(
        (item) =>
          html`<button
            type="button"
            class=${preferences.origin === item.value ? "active" : ""}
            aria-pressed=${preferences.origin === item.value}
            onClick=${() => onChange({ ...preferences, origin: item.value })}
          >
            ${item.label}
          </button>`,
      )}
    </div>
  </div>`;
}

function EntryGroup({ label, entries, documents, timeZone, onOpen }) {
  if (!entries.length) return null;
  const rows = entries.map(
    (entry) =>
      html`<${CalendarEntryRow}
        key=${entry.id}
        entry=${entry}
        documents=${documents}
        timeZone=${timeZone}
        onOpen=${onOpen}
      />`,
  );
  return html`<section class="calendar-entry-group">
    <h3>${label}</h3>
    ${rows}
  </section>`;
}

export function MentionSection(props) {
  if (!props.entries.length) return null;
  return html`<${MentionDisclosure} key=${`${props.id}-${props.expanded}`} ...${props} />`;
}

function MentionDisclosure({
  loadEvidence,
  entries,
  documents = {},
  timeZone,
  onOpen,
  expanded = false,
  showDate = false,
}) {
  // Keep the summary available without building hundreds of hidden rows.
  const [open, setOpen] = useState(expanded);
  const groups = open ? groupMentionDocuments(entries) : [];
  const deadlineCount = entries.filter((entry) => entry.kind === "deadline").length;
  return html`<details
    class="calendar-mentions"
    open=${open}
    onToggle=${(event) => {
      const next = event.currentTarget.hasAttribute("open");
      setOpen(next);
      if (next) void loadEvidence?.(entries);
    }}
  >
    <summary>
      ${t("content.calendarAgenda.mentionsSummary")} <span>${entries.length}</span>
      ${deadlineCount > 0 &&
      html`<span class="calendar-possible-deadlines"
        >${t("content.calendarAgenda.possibleDeadlines", { count: deadlineCount, noun: t(deadlineCount === 1 ? "content.calendarAgenda.deadlineSingular" : "content.calendarAgenda.deadlinePlural") })}</span
      >`}
    </summary>
    <p class="debug-sub">${t("content.calendarAgenda.mentionsHint")}</p>
    <div class="calendar-mention-documents">
      ${groups.map((group) => {
        const doc = documents[group.documentId];
        const sourceId = doc?.sourceId ?? doc?.source_id ?? doc?.sourceType ?? group.entries[0].mention?.sourceId;
        const icon = sourceIconUrl(sourceId);
        return html`<section
          key=${group.documentId ?? group.entries[0].id}
          class="calendar-mention-document"
        >
          <h4>
            ${icon
              ? html`<img class="source-icon" src=${icon} alt="" />`
              : html`<span class="calendar-mention-source-fallback" aria-hidden="true">▤</span>`}
            <span>${doc?.title ?? group.entries[0].label}</span>
          </h4>
          ${group.entries.map(
            (entry) =>
              html`<${CalendarEntryRow}
                key=${entry.id}
                entry=${entry}
                documents=${documents}
                showDate=${showDate}
                timeZone=${timeZone}
                onOpen=${onOpen}
              />`,
          )}
        </section>`;
      })}
    </div>
  </details>`;
}

export function DaySection({
  loadEvidence,
  day,
  entries,
  documents,
  timeZone,
  today,
  onOpen,
  mentionsExpanded = false,
}) {
  const key = localDayKey(day);
  const groups = groupDayEntries(entries);
  return html`<section class=${`calendar-day${key === today ? " today" : ""}`}>
    <header>
      <span class="calendar-day-number">${day.getDate()}</span>
      <span>${day.toLocaleDateString([], { weekday: "short", month: "short" })}</span>
      ${key === today && html`<span class="calendar-today-label">${t("content.calendarAgenda.todayLabel")}</span>`}
    </header>
    <div class="calendar-day-entries">
      ${entries.length === 0
        ? null
        : html`
            <${EntryGroup}
              label=${t("content.calendarAgenda.groupTimed")}
              entries=${groups.timed}
              documents=${documents}
              timeZone=${timeZone}
              onOpen=${onOpen}
            />
            <${EntryGroup}
              label=${t("content.calendarAgenda.groupAllDay")}
              entries=${groups.allDay}
              documents=${documents}
              timeZone=${timeZone}
              onOpen=${onOpen}
            />
            <${EntryGroup}
              label=${t("content.calendarAgenda.groupActivity")}
              entries=${groups.activity}
              documents=${documents}
              timeZone=${timeZone}
              onOpen=${onOpen}
            />
            <${MentionSection}
              id=${key}
              entries=${groups.mentions}
              documents=${documents}
              timeZone=${timeZone}
              onOpen=${onOpen}
              loadEvidence=${loadEvidence}
              expanded=${mentionsExpanded}
            />
          `}
    </div>
  </section>`;
}

export function MonthGrid({ days, anchor, byDay, selectedDay, onSelectDay }) {
  return html`<div class="calendar-month-wrap">
    <div class="calendar-weekdays">
      ${["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((k) => html`<span>${t(`content.calendarAgenda.${k}`)}</span>`)}
    </div>
    <div class="calendar-month-grid">
      ${days.map((day) => {
        const key = localDayKey(day);
        const entries = byDay.get(key) ?? [];
        const facts = entries.filter((entry) => entry.origin !== "mention");
        const mentions = entries.length - facts.length;
        return html`<button
          type="button"
          class=${`calendar-month-day${day.getMonth() !== anchor.getMonth() ? " outside" : ""}${key === selectedDay ? " selected" : ""}${key === localDayKey(new Date()) ? " today" : ""}`}
          onClick=${() => onSelectDay(key)}
          aria-label=${t("content.calendarAgenda.monthDayAria", { date: day.toLocaleDateString(), facts: facts.length, mentions })}
        >
          <span class="calendar-month-number">${day.getDate()}</span>
          <span class="calendar-month-marks"
            >${facts
              .slice(0, 3)
              .map(
                (entry) =>
                  html`<span style=${`--calendar-kind:${kindMeta(entry.kind).color}`}></span>`,
              )}
            ${facts.length > 3 && html`<small>+${facts.length - 3}</small>`} </span
          >${mentions > 0 && html`<small class="calendar-month-mentions">❝ ${mentions}</small>`}
        </button>`;
      })}
    </div>
  </div>`;
}
