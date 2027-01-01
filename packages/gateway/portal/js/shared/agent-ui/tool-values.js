// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { t } from "../../lib/i18n.js";
import { EPHEMERAL_SEARCH_RESULTS_MAX, EPHEMERAL_TRAIL_DOCS_MAX } from "./lifecycle.js";

// Recall emits a single result. Roll through the originals actually returned,
// not the unopened leads or the internal IDs supplied for a retry. A survey
// has only search hits, so show titles rather than pretending to have read them.
export function recallRows(result) {
  if (!result) return [];
  const rows = [];
  function firstLine(input) {
    if (typeof input !== "string") return "";
    const line = input.trimStart().match(/^[^\n\r]{0,200}/u)?.[0];
    return line?.trim() || "";
  }
  function add(ref, document) {
    const text = firstLine(document?.content) || firstLine(ref?.title) ||
      firstLine(document?.title) || firstLine(ref?.snippet) || t("agent.decision.untitled");
    rows.push({ ref, text });
  }
  let failed = result.kind === "error";
  if (result.kind === "document.batch" && Array.isArray(result.items)) {
    for (const item of result.items) {
      if (item?.kind === "document") add(item.ref, item.document);
      else if (item?.kind === "error") failed = true;
      if (rows.length === EPHEMERAL_SEARCH_RESULTS_MAX) break;
    }
  } else if (result.kind === "search.results" && Array.isArray(result.results)) {
    for (const ref of result.results.slice(0, EPHEMERAL_SEARCH_RESULTS_MAX)) add(ref);
  }
  if (!rows.length) {
    rows.push({ ref: null, text: failed ? t("agent.tools.recallUnavailable") : t("agent.parts.noResult") });
  }
  return rows;
}

export function flattenTrailDocs(events) {
  const out = [];
  const seen = new Set();
  function push(doc) {
    if (!doc || !doc.documentId || seen.has(doc.documentId)) return;
    seen.add(doc.documentId);
    out.push({ documentId: doc.documentId, title: doc.title, sourceId: doc.sourceId });
  }
  for (const event of events) {
    push(event?.doc);
    for (const attachment of event?.attachments ?? []) {
      push(attachment?.doc);
    }
    if (out.length >= EPHEMERAL_TRAIL_DOCS_MAX) break;
  }
  return out.slice(0, EPHEMERAL_TRAIL_DOCS_MAX);
}

export function normaliseRow(row, n) {
  if (!Array.isArray(row)) return new Array(n).fill(null);
  if (row.length === n) return row;
  if (row.length > n) return row.slice(0, n);
  return row.concat(new Array(n - row.length).fill(null));
}

export function formatSqlCell(v) {
  if (v == null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  // Tool results persisted by older gateways may carry DuckDB date/timestamp
  // objects as { days } / { micros }.
  if (typeof v === "object") {
    if (v.days != null && Object.keys(v).length === 1) {
      const d = new Date(v.days * 86_400_000);
      return d.toISOString().slice(0, 10);
    }
    if (v.micros != null && Object.keys(v).length === 1) {
      const d = new Date(v.micros / 1000);
      return d.toISOString().replace("T", " ").slice(0, 16);
    }
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}
