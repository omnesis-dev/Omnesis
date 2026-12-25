// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

const identifierTypes = ["phone", "email", "domain"] as const;
export const identifier = z.object({ type: z.enum(identifierTypes), value: z.string() });
export type Identifier = z.infer<typeof identifier>;

/** One entry of a filter: a person by their addresses, or an item of one of the source's lists. */
export const scopeRef = z.union([
  z.strictObject({
    capability: z.literal("person"),
    label: z.string(),
    identifiers: z.array(identifier),
  }),
  z.strictObject({
    capability: z.enum(["membership", "tree"]),
    field: z.string(),
    id: z.string(),
    device: z.string().optional(),
  }),
]);
export type ScopeRef = z.infer<typeof scopeRef>;

/** A filter of the only shape the pages here can show and change. */
const editable = z.strictObject({
  sourceId: z.string(),
  audience: z.strictObject({ accessLevel: z.string(), capability: z.string() }),
  rules: z.tuple([z.strictObject({ action: z.enum(["share", "hide"]), match: z.array(scopeRef) })]),
  otherwise: z.enum(["share", "hide"]),
});

/** What one account shares with a level. Newer libraries may hold filters no page here can draw. */
export interface ScopePolicy {
  readonly sourceId: string;
  readonly audience?: { readonly accessLevel: string; readonly capability: string } | undefined;
  readonly rules: readonly { readonly action: string; readonly match?: readonly ScopeRef[] }[];
  readonly otherwise?: unknown;
}

/** "only" shares the matching content; "except" shares everything else. */
export type FilterMode = "only" | "except";
const MAX_ENTRIES = 256;

export function isEditable(policy: ScopePolicy): boolean {
  const read = editable.safeParse(policy);
  if (!read.success) return false;
  const [{ action }] = read.data.rules;
  return read.data.otherwise === (action === "share" ? "hide" : "share");
}

export const newPolicyFilter = (
  sourceId: string,
  capability: string,
  accessLevel: string,
  mode: FilterMode = "only",
  match: readonly ScopeRef[] = [],
): ScopePolicy => ({
  sourceId,
  audience: { accessLevel, capability },
  rules: [{ action: mode === "only" ? "share" : "hide", match }],
  otherwise: mode === "only" ? "hide" : "share",
});

export const modeOf = (policy: ScopePolicy): FilterMode =>
  policy.rules[0]?.action === "hide" ? "except" : "only";

export const entriesOf = (policy: ScopePolicy): readonly ScopeRef[] => policy.rules[0]?.match ?? [];

const addresses = (ref: Extract<ScopeRef, { capability: "person" }>): string[] =>
  [...new Set(ref.identifiers.map(({ type, value }) => JSON.stringify([type, value])))].sort();

/** What an entry stands for. A person is their addresses: the name beside them only describes it. */
export const refKey = (ref: ScopeRef): string =>
  ref.capability === "person"
    ? JSON.stringify(["person", addresses(ref)])
    : JSON.stringify([ref.field, ref.device ?? "", ref.id]);

export function toggleRef(entries: readonly ScopeRef[], ref: ScopeRef): ScopeRef[] {
  const key = refKey(ref);
  const others = entries.filter((entry) => refKey(entry) !== key);
  return others.length === entries.length ? [...entries, ref] : others;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  return Object.fromEntries(
    entries
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([key, item]) => [key, canonical(item)]),
  );
}

/** What a filter does, the same for two that differ only in order or in how a person is called. */
export function policyIntent(policy: ScopePolicy): string {
  const rules = policy.rules.map((rule) => ({
    ...rule,
    ...(isEditable({ ...policy, audience: { accessLevel: "", capability: "" } }) && rule.match
      ? { match: [...new Set(rule.match.map(refKey))].sort() }
      : {}),
  }));
  return JSON.stringify(canonical({ ...policy, rules }));
}

/** Why the filter cannot be applied yet, or nothing. */
export function entriesProblem(entries: readonly ScopeRef[]): string | undefined {
  if (entries.length === 0) return "Choose at least one item.";
  const count = entries.reduce(
    (sum, ref) => sum + (ref.capability === "person" ? ref.identifiers.length : 1),
    0,
  );
  return count > MAX_ENTRIES ? `A filter can hold at most ${MAX_ENTRIES} items.` : undefined;
}
