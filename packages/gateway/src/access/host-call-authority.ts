// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  getHostIdentityBinding,
  resolveHostAgentGrants,
  type ResolvedHostAgentGrant,
} from "./store-host-identity.js";
import {
  HostIdentityError,
  type HostIdentityVerifier,
  type VerifiedHostCaller,
} from "./host-identity.js";
import { canonicalSourceFilters } from "./scope-policy.js";
import { DEFAULT_MCP_ELICITATION } from "./store-rules.js";
import type { Db } from "../data/types.js";
import type { SourceFilter } from "@omnesis/types";
import type {
  AccessCapability,
  AccessGrantCapability,
  HostCallerAudit,
  McpElicitationMode,
  WatchApprovalMode,
} from "./types.js";

/**
 * What one MCP request through a connection may do once its agent host's
 * assertion is read.
 *
 * - `unbound`: an ordinary connection; its own grant applies and any
 *   assertion is ignored.
 * - `unidentified`: a bound connection called without an assertion. The
 *   host sends one only with tool calls, so the request may list tools —
 *   under the connection's own grant, which is the ceiling every agent's
 *   grant is cut from — but every tool call is refused.
 * - `authorized`: a verified caller with at least one capability left.
 * - `refused`: a bound connection whose assertion failed, or whose caller has
 *   no grant. Nothing is served.
 */
export type HostCallAuthority =
  | { kind: "unbound" }
  | { kind: "unidentified" }
  | {
      kind: "authorized";
      caller: VerifiedHostCaller;
      capabilities: AccessGrantCapability[];
      audit: HostCallerAudit;
    }
  | { kind: "refused"; reason: string };

export class HostCallAuthorizer {
  constructor(
    private readonly reader: Db,
    private readonly verifier: HostIdentityVerifier,
  ) {}

  async authorize(input: {
    connectionId: string;
    connectionCapabilities: readonly AccessGrantCapability[];
    assertion: string | undefined;
  }): Promise<HostCallAuthority> {
    const binding = getHostIdentityBinding(this.reader, input.connectionId);
    if (!binding) return { kind: "unbound" };
    if (input.assertion === undefined) return { kind: "unidentified" };
    let caller: VerifiedHostCaller;
    try {
      caller = await this.verifier.verify(input.assertion, {
        issuer: binding.issuer,
        audience: binding.audience,
      });
    } catch (error) {
      if (error instanceof HostIdentityError) return { kind: "refused", reason: error.reason };
      throw error;
    }
    const resolution = resolveHostAgentGrants(this.reader, input.connectionId, caller.person, [
      caller.agent,
      ...caller.delegators,
    ]);
    if (!resolution.ok) return { kind: "refused", reason: resolution.reason };
    const grants = resolution.grants;
    const capabilities = intersectCapabilities([
      input.connectionCapabilities,
      ...grants.map((grant) => grant.capabilities),
    ]);
    if (capabilities.length === 0) return { kind: "refused", reason: "no-grant" };
    return {
      kind: "authorized",
      caller,
      capabilities,
      audit: callerAudit(caller, grants),
    };
  }
}

function callerAudit(
  caller: VerifiedHostCaller,
  grants: readonly ResolvedHostAgentGrant[],
): HostCallerAudit {
  return {
    agent: caller.agent,
    delegators: caller.delegators,
    task: caller.task,
    grants: grants.map(({ agent, grant, grantId, levelId, levelRevision }) => ({
      agent,
      grant,
      grantId,
      levelId,
      levelRevision,
    })),
  };
}

type SourceRule = Pick<AccessGrantCapability, "sourceMode" | "sourceIds">;

/**
 * The access every one of these rule sets allows, and nothing more: a
 * capability survives only when every set holds it, over only the sources
 * every set allows. A delegate's call is cut by each agent that asked it, so
 * it never reaches further than the narrowest of them.
 *
 * Every set's source filters on the sources that remain apply together: a
 * record is read only when each of them shares it.
 *
 * Answer keeps a release mode only when the sets agree: every set unreviewed,
 * or every reviewed set naming the same policy. Two different policies have
 * no common release, so Answer is dropped rather than released under either.
 * A capability left with no source at all is dropped too.
 *
 * Answer keeps watches only when every set has them on and the intersected
 * Answer still reads every source without a filter, as watches require; the
 * stricter approval wins, so `ask` from any set beats `policy`. In-chat
 * approval takes the strictest set's choice too: `disabled` beats `link`,
 * which beats `form`.
 */
export function intersectCapabilities(
  sets: readonly (readonly AccessGrantCapability[])[],
): AccessGrantCapability[] {
  if (sets.length === 0) return [];
  const capabilities: AccessCapability[] = ["direct", "answer", "notes"];
  const result: AccessGrantCapability[] = [];
  for (const capability of capabilities) {
    const rules = sets.map((set) => set.find((rule) => rule.capability === capability));
    if (rules.some((rule) => rule === undefined)) continue;
    const present = rules as AccessGrantCapability[];
    const first = normalized(present[0]!.sourceMode, present[0]!.sourceIds);
    const sources = present.slice(1).reduce<SourceRule>(intersectSources, first);
    if (sources.sourceMode === "allowlist" && sources.sourceIds.length === 0) continue;
    const filters = commonFilters(present, sources);
    if (capability !== "answer") {
      result.push({
        capability,
        ...sources,
        ...filters,
        releaseMode: null,
        policyFamilyId: null,
        policyRevision: null,
        watches: "off",
        mcpElicitation: DEFAULT_MCP_ELICITATION,
        privacyPolicy: null,
      });
      continue;
    }
    const release = commonRelease(present);
    if (release) {
      // Watches need Answer over every source without filters, as a level's own rule does.
      const everySource =
        sources.sourceMode === "all" && (filters.scopePolicies?.length ?? 0) === 0;
      result.push({
        capability,
        ...sources,
        ...filters,
        ...release,
        watches: everySource ? commonWatches(present) : "off",
        mcpElicitation: commonMcpElicitation(present),
      });
    }
  }
  return result;
}

/**
 * Whether `level` allows anything `ceiling` does not: a capability, a source
 * or an Answer release the two do not share. A call gets only what both
 * allow, so that part of the level never reaches one.
 */
export function exceedsCeiling(
  level: readonly AccessGrantCapability[],
  ceiling: readonly AccessGrantCapability[],
): boolean {
  return (
    canonicalCapabilities(intersectCapabilities([ceiling, level])) !==
    canonicalCapabilities(intersectCapabilities([level]))
  );
}

/** What a set of rules allows, without the revisions that say when it last changed. */
function canonicalCapabilities(capabilities: readonly AccessGrantCapability[]): string {
  return JSON.stringify(
    [...capabilities]
      .map(({ filterRevision: _revision, ...capability }) => ({
        ...capability,
        sourceIds: [...capability.sourceIds].sort(),
      }))
      .sort((left, right) => left.capability.localeCompare(right.capability)),
  );
}

/**
 * The filters of every rule on a source `sources` keeps, each once. The
 * revision is the highest of the rules a filter came from, so it is set
 * whenever a filter is.
 */
function commonFilters(
  rules: readonly AccessGrantCapability[],
  sources: SourceRule,
): Pick<AccessGrantCapability, "filterRevision" | "scopePolicies"> {
  const kept = new Map<string, SourceFilter>();
  let filterRevision = 0;
  for (const rule of rules) {
    for (const filter of rule.scopePolicies ?? []) {
      if (!allowsSource(sources, filter.sourceId)) continue;
      kept.set(JSON.stringify(canonicalSourceFilters([filter])[0]), filter);
      filterRevision = Math.max(filterRevision, rule.filterRevision ?? 0);
    }
  }
  if (kept.size === 0) return {};
  return { filterRevision, scopePolicies: canonicalSourceFilters([...kept.values()]) };
}

function allowsSource(sources: SourceRule, sourceId: string): boolean {
  if (sources.sourceMode === "all") return true;
  const listed = sources.sourceIds.includes(sourceId);
  return sources.sourceMode === "allowlist" ? listed : !listed;
}

function intersectSources(left: SourceRule, right: SourceRule): SourceRule {
  if (left.sourceMode === "all") return normalized(right.sourceMode, right.sourceIds);
  if (right.sourceMode === "all") return normalized(left.sourceMode, left.sourceIds);
  const leftIds = new Set(left.sourceIds);
  const rightIds = new Set(right.sourceIds);
  if (left.sourceMode === "allowlist" && right.sourceMode === "allowlist") {
    return normalized(
      "allowlist",
      [...leftIds].filter((id) => rightIds.has(id)),
    );
  }
  if (left.sourceMode === "allowlist") {
    return normalized(
      "allowlist",
      [...leftIds].filter((id) => !rightIds.has(id)),
    );
  }
  if (right.sourceMode === "allowlist") {
    return normalized(
      "allowlist",
      [...rightIds].filter((id) => !leftIds.has(id)),
    );
  }
  return normalized("denylist", [...leftIds, ...rightIds]);
}

function normalized(mode: SourceRule["sourceMode"], ids: readonly string[]): SourceRule {
  if (mode === "all") return { sourceMode: "all", sourceIds: [] };
  const sourceIds = [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  if (mode === "denylist" && sourceIds.length === 0) return { sourceMode: "all", sourceIds: [] };
  return { sourceMode: mode, sourceIds };
}

function commonWatches(rules: readonly AccessGrantCapability[]): WatchApprovalMode {
  if (rules.some((rule) => rule.watches === "off")) return "off";
  return rules.some((rule) => rule.watches === "ask") ? "ask" : "policy";
}

function commonMcpElicitation(rules: readonly AccessGrantCapability[]): McpElicitationMode {
  if (rules.some((rule) => rule.mcpElicitation === "disabled")) return "disabled";
  return rules.some((rule) => rule.mcpElicitation === "link") ? "link" : "form";
}

function commonRelease(
  rules: readonly AccessGrantCapability[],
): Pick<
  AccessGrantCapability,
  "releaseMode" | "policyFamilyId" | "policyRevision" | "privacyPolicy"
> | null {
  const reviewed = rules.filter((rule) => rule.releaseMode === "reviewed");
  if (reviewed.length === 0) {
    return rules.every((rule) => rule.releaseMode === "unreviewed")
      ? {
          releaseMode: "unreviewed",
          policyFamilyId: null,
          policyRevision: null,
          privacyPolicy: null,
        }
      : null;
  }
  const [first] = reviewed;
  if (
    !first?.policyFamilyId ||
    !first.policyRevision ||
    reviewed.some(
      (rule) =>
        rule.policyFamilyId !== first.policyFamilyId ||
        rule.policyRevision !== first.policyRevision,
    )
  ) {
    return null;
  }
  return {
    releaseMode: "reviewed",
    policyFamilyId: first.policyFamilyId,
    policyRevision: first.policyRevision,
    privacyPolicy: first.privacyPolicy,
  };
}
