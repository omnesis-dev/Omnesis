// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { PERSON_IDENTIFIER_KINDS, PERSON_ROLES, type PersonIdentifierKind } from "@omnesis/types";
import { z } from "zod";

// Never derive identity from a name or a mention in free text. This is a
// claim made by the source (e.g. a mail header), not proof of authenticity.
const roleSchema = z.enum([...PERSON_ROLES, "item_author"]).exclude(["mentioned"]);
const kind = z.enum(PERSON_IDENTIFIER_KINDS);
export const bindingSchema = z
  .object({
    role: roleSchema,
    kind,
    sourceId: z.string().trim().min(1).max(320).optional(),
    value: z.string().min(1).max(320).optional(),
  })
  .strict();
export const bindingTokenSchema = z
  .object({ role: roleSchema, kind, token: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
export type Binding = z.infer<typeof bindingSchema>;
export type BindingToken = z.infer<typeof bindingTokenSchema>;

/** Exact address matching. No inferred country, display name, domain aliases or plus stripping. */
export function canonicalHandle(kind: PersonIdentifierKind, value: string): string | undefined {
  if (value.length > 320) return undefined;
  const clean = value.trim();
  switch (kind) {
    case "email":
      return /^[^\s@<>]+@[^\s@<>]+$/.test(clean) ? clean.toLowerCase() : undefined;
    case "phone":
      return /^\+[1-9]\d{1,14}$/.test(clean) ? clean : undefined;
    case "lid":
      return clean && !/\s/.test(clean) ? clean : undefined;
    default:
      return assertNever(kind);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unknown identifier kind: ${String(value)}`);
}

// Stable across replay. Platform handles have meaning only in their own
// account. These equality keys are pseudonymous and still sensitive.
function token(kind: PersonIdentifierKind, value: string, sourceId: string): string {
  return createHash("sha256")
    .update(JSON.stringify([kind, kind === "lid" ? sourceId : "", value]))
    .digest("hex");
}

const legacy = { email: "emails", phone: "phones", lid: "lids" } as const;

/**
 * Require one holder of the role and one unambiguous handle of its kind.
 * A group message with multiple recipients must not arbitrarily choose a
 * winner. Collapse repetitions within the same mention (both wire formats).
 * Output size is bounded by the product of declared roles and kinds.
 */
export function bindingTokens(
  sourceId: string,
  mentions: unknown,
  itemAuthor = false,
): BindingToken[] {
  if (!Array.isArray(mentions)) return [];
  const holders = new Map<Binding["role"], Record<string, unknown> | null>();
  for (const mention of mentions) {
    if (!mention || typeof mention !== "object") continue;
    const entry = mention as Record<string, unknown>;
    const name = itemAuthor ? "item_author" : entry.role;
    if (
      typeof name !== "string" ||
      !Object.hasOwn(roleSchema.enum, name) ||
      (!itemAuthor && name === "item_author")
    )
      continue;
    const key = name as Binding["role"];
    holders.set(key, holders.has(key) ? null : entry);
  }
  const result: BindingToken[] = [];
  // Use declaration order. Reordering source metadata must not create
  // a different event hash for the same set of bindings.
  for (const role of roleSchema.options) {
    const holder = holders.get(role);
    if (
      !holder ||
      (holder.kind !== undefined && holder.kind !== "person") ||
      (holder.allowPersonCreation !== undefined && holder.allowPersonCreation !== true)
    )
      continue;
    for (const kind of PERSON_IDENTIFIER_KINDS) {
      const handles = new Set<string | undefined>();
      const values = holder[legacy[kind]];
      if (Array.isArray(values)) {
        for (const value of values) {
          handles.add(typeof value === "string" ? canonicalHandle(kind, value) : undefined);
          if (handles.size > 1) break;
        }
      }
      if (Array.isArray(holder.identifiers)) {
        for (const id of holder.identifiers) {
          if (id?.kind === kind)
            handles.add(typeof id.value === "string" ? canonicalHandle(kind, id.value) : undefined);
          if (handles.size > 1) break;
        }
      }
      const [value] = handles;
      if (handles.size === 1 && value)
        result.push({ role, kind, token: token(kind, value, sourceId) });
    }
  }
  return result;
}

export function resolveBinding(
  bind: Binding,
  bindings: readonly BindingToken[] | undefined,
  sourceId: string,
): string | undefined {
  if (bind.kind === "lid" && bind.value !== undefined && bind.sourceId !== sourceId)
    return undefined;
  const candidates = bindings?.filter(
    (entry) => entry.kind === bind.kind && entry.role === bind.role,
  );
  if (candidates?.length !== 1) return undefined;
  const actual = candidates[0]!.token;
  if (bind.value === undefined) return actual;
  const wanted = canonicalHandle(bind.kind, bind.value);
  return wanted && token(bind.kind, wanted, sourceId) === actual ? actual : undefined;
}
