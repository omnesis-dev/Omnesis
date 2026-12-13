// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { startOpenAiServer, type OpenAiServerHandle } from "./brain-bench/openai-server.js";

interface ContainerPage {
  containers?: Array<{ id: string; label: string }>;
  documents?: Array<{ documentId: string; title: string }>;
  membershipIncomplete?: boolean;
}

/** Real ordinary sync, Answer tools and privacy review; only model decisions are scripted. */
describe("source-owned folders on a fresh stable gateway", () => {
  let harness: SyntheticE2EHarness;
  let model: OpenAiServerHandle;
  let sourceId: string;
  let token: string;
  const observed: ContainerPage[] = [];
  beforeAll(async () => {
    model = await startOpenAiServer({
      modelId: "source-containers-scripted",
      respond: (messages, request) => {
        if (
          request.tools.includes("submit_privacy_review") &&
          messages.some(
            (message) =>
              message.role === "tool" && message.content?.includes("privacy_review.accepted"),
          )
        )
          return { kind: "text", text: "Review submitted." };
        if (request.tools.includes("submit_privacy_review"))
          return {
            kind: "tool",
            name: "submit_privacy_review",
            args: {
              decision: "allow",
              confidence: 1,
              findings: [
                {
                  category: "business_detail",
                  detailLevel: "summary",
                  subject: "user",
                  disposition: "allow",
                  description: "Invented document titles in a source-owned folder.",
                },
              ],
              rationale: "Allow the invented source-container answer.",
            },
          };
        const results = messages
          .filter((message) => message.role === "tool" && message.content)
          .map(
            (message) =>
              JSON.parse(message.content!) as {
                kind: string;
                resultType?: string;
                data?: ContainerPage;
              },
          );
        const browsed = results.filter(
          (result) => result.kind === "structured" && result.resultType === "source.browse",
        );
        if (browsed.length === 0)
          return { kind: "tool", name: "browse_source", args: { sourceId, query: "Reports" } };
        if (browsed.length === 1) {
          const page = browsed[0]!.data!;
          observed.push(page);
          const container = page.containers?.find((entry) => entry.label === "Reports");
          if (!container) throw new Error("Reports was not discovered as a source-owned folder.");
          return {
            kind: "tool",
            name: "browse_source",
            args: { sourceId, field: "extra.folderIds", deviceId: "", containerId: container.id },
          };
        }
        const page = browsed[1]!.data!;
        if (!page.documents?.length)
          throw new Error("The folder's indexed documents were not returned.");
        if (!results.some((result) => result.kind === "document.batch")) {
          observed.push(page);
          return {
            kind: "tool",
            name: "fetch_many",
            args: { documents: page.documents.map(({ documentId }) => ({ documentId })) },
          };
        }
        if (!results.some((result) => result.kind === "annotate.batch"))
          return {
            kind: "tool",
            name: "annotate_many",
            args: { annotations: page.documents.map(({ documentId }) => ({ documentId })) },
          };
        return {
          kind: "text",
          text: `Indexed documents in Reports: ${page.documents.map((document) => document.title).join(", ")}.`,
        };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      universe: "e2e-minimal",
      extraInference: {
        backends: { scripted: { type: "http", url: model.url } },
        assignments: {
          agent: `scripted/${model.modelId}`,
          "privacy-reviewer": `scripted/${model.modelId}`,
        },
      },
    });
    await harness.start();
    sourceId = harness.getSourceIds().find((id) => id.startsWith("google-drive:"))!;
    expect(sourceId).toBeTruthy();
    await harness.triggerSyncAndWait(sourceId, 60_000);
    const paired = await harness.gatewayJson<{ token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({
        name: "Synthetic folder Answer client",
        kind: "cli",
        scopes: ["answer"],
      }),
    });
    token = paired.token;
  }, 240_000);
  afterAll(async () => {
    await harness?.destroy();
    await model?.close();
  });

  async function ask(clientRequestId: string) {
    const response = await fetch(`${harness.gatewayUrl}/answer?citations=true`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        question: "List the indexed documents in my Reports folder.",
        clientRequestId,
      }),
    });
    const result: unknown = await response.json();
    expect(response.status, JSON.stringify(result)).toBe(200);
    expect(result, JSON.stringify(result)).toMatchObject({
      status: "released",
      answer: expect.stringContaining("Q3 OKRs.gdoc"),
      citations: [expect.objectContaining({ sourceType: "google-drive" })],
    });
  }

  test("ordinary sync publishes folder names with filter indexing enabled, and Answer can browse them", async () => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      expect(
        db.prepare("SELECT active FROM source_filter_indexing WHERE id = 1").get(),
      ).toMatchObject({ active: 1 });
      expect(
        db
          .prepare("SELECT 1 FROM document_filter_records WHERE source_id = ? LIMIT 1")
          .get(sourceId),
      ).toBeDefined();
      expect(
        db
          .prepare(
            "SELECT item_count AS count FROM source_filter_lists WHERE source_id = ? AND field = 'extra.folderIds'",
          )
          .get(sourceId),
      ).toMatchObject({ count: expect.any(Number) });
    } finally {
      db.close();
    }
    await ask("fresh-stable-folders");
    expect(observed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          containers: expect.arrayContaining([expect.objectContaining({ label: "Reports" })]),
        }),
        expect.objectContaining({
          documents: expect.arrayContaining([expect.objectContaining({ title: "Q3 OKRs.gdoc" })]),
          membershipIncomplete: false,
        }),
      ]),
    );
  }, 60_000);

  test(
    "the stored folder tree remains usable with collectors stopped after a gateway restart",
    async () => {
      expect((await harness.stopSyncLoopsAndDrain()).timedOut).toBe(false);
      const collectors = harness.getDevices().filter((device) => device.kind === "collector");
      expect(collectors.length).toBeGreaterThan(0);
      await harness.restartGateway({
        gatewayMode: "stable",
        whileStopped: () => {
          for (const collector of collectors) {
            expect(collector.ws).toBeDefined();
            collector.ws!.disconnect();
          }
        },
      });
      const { items } = await harness.gatewayJson<{
        items: Array<{ id: string; online: boolean }>;
      }>("/admin/devices");
      for (const collector of collectors) {
        expect(collector.ws!.isAuthenticated()).toBe(false);
        expect(items.find((device) => device.id === collector.deviceId)?.online).toBe(false);
      }
      await ask("offline-stored-folders");
    },
    gatewayBootBudgetMs() + 30_000,
  );
});
