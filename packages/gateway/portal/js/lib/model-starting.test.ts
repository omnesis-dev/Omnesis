// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises a plain-JS portal helper.
import { afterEach, expect, it } from "vitest";
import { MODEL_START_MS, isModelStarting, modelChosen, modelCleared } from "./model-starting.js";

const loading = { kind: "http", available: false, backendKey: "local", model: "example-model" };

afterEach(() => modelCleared("agent"));

it("is starting for the first minute after it was chosen", () => {
  modelChosen("agent", 1_000);
  expect(isModelStarting("agent", loading, 1_000)).toBe(true);
  expect(isModelStarting("agent", loading, 1_000 + MODEL_START_MS - 1)).toBe(true);
  expect(isModelStarting("agent", loading, 1_000 + MODEL_START_MS)).toBe(false);
});

it("is not starting when nobody chose it here", () => {
  modelChosen("agent", 1_000);
  expect(isModelStarting("embedder", loading, 1_000)).toBe(false);
});

it("is not starting once it answers, or when it cannot do the work at all", () => {
  modelChosen("agent", 1_000);
  expect(isModelStarting("agent", { ...loading, available: true }, 2_000)).toBe(false);
  expect(isModelStarting("agent", { kind: "unresolved", reason: "No such model." }, 2_000)).toBe(false);
  expect(isModelStarting("agent", { kind: "disabled" }, 2_000)).toBe(false);
  expect(isModelStarting("agent", undefined, 2_000)).toBe(false);
});
