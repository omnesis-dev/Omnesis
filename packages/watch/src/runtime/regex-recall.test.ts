// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { Ontology } from "../ontology/snapshot.js";
import { watchDslSchema } from "../dsl/schema.js";
import { validateWatch } from "../validator/validate.js";
import { WatchStateStore } from "./state.js";
import { WatchEngine, type DocumentTextReader } from "./engine.js";
import type { JournalEvent } from "../journal/event.js";

const SOURCE = "notes";

const ontology = Ontology.parse({
  fingerprint: "regex",
  sources: [
    {
      sourceId: SOURCE,
      providerId: "example",
      semanticallyIndexed: false,
      profile: { documentTypes: [], personRoles: [], metadataFields: [] },
    },
  ],
  analyticsTables: [],
  people: [],
});

function dsl(lexical: Record<string, unknown>): unknown {
  return {
    watch: {
      name: "regex",
      ontology_fingerprint: "regex",
      firing_policy: "stays_active",
      nodes: [
        {
          id: "document",
          type: "source.document_event",
          filter: { source: SOURCE, event: ["created", "updated"] },
          recall: { lexical },
          output_map: { document: "$e.docId" },
        },
      ],
      sink: { input: "document", output_map: { document: "$n.document.document" } },
    },
  };
}

function event(
  seq: number,
  docId: string,
  options: { op?: "created" | "updated"; title?: string } = {},
): JournalEvent {
  const at = new Date(Date.UTC(2026, 1, 1, 12, seq)).toISOString();
  const op = options.op ?? "created";
  return {
    seq,
    kind: "doc.event",
    occurredAt: at,
    observedAt: at,
    payload: {
      op,
      docId,
      sourceId: SOURCE,
      providerId: "example",
      documentType: null,
      title: options.title ?? "A fictional note",
      contentHash: `${docId}-revision-${seq}`,
      semanticTime: at,
      contentChanged: op === "updated",
      changedFields: op === "updated" ? ["content"] : [],
      metadata: {},
      people: [],
    },
  };
}

describe("regex lexical recall: validation", () => {
  it("accepts patterns, holding them to none of a literal term's rules", () => {
    const result = validateWatch(
      dsl({ terms: ["INV-\\d{4,6}", "order\\s+#\\d+"], match: "regex", exact: true }),
      ontology,
    );
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("names the pattern and the fix for every hostile or broken pattern", () => {
    const result = validateWatch(
      dsl({
        terms: ["(a+)+$", "(\\w)\\1", "x*", ".{0,500}y", "[unclosed", "INV-\\d{4}"],
        match: "regex",
        exact: true,
      }),
      ontology,
    );
    expect(result.valid).toBe(false);
    const errors = result.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => [d.code, d.path]);
    expect(errors).toEqual([
      ["REGEX_UNSUPPORTED", "/watch/nodes/0/recall/lexical/terms/0"],
      ["REGEX_UNSUPPORTED", "/watch/nodes/0/recall/lexical/terms/1"],
      ["REGEX_MATCHES_EMPTY", "/watch/nodes/0/recall/lexical/terms/2"],
      ["REGEX_TOO_COMPLEX", "/watch/nodes/0/recall/lexical/terms/3"],
      ["REGEX_INVALID", "/watch/nodes/0/recall/lexical/terms/4"],
    ]);
    const backreference = result.diagnostics.find(
      (d) => d.path === "/watch/nodes/0/recall/lexical/terms/1",
    );
    expect(backreference?.message).toContain("Backreferences");
  });

  it("caps how many patterns one arm may hold", () => {
    const terms = Array.from({ length: 11 }, (_, i) => `ZX-${i}\\d`);
    const result = validateWatch(dsl({ terms, match: "regex", exact: true }), ontology);
    expect(result.diagnostics.map((d) => d.code)).toContain("REGEX_TOO_COMPLEX");
  });

  it("refuses a match kind it does not know, as a build without regex refuses 'regex'", () => {
    const result = validateWatch(dsl({ terms: ["INV-*"], match: "glob", exact: true }), ontology);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["DSL_SCHEMA_INVALID"]);
  });
});

describe("regex lexical recall: runtime", () => {
  const watch = watchDslSchema.parse(
    dsl({ terms: ["INV-\\d{4,6}"], match: "regex", exact: true }),
  ).watch;

  function engine(
    store: WatchStateStore,
    journal: JournalEvent[],
    documentText: DocumentTextReader,
  ): WatchEngine {
    return new WatchEngine({
      watch,
      ontology,
      journal,
      analytics: { query: async () => ({ columns: [], rows: [] }) },
      judge: { judge: vi.fn(() => ({ fired: false, output: {} })) },
      recall: { score: () => 0 },
      store,
      documentText,
    });
  }

  it("fires on a body that matches and not on one that only looks alike", async () => {
    const store = new WatchStateStore();
    const bodies: Record<string, string> = {
      match: "Please settle INV-20481 before Friday.",
      near: "Invoice INV-204 and inv 20481 are not the reference.",
    };
    const documentText = vi.fn<DocumentTextReader>(async (document) => bodies[document.docId]!);
    try {
      const result = await engine(store, [event(1, "match"), event(2, "near")], documentText).run();
      expect(result.firings.map((firing) => firing.payload)).toEqual([{ document: "match" }]);
      expect(documentText).toHaveBeenCalledWith(expect.anything(), ["INV-\\d{4,6}"], "regex");
    } finally {
      store.close();
    }
  });

  it("matches the title, and a host's match facts for a body it read itself", async () => {
    const store = new WatchStateStore();
    try {
      const fromTitle = await engine(
        store,
        [event(1, "titled", { title: "Reminder about INV-77120" })],
        async () => null,
      ).run();
      expect(fromTitle.firings).toHaveLength(1);
      const fromHost = await engine(store, [event(2, "hosted")], async (_document, terms) => ({
        excerpt: "…",
        matchedTerms: [...terms],
      })).run();
      expect(fromHost.firings).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("fires on the edit that first adds a match, and never again for that document", async () => {
    const store = new WatchStateStore();
    const revisions: Record<number, string> = {
      1: "A draft with no reference yet.",
      2: "The draft now cites INV-30017.",
      3: "The draft cites INV-30017 and also INV-30018.",
    };
    const documentText: DocumentTextReader = async (document) =>
      revisions[Number(document.contentHash!.split("-").at(-1))]!;
    try {
      expect((await engine(store, [event(1, "note")], documentText).run()).firings).toHaveLength(0);
      const added = await engine(store, [event(2, "note", { op: "updated" })], documentText).run();
      expect(added.firings).toHaveLength(1);
      const again = await engine(store, [event(3, "note", { op: "updated" })], documentText).run();
      expect(again.firings).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("shows the judge the matched passage of a body written decomposed", async () => {
    const raw = dsl({ terms: ["INV-\\d{5}"], match: "regex" }) as {
      watch: { nodes: Array<Record<string, unknown>> };
    };
    raw.watch.nodes[0]!.judge = {
      proposition: "The note asks to pay an invoice",
      output_schema: {},
    };
    const judged = watchDslSchema.parse(raw).watch;
    // Decomposed accents before the match: the composed text is shorter than
    // the text as written, so an offset into one must slice the other.
    const body = `${"e\u0301".repeat(10_000)} Settle INV-20481 today.`;
    const judge = vi.fn((_request: { evidence: { body?: string } }) => ({
      fired: false,
      output: {},
    }));
    const store = new WatchStateStore();
    try {
      await new WatchEngine({
        watch: judged,
        ontology,
        journal: [event(1, "decomposed")],
        analytics: { query: async () => ({ columns: [], rows: [] }) },
        judge: { judge },
        recall: { score: () => 0 },
        store,
        documentText: async () => body,
      }).run();
      expect(judge).toHaveBeenCalledTimes(1);
      expect(judge.mock.calls[0]![0].evidence.body).toContain("INV-20481");
    } finally {
      store.close();
    }
  });

  it("still asks the body reader for literal matching on a literal arm", async () => {
    const literal = watchDslSchema.parse(
      dsl({ terms: ["ZX-5042"], match: "token", exact: true }),
    ).watch;
    const store = new WatchStateStore();
    const documentText = vi.fn<DocumentTextReader>(async () => "mentions zx 5042");
    try {
      const result = await new WatchEngine({
        watch: literal,
        ontology,
        journal: [event(1, "literal")],
        analytics: { query: async () => ({ columns: [], rows: [] }) },
        judge: { judge: vi.fn(() => ({ fired: false, output: {} })) },
        recall: { score: () => 0 },
        store,
        documentText,
      }).run();
      expect(result.firings).toHaveLength(1);
      expect(documentText).toHaveBeenCalledWith(expect.anything(), ["ZX-5042"], "token");
    } finally {
      store.close();
    }
  });
});
