// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import type { Probe } from "./queries/index.js";

// A comparison of two identical subsets is still incomplete. Commit to each
// full assignment independently of the captures. The roster test checks these
// fingerprints against questions(split) without loading stories in reports.
const assignments = new Map([
  ["holdout", "e6f3564a6732bb046357d7bc5db79824d7747f47261df1fd14c0ff236a4b81c6"],
  ["stream-holdout", "49f8dbe6b53b390427d5247c2a5492407ccd3a4f25db2d9a1deecf734e5074ab"],
  ["stream-transfer-holdout", "5f13f24cd69849fd70ffe487006bbbd51c2f924bdec30504723851d68d01196d"],
  ["stream-pressure-holdout", "5a5683676ecfe0f9e82006479a22e016b6a7ec75a6d0a9647c730ff922c91175"],
  [
    "stream-longitudinal-holdout",
    "5efcd3c4afa6b48b5896d063ff4c93fdc7fabd150306744b107bb553a5bdd84a",
  ],
]);

/** Apply to whole-run collection and reporting. Individual requests and
 * intermediate menus can intentionally contain only some questions. */
export function assertHoldoutRoster(split: string, packets: readonly { probe: Probe }[]) {
  const hidden = split.endsWith("holdout");
  if (packets.some(({ probe }) => !!probe.holdout !== hidden))
    throw Error("Inconsistent held-out split");
  if (!hidden) return;

  // Packet order is immaterial. Evidence order is part of each assignment.
  // Project fields explicitly so JSON property order cannot affect custody.
  const rows = packets
    .map(({ probe }) => probe)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((q) => [
      q.id,
      q.question,
      q.asOf ?? null,
      q.kind,
      q.answer,
      q.evidence.map((e) => [e.key, e.part, e.anchor]),
    ]);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([split, rows]))
    .digest("hex");
  if (assignments.get(split) !== fingerprint)
    throw Error("Incomplete or changed holdout assignment");
}
