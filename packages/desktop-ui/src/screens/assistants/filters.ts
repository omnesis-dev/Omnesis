// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { pathPart, query } from "../../library/api.js";
import { pause } from "../../library/signals.js";
import { identifier, scopeRef, type Identifier, type ScopePolicy } from "./filter-policy.js";
import type { Library } from "../../library/library.js";

const noun = z.looseObject({ one: z.string(), many: z.string() });
const fieldState = z.looseObject({
  status: z.string(),
  text: z.string().nullish(),
  processed: z.number().nullish(),
  total: z.number().nullish(),
});
export const filterField = z.looseObject({
  field: z.string(),
  capability: z.string(),
  noun: noun.nullish(),
  levels: z.array(noun).nullish(),
  picker: z.string().nullish(),
  scope: z.string().nullish(),
  identifiers: z.array(z.string()).nullish(),
  insideText: z.string().nullish(),
  state: fieldState.nullish(),
});
export type FilterField = z.infer<typeof filterField>;

const filterEditor = z.looseObject({
  sourceId: z.string(),
  connected: z.boolean().nullish(),
  profileText: z.string().nullish(),
  showDeviceLevel: z.boolean().nullish(),
  retryAfterMs: z.number().nullish(),
  resync: z.looseObject({ state: z.string().nullish(), text: z.string().nullish() }).nullish(),
  fields: z.array(filterField).default([]),
});
export type FilterEditor = z.infer<typeof filterEditor>;

const filterOption = z.looseObject({
  ref: scopeRef,
  label: z.string(),
  shortLabel: z.string().nullish(),
  path: z.array(z.string()).nullish(),
  count: z.number().nullish(),
  hasChildren: z.boolean().nullish(),
  depth: z.number().nullish(),
  relatedRefs: z.array(scopeRef).nullish(),
});
export type FilterOption = z.infer<typeof filterOption>;

const optionsPage = z.looseObject({
  sourceId: z.string(),
  items: z.array(filterOption),
  nextCursor: z.string().nullish(),
  /** Some counts are still being worked out. */
  retryAfterMs: z.number().nullish(),
});
export type OptionsPage = z.infer<typeof optionsPage>;

const previewItem = z.looseObject({
  ref: scopeRef,
  label: z.string().nullish(),
  count: z.number().nullish(),
  missing: z.boolean().nullish(),
  /** Saved addresses the library can’t check, which hide the whole account until they are gone. */
  unreadableIdentifiers: z.array(z.string()).nullish(),
});
const pendingPreview = z.looseObject({
  status: z.literal("pending"),
  retryAfterMs: z.number().nullish(),
});
const readyPreview = z.looseObject({
  sourceId: z.string(),
  visible: z.number().nullish(),
  hidden: z.number().nullish(),
  tooOld: z.number().nullish(),
  unmatched: z.number().nullish(),
  needsRepair: z.boolean().nullish(),
  rereadLimit: z.string().nullish(),
  items: z.array(previewItem).default([]),
});
export type FilterPreview = z.infer<typeof readyPreview>;

const uncheckedPage = z.looseObject({
  items: z.array(
    z.looseObject({ id: z.string(), title: z.string().nullish(), reason: z.string().nullish() }),
  ),
  nextCursor: z.string().nullish(),
});
export type UncheckedPage = z.infer<typeof uncheckedPage>;

const checkedIdentifier = z.union([
  z.looseObject({ identifier }),
  z.looseObject({ error: z.string() }),
]);

const POLL_MS = 2_000;

const base = (sourceId: string): string => `/admin/access/source-filters/${pathPart(sourceId)}`;

export async function readFilterEditor(library: Library, sourceId: string): Promise<FilterEditor> {
  const editor = await library.api.json("GET", base(sourceId), filterEditor);
  return sameSource(editor, sourceId);
}

export interface OptionsRequest {
  readonly field: string;
  readonly q?: string;
  readonly parentId?: string;
  readonly device?: string;
  readonly cursor?: string;
}

export async function readFilterOptions(
  library: Library,
  sourceId: string,
  request: OptionsRequest,
  signal: AbortSignal,
): Promise<OptionsPage> {
  const asked = query({ ...request, includeRelatedRefs: true });
  const page = await library.api.json("GET", `${base(sourceId)}/options${asked}`, optionsPage, {
    signal,
  });
  return sameSource(page, sourceId);
}

/** What a filter would share, once the library has counted it. */
export async function previewFilter(
  library: Library,
  policy: ScopePolicy,
  signal: AbortSignal,
): Promise<FilterPreview> {
  for (;;) {
    const answer = await library.api.json(
      "POST",
      `${base(policy.sourceId)}/preview`,
      z.union([pendingPreview, readyPreview]),
      { body: { policy }, signal },
    );
    if ("items" in answer) return sameSource(answer as FilterPreview, policy.sourceId);
    await pause(Math.max(250, Number(answer.retryAfterMs) || POLL_MS), signal);
  }
}

export const readUnchecked = (
  library: Library,
  policy: ScopePolicy,
  after?: string,
): Promise<UncheckedPage> =>
  library.api.json("POST", `${base(policy.sourceId)}/unchecked`, uncheckedPage, {
    body: { policy, ...(after === undefined ? {} : { after }) },
  });

/** Reads a typed address the way the library spells it, or says why it cannot be one. */
export async function checkIdentifier(
  library: Library,
  type: string,
  value: string,
): Promise<{ readonly identifier: Identifier } | { readonly error: string }> {
  const answer = await library.owner.json(
    "POST",
    "/admin/access/source-filters/identifiers",
    checkedIdentifier,
    { body: { type, value } },
  );
  return "identifier" in answer
    ? { identifier: answer.identifier as Identifier }
    : { error: answer.error };
}

/** Reads a source again where it is, to learn what its filters need. */
export const resyncForFilters = (library: Library, sourceId: string): Promise<void> =>
  library.api.send("POST", `/admin/sources/${pathPart(sourceId)}/resync`, {
    body: { mode: "in-place" },
  });

function sameSource<T extends { sourceId: string }>(answer: T, sourceId: string): T {
  if (answer.sourceId !== sourceId) throw new Error("The library answered about another source.");
  return answer;
}

export const nounOf = (field: FilterField, many = false, depth?: number | null): string => {
  const level =
    field.levels?.length && depth != null
      ? field.levels[Math.min(depth, field.levels.length - 1)]
      : undefined;
  const { one, many: several } = level ?? field.noun ?? { one: "item", many: "items" };
  return many ? several : one;
};
