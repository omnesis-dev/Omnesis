// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import {
  AuxiliaryRestoreObservation,
  type AuxiliaryRestoreObserver,
} from "./restore-observation.js";

test("nested failure is first observed, with later cleanup kept distinct from failure origin", () => {
  const events: Parameters<AuxiliaryRestoreObserver>[0][] = [];
  const outer = new AuxiliaryRestoreObservation((event) => events.push(event), "entry-prefix");
  outer.enter("entry-rebuild");
  const inner = new AuxiliaryRestoreObservation(outer.observe, "analytics-engine");
  inner.enter("analytics-source-attach");
  inner.failed();
  inner.enter("analytics-cleanup");
  inner.failed();
  outer.failed();
  outer.enter("entry-cleanup");
  expect(events.filter((event) => event.event === "failed")).toEqual([
    { phase: "analytics-source-attach", event: "failed" },
  ]);
  expect(events.at(-1)).toEqual({ phase: "entry-cleanup", event: "entered" });
  expect(events.every((event) => Object.keys(event).sort().join(",") === "event,phase")).toBe(true);
});

test("observer failure disables its nested callbacks without throwing into operations", () => {
  let calls = 0;
  const outer = new AuxiliaryRestoreObservation(() => {
    calls++;
    throw new Error("invented diagnostic failure");
  }, "entry-prefix");
  expect(() => {
    const inner = new AuxiliaryRestoreObservation(outer.observe, "analytics-engine");
    inner.enter("analytics-crypto");
    inner.failed();
    outer.failed();
  }).not.toThrow();
  expect(calls).toBe(1);
});

test("contexts are invocation-local and event copies contain only closed labels", () => {
  const first: unknown[] = [],
    second: unknown[] = [];
  const a = new AuxiliaryRestoreObservation((event) => first.push(event), "entry-prefix");
  const b = new AuxiliaryRestoreObservation((event) => second.push(event), "analytics-engine");
  a.enter("entry-authentication");
  b.enter("analytics-settings");
  b.failed();
  a.failed();
  expect(first.at(-1)).toEqual({ phase: "entry-authentication", event: "failed" });
  expect(second.at(-1)).toEqual({ phase: "analytics-settings", event: "failed" });
});

test("unknown runtime labels disable observation without publishing private content", () => {
  const events: unknown[] = [];
  const observation = new AuxiliaryRestoreObservation(
    (event) => events.push(event),
    "entry-prefix",
  );
  observation.observe({
    phase: "invented-private-secret",
    event: "entered",
  } as unknown as Parameters<AuxiliaryRestoreObserver>[0]);
  observation.enter("entry-rebuild");
  observation.failed();
  expect(events).toEqual([{ phase: "entry-prefix", event: "entered" }]);
  expect(JSON.stringify(events)).not.toContain("invented-private-secret");
});
