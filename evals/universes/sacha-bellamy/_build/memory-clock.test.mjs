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

it("shows the date roles on their own record and preserves every unshared time", () => {
  const pairs = Map.groupBy(tasks("beside"), ({ unit }) => unit.episode + "/" + unit.version);
  expect(pairs.size).toBe(36);
  for (const pair of pairs.values()) {
    const control = pair.find((p) => p.arm === "repeated").unit;
    const changed = pair.find((p) => p.arm === "beside").unit;
    expect(control.key).toEqual(changed.key);
    const items = (u) => JSON.parse(u.input.split("\n").at(-1)).items;
    const original = items(control);
    const local = items(changed);
    expect(local).toHaveLength(6);
    expect(changed.bytes).toBeLessThan(control.bytes);
    for (const [i, { ref, document }] of local.entries()) {
      const before = original[i];
      expect(ref.documentId).toBe(before.ref.documentId);
      expect(document.content).toBe(before.document.content);
      const same = changed.version === "same";
      const field = same
        ? "sourceCreatedAt = sourceUpdatedAt = updatedAt = ref.ts"
        : "sourceCreatedAt = ref.ts";
      expect(document[field]).toBe(before.ref.ts);
      if (!same) {
        expect(document.sourceUpdatedAt).toBe(before.document.sourceUpdatedAt);
        expect(document.updatedAt).toBe(before.document.updatedAt);
      }
      expect(ref.eventAt).toBe(before.ref.eventAt);
    }
  }
});

it("keeps the confirmation questions blind to which fields are joined", () => {
  const calls = tasks("transfer");
  expect(calls).toHaveLength(144);
  const pairs = Map.groupBy(calls, ({ unit }) => unit.episode + "/" + unit.version);
  expect(pairs.size).toBe(72);
  const scenes = new Set(),
    zones = new Set(),
    positions = new Set();
  let noEdit = 0,
    noEvent = 0;
  for (const pair of pairs.values()) {
    const left = pair.find(({ arm }) => arm === "repeated").unit;
    const right = pair.find(({ arm }) => arm === "beside").unit;
    expect(left.key).toEqual(right.key);
    expect(left.input.split("\n").slice(0, -1)).toEqual(right.input.split("\n").slice(0, -1));
    const { items } = JSON.parse(left.input.split("\n").at(-1));
    const local = JSON.parse(right.input.split("\n").at(-1));
    expect(items).toHaveLength(6);
    expect(local.items).toHaveLength(6);
    const idx = items.findIndex(({ ref }) => ref.documentId === left.key.documentId);
    expect(idx).toBeGreaterThanOrEqual(0);
    const selected = items[idx];
    positions.add(idx);
    scenes.add(selected.document.content);
    zones.add(selected.ref.ts.split(", ").at(-1));
    expect(local.items[idx].document.content).toBe(selected.document.content);
    if (left.key.edited === "unknown") {
      expect(selected.document.sourceUpdatedAt).toBeUndefined();
      expect(selected.document.updatedAt).toBe(selected.ref.ts);
      expect(local.items[idx].document["sourceCreatedAt = updatedAt = ref.ts"]).toBe(
        selected.ref.ts,
      );
      noEdit++;
    }
    if (left.key.scheduled === "unknown") {
      expect(selected.ref.eventAt).toBeUndefined();
      noEvent++;
    }
    expect(right.bytes).toBeLessThan(left.bytes);
  }
  expect(scenes.size).toBe(24);
  expect(zones.size).toBe(8);
  expect(positions.size).toBeGreaterThanOrEqual(4);
  expect(noEdit).toBe(12);
  expect(noEvent).toBe(12);
});
