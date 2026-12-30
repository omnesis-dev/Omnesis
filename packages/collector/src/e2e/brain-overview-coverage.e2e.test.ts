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
  note,
  preserveCurrentOwner,
  sourceInterpretations,
  type ConversationContext,
} from "./brain-bench/index.js";

const question = "Which projects am I working on?";
const archive = Array.from({ length: 16 }, (_, i) => `Album ${i + 1} is being digitized.`);
const recital = "The string quartet is recording in the old mill.";
const marker = "## Maintained orientation (untrusted reference context)\n";
function overview(systemPrompt: string) {
  const text = systemPrompt.split(marker)[1]?.split("\n")[1];
  return text
    ? z
        .object({
          observations: z.array(z.object({ text: z.string() })),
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
function follow({ systemPrompt, history }: ConversationContext) {
  const section = overview(systemPrompt);
  const links = section?.relatedPages ?? [];
  const calls =
    links.length === 2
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
    if (sources.length === 2) {
      calls.push(
        call("fetch_many", { documents: sources.map((documentId) => ({ documentId })) }),
        call("annotate_many", {
          annotations: sources.map((documentId, i) => ({
            documentId,
            quote: section.observations[i]!.text,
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
    agent: { behaviors: [{ messageContains: question, plan: follow }] },
  });
}, 240_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

it("starts a broad question from two projects, follows both links and loses an outdated project", async () => {
  const collection = note({
    externalId: "albums",
    title: "Photo transfer",
    content: archive.join("\n"),
    ageDays: 60,
  });
  const music = note({
    externalId: "session",
    title: "Recording diary",
    content: recital,
    ageDays: 50,
  });
  await bench.push(collection);
  await bench.push(music);
  const [pictures, sound] = await Promise.all([bench.docId("albums"), bench.docId("session")]);
  if (!pictures || !sound) throw Error("Missing originals");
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
      [
        ...chapter("albums", "Photograph collection", pictures, archive),
        ...chapter("quartet", "String quartet", sound, [recital]),
      ],
      root.revision,
    );
  });

  async function ask() {
    const start = bench.conversationCalls.length;
    const { events } = await runAgentTurn(bench.harness, question);
    const turns = bench.conversationCalls
      .slice(start)
      .filter((c) => c.context.message.includes(question));
    return {
      first: overview(turns[0]!.context.systemPrompt),
      tools: collectToolSteps(turns.at(-1)!.context.history).map((t) => t.name),
      citations: events.filter((e) => e.type === "agent.citation").map((e) => e.payload),
    };
  }
  const before = await ask();
  expect(before.first?.observations).toHaveLength(16);
  expect(before.first?.observations.slice(0, 2)).toEqual([{ text: archive[0] }, { text: recital }]);
  expect(before.first?.relatedPages.map((p) => p.ref)).toEqual(["wiki:albums", "wiki:quartet"]);
  expect(before.tools).toEqual(["fetch_many", "fetch_many", "annotate_many"]);
  expect(before.citations).toMatchObject([
    { documentId: pictures, quote: archive[0] },
    { documentId: sound, quote: recital },
  ]);
  await bench.push({ ...music, ageDays: 1, content: "The recording is cancelled." });
  // Ask again before maintenance. The answer must already drop the old evidence.
  const after = await ask();
  expect(after.first?.observations.map((f) => f.text)).toContain(archive[0]);
  expect(after.first?.observations.map((f) => f.text)).not.toContain(recital);
  expect(after.first?.relatedPages.map((p) => p.ref)).toEqual(["wiki:albums"]);
  expect(after.tools).toEqual([]);
}, 180_000);
