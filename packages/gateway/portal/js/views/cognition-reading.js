// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2027 Adrien Conrath

import { html } from "htm/preact";
import { useMemo, useState } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";

const PAGE_SIZE = 12;
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const title = (value) => typeof value === "string" ? value.trim() : "";

function offer(item) {
  const read = item?.sourceRead;
  if (record(item?.source) && record(read)) {
    const name = title(item.source.title);
    switch (read.status) {
      case "required":
      case "partial":
        if (count(read.nextOffset)) return { name, status: read.status, offset: read.nextOffset };
        break;
      case "complete": {
        const lead = item.compareEarlier;
        const offered = record(lead) && !item.source.contentTruncated &&
          /^wiki:[^#\s]+#claim:[^#\s]+$/.test(title(lead.ref)) &&
          title(lead.statement) && title(lead.topic) && title(lead.check);
        return { name, status: offered ? "comparison" : read.status };
      }
      case "unavailable":
        return { name, status: read.status };
    }
  }
  if (item?.fetchRequired?.kind !== "wiki" || item.inputVersionsOmitted !== true) return;
  const name = title(item.fetchRequired.title);
  const review = item.inputReview;
  if (!review) return { name, wiki: true, status: "paged" };
  if (count(review.unchangedSources) && record(review.remaining)) {
    return { name, wiki: true, status: "directory", same: review.unchangedSources, other: Object.keys(review.remaining).length };
  }
}

function page(name, range) {
  if (!record(range)) return;
  const { offset, returnedCharacters: length, totalCharacters: total } = range;
  if (![offset, length, total].every(count)) return;
  // A request at or beyond the end returns an explicit empty boundary.
  if (range.endOfDocument === true && offset >= total && length === 0)
    return { name, status: "end", offset, length, total };
  if (offset > total || length > total - offset) return;
  if (range.endOfDocument === true && offset + length === total)
    return { name, status: "end", offset, length, total };
  if (range.nextOffset === offset + length && length > 0 && range.nextOffset < total)
    return { name, status: "page", offset, length, total, next: range.nextOffset };
}

function referencePage(data) {
  if (typeof data?.ref !== "string" || !data.ref.startsWith("source:") || data.ref.includes("#")) return;
  const range = data.contentRange;
  if (!record(range) || !count(range.offset) || !count(range.returnedCharacters)) return;
  const name = title(data.sourceMetadata?.title);
  if (data.nextCursor === null) return page(name, { ...range, endOfDocument: true });
  if (typeof data.nextCursor === "string" && data.nextCursor)
    return page(name, { ...range, nextOffset: range.offset + range.returnedCharacters });
}

// Keep each result in delivery order. A page boundary cannot establish
// coverage across calls, intervening edits, unavailable sources or retries.
export function readingSteps(events) {
  const calls = new Map();
  const steps = [];
  let number = 0;
  for (const event of Array.isArray(events) ? events : []) {
    const payload = event?.payload;
    const id = payload?.toolCallId;
    if (event?.type === "agent.tool.start") {
      number++;
      if (typeof id === "string" && id) calls.set(id, { number, tool: payload.tool });
      continue;
    }
    if (event?.type !== "agent.tool.result" || !calls.has(id)) continue;
    const call = calls.get(id);
    calls.delete(id);
    const result = payload.result;
    const add = (step) => { if (step) steps.push({ call: call.number, ...step }); };
    if (call.tool === "fetch_many" && result?.kind === "document.batch" && Array.isArray(result.items)) {
      for (const item of result.items) {
        if (item?.kind === "document")
          add(page(title(item.document?.title) || title(item.ref?.title), item.document?.contentRange));
      }
    } else if (result?.kind === "structured" && result.resultType === call.tool) {
      if (call.tool === "knowledge_next_frontier" && Array.isArray(result.data?.items)) {
        for (const item of result.data.items) add(offer(item));
      } else if (call.tool === "knowledge_reference") {
        add(referencePage(result.data));
      } else if (call.tool === "knowledge_maintenance_inputs" && record(result.data?.inputVersions)) {
        add({ status: "versions", size: Object.keys(result.data.inputVersions).length });
      }
    }
  }
  return steps;
}

function ReadingStep({ step }) {
  const { call, name, wiki, status, ...numbers } = step;
  const label = status === "versions" ? t("brain.reading.inputs")
    : name || (wiki ? t("brain.library.wikiPage") : t("brain.activity.maintenance.sourceDoc"));
  const params = Object.fromEntries(Object.entries(numbers).map(([key, n]) => [key, formatNumber(n)]));
  return html`
    <li>
      <span class="brain-reading-call">${t("brain.reading.call", { number: formatNumber(call) })}</span>
      <div><strong>${label}</strong><div>${t(`brain.reading.${status}`, params)}</div></div>
    </li>
  `;
}

export function TranscriptReading({ transcript }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const steps = useMemo(() => readingSteps(transcript.events), [transcript.events]);
  if (!steps.length) return null;
  return html`
    <details class="brain-reading" onToggle=${(event) => setOpen(event.currentTarget.open)}>
      <summary>${t("brain.reading.heading")} (${formatNumber(steps.length)})</summary>
      ${open && html`
        <p>${t("brain.reading.help")}</p>
        <ul>${steps.slice(0, limit).map((step, i) => html`<${ReadingStep} key=${i} step=${step} />`)}</ul>
        ${steps.length > limit && html`
          <button type="button" class="btn-secondary" onClick=${() => setLimit((n) => n + PAGE_SIZE)}>
            ${t("content.loadMore.showMore")}
          </button>
        `}
      `}
    </details>
  `;
}
