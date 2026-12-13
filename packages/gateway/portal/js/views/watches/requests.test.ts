// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// What the Watches page says about agents' requests that are not a watch yet,
// and how a compile's outcome reads. All fixture data is invented.

import { describe, expect, test } from "vitest";

// @ts-expect-error — portal is plain JS without sibling declarations.
import { agentWatchRequestDisplay } from "./requests.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { watchCompileOutcome } from "./compile.js";

const agent = { displayName: "Assistant", narrativeName: "Assistant", clientName: null };
const NOW = 1_800_000_000_000;

describe("an agent's watch request on the Watches page", () => {
  test("says how long a compiling request has been going", () => {
    expect(
      agentWatchRequestDisplay(
        { status: "compiling", externalAgent: agent, startedAt: NOW - 75_000, condition: "A parcel ships." },
        NOW,
      ),
    ).toEqual({
      title: "Assistant asked for a watch",
      chip: { label: "Compiling", tone: "muted" },
      detail: "Compiling for 1 min 15 s",
    });
  });

  test("gives a refusal's fixed sentences, and points a failure at its transcript", () => {
    const refused = agentWatchRequestDisplay({
      status: "refused",
      externalAgent: agent,
      refusals: [{ code: "ambiguous_request", sentence: "The request is ambiguous." }],
    });
    expect(refused).toMatchObject({
      title: "Assistant's watch request could not be compiled",
      chip: { label: "Not compiled" },
      detail: "The request is ambiguous.",
    });
    expect(agentWatchRequestDisplay({ status: "failed", externalAgent: agent }).detail).toContain(
      "Open it to see why",
    );
  });
  test("prefers the compiler's explanation on the admin surface", () => {
    expect(agentWatchRequestDisplay({ status: "refused", externalAgent: agent,
      reasons: ["A body condition needs a document source."],
      refusals: [{ code: "ambiguous_request", sentence: "The request is ambiguous." }],
    }).detail).toBe("A body condition needs a document source.");
  });

});

describe("how a compile ended", () => {
  test("reads the run's status and failure code", () => {
    expect(watchCompileOutcome({ status: "completed" }).label).toBe("Compiled");
    expect(watchCompileOutcome({ status: "failed", failureCode: "refused" }).label).toBe(
      "Could not be compiled",
    );
    expect(watchCompileOutcome({ status: "failed", failureCode: "timed_out" }).label).toBe("Timed out");
    expect(watchCompileOutcome({ status: "failed", failureCode: "withdrawn" }).label).toBe("Withdrawn");
    expect(watchCompileOutcome({ status: "failed", failureCode: "compiler_failed" }).label).toBe("Failed");
  });
});
