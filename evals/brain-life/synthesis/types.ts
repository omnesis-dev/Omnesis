// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A fact to preserve on one page. The id follows an unchanged fact across
 * snapshots even when a deletion forces a change of supporting documents.
 * All cited spans support it together. Dependencies are other
 * facts on this snapshot that supply a premise, identity or scope. */
export interface Facet {
  id: string;
  fact: string;
  evidence: { id: string; anchor: string }[];
  dependsOn?: string[];
}

/** A page as a reader could know it at the stated UTC instant.
 * Reject entries are propositions that must not be presented as current or
 * established. A dated, properly qualified former plan is legitimate history.
 * A deleted original cannot support a claim, including a historical one. */
export interface Checkpoint {
  id: string;
  topic: string;
  asOf: string;
  facets: Facet[];
  reject: string[];
}

export function facet(
  id: string,
  fact: string,
  spans: [string, string][],
  dependsOn?: string[],
): Facet {
  return {
    id,
    fact,
    evidence: spans.map(([id, anchor]) => ({ id, anchor })),
    ...(dependsOn ? { dependsOn } : {}),
  };
}

export function page(slug: string, topic: string) {
  return (date: string, facets: Facet[], reject: string[], time?: string): Checkpoint => ({
    id: slug + "-" + date + (time ? "-" + time.replace(":", "") : ""),
    topic,
    asOf: "2026-" + date + "T" + (time ? time + ":00.000Z" : "23:59:59.999Z"),
    facets,
    reject,
  });
}
