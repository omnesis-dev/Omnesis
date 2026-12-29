// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { LibraryRefusal, pathPart, query, type LibraryApi } from "../../library/api.js";
import { isLive, readAccess, type Access, type Connection, type Level } from "./access.js";
import { OwnerMessage } from "./shared.js";
import type { Library } from "../../library/library.js";
import type { Rules } from "./rules.js";

export const MAX_POLICY = 64_000;

const family = z.looseObject({
  id: z.string(),
  name: z.string(),
  currentVersion: z.number(),
  updatedAt: z.number(),
  archivedAt: z.number().nullish(),
  deletionBlockedReason: z.string().nullish(),
});
export type PolicyEntry = z.infer<typeof family>;

const bare = z.looseObject({
  policy: z.string(),
  revision: z.string(),
  generation: z.number().nullish(),
  familyId: z.string().nullish(),
  familyName: z.string().nullish(),
  familyVersion: z.number().nullish(),
  updatedAt: z.number().nullish(),
});
/** A text arrives on its own, or inside the policy it belongs to. */
const text = z
  .union([
    bare,
    z.looseObject({ policy: bare }).transform(({ policy }) => policy),
    z
      .looseObject({ family: z.looseObject({ current: bare }) })
      .transform(({ family: { current } }) => current),
    z.looseObject({ current: bare }).transform(({ current }) => current),
  ])
  .transform((read) => ({ ...read, version: read.familyVersion ?? read.generation ?? undefined }));
/** A policy's text at one version. */
export type PolicyText = z.infer<typeof text>;

const version = z
  .looseObject({
    generation: z.number(),
    familyVersion: z.number().nullish(),
    action: z.string(),
    revertedFromGeneration: z.number().nullish(),
    restoredFromVersion: z.number().nullish(),
    createdAt: z.number().nullish(),
    policy: z.string().nullish(),
  })
  .transform((read) => ({
    ...read,
    number: read.familyVersion ?? read.generation,
    restoredFrom: read.restoredFromVersion ?? read.revertedFromGeneration ?? undefined,
  }));
export type PolicyVersion = z.infer<typeof version>;

const history = z.looseObject({
  versions: z.array(version),
  pageInfo: z
    .looseObject({
      hasMore: z.boolean(),
      nextBeforeVersion: z.number().nullish(),
      nextBeforeGeneration: z.number().nullish(),
    })
    .nullish(),
});
const template = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  isDefault: z.boolean().nullish(),
  policy: z.string(),
});
export type PolicyTemplate = z.infer<typeof template>;

const PATH = "/admin/privacy/policies";
const pathOf = (id: string): string => `${PATH}/${pathPart(id)}`;

/** A policy that moved since it was read, so that a change to it was not made. */
export class PolicyMoved extends Error {}

/** The library writes these refusals for the owner; one that names a race is told apart. */
async function explained<T>(work: Promise<T>, conflict: () => Error): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof LibraryRefusal)) throw error;
    if (error.status === 409) throw conflict();
    throw [400, 404, 422].includes(error.status) ? new OwnerMessage(error.message) : error;
  }
}
const nameTaken = (): Error =>
  new OwnerMessage("A privacy policy already uses this name. Choose another.");
const moved = (): Error => new PolicyMoved("The policy changed elsewhere.");

export async function listPolicies(api: LibraryApi): Promise<PolicyEntry[]> {
  const read = await api.json("GET", PATH, z.looseObject({ policies: z.array(family) }));
  return read.policies.filter(({ archivedAt }) => archivedAt == null);
}

export const readPolicy = (api: LibraryApi, id: string): Promise<PolicyText> =>
  explained(api.json("GET", pathOf(id), text), moved);

export async function readHistory(
  api: LibraryApi,
  id: string,
  before?: number,
): Promise<{ versions: PolicyVersion[]; next: number | undefined }> {
  const path = `${pathOf(id)}/history${query({ limit: 25, beforeVersion: before })}`;
  const { versions, pageInfo } = await api.json("GET", path, history);
  const next = pageInfo?.hasMore
    ? (pageInfo.nextBeforeVersion ?? pageInfo.nextBeforeGeneration ?? undefined)
    : undefined;
  return { versions, next };
}

export const readVersion = (api: LibraryApi, id: string, number: number): Promise<PolicyVersion> =>
  api
    .json("GET", `${pathOf(id)}/history/${number}`, z.looseObject({ version }))
    .then((read) => read.version);

export const readTemplates = (api: LibraryApi): Promise<PolicyTemplate[]> =>
  api
    .json("GET", "/admin/privacy/policy/templates", z.looseObject({ templates: z.array(template) }))
    .then(({ templates }) => templates);

export const createPolicy = (
  { owner }: Library,
  name: string,
  templateId: string,
): Promise<PolicyText> =>
  explained(owner.json("POST", PATH, text, { body: { name, templateId } }), nameTaken);

export const copyPolicy = ({ owner }: Library, id: string, name: string): Promise<PolicyText> =>
  explained(owner.json("POST", `${pathOf(id)}/fork`, text, { body: { name } }), nameTaken);

export const renamePolicy = ({ owner }: Library, id: string, name: string): Promise<void> =>
  explained(owner.send("PATCH", pathOf(id), { body: { name } }), nameTaken);

export const deletePolicy = ({ owner }: Library, id: string): Promise<void> =>
  explained(
    owner.send("DELETE", pathOf(id)),
    () => new OwnerMessage("Something uses this policy now, so it was not deleted."),
  );

/** Refused with `PolicyMoved` unless the policy is still at the version the change was made from. */
export const savePolicy = (
  { owner }: Library,
  id: string,
  policy: string,
  beforeVersion: number,
): Promise<PolicyText> =>
  explained(owner.json("PATCH", pathOf(id), text, { body: { policy, beforeVersion } }), moved);

export const restorePolicy = (
  { owner }: Library,
  id: string,
  number: number,
  expectedRevision: string,
): Promise<PolicyText> =>
  explained(
    owner.json("POST", `${pathOf(id)}/restore`, text, {
      body: { version: number, expectedRevision },
    }),
    moved,
  );

/** Who reviews answers under one policy, and so whom a change to it reaches. */
export interface PolicyReach {
  readonly levels: readonly {
    readonly level: Level;
    readonly connections: readonly Connection[];
  }[];
  /** Connections whose permissions belong to no level. */
  readonly connections: readonly Connection[];
}

const reviewedBy = ({ answer }: Rules): string | undefined =>
  answer?.release?.mode === "reviewed" ? answer.release.policyFamilyId : undefined;

export function reachOf(access: Access, id: string): PolicyReach {
  const live = access.connections.filter(isLive);
  const levels = access.levels
    .filter(({ rules }) => reviewedBy(rules) === id)
    .map((level) => ({ level, connections: live.filter(({ levelId }) => levelId === level.id) }));
  const known = new Set(access.levels.map((level) => level.id));
  return {
    levels,
    connections: live.filter(
      ({ levelId, rules }) => !known.has(levelId ?? "") && reviewedBy(rules) === id,
    ),
  };
}

export const reachesNobody = ({ levels, connections }: PolicyReach): boolean =>
  levels.length === 0 && connections.length === 0;

const usersOf = ({ levels, connections }: PolicyReach): { id: string; name: string }[] => {
  const everyone = [
    ...levels.flatMap(({ level }) => level.devices),
    ...levels.flatMap((item) => item.connections),
    ...connections,
  ];
  return [...new Map(everyone.map((user) => [user.id, user])).values()];
};

export function usageLine(reach: PolicyReach): string {
  const [first, second, ...rest] = usersOf(reach);
  if (first && second) {
    return rest.length === 0
      ? `Used by ${first.name} and ${second.name}`
      : `Used by ${first.name} and ${rest.length + 1} others`;
  }
  if (first) return `Used by ${first.name}`;
  const [level, ...others] = reach.levels;
  if (!level) return "Not used";
  return others.length === 0
    ? `Access level ${level.level.name} · no assistant yet`
    : `${others.length + 1} access levels · no assistant yet`;
}

/** Why a policy cannot be deleted, in a sentence of its own, or nothing. What could not be checked is not offered. */
export function deletionBlocked(
  entry: PolicyEntry | undefined,
  access: Access | undefined,
): string | undefined {
  const unsure = "It can’t be deleted until Omnesis can check that nothing uses it.";
  if (!entry || !access) return unsure;
  if (entry.id === access.defaultPolicy) return "The default policy can’t be deleted.";
  if (!reachesNobody(reachOf(access, entry.id))) {
    return "To delete it, first move its assistants and access levels to another policy.";
  }
  if (entry.deletionBlockedReason) return entry.deletionBlockedReason;
  return "deletionBlockedReason" in entry ? undefined : unsure;
}

export const readPolicies = (
  api: LibraryApi,
): Promise<{ policies: PolicyEntry[]; access: Access }> =>
  Promise.all([listPolicies(api), readAccess(api)]).then(([policies, access]) => ({
    policies,
    access,
  }));

/** The default policy first, then the others by name. */
export const defaultFirst = <T extends { readonly id: string; readonly name: string }>(
  policies: readonly T[],
  defaultPolicy: string,
): T[] => {
  const rank = ({ id }: T): number => (id === defaultPolicy ? 0 : 1);
  return policies.toSorted(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
};
