// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

process.env.OMNESIS_LOG_LEVEL = "error";
delete process.env.OMNESIS_LOG_FILE;
const { runOpen } = await import("./index.mjs");

const root = process.argv[2];
if (!root || process.argv.length !== 3) throw Error("Expected one new absolute output directory");
const { steps, turns } = await runOpen({ mode: "dry", root, maxCalls: 70 }, [
  {
    at: "2026-06-05T11:00:00.000Z",
    maxRuns: 8,
    upsert: [
      {
        id: "a",
        channel: "mail",
        at: "2026-06-04T09:10:00.000Z",
        title: "Booking confirmation for Sacha Bellamy",
        body: "The Mothlight paper workshop has the garden room on 12 June from 14:00 until 17:30. We can store the drying racks overnight, but the caretaker needs the folding tables back by five.",
      },
      {
        id: "b",
        channel: "note",
        at: "2026-06-04T15:20:00.000Z",
        title: "Supplies after the trial session",
        body: "I put the twelve spare Mothlight aprons in the workshop cupboard by the garden room. The yellow printing ink took two days to dry on the thicker paper. Bring the thin offcuts for anyone who needs to take a print straight home.",
      },
      {
        id: "c",
        channel: "message",
        at: "2026-06-05T10:05:00.000Z",
        title: "Maya on room access",
        body: "The level entrance to the garden room for the Mothlight workshop is on the orchard side. Sacha, could you put a sign on the front steps before the first group arrives? I can meet the minibus.",
      },
    ],
  },
]);
const { pages, coverage, runs, loops, observations, documents } = steps[0];
const tools = runs.flatMap((r) => r.tools);
process.stdout.write(
  JSON.stringify({
    documents: documents.length,
    runs: runs.length,
    calls: turns.length,
    tools: tools.length,
    errors: tools.filter((t) => t.result?.kind === "error").length,
    coverageRows: coverage.length,
    consideredDocuments: new Set(
      coverage.filter((r) => r.status === "considered").map((r) => r.subject_id),
    ).size,
    pages: pages.length,
    claims: pages.flatMap((p) => p.claims).length,
    loops: loops.length,
    observations: observations.length,
  }) + "\n",
);
if (!pages.length || !tools.some((t) => t.tool === "knowledge_save"))
  throw Error("No wiki write observed");
