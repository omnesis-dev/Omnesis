// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WatchEngine } from "./engine.js";
import { WatchStateStore } from "./state.js";
import { Ontology } from "../ontology/snapshot.js";
import { watchDslSchema } from "../dsl/schema.js";
import { validateWatch } from "../validator/validate.js";
import type { JournalEvent } from "../journal/event.js";

const DOC = "d1e2f3a4-0000-4000-8000-000000000001";

function fixture(source: string) {
  const ontology = Ontology.parse({
    fingerprint: "body",
    sources: [
      {
        sourceId: source,
        providerId: "example",
        semanticallyIndexed: false,
        profile: { documentTypes: [], personRoles: [], metadataFields: [] },
      },
    ],
    analyticsTables: [],
    people: [],
  });
  const watch = watchDslSchema.parse({
    watch: {
      name: "literal",
      ontology_fingerprint: "body",
      firing_policy: "stays_active",
      nodes: [
        {
          id: "document",
          type: "source.document_event",
          filter: { source, event: ["created", "updated"] },
          recall: { lexical: { terms: ["ZX-5042"], match: "token", exact: true } },
          judge: { proposition: "Contains ZX-5042", output_schema: {} },
          output_map: { document: "$e.docId" },
        },
      ],
      sink: { input: "document", output_map: { document: "$n.document.document" } },
    },
  }).watch;
  function event(seq: number): JournalEvent {
    const at = new Date(Date.UTC(2026, 1, 1, 12, seq)).toISOString();
    return {
      seq,
      kind: "doc.event",
      occurredAt: at,
      observedAt: at,
      payload: {
        op: seq === 1 ? "created" : "updated",
        docId: DOC,
        sourceId: source,
        providerId: "example",
        documentType: null,
        title: "A growing document",
        contentHash: `revision-${seq}`,
        semanticTime: at,
        contentChanged: seq > 1,
        changedFields: seq > 1 ? ["content"] : [],
        metadata: {},
        people: [],
      },
    };
  }
  return { ontology, watch, event };
}

describe("full body literal conditions", () => {
  it.each(["gmail", "whatsapp", "omnesis-notes", "invented-source"])(
    "matches %s body additions once, across restart, without a judge or index",
    async (source) => {
      const { ontology, watch, event } = fixture(source);
      expect(validateWatch({ watch }, ontology).valid).toBe(true);
      const store = new WatchStateStore();
      const judge = { judge: vi.fn(() => ({ fired: false, output: {} })) };
      const documentText = vi.fn(async (document) =>
        document.contentHash === "revision-1"
          ? "No reference yet"
          : "A reference buried in the body: ZX-5042. More material.",
      );
      const run = (events: JournalEvent[]) =>
        new WatchEngine({
          watch,
          ontology,
          journal: events,
          analytics: { query: async () => ({ columns: [], rows: [] }) },
          judge,
          recall: { score: () => 0 },
          store,
          documentText,
        }).run();
      try {
        expect((await run([event(1)])).firings).toHaveLength(0);
        expect((await run([event(2)])).firings).toHaveLength(1);
        expect((await run([event(3)])).firings).toHaveLength(0);
        expect(judge.judge).not.toHaveBeenCalled();
        expect(documentText).toHaveBeenCalledTimes(2);
      } finally {
        store.close();
      }
    },
  );

  it("persists the first positive lexical judgement after reopening its database", async () => {
    const { ontology, watch, event } = fixture("notes");
    const judged = {
      ...watch,
      nodes: watch.nodes.map((node) =>
        node.type === "source.document_event"
          ? { ...node, recall: { lexical: { ...node.recall!.lexical!, exact: false } } }
          : node,
      ),
    };
    const dir = mkdtempSync(join(tmpdir(), "omnesis-watch-body-"));
    const path = join(dir, "state.db");
    const judge = { judge: vi.fn(() => ({ fired: true, output: {} })) };
    let store = new WatchStateStore(path);
    const run = (seq: number) =>
      new WatchEngine({
        watch: judged,
        ontology,
        journal: [event(seq)],
        analytics: { query: async () => ({ columns: [], rows: [] }) },
        judge,
        recall: { score: () => 0 },
        store,
        documentText: async () => "ZX-5042",
      }).run();
    try {
      expect((await run(1)).firings).toHaveLength(1);
      store.close();
      store = new WatchStateStore(path);
      expect((await run(2)).firings).toHaveLength(0);
      expect(judge.judge).toHaveBeenCalledOnce();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads body with no write transaction or host write lease held", async () => {
    const { ontology, watch, event } = fixture("notes");
    for (const node of watch.nodes) if (node.type === "source.document_event") delete node.judge;
    expect(watchDslSchema.safeParse({ watch }).success).toBe(true);
    let writing = false;
    const documentText = vi.fn(async () => {
      expect(writing).toBe(false);
      return "ZX-5042";
    });
    const result = await new WatchEngine({
      watch,
      ontology,
      journal: [event(1)],
      analytics: { query: async () => ({ columns: [], rows: [] }) },
      judge: {
        judge: () => {
          throw new Error("exact conditions must not ask a judge");
        },
      },
      recall: { score: () => 0 },
      documentText,
      serializeWrites: async (work) => {
        writing = true;
        try {
          return await work();
        } finally {
          writing = false;
        }
      },
    }).run();
    expect(result.firings).toHaveLength(1);
    expect(documentText).toHaveBeenCalledOnce();
  });

  it("marks bounded evidence as an excerpt when asking the judge", async () => {
    const { ontology, watch, event } = fixture("notes");
    const judged = {
      ...watch,
      nodes: watch.nodes.map((node) =>
        node.type === "source.document_event"
          ? { ...node, recall: { lexical: { ...node.recall!.lexical!, exact: false } } }
          : node,
      ),
    };
    const judge = { judge: vi.fn(() => ({ fired: false, output: {} })) };
    await new WatchEngine({
      watch: judged,
      ontology,
      journal: [event(1)],
      analytics: { query: async () => ({ columns: [], rows: [] }) },
      judge,
      recall: { score: () => 0 },
      documentText: async () => ({
        excerpt: "ZX-5042",
        matchedTerms: ["ZX-5042"],
        truncated: true,
      }),
    }).run();
    expect(judge.judge).toHaveBeenCalledWith(
      expect.objectContaining({
        evidence: expect.objectContaining({ body: "ZX-5042", bodyIsExcerpt: true }),
      }),
    );
  });

  it("requires a judge for conditions beyond a literal match", () => {
    const { ontology, watch } = fixture("notes");
    const enriched = {
      ...watch,
      nodes: watch.nodes.map((node) =>
        node.type === "source.document_event"
          ? {
              ...node,
              judge: { proposition: "A verified shipment", output_schema: { shipment: "string" } },
            }
          : node,
      ),
    };
    const result = validateWatch({ watch: enriched }, ontology);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "EXACT_LEXICAL_WITH_JUDGEMENT")).toBe(true);
  });
});
