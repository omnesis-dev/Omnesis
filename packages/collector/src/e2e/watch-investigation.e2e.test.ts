// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startDecisionServer, type DecisionServer } from "./brain-bench/decision-server.js";
import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { SyntheticE2EHarness } from "./synth-harness.js";

const receipt = "Parcel receipt for slate";
const question = "Has the parcel arrived?";
const proof = "Receipt code EX-8256";
const prompts: string[] = [];
let citation: string | undefined;
let decision: DecisionServer;
let judge: OpenAiServerHandle;
let harness: SyntheticE2EHarness;

beforeAll(async () => {
  decision = await startDecisionServer({
    acceptKeyless: true,
    policy: ({ state }) => {
      const review = (state as { title?: string }).title === question;
      return {
        classification: {
          type: "choice",
          choice: review ? "request" : "notice",
          probabilities: review ? { request: 0.98, notice: 0.02 } : { request: 0.02, notice: 0.98 },
        },
      };
    },
  });
  judge = await startOpenAiServer({
    modelId: "scripted-watch-review",
    respond(messages) {
      const prompt = promptTextOf(messages);
      if (prompt === "ping") return { kind: "text", text: "pong" };
      prompts.push(prompt);
      const id = /"document_ids"\s*:\s*\[\s*"([^"]+)"/.exec(prompt)?.[1];
      if (!id)
        return { kind: "text", text: JSON.stringify({ tool: "search", args: { query: receipt } }) };
      if (!prompt.includes(proof))
        return { kind: "text", text: JSON.stringify({ tool: "open_document", args: { id } }) };
      citation = id;
      return {
        kind: "text",
        text: JSON.stringify({
          decision: "matched",
          delivered: true,
          supporting_doc_ids: [id],
          because: proof,
        }),
      };
    },
  });
  harness = new SyntheticE2EHarness({
    gatewayMode: "experimental",
    labFeatures: { watches: true },
    universe: "e2e-minimal",
    extraGatewayEnv: { OMNESIS_TYPESAFE_API_KEY: "", TYPESAFE_API_KEY: "" },
    extraInference: {
      typesafeUrl: decision.endpoint,
      backends: { reviewer: { type: "http", url: judge.url } },
      assignments: {
        decision: `typesafe/${decision.modelId}`,
        "watch-judge": `reviewer/${judge.modelId}`,
      },
    },
  });
  await harness.start();
}, gatewayBootBudgetMs() + 30_000);

afterAll(async () => {
  await harness?.destroy();
  await Promise.all([decision?.close(), judge?.close()]);
}, 30_000);

test("a scored request investigates a previously held receipt and cites it in one firing", async () => {
  const { fingerprint } = await harness.gatewayJson<{ fingerprint: string }>(
    "/admin/watch/ontology",
  );
  const dsl = {
    watch: {
      name: "parcel-review",
      firing_policy: "stays_active",
      ontology_fingerprint: fingerprint,
      nodes: [
        {
          id: "mail",
          type: "source.document_event",
          filter: { source: "gmail", event: ["created"], documentType: "email" },
          output_map: { doc_id: "$e.docId", title: "$e.title" },
        },
        {
          id: "score",
          type: "decision",
          inputs: { mail: { role: "arm" } },
          mode: "enforce",
          question: "Is this a request for information?",
          labels: ["request", "notice"],
          fire_when: "request >= 0.8",
          output_map: { title: "$n.mail.title", request: "request" },
        },
        {
          id: "review",
          type: "llm",
          mode: "investigation",
          inputs: { score: { role: "arm" } },
          proposition: "The parcel requested has a receipt confirming delivery.",
          tools: ["search", "open_document"],
          scope: { horizon: "7 days", sources: ["gmail"], max_documents: 2 },
          budget: { tool_calls: 2, tokens: 32000 },
          on_collision: "reset",
          deadline: "1 day",
          output_schema: { delivered: "bool", supporting_doc_ids: "list<id>" },
          fire_when: "delivered",
        },
      ],
      sink: {
        input: "review",
        output_map: { citations: "$n.review.supporting_doc_ids", confidence: "$n.score.request" },
      },
    },
  };
  const { watch } = await harness.gatewayJson<{ watch: { id: string } }>("/admin/watch/watches", {
    method: "POST",
    body: JSON.stringify({ dsl }),
  });
  const mail = { providerId: "google", sourceId: "gmail", documentType: "email" };
  // The proof is beyond a search excerpt. The model can get it only through open_document.
  await harness.pushDocument({
    ...mail,
    externalId: "slate-receipt",
    title: receipt,
    content: "Delivery details. ".repeat(60) + proof,
  });
  await harness.pushDocument({
    ...mail,
    externalId: "slate-request",
    title: question,
    content: question,
  });
  const watchPath = `/admin/watch/watches/${watch.id}`;
  await vi.waitFor(
    async () => {
      const { firings } = await harness.gatewayJson<{ firings: { payload: unknown }[] }>(
        watchPath + "/firings",
      );
      expect(firings.map((firing) => firing.payload)).toEqual([
        { citations: [citation], confidence: 0.98 },
      ]);
    },
    { timeout: 120_000, interval: 1000 },
  );
  const calls = decision.calls.filter((call) => call.request.questions.classification);
  expect(calls.map((call) => (call.request.state as { title: string }).title)).toEqual([
    receipt,
    question,
  ]);
  expect(citation).toBeTruthy();
  expect(prompts).toHaveLength(3);
  expect(prompts[0]).toContain(question);
  expect(prompts[0]).not.toContain(receipt);
  expect(prompts[1]).toContain(receipt);
  expect(prompts[1]).not.toContain(proof);
  expect(prompts[2]).toContain(proof);
  const exchanges = await harness.gatewayJson<{ exchanges: unknown[] }>(
    watchPath + "/judge-exchanges",
  );
  expect(exchanges.exchanges.length).toBeGreaterThan(0);
  expect(JSON.stringify(exchanges)).not.toContain(proof);
}, 150_000);
