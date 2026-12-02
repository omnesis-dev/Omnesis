// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The agent of an agent host that keeps a watch.
 *
 * A connection bound to an agent host carries many agents, each acting for a
 * person and each with its own access level. A watch one of them asks for is
 * that agent's: it is recorded with the host, the person and the agent, it is
 * read, paused, deleted and asked about only by that agent, and every firing
 * names them so the host can route it back to the agent and its thread.
 *
 * Whether the agent may keep watches *now* is its own access level cut by the
 * connection's, exactly as every call it makes is cut: the connection's grant
 * is the ceiling, and the agent's grant (or its person's default) narrows it.
 * One function answers, for every reader and writer that asks — the create,
 * the firing, the answer about a firing, the sweep that holds and resumes —
 * and each asks afresh, since a denial is written in the access store and
 * tells nobody.
 */

import { intersectCapabilities } from "../access/host-call-authority.js";
import { getHostIdentityBinding, resolveHostAgentGrants } from "../access/store-host-identity.js";
import { getGrantCapabilities } from "../access/store-rules.js";
import { connectionWatchAuthoritySql } from "./connection-owner.js";
import type { Db } from "../data/types.js";

/** Who on an agent host keeps a watch: the host, the person and the agent. */
export interface HostWatchAgent {
  /** The host's issuer, as the connection's binding names it. */
  readonly issuer: string;
  /** The person the agent acts for, lower-cased as assertions carry it. */
  readonly person: string;
  /** The agent, `instance:<id>`. */
  readonly agent: string;
}

/** The longest thread hint a watch keeps. */
export const MAX_WATCH_THREAD_CHARS = 200;

/** Whether two watch keepers are the same agent; both absent is the same keeper too. */
export function sameHostWatchAgent(
  a: HostWatchAgent | null | undefined,
  b: HostWatchAgent | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return a.issuer === b.issuer && a.person === b.person && a.agent === b.agent;
}

/** A keeper from three nullable columns; null unless all three are set. */
export function hostWatchAgentOfColumns(row: {
  host_issuer: string | null;
  host_person: string | null;
  host_agent: string | null;
}): HostWatchAgent | null {
  return row.host_issuer !== null && row.host_person !== null && row.host_agent !== null
    ? { issuer: row.host_issuer, person: row.host_person, agent: row.host_agent }
    : null;
}

/** The three column values for a keeper, all null when there is none. */
export function hostWatchAgentColumns(
  agent: HostWatchAgent | null | undefined,
): [string | null, string | null, string | null] {
  return agent ? [agent.issuer, agent.person, agent.agent] : [null, null, null];
}

/**
 * The SQL condition that the row of `alias` is kept by the keeper bound to
 * the three `?` parameters that follow, in {@link hostWatchAgentColumns}
 * order; three nulls match a row no agent keeps.
 */
export function hostWatchAgentSql(alias: string): string {
  return `${alias}.host_issuer IS ? AND ${alias}.host_person IS ? AND ${alias}.host_agent IS ?`;
}

/**
 * Who approves this keeper's watches at `now`, or null when it may not keep
 * watches at all.
 *
 * Without an agent it is the connection's own Answer rule. With one, the
 * connection must still be bound to the agent's host, the agent must have a
 * grant (or its person's default) that is not a denial, and the connection's
 * rules cut by the agent's must keep Answer with watches on; the stricter
 * approval wins, so `ask` from either beats `policy`.
 */
export function watchKeeperApproval(
  db: Db,
  grantId: string,
  agent: HostWatchAgent | null | undefined,
  now: number,
): "policy" | "ask" | null {
  const grant = db
    .prepare<[string, number], { principal_id: string }>(
      `SELECT g.principal_id FROM access_grants g
        WHERE g.id = ? AND ${connectionWatchAuthoritySql("g.id")}`,
    )
    .get(grantId, now);
  if (!grant) return null;
  const connection = getGrantCapabilities(db, grantId);
  let capabilities = connection;
  if (agent) {
    const binding = getHostIdentityBinding(db, grant.principal_id);
    if (!binding || binding.issuer !== agent.issuer) return null;
    const resolution = resolveHostAgentGrants(db, grant.principal_id, agent.person, [agent.agent]);
    if (!resolution.ok) return null;
    capabilities = intersectCapabilities([
      connection,
      ...resolution.grants.map((resolved) => resolved.capabilities),
    ]);
  }
  const answer = capabilities.find((rule) => rule.capability === "answer");
  return answer?.watches === "policy" || answer?.watches === "ask" ? answer.watches : null;
}

/** Whether this keeper may keep watches at `now`. */
export function watchKeeperLive(
  db: Db,
  grantId: string,
  agent: HostWatchAgent | null | undefined,
  now: number,
): boolean {
  return watchKeeperApproval(db, grantId, agent, now) !== null;
}
