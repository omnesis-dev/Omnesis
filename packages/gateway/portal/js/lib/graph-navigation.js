// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceLabel } from "./format.js";

export function vertexHref(vertex) {
  if (vertex.kind === "document" && vertex.documentId) return `/portal/doc/${encodeURIComponent(vertex.documentId)}`;
  if (vertex.kind === "person" && vertex.personId) return `/portal/people/${encodeURIComponent(vertex.personId)}`;
  return null;
}

export function vertexLabel(vertex) {
  if (vertex.kind === "person") return vertex.canonicalName || "Unknown person";
  if (vertex.kind === "analytics-row") return vertex.tableDisplayName || vertex.tableName || "Analytics row";
  return vertex.title || "Untitled document";
}

export function vertexDescription(vertex) {
  if (vertex.kind === "person") return vertex.isSelf ? "You" : "Person";
  const sourceIds = vertex.mergedDocuments?.length
    ? vertex.mergedDocuments.map((member) => member.sourceId)
    : [vertex.sourceId];
  const sources = [...new Set(sourceIds.filter(Boolean))].map(sourceLabel);
  const kind = vertex.kind === "analytics-row" ? "Analytics row" : "Document";
  return sources.length ? `${kind} · ${sources.join(", ")}` : kind;
}
