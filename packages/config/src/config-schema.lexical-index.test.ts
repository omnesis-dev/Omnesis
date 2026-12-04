// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { validateConfig } from "./config-schema.js";
import { CONFIG_DEFAULTS } from "./config-defaults.js";
import { describeConfigSchema, type ConfigNode } from "./config-describe.js";

function errors(config: unknown): string[] {
  const result = validateConfig(config);
  return result.ok ? [] : result.errors.map((e) => `${e.path}: ${e.message}`);
}

function nodeAt(path: string[]): ConfigNode | undefined {
  let node: ConfigNode | undefined = describeConfigSchema();
  for (const key of path) {
    node = node?.kind === "object" ? node.children.find((c) => c.path.at(-1) === key) : undefined;
  }
  return node;
}

const cap = (deltaMaxPostings: unknown) => ({ search: { lexicalIndex: { deltaMaxPostings } } });

describe("search.lexicalIndex.deltaMaxPostings — the keyword index's change cap", () => {
  test("defaults to the cap every ranker had before it was a setting", () => {
    expect(CONFIG_DEFAULTS.search.lexicalIndex.deltaMaxPostings).toBe(2_000_000);
  });

  test("accepts whole numbers from 100000 to 50000000", () => {
    for (const value of [100_000, 2_000_000, 8_000_000, 50_000_000])
      expect(errors(cap(value))).toEqual([]);
    expect(errors({ search: { lexicalIndex: {} } })).toEqual([]);
  });

  test("refuses a cap outside that range, a fraction, or anything but a number", () => {
    for (const value of [0, 99_999, 50_000_001, 1_500_000.5, "2000000", null, -1])
      expect(errors(cap(value)), String(value)).not.toEqual([]);
  });

  test("refuses an unknown key beside it", () => {
    expect(errors({ search: { lexicalIndex: { deltaMaxPosting: 2_000_000 } } })).not.toEqual([]);
  });

  test("says what it costs and when it takes effect", () => {
    const description = nodeAt(["search", "lexicalIndex", "deltaMaxPostings"])?.description;
    expect(description).toMatch(/20 MB per million/);
    expect(description).toMatch(/restarts/);
  });
});
