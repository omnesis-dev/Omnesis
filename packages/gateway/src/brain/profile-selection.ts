// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { BRAIN_DEFAULTS } from "./config.js";
import { cueTerms } from "./knowledge/cue-index.js";
import {
  DEFAULT_SELF_MEMORY_MAX_ANNOTATIONS,
  renderSelfMemoryBlock,
  type PersonAnnotationRow,
} from "./storage/person-annotations.js";

export interface ProfileContext {
  /** Text stays local. Only terms matched against an already authorized prior are used. */
  query?: string;
  documentIds?: readonly string[];
  budget?: { maxFacts: number; maxCharacters: number };
  excludedSources?: readonly string[];
  now?: number;
}

/**
 * Working memory is a view, never another copy of a claim. Reserve room for
 * topical evidence and use a small, varied set of directly supported facts
 * across turns. A query match changes rank only, never authority. Keep whole
 * rendered lines so truncation cannot separate a claim from its provenance.
 */
export function selectProfile(
  rows: readonly PersonAnnotationRow[],
  context: ProfileContext,
  secondaryMatches?: ReadonlySet<string>,
) {
  const { maxFacts, maxCharacters } = context.budget ?? BRAIN_DEFAULTS.annotations.personProfile;
  const terms = new Set(cueTerms(context.query ?? ""));
  const documents = new Set(context.documentIds);
  const candidates = rows.map((row) => {
    const matches = terms.size
      ? cueTerms(`${row.claimType} ${row.claimText}`).filter((term) => terms.has(term)).length
      : 0;
    const directlyLinked =
      documents.has(row.evidenceDocId) || secondaryMatches?.has(row.id) === true;
    return { row, matches, directlyLinked };
  });
  const selected: PersonAnnotationRow[] = [];
  const seen = new Set<string>();
  const parts: string[] = [];
  let length = 0;
  function add(row: PersonAnnotationRow, heading: string) {
    const key = row.claimText.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
    if (!key || seen.has(key) || selected.length >= maxFacts) return false;
    const line =
      (parts.length ? "\n" : "") + (heading ? heading + "\n" : "") + renderSelfMemoryBlock([row]);
    if (length + line.length > maxCharacters) return false;
    seen.add(key);
    selected.push(row);
    parts.push(line);
    length += line.length;
    return true;
  }
  // Keep at most one standing example per kind. Evidence-linked or matching
  // facts always qualify for the context tier, including other facts of that kind.
  const types = new Set<string>();
  const anchors = candidates
    // A focused read widens the topical pool only. A question unrelated
    // to this profile must not surface an extra standing fact.
    .slice(0, DEFAULT_SELF_MEMORY_MAX_ANNOTATIONS)
    .filter((c) => c.row.claimBasis === "quoted" && !c.matches && !c.directlyLinked)
    .sort((a, b) => b.row.confidence - a.row.confidence);
  const topical = candidates
    .filter((c) => c.matches || c.directlyLinked)
    .sort(
      (a, b) =>
        Number(b.directlyLinked) - Number(a.directlyLinked) ||
        b.matches - a.matches ||
        b.row.confidence - a.row.confidence,
    );
  // Admit the strongest contextual match before filling the standing layer.
  let heading = "Relevant to this turn (selection only):";
  for (const { row } of topical) {
    if (add(row, heading)) heading = "";
    if (selected.length >= maxFacts) break;
  }
  const anchorLimit = Math.ceil(Math.sqrt(maxFacts));
  for (const { row } of anchors) {
    if (types.size >= anchorLimit || selected.length >= maxFacts) break;
    const kind = row.claimType.toLowerCase();
    if (!types.has(kind) && add(row, types.size ? "" : "Profile highlights (partial):"))
      types.add(kind);
  }
  return { annotations: selected, selfMemory: parts.join("") };
}
