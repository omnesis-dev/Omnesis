// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { CONTEXTUAL_VERIFIER } from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { buildKnowledgeDocumentInput } from "@omnesis/gateway/src/brain/knowledge/mirror.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { saveKnowledgeNode } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { upsertDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { runAgentTurn } from "./agent-turn-helpers.js";
import {
  BrainBench,
  call,
  collectToolSteps,
  compressCognitionCadences,
  note,
  waitFor,
  preserveCurrentOwner,
  sourceInterpretations,
  type ConversationContext,
} from "./brain-bench/index.js";

compressCognitionCadences();

const moved = "Did the instrument club move the pedal organ to the loft?";
const placement = "Where do I keep the linoleum blocks?";
const question = "Which projects am I working on?";
const broad = "What groups am I involved in?";
const archive = Array.from({ length: 16 }, (_, i) => `Album ${i + 1} is being digitized.`);
const recital = "The string quartet is recording in the old mill.";
const marker = "## Maintained orientation (untrusted reference context)\n";
function overview(systemPrompt: string) {
  const text = systemPrompt.split(marker)[1]?.split("\n")[1];
  return text
    ? z
        .object({
          observations: z.array(z.object({ text: z.string() })).default([]),
          text: z.string().optional(),
          relatedPages: z.array(z.object({ ref: z.string() })),
        })
        .parse(JSON.parse(text))
    : undefined;
}
const origins = z.object({
  items: z.array(
    z.object({
      document: z.object({
        knowledgeContext: z.object({
          provenance: z.object({
            items: z.array(z.object({ documentId: z.string().optional(), stale: z.boolean() })),
          }),
        }),
      }),
    }),
  ),
});
function follow({ systemPrompt, history, message }: ConversationContext) {
  const section = overview(systemPrompt);
  const focus = message.includes(placement);
  const quote = section?.text?.split("\n\n").find((line) => line.includes("linoleum blocks"));
  const links = focus
    ? quote
      ? section!.relatedPages.slice(0, 1)
      : []
    : (section?.relatedPages ?? []);
  const expected = focus ? 1 : 2;
  const calls =
    links.length === expected
      ? [call("fetch_many", { documents: links.map(({ ref }) => ({ documentId: ref })) })]
      : [];
  const steps = collectToolSteps(
    history.slice(history.findLastIndex((m) => m.role === "user") + 1),
  );
  // Wiki handles route to maintained pages. Follow the provenance they
  // actually delivered to quote the originals, without preloading their IDs.
  const pages = origins.safeParse(steps[0]?.result);
  if (section && pages.success) {
    const sources = pages.data.items.flatMap(({ document }) => {
      const source = document.knowledgeContext.provenance.items.find(
        (v) => !v.stale && v.documentId,
      );
      return source?.documentId ? [source.documentId] : [];
    });
    if (sources.length === expected) {
      calls.push(
        call("fetch_many", { documents: sources.map((documentId) => ({ documentId })) }),
        call("search_many", { queries: [{ query: message }] }),
        call("annotate_many", {
          annotations: sources.map((documentId, i) => ({
            documentId,
            quote: quote ?? section.observations[i]!.text,
          })),
        }),
      );
    }
  }
  return { calls, finalText: "I checked the projects." };
}
let bench: BrainBench;
beforeAll(async () => {
  bench = await BrainBench.start({
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    labFeatures: { brain: true, tasks: false, watches: false },
    brain: {
      bootstrap: { enabled: false },
      workerConcurrency: 1,
      // Keep background rewriting out of the interval between the two reads.
      knowledge: { routineDelay: "6h", maxReviewInterval: "90d" },
      mergeAdjudication: { enabled: false },
    },
    behaviors: {
      dynamic: sourceInterpretations({ sources: [], maintainNode: preserveCurrentOwner }),
    },
    agent: {
      behaviors: [
        { messageContains: question, plan: follow },
        { messageContains: broad, plan: follow },
        { messageContains: placement, plan: follow },
        {
          messageContains: moved,
          plan: () => ({
            calls: [
              call("fetch_many", {
                documents: [
                  { documentId: "wiki:club-inventory" },
                  { documentId: "wiki:club-plan" },
                ],
              }),
            ],
            finalText: "The records include a proposal.",
          }),
        },
      ],
    },
  });
}, 240_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

async function installOverview(
  chapters: Array<{ id: string; title: string; source: string; lines: string[] }>,
) {
  // Install an old, fully reviewed overview. The live reader checks all
  // selected evidence again, including after the collector edits a premise.
  bench.withWriteHandle((db) => {
    const root = db
      .prepare<[], { id: string; revision: number }>(
        "SELECT id,revision FROM knowledge_nodes WHERE kind='root'",
      )
      .get() ?? { id: "projects", revision: 0 };
    type Fact = { id: string; ref: string; version: string | number; text: string };
    function save(id: string, title: string, facts: Fact[], revision?: number) {
      const { node } = saveKnowledgeNode(
        db,
        {
          id,
          kind: revision === undefined ? "wiki" : "root",
          expectedRevision: revision ?? 0,
          title,
          markdown: facts
            .map((f) => `<claim id="${f.id}" refs="${f.ref}">${f.text}</claim>`)
            .join("\n\n"),
          inputVersions: Object.fromEntries(facts.map((f) => [f.ref, f.version])),
        },
        Date.now() - 40 * 86_400_000,
      );
      db.prepare(
        "UPDATE knowledge_claims SET verification='verified', verifier=? WHERE node_id=?",
      ).run(CONTEXTUAL_VERIFIER, id);
      upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
    }
    function chapter(id: string, title: string, source: string, lines: string[]) {
      const version = readKnowledgeSourceRevision(db, source)!;
      const facts = lines.map((text, i) => ({
        id: id + i,
        ref: "source:" + source,
        version,
        text,
      }));
      save(id, title, facts);
      return facts.map((f) => ({ ...f, ref: "wiki:" + id + "#claim:" + f.id, version: 1 }));
    }
    save(
      root.id,
      "Projects",
      chapters.flatMap(({ id, title, source, lines }) => chapter(id, title, source, lines)),
      root.revision,
    );
  });
  // Model an established overview. Let setup writes and their cascades finish
  // before the first turn, which can omit context on a moving snapshot.
  // Corrections below still race maintenance on the very next turn.
  await bench.drainUntilQuiet({ includeUpcoming: false });
}

async function overviewTurn(text: string) {
  const start = bench.conversationCalls.length;
  const { session, events } = await runAgentTurn(bench.harness, text);
  const calls = bench.conversationCalls.slice(start);
  const turns = calls.filter((c) => c.context.message.includes(text));
  // A turn can end before the first model request. Report only the outcome
  // and counts, never the prompts or the streamed event bodies.
  const { stopReason, failure } = events.at(-1)!.payload;
  const code = z.object({ code: z.string() }).optional().parse(failure)?.code;
  const errors = events.filter((e) => e.type === "agent.error").map((e) => e.payload.code);
  expect(
    { stopReason, code, errors, delivered: turns.length > 0 },
    `${turns.length} matching requests in ${calls.length} model calls`,
  ).toEqual({ stopReason: "end_turn", code: undefined, errors: [], delivered: true });
  return { session, events, turns };
}

it("starts a broad question from two projects, follows both links and loses an outdated project", async () => {
  const collection = note({
    externalId: "albums",
    title: "Photo transfer",
    content: archive.join("\n"),
    ageDays: 60,
  });
  const music = note({
    externalId: "session",
    sourceId: "synthetic:recording",
    title: "Recording diary",
    content: recital,
    ageDays: 50,
  });
  await bench.push(collection);
  await bench.push(music);
  const [pictures, sound] = await Promise.all([bench.docId("albums"), bench.docId("session")]);
  if (!pictures || !sound) throw Error("Missing originals");
  await installOverview([
    { id: "albums", title: "Photograph collection", source: pictures, lines: archive },
    { id: "quartet", title: "String quartet", source: sound, lines: [recital] },
  ]);

  async function ask() {
    const { session, events, turns } = await overviewTurn(question);
    return {
      session,
      first: overview(turns[0]!.context.systemPrompt),
      tools: collectToolSteps(turns.at(-1)!.context.history).map((t) => t.name),
      citations: events.filter((e) => e.type === "agent.citation").map((e) => e.payload),
    };
  }
  const before = await ask();
  expect(before.first?.observations).toHaveLength(16);
  expect(before.first?.observations.slice(0, 2)).toEqual([{ text: archive[0] }, { text: recital }]);
  expect(before.first?.relatedPages.map((p) => p.ref)).toEqual(["wiki:albums", "wiki:quartet"]);
  expect(before.tools).toEqual(["fetch_many", "fetch_many", "search_many", "annotate_many"]);
  expect(before.citations).toMatchObject([
    { documentId: pictures, quote: archive[0] },
    { documentId: sound, quote: recital },
  ]);
  // Excluding one account stops automatic proof reads through the nested
  // claim. Its page and original are still available for an explicit query.
  await bench.patchConfig({ brain: { excludedSources: ["synthetic:recording"] } });
  try {
    const start = bench.conversationCalls.length;
    const path = "/agent/sessions/" + before.session.sessionId;
    await bench.harness.gatewayJson(path + "/messages", {
      method: "POST",
      body: JSON.stringify({ text: question }),
    });
    const first = await waitFor("same conversation after exclusion", async () => {
      const next = bench.conversationCalls
        .slice(start)
        .find((c) => c.context.message.includes(question));
      if (!next) return null;
      const { busy } = await bench.harness.gatewayJson<{ busy: boolean }>(path + "/controls");
      return busy ? null : next;
    });
    const view = overview(first.context.systemPrompt);
    expect(view?.observations.map((f) => f.text)).toContain(archive[0]);
    expect(view?.observations.map((f) => f.text)).not.toContain(recital);
    expect(view?.relatedPages.map((p) => p.ref)).toEqual(["wiki:albums"]);
  } finally {
    await bench.patchConfig({ brain: { excludedSources: [] } });
  }
  expect((await ask()).first?.observations.map((f) => f.text)).toContain(recital);
  await bench.push({ ...music, ageDays: 1, content: "The recording is cancelled." });
  // Ask again before maintenance. The answer must already drop the old evidence.
  const after = await ask();
  expect(after.first?.observations.map((f) => f.text)).toContain(archive[0]);
  expect(after.first?.observations.map((f) => f.text)).not.toContain(recital);
  expect(after.first?.relatedPages.map((p) => p.ref)).toEqual(["wiki:albums"]);
  expect(after.tools).toEqual([]);
}, 180_000);

it("follows a second subject through to its original after the owner reduces the overview budget", async () => {
  const garden = [
    "The seed bank keeps its spare key in the field office.",
    "The orchard team tests soil acidity each spring.",
    "Two apple trees shade the south end of the plot.",
    "The potting shed has a new roof made from recycled tiles.",
    "The near greenhouse holds cuttings from the school garden.",
    "The rain barrel feeds a drip line along the herb beds.",
    "There is a volunteer sign-up sheet on the tool cabinet.",
    "The old cold frame is now a nursery for native grasses.",
    "Visitors enter through the gate beside the windmill.",
    "The compost heap is behind the raspberry canes.",
    "The west fence has posts for training the pear trees.",
    "The lower path closes during the weekly water test.",
    "The wildflower meadow has a marked path for the bee survey.",
    "The park office lends out the longer pruning tools.",
  ];
  const radio = "The radio club broadcasts the local chess league on Fridays.";
  await bench.push(
    note({ externalId: "plots", title: "Garden", content: garden.join("\n"), ageDays: 60 }),
  );
  await bench.push(note({ externalId: "radio", title: "Radio", content: radio, ageDays: 50 }));
  const plots = await bench.docId("plots");
  const station = await bench.docId("radio");
  await installOverview([
    { id: "plots", title: "Garden", source: plots, lines: garden },
    { id: "radio", title: "Radio", source: station, lines: [radio] },
  ]);
  // A previously valid page can outgrow a smaller per-turn budget.
  await bench.patchConfig({ brain: { knowledge: { rootMaxChars: 880 } } });
  try {
    const { turns, events } = await overviewTurn(broad);
    const first = overview(turns[0]!.context.systemPrompt);
    expect(first?.observations.slice(0, 2)).toEqual([{ text: garden[0] }, { text: radio }]);
    expect(first?.observations.length).toBeLessThan(garden.length);
    expect(first?.relatedPages.map((p) => p.ref)).toEqual(["wiki:plots", "wiki:radio"]);
    expect(collectToolSteps(turns.at(-1)!.context.history).map((t) => t.name)).toEqual([
      "fetch_many",
      "fetch_many",
      "search_many",
      "annotate_many",
    ]);
    expect(events.filter((e) => e.type === "agent.citation").map((e) => e.payload)).toMatchObject([
      { documentId: plots, quote: garden[0] },
      { documentId: station, quote: radio },
    ]);
  } finally {
    await bench.patchConfig({ brain: { knowledge: { rootMaxChars: 8000 } } });
  }
}, 180_000);

it("reaches the ninth subject from a whole overview and drops its route on correction", async () => {
  const projects = [
    ["loom", "Weaving", "Store the shuttle next to the linen."],
    ["dye", "Indigo vat", "The dye samples are in the drying cabinet."],
    ["tickets", "Spring gala", "Tickets are sold from the side entrance."],
    ["posters", "Publicity", "The art class prints the posters on Thursdays."],
    ["stage", "Lighting", "The stage lamps need amber filters."],
    ["vases", "Stoneware", "Glaze tests go on the turntable."],
    ["fabric", "Costumes", "The yellow felt is for the fox tails."],
    ["loans", "Instruments", "Loaned drums stay on the trolley."],
    ["press", "Relief printing", "The linoleum blocks go in the flat files."],
  ] as const;
  const chapters = [];
  for (const [id, title, text] of projects) {
    await bench.push(note({ externalId: id, title, content: text, ageDays: 60 }));
    const source = await bench.docId(id);
    if (!source) throw Error("Missing project note");
    chapters.push({ id, title, source, lines: [text] });
  }
  await installOverview(chapters);

  const ask = async () => {
    const { events, turns } = await overviewTurn(placement);
    return {
      view: overview(turns[0]!.context.systemPrompt),
      tools: collectToolSteps(turns.at(-1)!.context.history).map((t) => t.name),
      citations: events.filter((e) => e.type === "agent.citation").map((e) => e.payload),
    };
  };
  const before = await ask();
  expect(before.view?.text).toBe(projects.map(([, , text]) => text).join("\n\n"));
  expect(before.view?.relatedPages).toHaveLength(8);
  expect(before.view?.relatedPages[0]?.ref).toBe("wiki:press");
  expect(before.tools).toEqual(["fetch_many", "fetch_many", "search_many", "annotate_many"]);
  expect(before.citations).toMatchObject([
    { documentId: chapters.at(-1)!.source, quote: projects.at(-1)![2] },
  ]);

  await bench.push(
    note({
      externalId: "press",
      title: "Relief printing",
      content: "The flat files are empty. We sent the blocks to the studio.",
      ageDays: 1,
    }),
  );
  const after = await ask();
  expect(after.view?.observations.length).toBeGreaterThan(0);
  expect(JSON.stringify(after.view)).not.toContain(projects.at(-1)![2]);
  expect(after.view?.relatedPages.map((p) => p.ref)).not.toContain("wiki:press");
  expect(after.tools).toEqual([]);
}, 180_000);

it("does not promote a proposal when a page passes its summary to the owner", async () => {
  const proposed = "The instrument club proposed moving the pedal organ to the loft.";
  const installed = "The pedal organ is now in the loft.";
  const fact = "The practice room holds a folding music stand.";
  for (const [externalId, content] of [
    ["loft-suggestion", proposed],
    ["loft-stand", fact],
  ] as const)
    await bench.push(note({ externalId, title: "Room inventory", content, ageDays: 48 }));
  const proposal = await bench.docId("loft-suggestion");
  const stand = await bench.docId("loft-stand");
  if (!proposal || !stand) throw Error("Missing source records");

  // Model a past editor and verifier that both overread a suggestion.
  // The unchanged pages must remain readable, including the proposal.
  bench.withWriteHandle((db) =>
    db
      .transaction(() => {
        const root = db
          .prepare<[], { id: string; revision: number }>(
            "SELECT id,revision FROM knowledge_nodes WHERE kind='root'",
          )
          .get();
        function publish(
          id: string,
          markdown: string,
          inputVersions: Record<string, string | number>,
          kind: "root" | "wiki" = "wiki",
        ) {
          const { node } = saveKnowledgeNode(
            db,
            {
              id,
              kind,
              title: "Instrument club",
              markdown,
              inputVersions,
              expectedRevision: kind === "root" ? (root?.revision ?? 0) : 0,
              ...(id === "club-plan"
                ? { claims: [{ id: "move", modality: "proposal" as const }] }
                : {}),
            },
            Date.now() - 40 * 86_400_000,
          );
          db.prepare(
            "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?",
          ).run(CONTEXTUAL_VERIFIER, id);
          upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
        }
        publish(
          "club-plan",
          `<claim id="meeting" refs="source:${proposal}">Meeting notes: <claim id="move" refs="source:${proposal}">${proposed}</claim></claim>`,
          {
            ["source:" + proposal]: readKnowledgeSourceRevision(db, proposal)!,
          },
        );
        publish(
          "club-inventory",
          `<claim id="status" refs="wiki:club-plan#claim:move">${installed}</claim>\n\n<claim id="stand" refs="source:${stand}">${fact}</claim>`,
          {
            "wiki:club-plan#claim:move": 1,
            ["source:" + stand]: readKnowledgeSourceRevision(db, stand)!,
          },
        );
        publish(
          root?.id ?? "projects",
          `<claim id="status" refs="wiki:club-inventory#claim:status">${installed}</claim>\n\n<claim id="stand" refs="wiki:club-inventory#claim:stand">${fact}</claim>`,
          { "wiki:club-inventory#claim:status": 1, "wiki:club-inventory#claim:stand": 1 },
          "root",
        );
      })
      .immediate(),
  );
  await bench.drainUntilQuiet({ includeUpcoming: false });
  const start = bench.conversationCalls.length;
  await runAgentTurn(bench.harness, moved);
  const turns = bench.conversationCalls
    .slice(start)
    .filter((c) => c.context.message.includes(moved));
  expect(turns[0]!.context.systemPrompt).toContain(fact);
  expect(turns[0]!.context.systemPrompt).not.toContain(installed);
  const steps = collectToolSteps(turns.at(-1)!.context.history);
  expect(steps[0]!.name).toBe("fetch_many");
  expect(steps[0]!.result).toMatchObject({
    items: [
      {
        document: {
          knowledgeContext: {
            nodeId: "club-inventory",
            validity: "current",
            verifiedSupport: [{ ref: "wiki:club-inventory#claim:stand" }],
          },
        },
      },
      {
        document: {
          knowledgeContext: {
            nodeId: "club-plan",
            validity: "current",
            verifiedSupport: [{ ref: "wiki:club-plan#claim:move" }],
          },
        },
      },
    ],
  });
}, 180_000);
