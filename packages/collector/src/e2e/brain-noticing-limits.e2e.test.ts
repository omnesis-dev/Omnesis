// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  note,
  preserveCurrentOwner,
  ref,
  sourceInterpretations,
  waitFor,
} from "./brain-bench/index.js";
import { localHour } from "./brain-bench/local-calendar.js";

compressCognitionCadences();

const draft = "The Windreed exhibition may use the east entrance.";
const decision = "The Windreed exhibition will use the west entrance during roof repairs.";
const programme = note({
  externalId: "windreed-programme",
  title: "Windreed exhibition programme",
  content: draft.padEnd(8192, "\nGallery map and room index. ") + decision,
});
let bench: BrainBench;
let programmeReady = false;

// Both the document id and the resume cursor must reach the model on the wire.
const documentId = ref("search_many", "items.0.results.0.documentId");
const cursor = ref("fetch_many", "items.0.document.contentRange.nextOffset");
const search = (query: string) => call("search_many", { queries: [{ query }] });
const record = (summary: string) =>
  call("observation_note", {
    summary,
    citations: [documentId],
    claims: [{ docId: documentId, quote: summary }],
  });

beforeAll(async () => {
  bench = await BrainBench.start({
    experimental: true,
    clock: "virtual",
    universe: "e2e-minimal",
    syncSources: false,
    labFeatures: { brain: true, tasks: false, watches: false },
    brain: {
      bootstrap: { enabled: false },
      synthesis: { enabled: true, cadenceHours: 6, maxPerDay: 1 },
      knowledge: { soonDelay: "0s", routineDelay: "0s" },
    },
    behaviors: {
      dynamic: sourceInterpretations({ sources: [], maintainNode: preserveCurrentOwner }),
      behaviors: [
        {
          flavour: "synthesis.noticing",
          plan: () => ({
            calls: programmeReady
              ? [
                  search("Windreed"),
                  search("Windreed extension"),
                  search("Windreed timetable"),
                  call("observation_list"),
                  call("fetch_many", { documents: [{ documentId }] }),
                  record(draft),
                  call("fetch_many", { documents: [{ documentId, contentOffset: cursor }] }),
                  record(decision),
                ]
              : [
                  call("observation_note", {
                    summary: draft,
                    citations: ["unread-programme"],
                    claims: [{ docId: "unread-programme", quote: draft }],
                  }),
                ],
          }),
        },
      ],
    },
  });
}, 300_000);

afterAll(async () => {
  await bench?.destroy();
}, 60_000);

async function settledPass(at: number) {
  const key = "synthesis:noticing:" + bench.clock.localDay(at);
  const pass = await waitFor(
    key,
    async () => {
      const runs = await bench.obs.runs({ kind: "synthesis" });
      const row = runs.items.find((r) => r.dedupeKey === key);
      return row && row.status !== "pending" ? row : null;
    },
    60_000,
  );
  expect(pass).toMatchObject({ status: "completed", attempts: 1 });
  return pass;
}

it("uses repeated refusals to narrow the next day's searches and still verifies the final page", async () => {
  const { now } = await bench.clock.now();
  const tomorrow = localHour(localHour(now, 12) + 86_400_000, 12);
  const following = localHour(tomorrow + 86_400_000, 12);
  // Two completed days with ordinary tool errors trigger a compact third
  // pass. No seeded usage, fabricated budget or failed run is needed.
  for (const day of [now, tomorrow]) {
    if (day !== now) await bench.clock.set(day);
    const pass = await settledPass(day);
    expect(pass.usage?.toolErrors).toBe(1);
    expect(await bench.obs.executedTools(pass.id)).toMatchObject([
      { tool: "observation_note", result: { code: "source_read_required" } },
    ]);
    await bench.drainUntilQuiet();
  }
  // A compact pass has one comparison. Similar repair titles on two
  // unrelated tickets must leave room for the real change of booking.
  const earlier = tomorrow - 4 * 86_400_000;
  const [id, , , revised, booked] = await bench.pushAndSettle([
    { ...programme, at: tomorrow },
    note({ externalId: "stand", title: "Portable stand canopy repairs KT-416", at: tomorrow }),
    note({ externalId: "rig", title: "Portable stand canopy repairs KT-714", at: earlier }),
    note({
      externalId: "revised",
      title: "Garden tables reservation confirmed FT-364",
      at: tomorrow,
    }),
    note({ externalId: "booked", title: "Garden tables requested FT364", at: earlier }),
  ]);
  await bench.harness.refreshSearchSnapshot();
  programmeReady = true;
  await bench.clock.set(following);
  const pass = await settledPass(following);
  const prompt = await bench.obs.promptFor(pass.id);
  expect(prompt).toContain("Recent passes repeatedly encountered errors");
  expect(prompt).toContain(JSON.stringify([{ ids: [revised, booked], mode: "change" }]));
  expect(await bench.obs.executedTools(pass.id)).toMatchObject([
    {
      tool: "search_many",
      result: { items: [{ kind: "search.results", results: [{ documentId: id }] }] },
    },
    { tool: "search_many", result: { kind: "search.batch" } },
    { tool: "search_many", result: { code: "reflection_limit" } },
    { tool: "observation_list", result: { kind: "structured" } },
    {
      tool: "fetch_many",
      result: { items: [{ document: { contentRange: { nextOffset: 8192 } } }] },
    },
    { tool: "observation_note", result: { code: "source_read_required" } },
    { tool: "fetch_many", args: { documents: [{ documentId: id, contentOffset: 8192 }] } },
    { tool: "observation_note", result: { kind: "structured" } },
  ]);
  await bench.drainUntilQuiet();
  expect(await bench.obs.observationsMatching("Windreed")).toMatchObject([
    {
      createdByRun: pass.id,
      summary: decision,
      citations: [id],
      claims: [{ docId: id, quote: decision }],
    },
  ]);
}, 240_000);
