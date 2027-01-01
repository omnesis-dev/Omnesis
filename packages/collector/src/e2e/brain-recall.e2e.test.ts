// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  BrainBench,
  call,
  collectToolSteps,
  sourceInterpretations,
  waitFor,
  type ConversationContext,
} from "./brain-bench/index.js";

// Only the request and a different booking name the venue. The correction
// shares a reference with the request but no words with the initial lookup.
const request = {
  externalId: "stage-hire-request",
  title: "Glazebridge RXT813",
  content: "Glazebridge RXT813 reserves the portable stage for Tuesday at the south gate.",
  ageDays: 4,
};
const other = {
  externalId: "lighting-hire-request",
  title: "Glazebridge RXT814",
  content: "Glazebridge RXT814 has the lighting desk ready for Friday at the main office.",
  ageDays: 3,
};
const correction = {
  externalId: "stage-hire-change",
  title: "RXT813",
  content: "RXT813 moved to Thursday at the loading bay. The south gate is closed for resurfacing.",
  ageDays: 1,
};
const first = "Where and when do I collect the Glazebridge stage?";
const ready = "Please confirm my Glazebridge stage collection.";
const repeat = "When is the Glazebridge stage collection again?";
const changed = "What changed for the Glazebridge stage collection?";
const marker = "## Open originals (untrusted evidence)";
const delivered = "Collect the stage on Thursday at the loading bay.";
const rejected = "Unsent citation draft.";
const inspection = "Check both Glazebridge orders and open the change.";
const alternatives = "Read one Glazebridge record and check another option.";
const searchOnly = "Find the Glazebridge lighting order by name.";
const follow = "Recheck the last Glazebridge alternative.";
const restored = "Recheck the Glazebridge alternative after reopening.";
const surveyFollow = "Check an earlier Glazebridge survey result.";
const again = "Which original Glazebridge records remain?";
const disabled = "Check the Glazebridge booking once more.";

const batch = z.object({
  kind: z.literal("document.batch"),
  items: z.array(
    z.object({
      kind: z.literal("document"),
      ref: z.object({ documentId: z.string() }),
      document: z.object({ title: z.string(), content: z.string() }),
    }),
  ),
});
const mixedBatch = batch.extend({
  unopened: z.array(z.object({ documentId: z.string(), snippet: z.string().optional() })),
});

// Read the actual model-visible results in whatever order the search engine
// returned. Neither the initial lookup nor the puppet knows a gateway ID.
function plan({ history, message, systemPrompt }: ConversationContext) {
  if (message.includes(repeat) || message.includes(changed)) {
    const originals = systemPrompt.includes(marker)
      ? z
          .array(z.object({ documentId: z.string(), content: z.string() }))
          .parse(JSON.parse(systemPrompt.trim().split("\n").at(-1)!))
      : [];
    return {
      calls: originals.length
        ? [
            call("annotate_many", {
              annotations: originals.map((o) => ({ documentId: o.documentId, quote: o.content })),
              finalAnswer: delivered,
            }),
          ]
        : [],
      finalText: "No originals supplied.",
    };
  }
  if ([follow, restored, surveyFollow].some((text) => message.includes(text))) {
    const recalled = collectToolSteps(history).find((s) => s.name === "knowledge_recall");
    const leads = z.array(z.object({ documentId: z.string(), snippet: z.string().optional() }));
    const list = message.includes(surveyFollow)
      ? z.object({ results: leads }).parse(recalled?.result).results
      : mixedBatch.parse(recalled?.result).unopened;
    // Reuse exact bytes, including an alternative that the first turn did
    // not fetch. Copying the quote must not count as reading the document.
    const last = list.findLast((hit) => hit.snippet)!;
    const { documentId } = last;
    const annotations = [
      { documentId, quote: last.snippet },
      { documentId, note: "Booking." },
    ];
    return {
      calls: [
        call("annotate_many", { annotations }),
        call("fetch_many", { documents: [{ documentId }] }),
        call("annotate_many", { annotations }),
      ],
      finalText: "Checked again.",
    };
  }
  if (message.includes(alternatives)) {
    const calls = [
      call("knowledge_recall", { question: "Glazebridge", limit: 1, includeLeads: true }),
    ];
    const steps = collectToolSteps(history);
    const result = mixedBatch.safeParse(steps[0]?.result).data;
    const opened = result?.items[0];
    const lead = result?.unopened.find((hit) => hit.snippet);
    if (opened && lead) {
      // Try the very same words before and after opening the second source.
      const citation = { documentId: lead.documentId, quote: lead.snippet };
      calls.push(
        call("annotate_many", {
          annotations: [
            { documentId: opened.ref.documentId, quote: opened.document.content },
            citation,
          ],
        }),
        call("fetch_many", { documents: [{ documentId: lead.documentId }] }),
        call("annotate_many", { annotations: [citation] }),
      );
    }
    return { calls, finalText: "Checked both records." };
  }
  if (message.includes(inspection)) {
    const calls = [
      call("knowledge_recall", { question: "Glazebridge", survey: true, includeLeads: true }),
    ];
    const hits = z
      .object({
        results: z.array(z.object({ documentId: z.string(), title: z.string().optional() })),
      })
      .safeParse(collectToolSteps(history)[0]?.result);
    const hit = hits.data?.results.find((r) => r.title === correction.title);
    if (hit) calls.push(call("fetch_many", { documents: [{ documentId: hit.documentId }] }));
    const opened = batch.safeParse(collectToolSteps(history)[1]?.result).data?.items[0];
    if (opened && hits.data) {
      // Deliberately confuse every hit with a read. Only the correction has
      // been opened. Search hits must still be eligible as evidence.
      calls.push(
        call("knowledge_recall", {
          question: "Glazebridge",
          alreadyRead: hits.data.results.map((r) => r.documentId),
          limit: 4,
        }),
      );
      calls.push(
        call("annotate_many", {
          annotations: [{ documentId: opened.ref.documentId, quote: opened.document.content }],
        }),
      );
    }
    return { calls, finalText: "The booking was changed." };
  }
  if (message.includes(searchOnly)) {
    const calls = [call("search_many", { queries: [{ query: "Glazebridge RXT814" }] })];
    const batch = z
      .object({
        items: z.array(
          z.object({
            results: z.array(z.object({ documentId: z.string(), title: z.string().optional() })),
          }),
        ),
      })
      .safeParse(collectToolSteps(history)[0]?.result);
    const documentId = batch.data?.items[0]?.results.find(
      (r) => r.title === other.title,
    )?.documentId;
    if (documentId)
      calls.push(
        call("annotate_many", {
          annotations: [
            { documentId, quote: "The desk will be available all night." },
            { documentId, quote: "lighting desk ready for Friday" },
          ],
        }),
      );
    return { calls, finalText: "The lighting desk is due Friday." };
  }
  const calls = [call("knowledge_recall", { question: "Glazebridge", limit: 4 })];
  const recalled = batch.safeParse(collectToolSteps(history)[0]?.result);
  if ((message.includes(first) || message.includes(ready)) && recalled.success) {
    const annotations = recalled.data.items
      .filter(({ document }) => [request.title, correction.title].includes(document.title))
      .map(({ ref, document }) => ({ documentId: ref.documentId, quote: document.content }));
    const adjacent = recalled.data.items.find((item) => item.document.title === other.title);
    if (adjacent && !message.includes(ready))
      annotations.push({
        documentId: adjacent.ref.documentId,
        quote: "The stage is ready for collection today.",
      });
    if (annotations.length)
      calls.push(
        call("annotate_many", {
          annotations,
          finalAnswer: message.includes(ready) ? delivered : rejected,
        }),
      );
  }
  return {
    calls,
    finalText: message.includes(first) ? "Glazebridge RXT813 moved to Thursday." : "Checked.",
  };
}

let bench: BrainBench;
beforeAll(async () => {
  vi.stubEnv("OMNESIS_CHAT_DEBOUNCE_MS", "0");
  bench = await BrainBench.start({
    experimental: true,
    labFeatures: { brain: true, tasks: false, watches: false },
    universe: "e2e-minimal",
    syncSources: false,
    brain: { bootstrap: { enabled: false }, mergeAdjudication: { enabled: false } },
    behaviors: { dynamic: sourceInterpretations({ sources: [] }) },
    agent: {
      behaviors: [
        { messageContains: "Glazebridge", plan },
        { messageContains: "compass lanterns", plan: readLanterns },
      ],
    },
  });
}, 240_000);

afterAll(async () => {
  try {
    await bench?.destroy();
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);

async function turn(text: string, live?: string, resumeFromId?: string) {
  const sessionId =
    live ??
    (
      await bench.harness.gatewayJson<{ sessionId: string }>("/agent/sessions", {
        method: "POST",
        body: JSON.stringify({ timeZone: "UTC", resumeFromId }),
      })
    ).sessionId;
  await bench.harness.gatewayJson(`/agent/sessions/${sessionId}/messages`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
  const last = await waitFor("a complete conversation puppet turn", async () => {
    const call = bench.conversationCalls.findLast((c) => c.context.message.includes(text));
    if (
      !call ||
      (call.emitted.kind !== "final" &&
        !(
          (text === ready || text === repeat || text === changed) &&
          call.emitted.name === "annotate_many"
        ))
    )
      return null;
    const controls = await bench.harness.gatewayJson<{ busy: boolean }>(
      `/agent/sessions/${sessionId}/controls`,
    );
    return controls.busy ? null : call;
  });
  const history = last.context.history;
  const current = history.slice(history.findLastIndex((m) => m.role === "user") + 1);
  return { sessionId, steps: collectToolSteps(current) };
}

async function indexed(text: string, ids: string[]) {
  return waitFor(`keyword index visibility of ${text}`, async () => {
    await bench.harness.refreshSearchSnapshot();
    const { results } = await bench.harness.gatewayJson<{ results: Array<{ documentId: string }> }>(
      "/search",
      {
        method: "POST",
        body: JSON.stringify({ text, limit: 12 }),
      },
    );
    const seen = results.map((r) => r.documentId);
    return ids.every((id) => seen.includes(id)) ? seen : null;
  });
}

const collection = "When is the collection window for my woven compass lanterns?";
const unclear = "When is the collection window for my compass lanterns?";
const lanterns = [
  {
    externalId: "compass-kit",
    title: "Woven compass lanterns",
    content: "Reserve my woven lantern for the stall under WR-5930.",
    ageDays: 5,
  },
  {
    externalId: "compass-shade",
    title: "Paper compass lanterns",
    content: "The paper lantern for the hall is WR-4579.",
    ageDays: 6,
  },
  {
    externalId: "pickup-kit",
    title: "",
    content: "Collection window WR5930 opens on Friday morning.",
    ageDays: 4,
  },
  {
    externalId: "pickup-shade",
    title: "",
    content: "Collection window WR4579 opens on Tuesday afternoon.",
    ageDays: 3,
  },
] as const;

function readLanterns({ message }: ConversationContext) {
  return {
    calls: [
      call("knowledge_recall", {
        question: message.includes(collection) ? collection : unclear,
        limit: 4,
        includeLeads: true,
      }),
    ],
    finalText: "Inspected the pickups.",
  };
}

test("compares two current references, then keeps the other detail unopened for a specific question", async () => {
  await bench.pushAll(lanterns);
  const ids = await Promise.all(lanterns.map((doc) => bench.docId(doc.externalId)));
  await indexed("compass", ids.slice(0, 2));
  await indexed("collection", ids.slice(2));
  const both = await turn(unclear);
  const entries = batch.parse(both.steps[0]!.result);
  expect(both.steps[0]!.result).toMatchObject({
    items: entries.items.map(() => ({
      document: { sourceCreatedAt: expect.any(String), sourceUpdatedAt: expect.any(String) },
    })),
  });
  expect(entries.items.map((item) => item.ref.documentId).sort()).toEqual([...ids].sort());
  const selected = await turn(collection);
  const focused = mixedBatch.parse(selected.steps[0]!.result);
  expect(focused.items.map((item) => item.ref.documentId)).toContain(ids[2]);
  expect(focused.items.map((item) => item.ref.documentId)).not.toContain(ids[3]);
  expect(focused.unopened.map((hit) => hit.documentId)).toContain(ids[3]);
  // An unrelated original need not rank for the owner question to
  // invalidate the shortcut. Its reference is visible to the index.
  const otherUse = {
    externalId: "independent-reuse",
    title: "Bunting",
    content: "Drapery WR/4579 in the red basket.",
    ageDays: 2,
  };
  await bench.pushAll([otherUse]);
  await indexed("drapery", [await bench.docId(otherUse.externalId)]);
  const repeated = batch.parse((await turn(collection)).steps[0]!.result);
  expect(repeated.items.map((item) => item.ref.documentId).sort()).toEqual([...ids].sort());
}, 120_000);

test("a cold recall follows a ticket to its correction, cites only read originals and respects deletion and Lab opt-out", async () => {
  await bench.pushAll([request, other]);
  const changedAt = new Date(Date.now() - 11 * 3_600_000).toISOString();
  await bench.harness.pushDocument({
    externalId: correction.externalId,
    title: correction.title,
    content: correction.content,
    sourceCreatedAt: new Date(Date.now() - correction.ageDays * 86_400_000).toISOString(),
    sourceUpdatedAt: changedAt,
  });
  const originalId = await bench.docId(request.externalId);
  const otherId = await bench.docId(other.externalId);
  const changedId = await bench.docId(correction.externalId);
  await indexed("RXT813", [originalId, changedId]);
  expect(await indexed("Glazebridge", [originalId, otherId])).not.toContain(changedId);

  const { steps, sessionId } = await turn(first);
  expect(steps.map((s) => s.name)).toEqual(["knowledge_recall", "annotate_many"]);
  // The result in the next model request includes the exact quotes but
  // never an independent preview from the same document.
  expect(JSON.stringify(steps[1]!.result)).not.toContain('"snippet":');
  const found = batch.parse(steps[0]!.result);
  expect(steps[0]!.result).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({
        ref: expect.objectContaining({ documentId: changedId }),
        document: expect.objectContaining({ sourceUpdatedAt: expect.stringContaining(changedAt) }),
      }),
    ]),
  });
  expect(found.items.map((item) => item.ref.documentId).sort()).toEqual(
    [originalId, otherId, changedId].sort(),
  );
  expect(steps[1]!.result).toMatchObject({
    kind: "annotate.batch",
    items: expect.arrayContaining([
      expect.objectContaining({
        kind: "annotate.recorded",
        documentId: originalId,
        quote: request.content,
      }),
      expect.objectContaining({
        kind: "annotate.recorded",
        documentId: changedId,
        quote: correction.content,
      }),
      expect.objectContaining({ kind: "error", code: "citation_read_required" }),
    ]),
  });

  // Wait for the separate conversation projection. A search hit and even a
  // successful fetch of the adjacent booking must not create a citation edge.
  const chat = await bench.docId(sessionId);
  const cited = bench.sql.prepare<[string], { id: string }>(
    "SELECT target_doc_id AS id FROM document_links WHERE source_doc_id=? AND link_type='cited'",
  );
  expect(
    await waitFor("two durable source citations", () => {
      const edges = cited.all(chat);
      return edges.length >= 2 ? edges.map((r) => r.id).sort() : null;
    }),
  ).toEqual([originalId, changedId].sort());

  // Invalid siblings withhold the draft and the model answers normally.
  expect(JSON.stringify(await bench.obs.conversation(sessionId))).not.toContain(rejected);

  // Every source read and quoted. The second call both validates and
  // answers. Reopen the saved conversation to check the ordinary transcript.
  const fast = await turn(ready);
  const quickChat = await bench.docId(fast.sessionId);
  const saved = await bench.obs.conversation(fast.sessionId);
  const fastCalls = bench.conversationCalls.filter((c) => c.context.message.includes(ready));
  expect(fastCalls.map((c) => (c.emitted.kind === "tool" ? c.emitted.name : "final"))).toEqual([
    "knowledge_recall",
    "annotate_many",
  ]);
  expect(JSON.stringify(saved)).not.toContain("finalAnswer");
  expect(
    saved.messages
      .flatMap((m) => m.parts)
      .filter((p) => p.kind === "text")
      .at(-1)?.text,
  ).toBe(delivered);
  expect(
    await waitFor("both original links from the combined reply", () => {
      const ids = cited.all(quickChat).map((row) => row.id);
      return ids.length >= 2 ? ids.sort() : null;
    }),
  ).toEqual([originalId, changedId].sort());
  // A fresh conversation receives the two cited originals, never the
  // other booking or the previous answer. Its first call can cite and finish.
  expect(fastCalls[0]!.context.systemPrompt).not.toContain(marker);
  const back = await turn(repeat);
  const round = bench.conversationCalls.filter((c) => c.context.message.includes(repeat));
  expect(round).toHaveLength(1);
  expect(round[0]?.context.systemPrompt).toContain(marker);
  expect(round[0]?.context.systemPrompt).toContain(request.content);
  expect(round[0]?.context.systemPrompt).toContain(correction.content);
  expect(round[0]?.context.systemPrompt).not.toContain(other.content);
  expect(round[0]?.context.systemPrompt).not.toContain(delivered);
  expect(round[0]?.emitted).toMatchObject({ kind: "tool", name: "annotate_many" });
  const persisted = await bench.obs.conversation(back.sessionId);
  expect(JSON.stringify(persisted)).not.toContain(marker);
  expect(
    persisted.messages
      .flatMap((m) => m.parts)
      .filter((p) => p.kind === "text")
      .at(-1)?.text,
  ).toBe(delivered);
  const backChat = await bench.docId(back.sessionId);
  expect(
    await waitFor("two linked originals on a first-round answer", () => {
      const ids = cited.all(backChat).map((r) => r.id);
      return ids.length >= 2 ? ids.sort() : null;
    }),
  ).toEqual([originalId, changedId].sort());
  const choice = await turn(inspection);
  expect(choice.steps.map((s) => s.name)).toEqual([
    "knowledge_recall",
    "fetch_many",
    "knowledge_recall",
    "annotate_many",
  ]);
  expect(choice.steps[0]!.result).toMatchObject({
    kind: "search.results",
    results: expect.arrayContaining(
      [originalId, otherId, changedId].map((documentId) => expect.objectContaining({ documentId })),
    ),
  });
  expect(batch.parse(choice.steps[1]!.result).items.map((r) => r.ref.documentId)).toEqual([
    changedId,
  ]);
  expect(
    batch
      .parse(choice.steps[2]!.result)
      .items.map((r) => r.ref.documentId)
      .sort(),
  ).toEqual([originalId, otherId].sort());
  expect(choice.steps[3]!.result).toMatchObject({
    kind: "annotate.batch",
    items: [{ kind: "annotate.recorded", documentId: changedId, quote: correction.content }],
  });

  const mixed = await turn(alternatives);
  expect(mixed.steps.map((s) => s.name)).toEqual([
    "knowledge_recall",
    "annotate_many",
    "fetch_many",
    "annotate_many",
  ]);
  const shown = mixedBatch.parse(mixed.steps[0]!.result);
  expect(shown.items).toHaveLength(1);
  const openedId = shown.items[0]!.ref.documentId;
  expect([openedId, ...shown.unopened.map((r) => r.documentId)].sort()).toEqual(
    [originalId, otherId, changedId].sort(),
  );
  const lead = shown.unopened.find((hit) => hit.snippet)!;
  expect(mixed.steps[1]!.result).toMatchObject({
    items: [
      { kind: "annotate.recorded", documentId: openedId },
      { kind: "error", code: "citation_read_required" },
    ],
  });
  const secondRead = batch.parse(mixed.steps[2]!.result).items[0]!;
  expect(secondRead.ref.documentId).toBe(lead.documentId);
  expect(secondRead.document.content).toContain(lead.snippet);
  expect(mixed.steps[3]!.result).toMatchObject({
    items: [{ kind: "annotate.recorded", documentId: lead.documentId, quote: lead.snippet }],
  });
  const reopened = await bench.obs.conversation(mixed.sessionId);
  const recorded = reopened.messages
    .flatMap((m) => m.parts)
    .find((part) => part.kind === "tool_result");
  expect(mixedBatch.parse(recorded?.result)).toEqual(shown);

  const verifyPrior = ({ steps }: Awaited<ReturnType<typeof turn>>) => {
    expect(steps.map((s) => s.name)).toEqual(["annotate_many", "fetch_many", "annotate_many"]);
    const refusal = { kind: "error", code: "citation_read_required" };
    expect(steps[0]!.result).toMatchObject({ items: [refusal, refusal] });
    const read = batch.parse(steps[1]!.result).items[0]!;
    const ok = { kind: "annotate.recorded", documentId: read.ref.documentId };
    expect(steps[2]!.result).toMatchObject({ items: [ok, { ...ok, note: "Booking." }] });
  };
  verifyPrior(await turn(follow, mixed.sessionId));
  verifyPrior(await turn(surveyFollow, choice.sessionId));
  await bench.restartGateway();
  verifyPrior(await turn(restored, undefined, mixed.sessionId));

  // A different conversation only sees a search result. Validate its
  // quotation against the fetched current body before creating a citation.
  const search = await turn(searchOnly);
  expect(search.steps.map((s) => s.name)).toEqual(["search_many", "annotate_many"]);
  expect(search.steps[1]!.result).toMatchObject({
    kind: "annotate.batch",
    items: [
      { kind: "error", code: "citation_read_required" },
      { kind: "annotate.recorded", documentId: otherId, quote: "lighting desk ready for Friday" },
    ],
  });

  // The answer is itself indexed. A fresh turn must never recycle that
  // echo, or an old index hit, as the deleted original.
  await indexed("Glazebridge", [chat]);
  await bench.deleteDoc(changedId);
  await turn(changed);
  expect(
    bench.conversationCalls.find((c) => c.context.message.includes(changed))!.context.systemPrompt,
  ).not.toContain(marker);
  const second = await turn(again);
  const survivors = batch.parse(second.steps[0]!.result).items;
  expect(survivors.map((item) => item.ref.documentId).sort()).toEqual([originalId, otherId].sort());
  expect(JSON.stringify(survivors)).not.toContain("Thursday");

  await bench.harness.gatewayJson("/admin/lab/brain", {
    method: "PUT",
    body: JSON.stringify({ enabled: false }),
  });
  expect((await turn(disabled)).steps).toMatchObject([
    { name: "knowledge_recall", result: { kind: "error", code: "unknown_tool" } },
  ]);
}, 240_000);
