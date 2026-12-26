// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { newPolicyFilter, policyIntent, type ScopePolicy } from "./filter-policy.js";

export const capabilities = ["answer", "direct", "notes"] as const;
export type Capability = (typeof capabilities)[number];
/** The two that read the library, each from its own choice of sources. */
export type ReadingCapability = "answer" | "direct";

export const capabilityName: { readonly [K in Capability]: string } = {
  answer: "Ask questions",
  direct: "Read original documents",
  notes: "Add notes",
};
/** What the sources of a reading capability are for, inside a sentence. */
export const readingPurpose: { readonly [K in ReadingCapability]: string } = {
  answer: "asking questions",
  direct: "reading documents",
};
/** Said wherever an assistant that only asks questions would be left without that. */
export const NEEDS_ANSWER = `This assistant needs “${capabilityName.answer}”.`;

const sourceModes = ["all", "allowlist", "denylist"] as const;
export type WatchMode = "off" | "policy" | "ask";
export const DEFAULT_POLICY_ID = "00000000-0000-4000-8000-000000000001";
const MAX_SOURCES = 256;

const sourceChoice = z.object({
  mode: z.enum(sourceModes),
  sourceIds: z.array(z.string()).default([]),
});
const release = z.union([
  z.object({ mode: z.literal("unreviewed") }),
  z.object({ mode: z.literal("reviewed"), policyFamilyId: z.string().nullish() }),
]);
const appApprovals = z.object({
  cards: z.boolean(),
  terminal: z.boolean(),
  show: z.enum(["answer", "link"]),
});

/** One capability as the library sends it. What this version does not know is kept and sent back. */
export const wireRule = z.looseObject({
  capability: z.string(),
  sources: sourceChoice,
  scopeSources: sourceChoice.nullish(),
  release: release.nullish(),
  watches: z.string().nullish(),
  agentAppApprovals: appApprovals.partial().nullish(),
  filterRevision: z.number().optional(),
  scopePolicies: z.array(z.looseObject({ sourceId: z.string() })).optional(),
});
type WireRule = z.infer<typeof wireRule>;

export interface Rule {
  readonly capability: Capability;
  readonly sources: z.infer<typeof sourceChoice>;
  readonly release?:
    | { readonly mode: "unreviewed" }
    | { readonly mode: "reviewed"; readonly policyFamilyId: string };
  readonly watches?: WatchMode;
  readonly agentAppApprovals?: AppApprovals;
  readonly filterRevision?: number;
  readonly scopePolicies?: readonly ScopePolicy[];
  readonly [other: string]: unknown;
}
export type Rules = { readonly [K in Capability]?: Rule };
export type AppApprovals = z.infer<typeof appApprovals>;

const sorted = (ids: Iterable<string>): string[] => [...new Set(ids)].filter(Boolean).sort();
const isCapability = (name: string): name is Capability =>
  (capabilities as readonly string[]).includes(name);

export function readRules(wire: readonly WireRule[], defaultPolicy: string): Rules {
  const rules: { [K in Capability]?: Rule } = {};
  for (const { scopeSources, release, watches, agentAppApprovals, ...kept } of wire) {
    const { capability } = kept;
    if (!isCapability(capability) || rules[capability]) continue;
    // A filtered account is left out of `sources` for clients that cannot filter;
    // `scopeSources` carries what was really chosen, and is sent back as `sources`.
    const { mode, sourceIds } = scopeSources ?? kept.sources;
    rules[capability] = {
      ...kept,
      capability,
      sources: { mode, sourceIds: sorted(sourceIds) },
      scopePolicies: (kept.scopePolicies ?? []) as unknown as ScopePolicy[],
      ...(capability === "answer"
        ? {
            release:
              release?.mode === "unreviewed"
                ? { mode: "unreviewed" }
                : { mode: "reviewed", policyFamilyId: release?.policyFamilyId || defaultPolicy },
            ...(watches === "policy" || watches === "ask" ? { watches } : {}),
            ...(agentAppApprovals
              ? {
                  agentAppApprovals: {
                    cards: agentAppApprovals.cards === true,
                    terminal: agentAppApprovals.terminal === true,
                    show: agentAppApprovals.show ?? "answer",
                  },
                }
              : {}),
          }
        : {}),
    };
  }
  return rules;
}

/** The rules as they are saved: filters only for the accounts each capability shares. */
export function writeRules(rules: Rules, saved?: Rules): Rule[] {
  // Watches that were on have to be turned off by name: leaving them out keeps them.
  const watchesEnd = saved?.answer?.watches !== undefined && !rules.answer?.watches;
  return capabilities.flatMap((capability) => {
    const rule = rules[capability];
    if (!rule) return [];
    const { scopePolicies: _all, ...rest } = rule;
    const filters = sharedFilters(rule);
    const filtered = filters.length > 0 || rule.filterRevision !== undefined;
    return [
      {
        ...rest,
        ...(capability === "answer" && watchesEnd ? { watches: "off" as const } : {}),
        sources: { mode: rule.sources.mode, sourceIds: sorted(rule.sources.sourceIds) },
        ...(filtered ? { scopePolicies: filters, filterRevision: rule.filterRevision ?? 0 } : {}),
      },
    ];
  });
}

/** The rules of a level that does not exist yet, which holds no other level's filters or revisions. */
export const writeNewRules = (rules: Rules): Rule[] =>
  writeRules(rules).map((rule) =>
    rule.scopePolicies
      ? {
          ...rule,
          filterRevision: 0,
          scopePolicies: rule.scopePolicies.map((policy) => ({
            ...policy,
            audience: { ...policy.audience, accessLevel: "new", capability: rule.capability },
          })),
        }
      : rule,
  );

/** A capability that reads nothing until its owner chooses a source. */
export function newRule(capability: Capability, policy: string): Rule {
  return {
    capability,
    sources: { mode: capability === "notes" ? "all" : "allowlist", sourceIds: [] },
    ...(capability === "answer"
      ? { release: { mode: "reviewed", policyFamilyId: policy } as const }
      : {}),
  };
}

export const allowsNewSources = (rule: Rule): boolean => rule.sources.mode !== "allowlist";

export function isAllowed({ sources }: Rule, id: string): boolean {
  if (sources.mode === "all") return true;
  return sources.sourceIds.includes(id) === (sources.mode === "allowlist");
}

export function allow(rule: Rule, id: string, allowed: boolean): Rule {
  if (isAllowed(rule, id) === allowed) return rule;
  const { mode, sourceIds } = rule.sources;
  if (mode === "all") return { ...rule, sources: { mode: "denylist", sourceIds: [id] } };
  const listed = allowed === (mode === "allowlist");
  const others = sourceIds.filter((other) => other !== id);
  return { ...rule, sources: { mode, sourceIds: sorted(listed ? [...others, id] : others) } };
}

/** Decides about sources connected later, leaving every source there is now as it was. */
export function allowNewSources(rule: Rule, allowed: boolean, known: readonly string[]): Rule {
  if (allowed === allowsNewSources(rule)) return rule;
  const kept = known.filter((id) => isAllowed(rule, id) !== allowed);
  const mode = !allowed ? "allowlist" : kept.length === 0 ? "all" : "denylist";
  return { ...rule, sources: { mode, sourceIds: sorted(kept) } };
}

export const filterOf = (rule: Rule, sourceId: string): ScopePolicy | undefined =>
  rule.scopePolicies?.find((policy) => policy.sourceId === sourceId);

/** The filters that apply; one kept for an account that is not shared does not. */
export const sharedFilters = (rule: Rule): ScopePolicy[] =>
  (rule.scopePolicies ?? []).filter(({ sourceId }) => isAllowed(rule, sourceId));

export function setFilter(rule: Rule, sourceId: string, policy: ScopePolicy | undefined): Rule {
  const current = filterOf(rule, sourceId);
  if (current === policy) return rule;
  if (current && policy && policyIntent(current) === policyIntent(policy)) return rule;
  const filters = rule.scopePolicies ?? [];
  const next = current
    ? filters.flatMap((filter) => (filter !== current ? [filter] : policy ? [policy] : []))
    : [...filters, policy!];
  return { ...rule, scopePolicies: next, filterRevision: rule.filterRevision ?? 0 };
}

/** Gives Direct what Answer reads: the same accounts under the same filters. */
export const mirror = (direct: Rule, answer: Rule, accessLevel: string): Rule => ({
  ...direct,
  sources: answer.sources,
  ...(answer.scopePolicies?.length || direct.scopePolicies?.length
    ? {
        filterRevision: direct.filterRevision ?? 0,
        scopePolicies: (answer.scopePolicies ?? []).map((policy) => ({
          ...policy,
          audience: newPolicyFilter(policy.sourceId, direct.capability, accessLevel).audience,
        })),
      }
    : {}),
});

const readIntent = (rule: Rule): string =>
  JSON.stringify([
    rule.sources.mode === "denylist" && rule.sources.sourceIds.length === 0
      ? "all"
      : rule.sources.mode,
    sorted(rule.sources.sourceIds),
    sharedFilters(rule)
      .map((policy) => policyIntent({ ...policy, audience: undefined }))
      .sort(),
  ]);

export const mirrorsAnswer = ({ answer, direct }: Rules): boolean =>
  !!answer && !!direct && readIntent(answer) === readIntent(direct);

export const watchMode = (rules: Rules): WatchMode => rules.answer?.watches ?? "off";

/** A watch's evidence cannot be narrowed, so keeping one needs Answer over everything. */
export function readsEverything({ answer }: Rules): boolean {
  if (!answer) return false;
  const { mode, sourceIds } = answer.sources;
  const every = mode === "all" || (mode === "denylist" && sourceIds.length === 0);
  return every && sharedFilters(answer).length === 0;
}

const defaultAppApprovals: AppApprovals = { cards: true, terminal: false, show: "answer" };

export const appApprovalsOf = (rules: Rules): AppApprovals =>
  rules.answer?.agentAppApprovals ?? defaultAppApprovals;

/** Why the rules cannot be saved as they are, or nothing. `known` lists the accounts there are. */
export function rulesProblem(rules: Rules, known: readonly string[]): string | undefined {
  if (!capabilities.some((capability) => rules[capability])) {
    return "Choose at least one permission.";
  }
  for (const capability of ["answer", "direct"] as const) {
    const rule = rules[capability];
    if (!rule) continue;
    const purpose = readingPurpose[capability];
    if (rule.sources.sourceIds.length > MAX_SOURCES) {
      return `Choose at most ${MAX_SOURCES} sources for ${purpose}.`;
    }
    const reads =
      known.length === 0 ? allowsNewSources(rule) : known.some((id) => isAllowed(rule, id));
    if (!reads) return `Choose at least one source for ${purpose}.`;
  }
  if (watchMode(rules) !== "off" && !readsEverything(rules)) {
    return `Watches need “${capabilityName.answer}” for all sources, without filters.`;
  }
  const { answer } = rules;
  if (answer?.release?.mode === "reviewed" && !answer.release.policyFamilyId) {
    return "Choose a privacy policy for answers.";
  }
  return undefined;
}

export type Decision =
  "permissions" | "answer-data" | "direct-data" | "future" | "release" | "watches" | "approvals";

const releaseIntent = ({ answer }: Rules): string =>
  answer?.release?.mode === "reviewed"
    ? answer.release.policyFamilyId
    : (answer?.release?.mode ?? "");

function approvalsIntent(rules: Rules): string {
  const { cards, terminal, show } = appApprovalsOf(rules);
  return cards || terminal ? JSON.stringify([cards, terminal, show]) : "none";
}

/** What differs for someone who uses the level, in the order a page lists it. */
export function changedDecisions(
  before: Rules,
  after: Rules,
  known: readonly string[],
): Decision[] {
  const held = (rules: Rules): string =>
    capabilities.filter((capability) => rules[capability]).join();
  const data = (rule: Rule | undefined): string =>
    rule
      ? JSON.stringify([
          known.filter((id) => isAllowed(rule, id)).sort(),
          sharedFilters(rule).map(policyIntent).sort(),
        ])
      : "";
  const future = (rule: Rule | undefined): boolean | undefined => rule && allowsNewSources(rule);
  const both = !!before.answer && !!after.answer;
  const changed: (readonly [Decision, boolean])[] = [
    ["permissions", held(before) !== held(after)],
    ["answer-data", data(before.answer) !== data(after.answer)],
    ["direct-data", data(before.direct) !== data(after.direct)],
    [
      "future",
      future(before.answer) !== future(after.answer) ||
        future(before.direct) !== future(after.direct),
    ],
    ["release", releaseIntent(before) !== releaseIntent(after)],
    ["watches", watchMode(before) !== watchMode(after)],
    ["approvals", both && approvalsIntent(before) !== approvalsIntent(after)],
  ];
  return changed.flatMap(([decision, differs]) => (differs ? [decision] : []));
}
