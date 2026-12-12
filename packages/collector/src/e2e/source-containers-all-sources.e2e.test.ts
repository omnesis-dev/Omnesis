// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { startOpenAiServer, type OpenAiServerHandle } from "./brain-bench/openai-server.js";
import {
  accessOverview,
  authorizeMcpClient,
  loginPortal,
  type AuthorizedMcpClient,
} from "./mcp-oauth-helper.js";
import { SOURCE_FILTERS_LAB, filterPolicy } from "./source-filter-corpus.js";
import { SOURCE_CONTAINER_CASES, type SourceContainerCase } from "./source-container-cases.js";

interface Declaration {
  sourceId: string;
  sourceType: string;
  field: string;
  deviceId: string;
}
interface Container {
  id: string;
  label: string;
}
interface BrowsePage {
  status?: string;
  sources?: Declaration[];
  containers?: Container[];
  documents?: Array<{ documentId: string }>;
  membershipIncomplete?: boolean;
  nextAfter?: string;
}
interface ToolResult {
  kind: string;
  resultType?: string;
  data?: BrowsePage;
}
interface Observation {
  sourceType: string;
  documents: string[];
  containerPages: number;
  documentPages: number;
  toolText: string;
}
interface Script {
  current?: SourceContainerCase;
  deviceId?: string;
  excludedSourceId?: string;
  withheldDocumentId?: string;
  withheldContainerId?: string;
  mode: "ordinary" | "allowlist" | "filtered";
  observed: Observation[];
}

function startModel(script: Script) {
  return startOpenAiServer({
    modelId: "all-source-containers-scripted",
    respond(messages, request) {
      if (request.tools.includes("submit_privacy_review")) {
        if (
          messages.some(
            (message) =>
              message.role === "tool" && message.content?.includes("privacy_review.accepted"),
          )
        )
          return { kind: "text", text: "Review submitted." };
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
                description: "Invented observatory document markers.",
              },
            ],
            rationale: "Allow the invented source-container fixture answer.",
          },
        };
      }
      const current = script.current;
      if (!current) throw new Error("No source-container fixture case was selected");
      const results = messages
        .filter((message) => message.role === "tool" && message.content)
        .map((message) => JSON.parse(message.content!) as ToolResult);
      const pages = results
        .filter((result) => result.kind === "structured" && result.resultType === "source.browse")
        .map((result) => result.data!);
      const browse = (args: Record<string, unknown>) => ({
        kind: "tool" as const,
        name: "browse_source",
        args,
      });
      if (pages.length === 0) return browse({});
      const declarations = pages[0]!.sources!;
      if (script.mode !== "ordinary")
        expect(declarations.map((entry) => entry.sourceType)).toEqual([current.sourceType]);
      const selected = declarations.find(
        (entry) =>
          entry.sourceType === current.sourceType &&
          entry.field === current.field &&
          (current.scope === "global" || entry.deviceId === script.deviceId),
      );
      if (!selected) throw new Error(`No published tree for ${current.sourceType}`);
      const key = {
        sourceId: selected.sourceId,
        field: selected.field,
        deviceId: selected.deviceId,
      };
      let prefix = 1;
      if (script.mode !== "ordinary") {
        if (pages.length === 1) return browse({ sourceId: script.excludedSourceId });
        expect(pages[1]).toMatchObject({ status: "unavailable", sources: [] });
        expect(JSON.stringify(pages[1])).not.toContain("Closed lab");
        prefix += 1;
      }
      if (script.mode === "filtered") {
        if (pages.length === 2) return browse({ ...key, query: "Closed lab" });
        expect(pages[2]!.containers).toEqual([]);
        expect(JSON.stringify(pages[2])).not.toContain("Closed lab");
        if (pages.length === 3) return browse({ ...key, containerId: script.withheldContainerId });
        expect(pages[3]).toEqual({
          status: "unavailable",
          reason: "That container is unavailable.",
        });
        expect(JSON.stringify(pages[3])).not.toContain(script.withheldContainerId!);
        prefix += 2;
      }
      const actual = pages.slice(prefix);
      const listings = actual.filter((page) => page.containers !== undefined);
      const documentPages = actual.filter((page) => page.documents !== undefined);
      const lastListing = listings.at(-1);
      if (!lastListing || (lastListing.nextAfter && documentPages.length === 0))
        return browse({
          ...key,
          limit: 1,
          ...(lastListing?.nextAfter ? { after: lastListing.nextAfter } : {}),
        });
      const containers = listings.flatMap((page) => page.containers!);
      expect(new Set(containers.map((entry) => entry.id)).size).toBe(containers.length);
      if (script.mode === "filtered")
        expect(JSON.stringify(containers)).not.toContain("Closed lab");
      else expect(containers.some((entry) => /closed[- ]lab/i.test(entry.label))).toBe(true);
      const container = containers.find(
        (entry) =>
          entry.label === current.label ||
          (current.scope === "device" &&
            entry.label.replaceAll("\\", "/").endsWith(`/${current.label}`)),
      );
      if (!container)
        throw new Error(`Container ${current.label} was not discovered for ${current.sourceType}`);
      for (const page of actual) expect(page.membershipIncomplete).toBe(false);
      if (documentPages.length === 0)
        return browse({ ...key, containerId: container.id, includeDescendants: false, limit: 100 });
      expect(documentPages[0]!.documents).toHaveLength(current.directCount);
      const descendants = documentPages.slice(1);
      const last = descendants.at(-1);
      if (!last || last.nextAfter)
        return browse({
          ...key,
          containerId: container.id,
          includeDescendants: true,
          limit: 1,
          ...(last?.nextAfter ? { after: last.nextAfter } : {}),
        });
      const documents = descendants
        .flatMap((page) => page.documents!)
        .map((entry) => entry.documentId);
      expect(documents).toHaveLength(2);
      expect(new Set(documents).size).toBe(2);
      if (!results.some((result) => result.kind === "document.batch"))
        return {
          kind: "tool",
          name: "fetch_many",
          args: { documents: documents.map((documentId) => ({ documentId })) },
        };
      const toolText = JSON.stringify(results);
      if (script.withheldDocumentId) expect(toolText).not.toContain(script.withheldDocumentId);
      for (const marker of current.markers) expect(toolText).toContain(marker);
      expect(toolText).not.toContain(
        `CONTAINER_${current.sourceType.toUpperCase().replaceAll("-", "_")}_PRIVATE`,
      );
      if (!results.some((result) => result.kind === "annotate.batch"))
        return {
          kind: "tool",
          name: "annotate_many",
          args: { annotations: documents.map((documentId) => ({ documentId })) },
        };
      script.observed.push({
        sourceType: current.sourceType,
        documents,
        containerPages: listings.length,
        documentPages: descendants.length,
        toolText,
      });
      return { kind: "text", text: `${current.sourceType}: ${current.markers.join("; ")}.` };
    },
  });
}

function inference(model: OpenAiServerHandle) {
  return {
    backends: { containers: { type: "http" as const, url: model.url } },
    assignments: {
      agent: `containers/${model.modelId}`,
      "privacy-reviewer": `containers/${model.modelId}`,
    },
  };
}
function expectIndexing(harness: SyntheticE2EHarness, active: boolean) {
  const db = new Database(harness.getDbPath(), { readonly: true });
  try {
    const row = db.prepare("SELECT active FROM source_filter_indexing WHERE id = 1").get();
    if (active) expect(row).toMatchObject({ active: 1 });
    else {
      expect(row).not.toMatchObject({ active: 1 });
      expect(db.prepare("SELECT COUNT(*) AS count FROM document_filter_records").get()).toEqual({
        count: 0,
      });
    }
  } finally {
    db.close();
  }
}
async function restrictedClient(
  harness: SyntheticE2EHarness,
  filtered: boolean,
): Promise<AuthorizedMcpClient> {
  const portal = await loginPortal({
    gatewayUrl: harness.gatewayUrl,
    apiKey: harness.apiKey,
    gatewayLogPath: harness.getGatewayLogPath(),
  });
  const overview = await accessOverview(harness.gatewayUrl, portal);
  const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
  return authorizeMcpClient(harness, {
    principalName: "Invented observatory reader",
    grantName: "Invented observatory grant",
    credentialLabel: "Source-container visibility",
    capabilities: ["answer"],
    rules: [
      {
        capability: "answer",
        sources: { mode: "allowlist", sourceIds: [sourceId] },
        release: { mode: "reviewed", policyFamilyId: overview.defaultPolicyFamilyId! },
        ...(filtered
          ? {
              scopePolicies: [
                filterPolicy(sourceId, "answer", "share", [
                  { capability: "tree", field: "extra.labelIds", id: "Label_observatory" },
                ]),
              ],
            }
          : {}),
      },
    ],
  });
}

describe("every source-owned tree on an ordinary stable gateway", () => {
  let harness: SyntheticE2EHarness;
  let model: OpenAiServerHandle;
  let token: string;
  const script: Script = { mode: "ordinary", observed: [] };
  beforeAll(async () => {
    model = await startModel(script);
    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      universe: "source-containers",
      extraInference: inference(model),
    });
    await harness.start();
    for (const sourceId of harness.getSourceIds())
      await harness.triggerSyncAndWait(sourceId, 60_000);
    // Both member streams must finish their ordinary tick before isolation is asserted.
    for (const device of harness.getDevices().filter((entry) => entry.kind === "collector"))
      for (const type of ["claude-code", "local-files"])
        await harness.triggerSyncAndWait(
          harness.getSourceIds().find((id) => id.startsWith(`${type}:`))!,
          60_000,
          device,
        );
    expectIndexing(harness, false);
    script.deviceId = harness.getDevices().find((device) => device.rosterId === "laptop")!.deviceId;
    token = (
      await harness.gatewayJson<{ token: string }>("/admin/devices", {
        method: "POST",
        body: JSON.stringify({
          name: "Invented all-source Answer client",
          kind: "cli",
          scopes: ["answer"],
        }),
      })
    ).token;
  }, 240_000);
  afterAll(async () => {
    await harness?.destroy();
    await model?.close();
  });

  async function ask(current: SourceContainerCase, phase: string) {
    script.current = current;
    script.mode = "ordinary";
    const before = script.observed.length;
    const response = await fetch(`${harness.gatewayUrl}/answer?citations=true`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        question: `Read the two invented observations in ${current.sourceType}'s ${current.label} container.`,
        clientRequestId: `${phase}-${current.sourceType}`,
      }),
    });
    const result: unknown = await response.json();
    expect(response.status, JSON.stringify(result)).toBe(200);
    expect(result).toMatchObject({
      status: "released",
      answer: expect.stringContaining(current.markers[0]),
      citations: expect.arrayContaining([
        expect.objectContaining({ sourceType: current.sourceType }),
      ]),
    });
    expect(script.observed).toHaveLength(before + 1);
    const observed = script.observed.at(-1)!;
    expect(observed.containerPages).toBeGreaterThan(1);
    expect(observed.documentPages).toBeGreaterThan(1);
    expectIndexing(harness, false);
    return observed;
  }

  test("identical coding-workspace IDs are populated on both devices before browse isolates one stream", () => {
    const current = SOURCE_CONTAINER_CASES.find((entry) => entry.sourceType === "claude-code")!;
    const sourceId = harness.getSourceIds().find((id) => id.startsWith("claude-code:"))!;
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      const rows = db
        .prepare<[string, string], { deviceId: string; folder: string }>(
          "SELECT stream_id AS deviceId, json_extract(metadata, '$.extra.projectFolder') AS folder FROM documents WHERE source_id = ? AND content LIKE ?",
        )
        .all(sourceId, `%${current.markers[0]}%`);
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.deviceId).sort()).toEqual(
        harness
          .getDevices()
          .filter((device) => device.kind === "collector")
          .map((device) => device.deviceId)
          .sort(),
      );
      // Display labels retain case; compare the canonical container ids instead.
      const published = db
        .prepare<[string, string], { deviceId: string; folder: string; label: string }>(
          `SELECT i.device_id AS deviceId, i.item_id AS folder, i.label
           FROM source_filter_lists l JOIN source_filter_items i
             ON i.source_id = l.source_id AND i.field = l.field
               AND i.device_id = l.device_id AND i.generation = l.generation
           WHERE l.source_id = ? AND l.field = ?`,
        )
        .all(sourceId, current.field)
        .filter(
          (item) =>
            item.label === current.label ||
            item.label.replaceAll("\\", "/").endsWith(`/${current.label}`),
        );
      const byDevice = (a: { deviceId: string }, b: { deviceId: string }) =>
        a.deviceId.localeCompare(b.deviceId);
      expect([...rows].sort(byDevice)).toEqual(
        published.map(({ deviceId, folder }) => ({ deviceId, folder })).sort(byDevice),
      );
      expect(new Set(rows.map((row) => row.folder)).size).toBe(1);
    } finally {
      db.close();
    }
  });

  test.each(SOURCE_CONTAINER_CASES)(
    "ordinary sync → paginated browse → fetch → reviewed Answer: $sourceType",
    async (current) => {
      await ask(current, "fresh");
    },
    60_000,
  );

  test("a source allowlist reveals no container names from an ungranted source", async () => {
    const client = await restrictedClient(harness, false);
    try {
      script.current = SOURCE_CONTAINER_CASES.find((entry) => entry.sourceType === "gmail")!;
      script.mode = "allowlist";
      script.excludedSourceId = harness.getSourceIds().find((id) => id.startsWith("discord:"))!;
      const result = await client.client.callTool({
        name: "ask_omnesis",
        arguments: {
          question: "Read my allowed invented observatory notes.",
          requestId: "source-allowlist-containers",
        },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        status: "released",
        answer: expect.stringContaining(script.current.markers[0]),
      });
      expectIndexing(harness, false);
    } finally {
      await client.client.close();
      await client.transport.close();
      script.mode = "ordinary";
    }
  }, 60_000);

  describe("stored trees with every collector disconnected", () => {
    beforeAll(async () => {
      expect((await harness.stopSyncLoopsAndDrain()).timedOut).toBe(false);
      const collectors = harness.getDevices().filter((device) => device.kind === "collector");
      expect(collectors).toHaveLength(2);
      await harness.restartGateway({
        gatewayMode: "stable",
        whileStopped() {
          for (const collector of collectors) collector.ws!.disconnect();
        },
      });
    }, gatewayBootBudgetMs() + 30_000);
    test.each(SOURCE_CONTAINER_CASES)(
      "offline stored browse → fetch → reviewed Answer: $sourceType",
      async (current) => {
        const { items } = await harness.gatewayJson<{
          items: Array<{ id: string; online: boolean }>;
        }>("/admin/devices");
        for (const collector of harness
          .getDevices()
          .filter((device) => device.kind === "collector")) {
          expect(collector.ws!.isAuthenticated()).toBe(false);
          expect(items.find((device) => device.id === collector.deviceId)?.online).toBe(false);
        }
        await ask(current, "offline");
      },
      60_000,
    );
  });
});

describe("source-container names under explicit existing folder access filters", () => {
  let harness: SyntheticE2EHarness;
  let model: OpenAiServerHandle;
  let client: AuthorizedMcpClient;
  const script: Script = { mode: "filtered", observed: [] };
  beforeAll(async () => {
    model = await startModel(script);
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      universe: "source-containers",
      labFeatures: SOURCE_FILTERS_LAB,
      extraInference: inference(model),
      extraGatewayEnv: { OMNESIS_INDEX_INTERVAL: "1s" },
    });
    await harness.start();
    const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
    await harness.triggerSyncAndWait(sourceId, 60_000);
    expectIndexing(harness, true);
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      const privateContainer = db
        .prepare<[string], { id: string; label: string }>(
          "SELECT item_id AS id, label FROM source_filter_items WHERE source_id = ? AND label = 'Closed lab' LIMIT 1",
        )
        .get(sourceId);
      expect(privateContainer).toMatchObject({ label: "Closed lab" });
      script.withheldContainerId = privateContainer!.id;
      const privateDocument = db
        .prepare<[string], { id: string }>(
          "SELECT id FROM documents WHERE source_id = ? AND content LIKE '%CONTAINER_GMAIL_PRIVATE%'",
        )
        .get(sourceId);
      expect(privateDocument).toBeDefined();
      script.withheldDocumentId = privateDocument!.id;
    } finally {
      db.close();
    }
    client = await restrictedClient(harness, true);
    script.current = SOURCE_CONTAINER_CASES.find((entry) => entry.sourceType === "gmail")!;
    script.excludedSourceId = harness.getSourceIds().find((id) => id.startsWith("discord:"))!;
  }, 240_000);
  afterAll(async () => {
    await client?.client.close();
    await client?.transport.close();
    await harness?.destroy();
    await model?.close();
  });
  test("hidden sibling folders have no readable witness and disclose neither names nor documents", async () => {
    const result = await client.client.callTool({
      name: "ask_omnesis",
      arguments: {
        question: "Read only my shared invented observatory notes.",
        requestId: "folder-filter-containers",
      },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      status: "released",
      answer: expect.stringContaining(script.current!.markers[0]),
    });
    expect(script.observed).toHaveLength(1);
    expect(script.observed[0]!.toolText).not.toContain("Closed lab");
    expect(script.observed[0]!.toolText).not.toContain("CONTAINER_GMAIL_PRIVATE");
  }, 60_000);
});
