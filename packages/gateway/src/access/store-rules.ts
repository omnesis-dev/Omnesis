// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as z from "zod/v4";
import { DEFAULT_PRIVACY_POLICY_FAMILY_ID } from "@omnesis/types/privacy";

import { labFeatureEnabled } from "../lab/store.js";
import type { Db } from "../data/types.js";
import type {
  AccessCapability,
  AccessGrantCapability,
  AccessGrantRuleInput,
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

/** Whether rules in the wire shape turn watches on for an Answer rule that does not read every source. */
export function watchesLackAnswerOverEverySource(
  rules: ReadonlyArray<{
    capability: string;
    sources: { mode: string; sourceIds: readonly string[] };
    watches?: WatchApprovalMode;
  }>,
): boolean {
  const answer = rules.find((rule) => rule.capability === "answer");
  if (!answer || ruleWatches(answer) === "off") return false;
  // An empty denylist is stored as "all".
  const everySource =
    answer.sources.mode === "all" ||
    (answer.sources.mode === "denylist" && answer.sources.sourceIds.length === 0);
  return !everySource;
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
const grantRuleSchema = z.discriminatedUnion("capability", [
  z.strictObject({ capability: z.literal("direct"), sources: sourcesSchema }),
  z.strictObject({ capability: z.literal("notes"), sources: noSourcesSchema }),
  z.strictObject({
    capability: z.literal("answer"),
    sources: sourcesSchema,
    release: z.discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("reviewed"), policyFamilyId: z.string().uuid() }),
      z.strictObject({ mode: z.literal("unreviewed") }),
    ]),
    watches: z.enum(WATCH_APPROVAL_MODES).optional(),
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
      `SELECT capability, source_mode, source_ids, release_mode, policy_family_id, watches
         FROM access_level_capabilities WHERE level_id = ? ORDER BY capability`,
    )
    .all(levelId);
  const rules: AccessGrantRuleInput[] = [];
  for (const row of rows) {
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
      )
    ) {
      return [];
    }
    rules.push(
      capabilityToRule({
        capability: row.capability,
        sourceMode: row.source_mode,
        sourceIds,
        releaseMode: row.release_mode,
        policyFamilyId: row.policy_family_id,
        policyRevision: null,
        watches: row.watches,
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
  if (capability.capability !== "answer") return { capability: capability.capability, sources };
  // `watches` is written only when on, so a rule without watches reads back as it was written.
  const watches = capability.watches === "off" ? {} : { watches: capability.watches };
  return capability.releaseMode === "reviewed" && capability.policyFamilyId
    ? {
        capability: "answer",
        sources,
        release: { mode: "reviewed", policyFamilyId: capability.policyFamilyId },
        ...watches,
      }
    : { capability: "answer", sources, release: { mode: "unreviewed" }, ...watches };
}

interface CapabilityRow {
  capability: AccessCapability;
  source_mode: "all" | "allowlist" | "denylist";
  source_ids: string;
  release_mode: "reviewed" | "unreviewed" | null;
  policy_family_id: string | null;
  watches: WatchApprovalMode;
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
              c.watches, s.revision AS policy_revision
       FROM ${table} c
       LEFT JOIN privacy_policy_state s ON s.family_id = c.policy_family_id
       WHERE c.${keyColumn} = ? ORDER BY c.capability`,
    )
    .all(id);
  const capabilities: AccessGrantCapability[] = [];
  for (const row of rows) {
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
      ) ||
      (row.release_mode === "reviewed" && row.policy_revision === null)
    ) {
      return [];
    }
    capabilities.push({
      capability: row.capability,
      sourceMode: row.source_mode,
      sourceIds,
      releaseMode: row.release_mode,
      policyFamilyId: row.policy_family_id,
      policyRevision: row.policy_revision,
      watches: row.watches,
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

export function validateGrantRuleReferences(
  db: Db,
  rules: Readonly<StoredGrantRules>,
  retainedSourceIds: ReadonlySet<string> = new Set(),
): void {
  for (const rule of rules) {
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
): boolean {
  if (sourceMode === "all" && sourceIds.length !== 0) return false;
  if (!(WATCH_APPROVAL_MODES as readonly string[]).includes(watches)) return false;
  if (capability !== "answer" && watches !== "off") return false;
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
