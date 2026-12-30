// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";
import { waitForAgentSearchReady } from "./agent-turn-helpers.js";
import {
  BrainBench,
  call,
  collectToolSteps,
  compressCognitionCadences,
  note,
  preserveCurrentOwner,
  sourceInterpretations,
  waitFor,
} from "./brain-bench/index.js";
import { localHour } from "./brain-bench/local-calendar.js";

compressCognitionCadences();

const first = "Has the Moonfern binding MFB-0147 shipped?";
const second = "Where can I collect the Windspool glazing WSG-0832?";
const permit = "Did the Brightloom permit BLR-6317 go through?";
const retry = "Check the Windspool glazing WSG-0832 again.";
const leads = z.array(z.object({ mode: z.string(), ids: z.array(z.string()) }));
function comparisons(prompt: string) {
  const marker = "Suggested comparisons (fetch_many by document ID): ";
  const line = prompt.split("\n").find((s) => s.startsWith(marker));
  return line ? leads.parse(JSON.parse(line.slice(marker.length))) : [];
}

let bench: BrainBench;
beforeAll(async () => {
  vi.stubEnv("OMNESIS_CHAT_DEBOUNCE_MS", "0");
  bench = await BrainBench.start({
    experimental: true,
    clock: "virtual",
    universe: "e2e-minimal",
    syncSources: false,
    labFeatures: { brain: true, tasks: false, watches: false },
    brain: {
      bootstrap: { enabled: false },
      mergeAdjudication: { enabled: false },
      synthesis: { enabled: true, cadenceHours: 6, maxPerDay: 1 },
      knowledge: { soonDelay: "0s", routineDelay: "0s" },
    },
    agent: {
      behaviors: [first, second, permit, retry].map((messageContains) => ({
        messageContains,
        plan: {
          calls: [
            call("knowledge_recall", {
              question:
                messageContains === first
                  ? "Moonfern"
                  : messageContains === permit
                    ? "Brightloom"
                    : "Windspool",
            }),
          ],
          finalText: messageContains === retry ? "Collect it at the workshop." : "No record found.",
        },
      })),
    },
    behaviors: {
      dynamic: sourceInterpretations({ sources: [], maintainNode: preserveCurrentOwner }),
      behaviors: [
        {
          flavour: "synthesis.noticing",
          plan: ({ prompt }) => ({
            calls: comparisons(prompt)
              .filter((lead) => lead.mode === "revisit")
              .map(({ ids }) =>
                call("fetch_many", { documents: ids.map((documentId) => ({ documentId })) }),
              ),
          }),
        },
      ],
    },
  });
}, 300_000);

afterAll(async () => {
  try {
    await bench?.destroy();
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);

async function ask(sessionId: string, text: string) {
  const path = `/agent/sessions/${sessionId}`;
  await bench.harness.gatewayJson(`${path}/messages`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
  const last = await waitFor(text, async () => {
    const turn = bench.conversationCalls.findLast((c) => c.context.message.includes(text));
    if (turn?.emitted.kind !== "final") return null;
    const controls = await bench.harness.gatewayJson<{ busy: boolean }>(`${path}/controls`);
    return controls.busy ? null : turn;
  });
  const history = last.context.history;
  const steps = collectToolSteps(
    history.slice(history.findLastIndex((m) => m.role === "user") + 1),
  );
  expect(steps.map((s) => s.name)).toEqual(["knowledge_recall"]);
  return steps[0]!.result;
}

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
  await bench.drainUntilQuiet();
  return pass.id;
}

it("revisits missed subjects in titles and short updates once, skipping a recovered topic", async () => {
  const { now } = await bench.clock.now();
  await settledPass(now);
  const { sessionId } = await bench.harness.gatewayJson<{ sessionId: string }>("/agent/sessions", {
    method: "POST",
    body: JSON.stringify({ timeZone: "UTC" }),
  });
  for (const question of [first, second, permit]) {
    expect(await ask(sessionId, question)).toMatchObject({ kind: "document.batch", items: [] });
  }

  // All three originals predate the questions by months. The first to arrive
  // resolves the second question through a real retry in the same chat.
  const at = now - 90 * 86_400_000;
  const [recovered] = await bench.pushAndSettle([
    note({
      externalId: "windspool-collection",
      title: "Windspool glazing collection WSG-0832",
      content: "Collect the Windspool glazing at the Kilnmark workshop.",
      at,
    }),
  ]);
  await waitForAgentSearchReady(bench.harness, "Kilnmark", 60_000);
  expect(await ask(sessionId, retry)).toMatchObject({
    kind: "document.batch",
    items: [{ kind: "document", ref: { documentId: recovered } }],
  });

  // Wait for the final saved turn, not merely the first chat index event.
  const chat = await bench.docId(sessionId);
  const projection = bench.sql.prepare<[string], { projection_json: string }>(
    `SELECT projection_json FROM conversation_evidence_projections
     WHERE document_id=? AND json_extract(projection_json,'$.lastRetrieval')='found'`,
  );
  const saved = await waitFor(
    "the successful retry to be projected",
    () => projection.get(chat) ?? null,
  );
  expect(JSON.parse(saved.projection_json)).toMatchObject({
    priorRetrievals: [{ outcome: "empty" }, { outcome: "empty" }, { outcome: "empty" }],
  });

  const [late, status] = await bench.pushAndSettle([
    note({
      externalId: "moonfern-dispatch",
      title: "Moonfern binding dispatched MFB-0147",
      content: "The Moonfern binding has shipped by rail.",
      at,
    }),
    note({
      externalId: "brightloom-notice",
      title: "Status update",
      content: "BLR-6317 was approved.",
      at,
    }),
  ]);
  const tomorrow = localHour(localHour(now, 12) + 86_400_000, 12);
  await bench.clock.set(tomorrow);
  const pass = await settledPass(tomorrow);
  const prompt = await bench.obs.promptFor(pass);
  expect(comparisons(prompt)).toEqual([
    { ids: [late], mode: "revisit" },
    { ids: [status], mode: "revisit" },
  ]);
  expect(prompt).not.toMatch(/Moonfern|Windspool|MFB-0147|WSG-0832|Brightloom|BLR-6317/);
  expect(await bench.obs.executedTools(pass)).toMatchObject([
    {
      tool: "fetch_many",
      result: { kind: "document.batch", items: [{ kind: "document", ref: { documentId: late } }] },
    },
    {
      tool: "fetch_many",
      result: {
        kind: "document.batch",
        items: [{ kind: "document", ref: { documentId: status } }],
      },
    },
  ]);

  // Both requests are still recent, but each complete read starts a two-day cooldown.
  const following = localHour(tomorrow + 86_400_000, 12);
  await bench.clock.set(following);
  const quiet = await settledPass(following);
  expect(comparisons(await bench.obs.promptFor(quiet))).toEqual([]);
  expect(await bench.obs.executedTools(quiet)).toEqual([]);
}, 240_000);
