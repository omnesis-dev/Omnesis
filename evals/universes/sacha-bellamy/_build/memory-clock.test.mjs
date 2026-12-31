// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { it, expect } from "vitest";
import { tasks, grade } from "../../../brain-life/sections/clock.mts";

it("preserves all records, local dates and time distinctions between the two views", () => {
  const calls = tasks();
  expect(calls).toHaveLength(72);
  expect(new Set(calls.map((c) => c.unit.input)).size).toBe(72);
  const scenes = Map.groupBy(calls, ({ unit: u }) => u.episode + "/" + u.version);
  expect(scenes.size).toBe(36);
  const zones = new Set(),
    positions = new Set();
  let absent = 0;
  for (const pair of scenes.values()) {
    expect(pair).toHaveLength(2);
    const before = pair.find((p) => p.arm === "repeated").unit,
      after = pair.find((p) => p.arm === "shared").unit;
    expect(after.key).toEqual(before.key);
    expect(after.bytes).toBeLessThan(before.bytes);
    expect(before.input.split("\n").slice(0, -1)).toEqual(after.input.split("\n").slice(0, -1));
    const raw = JSON.parse(before.input.split("\n").at(-1));
    const { fieldsEqualToRefTs, ...compact } = JSON.parse(after.input.split("\n").at(-1));
    expect(compact.items).toHaveLength(6);
    expect(fieldsEqualToRefTs.length).toBeGreaterThanOrEqual(1);
    for (const { ref, document } of raw.items) {
      expect(ref.documentType).toBe("event");
      expect(document.metadata.documentType).toBe("event");
      expect(document.metadata).not.toHaveProperty("sourceUpdatedAt");
      expect(document.metadata).not.toHaveProperty("sourceCreatedAt");
      expect(document.metadata.extra?.start).toBe(ref.eventAt);
    }
    const i = compact.items.findIndex((d) => d.ref.documentId === before.key.documentId);
    expect(i).toBeGreaterThanOrEqual(0);
    positions.add(i);
    zones.add(compact.items[i].ref.ts.split(", ").at(-1));
    for (const item of compact.items) {
      for (const field of fieldsEqualToRefTs) {
        expect(field).toMatch(
          /^document\.(?:metadata\.)?(?:sourceCreatedAt|sourceUpdatedAt|updatedAt)$/u,
        );
        const path = field.split("."),
          k = path.pop();
        const parent = path.reduce((p, key) => p[key], item);
        expect(Object.hasOwn(parent, k)).toBe(false);
        parent[k] = item.ref.ts;
      }
    }
    expect(compact).toEqual(raw);
    const { key } = before;
    expect(grade(key, key).correct).toBe(true);
    expect(grade(key, undefined).correct).toBe(false);
    expect(
      grade(key, { ...key, documentId: compact.items[(i + 1) % 6].ref.documentId }),
    ).toMatchObject({ correct: false, wrongId: true });
    if (before.version === "incomplete") {
      const field = key.edited === "unknown" ? "edited" : "scheduled";
      expect(key[field]).toBe("unknown");
      expect(grade(key, { ...key, [field]: key.created })).toMatchObject({
        correct: false,
        invented: true,
      });
      absent++;
    }
  }
  expect(absent).toBe(12);
  expect(positions.size).toBeGreaterThanOrEqual(4);
  expect(zones.size).toBe(6);
});
