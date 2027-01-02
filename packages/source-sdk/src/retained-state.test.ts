// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { pastEdge, readRetainedState, RetainedStateUnsupportedError } from "./retained-state.js";
import type { SourceStateSpec } from "./source-state.js";

const spec: SourceStateSpec<{ from: string }> = {
  version: 1,
  decode: (value) =>
    typeof (value as { from?: unknown }).from === "string" ? (value as { from: string }) : null,
};
const read = (answer: () => Promise<Record<string, unknown> | null>) =>
  readRetainedState({ readSyncState: answer }, spec, "fieldnotes:local");

describe("readRetainedState", () => {
  test("unwraps the state kept before the reset", async () => {
    const saved = { e: 1, v: 1, s: "fieldnotes:local", state: { from: "x" } };
    expect(await read(async () => saved)).toEqual({ from: "x" });
  });

  test("has nothing for a new source, an unreadable value, or a host without the facility", async () => {
    expect(await read(async () => null)).toBeUndefined();
    expect(await read(async () => ({ e: 1, v: 1, state: { other: 1 } }))).toBeUndefined();
    expect(await readRetainedState({}, spec, "fieldnotes:local")).toBeUndefined();
    expect(await readRetainedState(undefined, spec, "fieldnotes:local")).toBeUndefined();
  });

  test("a gateway too old to keep it is a fresh start, and any other failure is not", async () => {
    expect(
      await read(() => Promise.reject(new RetainedStateUnsupportedError("old"))),
    ).toBeUndefined();
    await expect(read(() => Promise.reject(new Error("unreachable")))).rejects.toThrow(
      "unreachable",
    );
  });
});

describe("pastEdge", () => {
  const now = new Date("2026-06-01T00:00:00.000Z");
  test.each([
    [undefined, "2025-06-01T00:00:00.000Z"],
    ["2023-02-01T00:00:00.000Z", "2023-02-01T00:00:00.000Z"],
    ["2026-01-01T00:00:00.000Z", "2025-06-01T00:00:00.000Z"],
    ["not a date", "2025-06-01T00:00:00.000Z"],
  ])("%s", (earlier, expected) => {
    expect(pastEdge(1, earlier, now).toISOString()).toBe(expected);
  });
});
