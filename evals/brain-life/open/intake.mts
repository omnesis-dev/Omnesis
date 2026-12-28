// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hash, ROUTINE_MINUTES, type Episode } from "./records.mjs";
import type { Original } from "./snapshot.mjs";
import type { BrainBench } from "../../../packages/collector/src/e2e/brain-bench/bench.js";

export function openSettings(first: Episode) {
  return {
    initialClockMs: Date.parse(first.receivedAt ?? first.at),
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    clock: "virtual",
    labFeatures: { brain: true, tasks: true, watches: false },
    extraGatewayConfig: { self: { name: "Sacha Bellamy" } },
    brain: {
      bootstrap: { enabled: false },
      mergeAdjudication: { enabled: false },
      derivationBarrier: "0s",
      documentUpdateDebounce: "0s",
      workerConcurrency: 1,
      knowledge: {
        soonDelay: first.receivedAt ? "5m" : "0s",
        routineDelay: first.receivedAt ? ROUTINE_MINUTES + "m" : "0s",
        maxFailedAttempts: 1,
      },
    },
  } as const;
}

/** The two arms replay the same arrivals, channels, withdrawals and
 * replacements. Fixture keys and receipt dates stay outside the corpus. */
export async function ingestEpisode(
  bench: BrainBench,
  episode: Episode,
  originals: Map<string, Original>,
) {
  for (const key of episode.remove ?? []) {
    const original = originals.get(key)!;
    await bench.deleteDoc(original.id);
    original.removed = true;
  }
  if (episode.upsert.length) {
    const docs = episode.upsert.map((r) => {
      const channel = r.channel ?? "mail";
      const account = "synthetic:" + channel;
      return {
        externalId: hash(r.id),
        sourceId: account,
        providerId: account,
        title: r.title,
        content: r.body,
        documentType: channel === "mail" ? "email" : channel,
        sourceCreatedAt: originals.get(r.id)?.created ?? r.at,
        sourceUpdatedAt: r.at,
      };
    });
    await bench.harness.pushDocuments(docs);
    for (const [i, doc] of docs.entries()) {
      const key = episode.upsert[i].id;
      const id = await bench.docId(doc.externalId);
      if (originals.has(key) && originals.get(key)?.id !== id) throw Error("Unstable document ID");
      originals.set(key, {
        id,
        created: doc.sourceCreatedAt,
        removed: false,
        documentHash: hash([
          doc.title,
          doc.content,
          Date.parse(doc.sourceCreatedAt),
          Date.parse(doc.sourceUpdatedAt),
        ]),
      });
    }
  }
  await bench.harness.refreshSearchSnapshot();
}
