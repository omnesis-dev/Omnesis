// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterEach, expect, test } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";

let harness: SyntheticE2EHarness | undefined;
afterEach(async () => {
  await harness?.destroy();
}, 15_000);

test("body-only terms fire across document sources and real note edits, once across restart", async () => {
  harness = new SyntheticE2EHarness({
    gatewayMode: "experimental",
    labFeatures: { watches: true },
    universe: "e2e-minimal",
    extraGatewayConfig: {
      gateway: {
        watch: {
          drainIntervalMs: 250,
          idleIntervalMs: 250,
          evaluateIntervalMs: 250,
          idleEvaluateIntervalMs: 250,
        },
      },
    },
  });
  await harness.start();
  const gateway = harness;
  // The real notes HTTP writer projects a growing daily document and emits
  // document.upserted through DocumentService, just as collector ingestion does.
  const note = await gateway.gatewayJson<{ id: string }>("/notes", {
    method: "POST",
    body: JSON.stringify({ text: "An ordinary fictional note." }),
  });
  await expect
    .poll(
      async () => {
        const ontology = await gateway.gatewayJson<{ sources: Array<{ sourceId: string }> }>(
          "/admin/watch/ontology",
        );
        return ontology.sources.some((source) => source.sourceId === "omnesis-notes");
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  const ontology = await gateway.gatewayJson<{
    fingerprint: string;
    sources: Array<{ sourceId: string; providerId: string }>;
  }>("/admin/watch/ontology");
  const sourceIds = ontology.sources.map((source) => source.sourceId);
  expect(sourceIds).toContain("omnesis-notes");
  expect(sourceIds).toContain("gmail");
  const { watch } = await gateway.gatewayJson<{ watch: { id: string } }>("/admin/watch/watches", {
    method: "POST",
    body: JSON.stringify({
      dsl: {
        watch: {
          name: "body-only-reference",
          firing_policy: "stays_active",
          ontology_fingerprint: ontology.fingerprint,
          nodes: [
            {
              id: "document",
              type: "source.document_event",
              filter: { source: sourceIds, event: ["created", "updated"] },
              recall: { lexical: { terms: ["ZX-5042"], match: "token", exact: true } },
              judge: { proposition: "Contains ZX-5042", output_schema: {} },
              output_map: { id: "$e.docId" },
            },
          ],
          sink: { input: "document", output_map: { id: "$n.document.id" } },
        },
      },
    }),
  });
  const firings = () =>
    gateway.gatewayJson<{ firings: Array<{ documentIds: string[] }> }>(
      `/admin/watch/watches/${watch.id}/firings`,
    );
  expect((await firings()).firings).toHaveLength(0);
  // Every provider's document contract passes through the same ingestion seam.
  // Source-specific normalization is deliberately upstream of this invariant.
  const providers = ontology.sources.filter((source) => source.sourceId !== "omnesis-notes");
  for (const source of providers) {
    await gateway.pushDocument({
      sourceId: source.sourceId,
      providerId: source.providerId,
      externalId: `body-contract-${source.sourceId}`,
      title: "An ordinary fictional document",
      content: "Ordinary prefix. ".repeat(800) + "Body-only reference ZX-5042.",
    });
  }
  await expect
    .poll(async () => (await firings()).firings.length, { timeout: 120_000 })
    .toBe(providers.length);
  await gateway.gatewayJson(`/notes/${note.id}`, {
    method: "PATCH",
    body: JSON.stringify({ text: "The note now contains ZX-5042." }),
  });
  await expect
    .poll(async () => (await firings()).firings.length, { timeout: 120_000 })
    .toBe(providers.length + 1);
  await gateway.restartGateway();
  await gateway.gatewayJson(`/notes/${note.id}`, {
    method: "PATCH",
    body: JSON.stringify({ text: "The note still contains ZX-5042, with another sentence." }),
  });
  // Wait for the edit to be journalled/evaluated before asserting no repeat.
  await expect
    .poll(
      async () => {
        const response = await gateway.gatewayJson<{ watch: { status: string }; state?: unknown }>(
          `/admin/watch/watches/${watch.id}`,
        );
        return response.watch.status;
      },
      { timeout: 30_000 },
    )
    .toBe("active");
  await new Promise((resolve) => setTimeout(resolve, 8_000));
  expect((await firings()).firings).toHaveLength(providers.length + 1);
}, 360_000);
