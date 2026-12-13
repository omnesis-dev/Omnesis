// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch that matches a regular expression, compiled and run on a real gateway.
 *
 * The owner asks for "anything that mentions an invoice number like INV- and
 * four to six digits". The `watch-compiler` model is substituted at its
 * production seam by a scripted server that answers with an exact regex arm;
 * everything after it — validation, the compile replay, installation, the
 * journal, the body reader on the read worker and the engine — is the real
 * gateway. A document whose body only looks alike does not fire; the matching
 * one does; a note fires on the edit that first adds a match and not on a later
 * edit that adds another. A hostile pattern is refused with a diagnostic that
 * names the fix.
 */

import "./synth-env.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { SyntheticE2EHarness } from "./synth-harness.js";

const REQUEST = "Tell me about anything that mentions a fictional invoice number like INV-1234";

interface Firing {
  documents: Array<{ id: string; title: string | null }>;
}

describe("regex lexical recall on a real gateway", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let sourceIds: string[] = [];

  beforeAll(async () => {
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) => {
        if (!promptTextOf(messages).includes(REQUEST)) {
          return { kind: "text", text: "Nothing to do." };
        }
        const compiled = {
          decision: "compile",
          watch: {
            name: "invoice-number-mentions",
            firing_policy: "stays_active",
            nodes: [
              {
                id: "document",
                type: "source.document_event",
                filter: { source: sourceIds, event: ["created", "updated"] },
                recall: { lexical: { terms: ["\\bINV-\\d{4,6}\\b"], match: "regex", exact: true } },
                output_map: { id: "$e.docId" },
              },
            ],
            sink: { input: "document", output_map: { id: "$n.document.id" } },
          },
        };
        return { kind: "text", text: `\`\`\`json\n${JSON.stringify(compiled, null, 2)}\n\`\`\`` };
      },
    });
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
      extraInference: {
        backends: { "watch-compiler": { type: "http", url: compiler.url } },
        assignments: { "watch-compiler": `watch-compiler/${compiler.modelId}` },
      },
    });
    await harness.start();
  }, 300_000);

  afterAll(async () => {
    await harness?.destroy();
    await compiler?.close();
  }, 30_000);

  test("fires on a matching document and the edit that adds a match, never on a near miss", async () => {
    const gateway = harness;
    // The day's note document exists before the watch, so the watch sees its
    // later edits as updates.
    const note = await gateway.gatewayJson<{ id: string }>("/notes", {
      method: "POST",
      body: JSON.stringify({ text: "A fictional note with no reference yet." }),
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
    sourceIds = ontology.sources.map((source) => source.sourceId);
    const gmail = ontology.sources.find((source) => source.sourceId === "gmail");
    expect(gmail).toBeDefined();

    const compiled = await gateway.gatewayJson<{
      compiled: boolean;
      watch: { id: string; status: string };
    }>("/admin/watch/compile", { method: "POST", body: JSON.stringify({ request: REQUEST }) });
    expect(compiled.compiled).toBe(true);
    const watchId = compiled.watch.id;
    const detail = await gateway.gatewayJson<{ watch: { dsl: unknown } }>(
      `/admin/watch/watches/${watchId}`,
    );
    expect(JSON.stringify(detail.watch.dsl)).toContain('"match":"regex"');

    const firings = async (): Promise<Firing[]> =>
      (await gateway.gatewayJson<{ firings: Firing[] }>(`/admin/watch/watches/${watchId}/firings`))
        .firings;
    // The near miss arrives first, so by the time the match has fired the
    // engine has already decided on it.
    await gateway.pushDocuments([
      {
        sourceId: gmail!.sourceId,
        providerId: gmail!.providerId,
        externalId: "regex-near-miss",
        title: "Draft invoice",
        content: "Invoice INV-204 is a draft; the final number, inv 20481, is not issued yet.",
      },
      {
        sourceId: gmail!.sourceId,
        providerId: gmail!.providerId,
        externalId: "regex-match",
        title: "Payment reminder",
        content: "Ordinary prefix. ".repeat(400) + "Please settle INV-20481 by Friday.",
      },
    ]);
    await expect.poll(async () => (await firings()).length, { timeout: 120_000 }).toBe(1);
    const titles = async (): Promise<Array<string | null>> =>
      (await firings()).map((firing) => firing.documents[0]?.title ?? null);
    expect(await titles()).toEqual(["Payment reminder"]);

    // The note gains a match: an update that adds one fires.
    await gateway.gatewayJson(`/notes/${note.id}`, {
      method: "PATCH",
      body: JSON.stringify({ text: "The fictional note now cites INV-30017." }),
    });
    await expect.poll(async () => (await firings()).length, { timeout: 120_000 }).toBe(2);

    // Another match in the same note does not fire again. A later matching
    // email is the marker that the engine has moved past that edit.
    await gateway.gatewayJson(`/notes/${note.id}`, {
      method: "PATCH",
      body: JSON.stringify({ text: "The fictional note cites INV-30017 and INV-30018." }),
    });
    await gateway.pushDocument({
      sourceId: gmail!.sourceId,
      providerId: gmail!.providerId,
      externalId: "regex-marker",
      title: "Second reminder",
      content: "A second reminder for INV-55120.",
    });
    await expect.poll(async () => (await firings()).length, { timeout: 120_000 }).toBe(3);
    const fired = await titles();
    expect(fired.filter((title) => title === "Second reminder")).toHaveLength(1);
    expect(fired).not.toContain("Draft invoice");

    // A pattern a backtracking engine would stall on is refused, naming the fix.
    const refused = await fetch(`${gateway.gatewayUrl}/admin/watch/watches`, {
      method: "POST",
      headers: { Authorization: `Bearer ${gateway.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        dsl: {
          watch: {
            name: "hostile-pattern",
            firing_policy: "stays_active",
            ontology_fingerprint: ontology.fingerprint,
            nodes: [
              {
                id: "document",
                type: "source.document_event",
                filter: { source: sourceIds, event: ["created"] },
                recall: { lexical: { terms: ["(a+)+$"], match: "regex", exact: true } },
              },
            ],
            sink: { input: "document" },
          },
        },
      }),
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    const body = await refused.text();
    expect(body).toContain("REGEX_UNSUPPORTED");
    expect(body).toContain("\\\\b");
  }, 360_000);
});
