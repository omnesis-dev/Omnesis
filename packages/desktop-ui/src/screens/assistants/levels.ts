// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Level } from "./access.js";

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
