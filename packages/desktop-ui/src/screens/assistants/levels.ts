// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { pathPart } from "../../library/api.js";
import { isLive, type Access, type Connection, type Level } from "./access.js";
import { writeNewRules, writeRules, type Rules } from "./rules.js";
import { OwnerMessage, refusalCode } from "./shared.js";
import type { Library } from "../../library/library.js";

const count = (number: number, one: string): string =>
  `${number} ${number === 1 ? one : `${one}s`}`;

/** Who uses a level, where levels are offered as a choice. */
export function levelUsage({ connectionCount, devices }: Level): string {
  const used = [
    connectionCount ? count(connectionCount, "assistant") : "",
    devices.length > 0 ? count(devices.length, "integration") : "",
  ].filter(Boolean);
  return used.length > 0 ? used.join(" and ") : "Not in use";
}

/** Why a level cannot be called this, or nothing. */
export function levelNameProblem(
  name: string,
  levels: readonly Level[],
  own?: string,
): string | undefined {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return "Enter a name for this access level.";
  const taken = levels.some((level) => level.id !== own && level.name.toLowerCase() === wanted);
  return taken ? "An access level already uses this name. Choose another." : undefined;
}

export function freeLevelName(wanted: string, levels: readonly Level[]): string {
  for (let number = 1; ; number++) {
    const name = number === 1 ? wanted : `${wanted} ${number}`;
    if (levelNameProblem(name, levels) === undefined) return name;
  }
}

/** The level a connection is alone on, which nothing would use once it is gone. */
export function levelLeftUnused(access: Access, connection: Connection): Level | undefined {
  const level = access.levels.find(({ id }) => id === connection.levelId);
  if (!level || level.devices.length > 0) return undefined;
  const others = access.connections.filter(
    (item) => item.levelId === level.id && item.id !== connection.id && isLive(item),
  );
  const counted = level.connectionCount ?? others.length + 1;
  return others.length === 0 && counted <= 1 ? level : undefined;
}

/** The level or connection is no longer what the owner was shown, so nothing was changed. */
export class AccessMoved extends Error {}

const words: { readonly [code: string]: string } = {
  "level-name-taken": "An access level already uses this name. Choose another.",
  "level-in-use":
    "Integrations on this access level ask it for answers. Put them on another level before removing Answer.",
  "inactive-grant": "This connection was disconnected or its access ended.",
  "not-found": "This was removed on another device.",
};

async function explained<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const code = refusalCode(error);
    if (code?.startsWith("stale-")) throw new AccessMoved(code);
    throw code !== undefined && words[code] ? new OwnerMessage(words[code]) : error;
  }
}

const LEVELS = "/admin/access/levels";
const levelPath = (id: string): string => `${LEVELS}/${pathPart(id)}`;

export const createLevel = ({ owner }: Library, name: string, rules: Rules): Promise<void> =>
  explained(owner.send("POST", LEVELS, { body: { name, rules: writeNewRules(rules) } }));

/** Refused with `AccessMoved` unless the level still is as `shown`. */
export function saveLevel(
  { owner }: Library,
  shown: Level,
  change: { readonly name?: string; readonly rules?: Rules },
): Promise<void> {
  const { answer, direct } = shown.rules;
  const rules = change.rules && writeRules(change.rules, shown.rules);
  const revisions = {
    ...(answer ? { answer: answer.filterRevision ?? 0 } : {}),
    ...(direct ? { direct: direct.filterRevision ?? 0 } : {}),
  };
  const filtered =
    rules?.some((rule) => (rule.scopePolicies?.length ?? 0) > 0) ||
    Object.values(revisions).some((revision) => revision > 0);
  return explained(
    owner.send("PATCH", levelPath(shown.id), {
      body: {
        expectedRevision: shown.revision,
        ...(change.name === undefined ? {} : { name: change.name }),
        ...(rules ? { rules } : {}),
        ...(rules && filtered ? { expectedFilterRevisions: revisions } : {}),
      },
    }),
  );
}

export const deleteLevel = ({ owner }: Library, id: string): Promise<void> =>
  explained(owner.send("DELETE", levelPath(id))).catch((error: unknown) => {
    // Here the refusal means that anything at all is on the level.
    if (error instanceof OwnerMessage && error.message === words["level-in-use"]) {
      throw new OwnerMessage("Something uses this access level now, so it was not deleted.");
    }
    throw error;
  });

export const renameConnection = ({ owner }: Library, id: string, name: string): Promise<void> =>
  explained(owner.send("PATCH", `/admin/access/principals/${pathPart(id)}`, { body: { name } }));

export const disconnect = ({ owner }: Library, id: string): Promise<void> =>
  explained(owner.send("POST", "/portal/api/access/revoke", { body: { kind: "principal", id } }));

/** Moves one connection, bound to its permissions and the level's as they were shown. */
export const moveConnection = (
  { owner }: Library,
  connection: Connection,
  target: Level | { readonly newName: string },
): Promise<unknown> =>
  explained(
    owner.json("PUT", `/admin/access/connections/${pathPart(connection.id)}/level`, z.unknown(), {
      body: {
        expectedGrantRevision: connection.grantRevision,
        ...("newName" in target
          ? { newLevel: { name: target.newName } }
          : { levelId: target.id, expectedLevelRevision: target.revision }),
      },
    }),
  );
