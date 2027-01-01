// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { accountsDocuments } from "./transfer/accounts.js";
import { editionsDocuments } from "./transfer/editions.js";
import { tripsDocuments } from "./transfer/trips.js";
import { yardDocuments } from "./transfer/yard.js";
import type { StreamDocument } from "./stream/types.js";

// Deliberately name only the development document exports. Importing the
// combined transfer index would also load the sealed storyline.
const arrival = (d: StreamDocument) => Date.parse(d.arrived ?? d.at);
const week = 7 * 86_400_000;

function schedule(documents: StreamDocument[]) {
  const corpus = new Map<string, StreamDocument>();
  const dates: string[] = [];
  const ordered = [...documents].sort(
    (a, b) => arrival(a) - arrival(b) || a.id.localeCompare(b.id),
  );
  let pending = 0;
  for (const [i, d] of ordered.entries()) {
    const at = arrival(d);
    if (
      !d.id ||
      !Number.isFinite(at) ||
      !Number.isFinite(Date.parse(d.at)) ||
      (d.deleted !== undefined && !(Date.parse(d.deleted) > at))
    )
      throw Error("Invalid transfer original");
    // Keep a citation stable across steps, withdrawals and unrelated inserts.
    // Never expose a storyline, document number or source ID in the label.
    const label =
      "rx" +
      createHash("sha256")
        .update("transfer-dev\0" + d.id)
        .digest("hex")
        .slice(0, 12);
    if (corpus.has(label)) throw Error("Duplicate transfer record or label");
    corpus.set(label, d);
    pending++;

    // Publish at the last actual arrival, including an entire timestamp tie.
    // Flush small groups before a long pause instead of withholding evidence
    // until the next burst or rounding a cutoff past an intraday read.
    const next = ordered[i + 1];
    if (!next || (arrival(next) > at && (pending >= 4 || arrival(next) - at >= week))) {
      dates.push(new Date(at).toISOString());
      pending = 0;
    }
  }
  return { corpus, dates };
}

const dev = schedule([
  ...tripsDocuments,
  ...editionsDocuments,
  ...yardDocuments,
  ...accountsDocuments,
]);
export const transferCorpus: ReadonlyMap<string, StreamDocument> = dev.corpus;
export const transferDates = dev.dates;
