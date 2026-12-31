// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { DEFAULT_POLICY_ID, readRules, wireRule, type Rules } from "./rules.js";
import type { LibraryApi } from "../../library/api.js";

const credential = z.looseObject({
  id: z.string(),
  status: z.string().nullish(),
  clientName: z.string().nullish(),
  createdAt: z.number().nullish(),
  expiresAt: z.number().nullish(),
  revokedAt: z.number().nullish(),
  lastUsedAt: z.number().nullish(),
});
const grant = z.looseObject({
  id: z.string(),
  levelId: z.string().nullish(),
  revision: z.number(),
  rules: z.array(wireRule),
  status: z.string().nullish(),
  expiresAt: z.number().nullish(),
  revokedAt: z.number().nullish(),
  credentials: z.array(credential).default([]),
});
const principal = z.looseObject({
  id: z.string(),
  name: z.string(),
  revokedAt: z.number().nullish(),
  expiresAt: z.number().nullish(),
  grants: z.array(grant).default([]),
});
const level = z.looseObject({
  id: z.string(),
  name: z.string(),
  revision: z.number(),
  rules: z.array(wireRule),
  connectionCount: z.number().nullish(),
  devices: z
    .array(z.looseObject({ id: z.string(), name: z.string(), kind: z.string() }))
    .default([]),
});
const source = z.looseObject({
  id: z.string(),
  name: z.string(),
  available: z.boolean().default(true),
  filterable: z.boolean().nullish(),
});
const policyFamily = z.looseObject({
  id: z.string(),
  name: z.string(),
  isDefault: z.boolean().nullish(),
});
const resource = z.looseObject({
  resource: z.string(),
  servedByGateway: z.boolean().nullish(),
  publiclyTrusted: z.boolean().nullish(),
  certificatePending: z.boolean().nullish(),
});
const overview = z.looseObject({
  principals: z.array(principal).default([]),
  levels: z.array(level).default([]),
  sources: z.array(source).default([]),
  policyFamilies: z.array(policyFamily).default([]),
  defaultPolicyFamilyId: z.string().nullish(),
  sourceFilters: z.looseObject({ enabled: z.boolean() }).nullish(),
  oauth: z.looseObject({ resources: z.array(resource).default([]) }).nullish(),
});

/** A named set of permissions that connections share. */
export interface Level {
  readonly id: string;
  readonly name: string;
  readonly revision: number;
  readonly rules: Rules;
  readonly connectionCount?: number | null | undefined;
  readonly devices: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
  }[];
}
export type SignIn = z.infer<typeof credential>;
export type LevelSource = z.infer<typeof source>;
export type PolicyFamily = z.infer<typeof policyFamily>;
export type ConnectionState = "active" | "pending" | "signed-out" | "expired";

/** One approved installation of an assistant. */
export interface Connection {
  readonly id: string;
  readonly name: string;
  /** The application it signed in from, as that application calls itself. */
  readonly app: string | undefined;
  readonly state: ConnectionState;
  readonly levelId: string | undefined;
  readonly grantId: string;
  readonly grantRevision: number;
  readonly rules: Rules;
  readonly signIns: readonly SignIn[];
  readonly everSignedIn: boolean;
  readonly lastUsedAt: number | undefined;
}

export interface Access {
  readonly levels: readonly Level[];
  readonly connections: readonly Connection[];
  readonly sources: readonly LevelSource[];
  readonly policies: readonly PolicyFamily[];
  readonly defaultPolicy: string;
  readonly filters: boolean;
  /** The addresses an assistant may sign in at. */
  readonly resources: readonly z.infer<typeof resource>[];
}

const byName = (left: { name: string }, right: { name: string }): number =>
  left.name.localeCompare(right.name, undefined, { sensitivity: "base" });

type Timed = { status?: string | null | undefined; expiresAt?: number | null | undefined };

function stateOf(entity: Timed, now: number): ConnectionState {
  if (entity.status === "pending") return "pending";
  return entity.expiresAt != null && entity.expiresAt <= now ? "expired" : "active";
}

type Revocable = { revokedAt?: number | null | undefined };

const live = <T extends Revocable>(items: readonly T[]): T[] =>
  items.filter(({ revokedAt }) => revokedAt == null);

/** Whether an assistant can use what it was given, from the best of its sign-ins. */
export function connectionState(
  owner: Timed,
  held: Timed & { credentials: readonly (Timed & Revocable)[] },
  now: number,
): ConnectionState {
  const blocked = [owner, held]
    .map((entity) => stateOf(entity, now))
    .find((state) => state !== "active");
  if (blocked) return blocked;
  if (held.credentials.length === 0) return "active";
  const states = live(held.credentials).map((signIn) => stateOf(signIn, now));
  return (
    (["active", "pending"] as const).find((state) => states.includes(state)) ??
    states[0] ??
    "signed-out"
  );
}

function connectionsOf(
  principals: z.infer<typeof overview>["principals"],
  defaultPolicy: string,
  now: number,
): Connection[] {
  return live(principals)
    .flatMap((owner) =>
      live(owner.grants).map((held): Connection => {
        const signIns = live(held.credentials).sort(
          (left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0),
        );
        const lastUsedAt = Math.max(0, ...signIns.map((signIn) => signIn.lastUsedAt ?? 0));
        return {
          id: owner.id,
          name: owner.name,
          app: signIns.map(({ clientName }) => clientName?.trim()).find(Boolean),
          state: connectionState(owner, held, now),
          levelId: held.levelId ?? undefined,
          grantId: held.id,
          grantRevision: held.revision,
          rules: readRules(held.rules, defaultPolicy),
          signIns,
          everSignedIn: held.credentials.length > 0,
          lastUsedAt: lastUsedAt || undefined,
        };
      }),
    )
    .sort(byName);
}

export async function readAccess(api: LibraryApi): Promise<Access> {
  const read = await api.json("GET", "/admin/access", overview);
  const policies = [...read.policyFamilies].sort(byName);
  const defaultPolicy =
    [read.defaultPolicyFamilyId, policies.find(({ isDefault }) => isDefault)?.id].find((id) =>
      policies.some((policy) => policy.id === id),
    ) ??
    policies[0]?.id ??
    DEFAULT_POLICY_ID;
  return {
    levels: read.levels
      .map((item) => ({ ...item, rules: readRules(item.rules, defaultPolicy) }))
      .sort(byName),
    connections: connectionsOf(read.principals, defaultPolicy, Date.now()),
    sources: read.sources,
    policies,
    defaultPolicy,
    filters: read.sourceFilters?.enabled === true,
    resources: read.oauth?.resources ?? [],
  };
}

/** Whether a connection still counts for its level; one whose access ended does not. */
export const isLive = ({ state }: Connection): boolean => state !== "expired";

/**
 * The accounts a level is shown and changed over: every connected one, and any that has gone but
 * that these rules still name.
 */
export function sourcesFor(access: Access, ...rules: readonly Rules[]): LevelSource[] {
  const named = new Set(
    rules.flatMap(({ answer, direct }) =>
      [answer, direct].flatMap((rule) => [
        ...(rule?.sources.sourceIds ?? []),
        ...(rule?.scopePolicies ?? []).map(({ sourceId }) => sourceId),
      ]),
    ),
  );
  const listed = access.sources.filter(({ id, available }) => available || named.has(id));
  const gone = [...named]
    .filter((id) => !listed.some((item) => item.id === id))
    .map((id) => ({ id, name: "", available: false }));
  return [...listed, ...gone];
}

/** What stands in the way of deleting a level, or nothing. */
export function deletionBlocked(
  level: Level,
  connections: readonly Connection[],
): string | undefined {
  const used =
    level.connectionCount ??
    connections.filter((item) => item.levelId === level.id && isLive(item)).length;
  const integrations = level.devices.length;
  if (used > 0 && integrations > 0) return "Move its assistants and integrations off it first.";
  if (used > 0) return "Move or remove its assistants first.";
  return integrations > 0 ? "Move its integrations to another access level first." : undefined;
}
