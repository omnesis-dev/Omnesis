// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { temporalDisposition, temporalDispositionInstruction } from "./temporal-disposition.js";
import type { CognitionSynthesisRunPayload } from "../run-payloads.js";

test("only the exact pair and a known outcome can settle a versioned temporal review", () => {
  const payload: CognitionSynthesisRunPayload = {
    focus: "collision",
    temporalAnnotationIds: ["ta_a", "ta_b"],
    temporalVersions: [1, 2],
  };
  const run = { kind: "synthesis" as const, payload };
  expect(temporalDispositionInstruction(payload)).toContain("time-overlap ta_a ta_b");
  for (const text of ["done", "time-overlap ta_a ta_z unrelated", "time-overlap ta_a ta_b maybe"])
    expect(temporalDisposition(run, text)).toBe("missing");
  for (const outcome of ["unrelated", "duplicate", "uncertain", "stale", "actionable"])
    expect(temporalDisposition(run, `Review complete.\ntime-overlap ta_a ta_b ${outcome}`)).toBe(
      outcome,
    );
  expect(
    temporalDisposition({ ...run, payload: { focus: "collision", loopIds: ["l1", "l2"] } }, "done"),
  ).toBeNull();
});
