// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { validateConfig } from "./config-schema.js";
import { CONFIG_DEFAULTS } from "./config-defaults.js";

function errors(config: unknown): string[] {
  const result = validateConfig(config);
  return result.ok ? [] : result.errors.map((e) => `${e.path}: ${e.message}`);
}

const judge = (mergeCandidates: unknown) => ({ gateway: { backfill: { mergeCandidates } } });

describe("gateway.backfill.mergeCandidates — the merge judge", () => {
  test("defaults to off with the tuned cut points", () => {
    expect(CONFIG_DEFAULTS.gateway.backfill.mergeCandidates).toMatchObject({
      judge: "off",
      judgeThresholds: {
        samePersonMergeAt: 3,
        samePersonDismissAt: 0.5,
        individualsMergeAt: 0.8,
        individualsDismissAt: 0.1,
      },
    });
  });

  test("every mode parses, alone or with thresholds", () => {
    for (const mode of ["off", "shadow", "enforce"])
      expect(errors(judge({ judge: mode }))).toEqual([]);
    expect(
      errors(judge({ judge: "enforce", judgeThresholds: { samePersonMergeAt: 3.5 } })),
    ).toEqual([]);
    expect(errors(judge({ judge: "always" }))).not.toEqual([]);
  });

  test("each cut point stays on its scale", () => {
    for (const [key, bad] of [
      ["samePersonMergeAt", 4.5],
      ["samePersonDismissAt", -1],
      ["individualsMergeAt", 1.2],
      ["individualsDismissAt", -0.1],
    ] as const)
      expect(errors(judge({ judgeThresholds: { [key]: bad } })), key).not.toEqual([]);
    expect(errors(judge({ judgeThresholds: { unknownCut: 1 } }))).not.toEqual([]);
  });

  test("a dismissal cut point must sit below its merge cut point, defaults filling the gap", () => {
    expect(errors(judge({ judgeThresholds: { samePersonDismissAt: 3 } }))).not.toEqual([]);
    expect(errors(judge({ judgeThresholds: { samePersonMergeAt: 0.5 } }))).not.toEqual([]);
    expect(errors(judge({ judgeThresholds: { individualsDismissAt: 0.8 } }))).not.toEqual([]);
    expect(errors(judge({ judgeThresholds: { individualsMergeAt: 0.1 } }))).not.toEqual([]);
    expect(
      errors(judge({ judgeThresholds: { samePersonDismissAt: 1, individualsDismissAt: 0.3 } })),
    ).toEqual([]);
  });
});
