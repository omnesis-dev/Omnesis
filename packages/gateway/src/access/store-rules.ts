// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as z from "zod/v4";
import { DEFAULT_PRIVACY_POLICY_FAMILY_ID } from "@omnesis/types/privacy";
import { sourceTypeOf, type FilterRef, type SourceFilter } from "@omnesis/types";
import { labFeatureEnabled } from "../lab/store.js";
import { isScopeQuarantined } from "./scope-quarantine.js";

import { filterFieldsFor } from "./filter-fields.js";
import { filterSourceName, readSourceFilterReadiness } from "./filter-readiness.js";
import { FILTER_PEOPLE_FIELD } from "./filter-sql.js";
import { filterFieldStateText } from "./filter-wording.js";
import {
  SOURCE_FILTER_MAX_ENTRIES,
  canonicalSourceFilters,
  parseSourceFilter,
  sourceFilterSchema,
} from "./scope-policy.js";
import { readScopeState } from "./scope-policy-store.js";
import { conservativeSources } from "./scope-legacy-boundary.js";
import type { Db } from "../data/types.js";
import type {
  AccessCapability,
  AccessGrantCapability,
  AccessGrantRule,
  AccessGrantRuleInput,
  McpElicitationMode,
  WatchApprovalMode,
} from "./types.js";

/**
 * Access rules: the shape grants and levels store, how supplied rules are
 * normalized and checked against what they name, and how stored rows are read
 * back. Grants and levels keep identical capability rows, so every reader and
 * writer of either goes through here.
 */

/** Rules as the writers store and compare them: no derived policy fields. */
export type StoredGrantRules = Array<
  Omit<AccessGrantCapability, "privacyPolicy" | "policyRevision">
>;

const sourcesSchema = z
  .strictObject({
    mode: z.enum(["all", "allowlist", "denylist"]),
    sourceIds: z.array(z.string().min(1).max(512)).max(256),
  })
  .refine((value) => value.mode !== "allowlist" || value.sourceIds.length > 0);

/** The values an Answer rule's `watches` option takes. */
export const WATCH_APPROVAL_MODES = [
  "off",
  "policy",
  "ask",
] as const satisfies readonly WatchApprovalMode[];

/** The values an Answer rule's `mcpElicitation` option takes. */
export const MCP_ELICITATION_MODES = [
  "disabled",
  "link",
  "form",
] as const satisfies readonly McpElicitationMode[];

/** What an Answer rule asks with when nobody chose otherwise, and what every other rule carries. */
export const DEFAULT_MCP_ELICITATION: McpElicitationMode = "form";

/** A rule's in-chat approval option; absent, or any rule but Answer, is the default. */
export function ruleMcpElicitation(rule: {
  capability: string;
  mcpElicitation?: McpElicitationMode;
}): McpElicitationMode {
  return rule.capability === "answer"
    ? (rule.mcpElicitation ?? DEFAULT_MCP_ELICITATION)
    : DEFAULT_MCP_ELICITATION;
}

/**
 * Why an Answer rule that keeps watches but does not read every source is
 * refused. A connection learns what a watch saw only by asking Answer about
 * the firing, and a firing's evidence cannot yet be narrowed to a source
 * allowlist, so watches need Answer that may read every source.
 */
export const WATCHES_NEED_ANSWER_MESSAGE =
  "Watches needs Answer over every source: the agent learns what a watch saw only by asking Answer.";

/** A rule's watches option; absent, or any rule but Answer, is `off`. */
export function ruleWatches(rule: {
  capability: string;
  watches?: WatchApprovalMode;
}): WatchApprovalMode {
  return rule.capability === "answer" ? (rule.watches ?? "off") : "off";
}

/**
 * Whether rules in the wire shape turn watches on for an Answer rule that does
 * not read every source. A source filter narrows what Answer reads as much as
 * leaving a source out does, so a filtered Answer rule does not either.
 */
export function watchesLackAnswerOverEverySource(
  rules: ReadonlyArray<{
    capability: string;
    sources: { mode: string; sourceIds: readonly string[] };
    scopePolicies?: readonly unknown[];
    watches?: WatchApprovalMode;
  }>,
): boolean {
  const answer = rules.find((rule) => rule.capability === "answer");
  if (!answer || ruleWatches(answer) === "off") return false;
  // An empty denylist is stored as "all".
  const everySource =
    answer.sources.mode === "all" ||
    (answer.sources.mode === "denylist" && answer.sources.sourceIds.length === 0);
  return !everySource || (answer.scopePolicies?.length ?? 0) > 0;
}

/**
 * Whether `rules` would newly turn watches on while Omnesis Lab's Watches is
 * off. Watches is a Lab feature, so a rule set may only turn it on while the
 * feature is on; rules that already had it on — `held`, what the level or
 * grant carries today — keep it, so an existing holder can still be edited
 * and can turn it off.
 */
export function addsWatchesWhileLabOff(
  db: Db,
  rules: ReadonlyArray<{ capability: string; watches?: WatchApprovalMode }>,
  held: ReadonlyArray<{ capability: string; watches?: WatchApprovalMode }>,
): boolean {
  if (!rules.some((rule) => ruleWatches(rule) !== "off")) return false;
  if (held.some((rule) => ruleWatches(rule) !== "off")) return false;
  return !labFeatureEnabled(db, "watches");
}

/** Notes names no sources: it does not read the corpus. */
const noSourcesSchema = z.strictObject({
  mode: z.literal("all"),
  sourceIds: z.array(z.string()).length(0),
});
const scopeFields = {
  filterRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  scopePolicies: z.array(sourceFilterSchema).max(SOURCE_FILTER_MAX_ENTRIES).optional(),
};
const grantRuleSchema = z.discriminatedUnion("capability", [
  z.strictObject({ capability: z.literal("direct"), sources: sourcesSchema, ...scopeFields }),
  z.strictObject({ capability: z.literal("notes"), sources: noSourcesSchema }),
  z.strictObject({
    ...scopeFields,
    capability: z.literal("answer"),
    sources: sourcesSchema,
    release: z.discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("reviewed"), policyFamilyId: z.string().uuid() }),
      z.strictObject({ mode: z.literal("unreviewed") }),
    ]),
    watches: z.enum(WATCH_APPROVAL_MODES).optional(),
    mcpElicitation: z.enum(MCP_ELICITATION_MODES).optional(),
  }),
]);
export const grantRulesSchema = z
  .array(grantRuleSchema)
  .min(1)
  .max(3)
  .refine((rules) => new Set(rules.map((rule) => rule.capability)).size === rules.length)
  .refine((rules) => !watchesLackAnswerOverEverySource(rules), {
    message: WATCHES_NEED_ANSWER_MESSAGE,
  });

export function getGrantCapabilities(db: Db, grantId: string): AccessGrantCapability[] {
  return readCapabilities(db, "access_grant_capabilities", "grant_id", grantId);
}

export function getLevelCapabilities(db: Db, levelId: string): AccessGrantCapability[] {
  return readCapabilities(db, "access_level_capabilities", "level_id", levelId);
}

/**
 * A level's rules read from its rows alone, without the policy state
 * `getLevelCapabilities` joins in, so a level whose reviewed policy has no
 * current revision still yields the rules it holds. Empty only for a level
 * with no rows, or a row no rule can describe.
 */
export function readLevelRuleInputs(db: Db, levelId: string): AccessGrantRuleInput[] {
  const rows = db
    .prepare<[string], CapabilityRow>(
      `SELECT capability, source_mode, source_ids, release_mode, policy_family_id, watches,
              mcp_elicitation
         FROM access_level_capabilities WHERE level_id = ? ORDER BY capability`,
    )
    .all(levelId);
  const rules: AccessGrantRuleInput[] = [];
  for (const row of rows) {
    const scope = readScopeState(db, "level", levelId, row.capability);
    if (isScopeQuarantined(db, "level", levelId, row.capability)) {
      row.source_mode = "allowlist";
      row.source_ids = "[]";
    } else if (scope?.scopePolicies.length) {
      row.source_mode = scope.sourceMode;
      row.source_ids = JSON.stringify(scope.sourceIds);
    }
    const sourceIds = parseStringArray(row.source_ids);
    if (
      sourceIds === null ||
      !validStoredRule(
        row.capability,
        row.source_mode,
        sourceIds,
        row.release_mode,
        row.policy_family_id,
        row.watches,
        row.mcp_elicitation,
      )
    ) {
      return [];
    }
    rules.push(
      capabilityToRule({
        capability: row.capability,
        ...(scope ?? {}),
        sourceMode: row.source_mode,
        sourceIds,
        releaseMode: row.release_mode,
        policyFamilyId: row.policy_family_id,
        policyRevision: null,
        watches: row.watches,
        mcpElicitation: row.mcp_elicitation,
        privacyPolicy: null,
      }),
    );
  }
  return rules;
}

/** Capabilities in the shape the writers store and compare: no derived policy fields. */
export function storedRuleShape(capabilities: readonly AccessGrantCapability[]): StoredGrantRules {
  return capabilities.map(({ privacyPolicy: _legacy, policyRevision: _revision, ...rule }) => rule);
}

export function capabilityToRule(capability: AccessGrantCapability): AccessGrantRuleInput {
  const sources = { mode: capability.sourceMode, sourceIds: capability.sourceIds };
  const scopes =
    capability.filterRevision || capability.scopePolicies?.length
      ? {
          filterRevision: capability.filterRevision ?? 0,
          scopePolicies: capability.scopePolicies ?? [],
        }
      : {};
  if (capability.capability !== "answer")
    return { capability: capability.capability, sources, ...scopes };
  // `watches` is written only when on, and `mcpElicitation` only when not the
  // default, so a rule without either reads back as it was written.
  const watches = capability.watches === "off" ? {} : { watches: capability.watches };
  const elicitation =
    capability.mcpElicitation === DEFAULT_MCP_ELICITATION
      ? {}
      : { mcpElicitation: capability.mcpElicitation };
  return capability.releaseMode === "reviewed" && capability.policyFamilyId
    ? {
        capability: "answer",
        ...scopes,
        sources,
        release: { mode: "reviewed", policyFamilyId: capability.policyFamilyId },
        ...watches,
        ...elicitation,
      }
    : {
        capability: "answer",
        ...scopes,
        sources,
        release: { mode: "unreviewed" },
        ...watches,
        ...elicitation,
      };
}

/**
 * A capability as a response carries it. Without filters it is exactly the
 * rule a request would send. With filters, `sources` is the conservative
 * boundary, so a client that copies `sources` and drops the filter it does not
 * know cannot grant the filtered source whole, and `scopeSources` is the real one.
 */
export function capabilityToWireRule(capability: AccessGrantCapability): AccessGrantRule {
  const rule = capabilityToRule(capability);
  if (!capability.scopePolicies?.length) return rule;
  const conservative = conservativeSources({
    sourceMode: capability.sourceMode,
    sourceIds: capability.sourceIds,
    scopePolicies: capability.scopePolicies,
  });
  return {
    ...rule,
    sources: { mode: conservative.sourceMode, sourceIds: conservative.sourceIds },
    scopeSources: rule.sources,
  };
}

interface CapabilityRow {
  capability: AccessCapability;
  source_mode: "all" | "allowlist" | "denylist";
  source_ids: string;
  release_mode: "reviewed" | "unreviewed" | null;
  policy_family_id: string | null;
  watches: WatchApprovalMode;
  mcp_elicitation: McpElicitationMode;
}

function readCapabilities(
  db: Db,
  table: "access_grant_capabilities" | "access_level_capabilities",
  keyColumn: "grant_id" | "level_id",
  id: string,
): AccessGrantCapability[] {
  const rows = db
    .prepare<[string], CapabilityRow & { policy_revision: string | null }>(
      `SELECT c.capability, c.source_mode, c.source_ids, c.release_mode, c.policy_family_id,
              c.watches, c.mcp_elicitation, s.revision AS policy_revision
       FROM ${table} c
       LEFT JOIN privacy_policy_state s ON s.family_id = c.policy_family_id
       WHERE c.${keyColumn} = ? ORDER BY c.capability`,
    )
    .all(id);
  const capabilities: AccessGrantCapability[] = [];
  for (const row of rows) {
    const scope = readScopeState(
      db,
      table === "access_grant_capabilities" ? "grant" : "level",
      id,
      row.capability,
    );
    if (
      isScopeQuarantined(
        db,
        table === "access_grant_capabilities" ? "grant" : "level",
        id,
        row.capability,
      )
    ) {
      row.source_mode = "allowlist";
      row.source_ids = "[]";
    } else if (scope?.scopePolicies.length) {
      row.source_mode = scope.sourceMode;
      row.source_ids = JSON.stringify(scope.sourceIds);
    }
    const sourceIds = parseStringArray(row.source_ids);
    if (
      sourceIds === null ||
      !validStoredRule(
        row.capability,
        row.source_mode,
        sourceIds,
        row.release_mode,
        row.policy_family_id,
        row.watches,
        row.mcp_elicitation,
      ) ||
      (row.release_mode === "reviewed" && row.policy_revision === null)
    ) {
      return [];
    }
    capabilities.push({
      capability: row.capability,
      ...(scope ?? {}),
      sourceMode: row.source_mode,
      sourceIds,
      releaseMode: row.release_mode,
      policyFamilyId: row.policy_family_id,
      policyRevision: row.policy_revision,
      watches: row.watches,
      mcpElicitation: row.mcp_elicitation,
      privacyPolicy:
        row.capability === "answer" && row.release_mode === "reviewed"
          ? row.policy_family_id === DEFAULT_PRIVACY_POLICY_FAMILY_ID
            ? "default"
            : row.policy_family_id
          : null,
    });
  }
  return capabilities;
}

export function normalizeGrantRules(
  suppliedRules: readonly AccessGrantRuleInput[],
): StoredGrantRules {
  const raw = suppliedRules;
  const parsed = grantRulesSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues.some((issue) => issue.message === WATCHES_NEED_ANSWER_MESSAGE)
        ? WATCHES_NEED_ANSWER_MESSAGE
        : "Invalid access grant rules.",
    );
  }
  const rules = parsed.data.map((rule) => {
    const sourceIds = [...new Set(rule.sources.sourceIds)].sort();
    return {
      capability: rule.capability,
      ...("filterRevision" in rule && rule.filterRevision !== undefined
        ? { filterRevision: rule.filterRevision }
        : {}),
      ...("scopePolicies" in rule && rule.scopePolicies !== undefined
        ? { scopePolicies: canonicalSourceFilters(rule.scopePolicies) }
        : {}),
      sourceMode:
        rule.sources.mode === "denylist" && sourceIds.length === 0
          ? ("all" as const)
          : rule.sources.mode,
      sourceIds,
      releaseMode: rule.capability === "answer" ? rule.release.mode : null,
      policyFamilyId:
        rule.capability === "answer" && rule.release.mode === "reviewed"
          ? rule.release.policyFamilyId
          : null,
      watches: ruleWatches(rule),
      mcpElicitation: ruleMcpElicitation(rule),
    };
  });
  if (
    rules.some(
      (rule) =>
        rule.sourceIds.length !==
          raw.find((candidate) => candidate.capability === rule.capability)!.sources.sourceIds
            .length ||
        !validStoredRule(
          rule.capability,
          rule.sourceMode,
          rule.sourceIds,
          rule.releaseMode,
          rule.policyFamilyId,
          rule.watches,
          rule.mcpElicitation,
        ),
    )
  ) {
    throw new Error("Invalid access grant rules.");
  }
  return rules.sort((left, right) => left.capability.localeCompare(right.capability));
}

/** The rules a stored capability list from before tagged release modes stands for. */
export function legacyGrantRules(
  capabilities: readonly AccessCapability[],
): AccessGrantRuleInput[] {
  return [...new Set(capabilities)].sort().map((capability) => ({
    ...(capability === "answer"
      ? {
          capability: "answer" as const,
          sources: { mode: "all" as const, sourceIds: [] },
          release: {
            mode: "reviewed" as const,
            policyFamilyId: DEFAULT_PRIVACY_POLICY_FAMILY_ID,
          },
        }
      : {
          capability,
          sources: { mode: "all" as const, sourceIds: [] },
        }),
  }));
}

/**
 * `retainedSourceIds` and `retainedPolicies` are what the rule's owner already
 * holds. A source it keeps naming may have gone, and a filter it keeps exactly
 * as saved is not checked against its source again: the source may have been
 * removed or be preparing its facts once more, and enforcement fails closed on
 * both, so neither is a reason to refuse an edit that leaves the filter alone.
 */
export function validateGrantRuleReferences(
  db: Db,
  rules: Readonly<StoredGrantRules>,
  retainedSourceIds: ReadonlySet<string> = new Set(),
  retainedPolicies: readonly SourceFilter[] = [],
): void {
  const retained = new Set(retainedPolicies.map((policy) => JSON.stringify(policy)));
  for (const rule of rules) {
    const policies = rule.scopePolicies ?? [];
    if (new Set(policies.map((policy) => policy.sourceId)).size !== policies.length) {
      throw new Error("Only one filter is allowed per source and capability.");
    }
    for (const policy of policies) {
      const listed = rule.sourceIds.includes(policy.sourceId);
      if (
        (rule.sourceMode === "allowlist" && !listed) ||
        (rule.sourceMode === "denylist" && listed)
      ) {
        throw new Error("A filter must belong to a granted source.");
      }
      if (policy.audience.capability !== rule.capability) {
        throw new Error("Invalid filter capability.");
      }
      if (retained.has(JSON.stringify(policy))) continue;
      const source = db
        .prepare<[string], { type: string }>("SELECT type FROM sources WHERE id = ?")
        .get(policy.sourceId);
      if (!source) throw new Error("Invalid filter source.");
      parseSourceFilter(policy, filterFieldsFor(db, source.type));
      assertFilterEntriesReady(db, policy.sourceId, policy.rules[0].match, retainedPolicies);
    }
    if (rule.policyFamilyId) {
      const family = db
        .prepare<[string], { present: number }>(
          "SELECT 1 AS present FROM privacy_policy_families WHERE id = ? AND archived_at IS NULL",
        )
        .get(rule.policyFamilyId);
      if (!family) throw new Error("Invalid privacy policy family.");
    }
    for (const sourceId of rule.sourceIds) {
      const source = db
        .prepare<[string], { present: number }>("SELECT 1 AS present FROM sources WHERE id = ?")
        .get(sourceId);
      if (!source && !retainedSourceIds.has(sourceId)) throw new Error("Invalid source rule.");
    }
    if (rule.capability !== "notes" && !readsAnySource(db, rule, retainedSourceIds)) {
      throw new Error("The rule allows no connected source.");
    }
  }
}

/**
 * Whether a read rule allows at least one source: one connected now, or one
 * the rule keeps naming while it is temporarily unavailable. A rule that
 * names every source away, such as a denylist of all of them, would approve a
 * connection that can read nothing, so it is refused.
 */
function readsAnySource(
  db: Db,
  rule: Readonly<StoredGrantRules[number]>,
  retainedSourceIds: ReadonlySet<string>,
): boolean {
  if (rule.sourceMode === "all") return true;
  const connected = db
    .prepare<[], { id: string }>("SELECT id FROM sources")
    .all()
    .map((row) => row.id);
  const listed = new Set(rule.sourceIds);
  if (rule.sourceMode === "allowlist") {
    return (
      rule.sourceIds.some((id) => retainedSourceIds.has(id)) ||
      connected.some((id) => listed.has(id))
    );
  }
  return connected.some((id) => !listed.has(id));
}

function validStoredRule(
  capability: AccessCapability,
  sourceMode: "all" | "allowlist" | "denylist",
  sourceIds: readonly string[],
  releaseMode: "reviewed" | "unreviewed" | null,
  policyFamilyId: string | null,
  watches: WatchApprovalMode,
  mcpElicitation: McpElicitationMode,
): boolean {
  if (sourceMode === "all" && sourceIds.length !== 0) return false;
  if (!(WATCH_APPROVAL_MODES as readonly string[]).includes(watches)) return false;
  if (capability !== "answer" && watches !== "off") return false;
  if (!(MCP_ELICITATION_MODES as readonly string[]).includes(mcpElicitation)) return false;
  if (capability !== "answer" && mcpElicitation !== DEFAULT_MCP_ELICITATION) return false;
  if (capability === "notes")
    return (
      sourceMode === "all" &&
      sourceIds.length === 0 &&
      releaseMode === null &&
      policyFamilyId === null
    );
  if (capability === "direct") return releaseMode === null && policyFamilyId === null;
  return (
    (releaseMode === "reviewed" && policyFamilyId !== null) ||
    (releaseMode === "unreviewed" && policyFamilyId === null)
  );
}

export function parseStringArray(json: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.every((value) => typeof value === "string")
      ? parsed
      : null;
  } catch {
    return null;
  }
}

/**
 * A filter entry refused for a reason the owner can act on. Its message is
 * the sentence the editor shows for the field, and the level routes return
 * it with the refusal.
 */
export class FilterEntryRefusedError extends Error {}

/**
 * Refuse a new filter entry on a field the account cannot filter on yet: its
 * records were not all read by a build that writes the field, a host must be
 * updated, or the field's list has not arrived. An entry the owner already
 * holds stays, whatever the field's state; records it cannot decide are
 * hidden by the check itself.
 */
function assertFilterEntriesReady(
  db: Db,
  sourceId: string,
  refs: readonly FilterRef[],
  retainedPolicies: readonly SourceFilter[],
): void {
  const held = new Set(
    retainedPolicies
      .filter((policy) => policy.sourceId === sourceId)
      .flatMap((policy) => policy.rules.flatMap((rule) => rule.match))
      .map((ref) => JSON.stringify(ref)),
  );
  const fresh = refs.filter((ref) => !held.has(JSON.stringify(ref)));
  if (!fresh.length) return;
  const readiness = readSourceFilterReadiness(db, sourceId);
  for (const ref of fresh) {
    const path = ref.capability === "person" ? FILTER_PEOPLE_FIELD : ref.field;
    const field = readiness?.fields.find((candidate) => candidate.field === path);
    if (!field) throw new FilterEntryRefusedError("This source does not support that filter.");
    if (field.state.status === "ready") continue;
    throw new FilterEntryRefusedError(
      filterFieldStateText(field.state, {
        sourceName: filterSourceName(db, sourceId, sourceTypeOf(sourceId)),
        noun: field.noun,
      }),
    );
  }
}
