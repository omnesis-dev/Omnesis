// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { dev } from "./dev.mjs";
import { holdout } from "./holdout.mjs";
import { worldId, type Arm, type Life, type Split } from "./material.mjs";

const suites = { dev, holdout };
function roster(split: Split) {
  const items = new Map<string, { life: Life; arm: Arm }>();
  for (const life of suites[split]) {
    for (const arm of [0, 1] as const) {
      const id = worldId(life, arm);
      if (items.has(id)) throw Error("Duplicate sleep-world id");
      items.set(id, { life, arm });
    }
  }
  return items;
}

export function schedule(split: Split): string[] {
  return [...roster(split).keys()].sort();
}

export function locate(split: Split, id: string) {
  const record = roster(split).get(id);
  if (!record) throw Error("Unknown sleep-world id");
  return record;
}
