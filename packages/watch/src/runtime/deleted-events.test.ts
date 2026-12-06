// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A document its source removed is something a watch can ask about.
 *
 * A cancelled appointment or a withdrawn message is often the news itself, and
 * for a long time nothing emitted it: the journal carried arrivals and changes
 * only. The event describes the document as it last stood, so everything a
 * structural filter reads — the source, the type, the title, the metadata, the
 * people — still works. What does not is anything that needs the document to
 * exist: its body and its index are gone.
 */

import { describe, expect, it } from "vitest";

import { watchDslSchema } from "../dsl/schema.js";
import { journalEventSchema, type JournalEvent } from "../journal/event.js";
import { AnalyticsDatabase } from "../universe/analytics.js";
import { analyticsDir, loadOntology } from "../universe/paths.js";
import { validateWatch } from "../validator/validate.js";
import { WatchEngine } from "./engine.js";
import { CountingJudge, ScriptedRecall } from "./providers.js";
import { WatchStateStore } from "./state.js";

const ontology = loadOntology();

function mail(seq: number, op: "created" | "updated" | "deleted", minute: number): JournalEvent {
  const at = new Date(Date.UTC(2026, 2, 4, 10, minute)).toISOString();
  return {
    seq,
    kind: "doc.event",
    occurredAt: at,
    observedAt: at,
    payload: {
      op,
      docId: `d0c00000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
      sourceId: "gmail",
      providerId: "google",
      documentType: "email",
      title: `Quarterly planning ${seq}`,
      semanticTime: at,
      changedFields: [],
      contentChanged: false,
      metadata: {},
      people: [],
    },
  };
}

function watching(events: readonly string[]) {
  return {
    watch: {
      name: "removed-mail",
      firing_policy: "stays_active",
      ontology_fingerprint: ontology.fingerprint,
      nodes: [
        {
          id: "mail",
          type: "source.document_event",
          filter: { source: "gmail", event: events, documentType: "email" },
          output_map: { doc_id: "$e.docId", op: "$e.op" },
        },
      ],
      sink: { input: "mail", output_map: {} },
    },
  };
}

async function firings(definition: unknown, journal: JournalEvent[]): Promise<number> {
  return (await fired(definition, journal)).length;
}

async function fired(
  definition: unknown,
  journal: JournalEvent[],
): Promise<readonly { documentIds: readonly string[] }[]> {
  const result = validateWatch(definition, ontology);
  expect(result.valid, result.diagnostics.map((d) => d.code).join(", ")).toBe(true);
  const analytics = await AnalyticsDatabase.materialize(ontology, analyticsDir(), "projections");
  const store = new WatchStateStore();
  try {
    const trace = await new WatchEngine({
      watch: watchDslSchema.parse(definition).watch,
      watchId: "w-removed",
      ontology,
      journal,
      analytics,
      store,
      judge: new CountingJudge(),
      recall: new ScriptedRecall([], 0),
    }).run();
    return trace.firings;
  } finally {
    store.close();
    analytics.close();
  }
}

describe("a deleted document", () => {
  const journal = (): JournalEvent[] => [
    mail(1, "created", 0),
    mail(2, "updated", 1),
    mail(3, "deleted", 2),
  ];

  it("is an event the journal can carry", () => {
    expect(journalEventSchema.safeParse(mail(1, "deleted", 0)).success).toBe(true);
  });

  it("fires a watch that asked for deletions, and only for the deletion", async () => {
    expect(await firings(watching(["deleted"]), journal())).toBe(1);
  });

  it("does not fire a watch that asked only for arrivals", async () => {
    expect(await firings(watching(["created"]), journal())).toBe(1);
    expect(await firings(watching(["created"]), [mail(1, "deleted", 0)])).toBe(0);
  });

  it("names no document as evidence, because there is none left to offer", async () => {
    // A host hands a firing's documents to an agent as what it may read, and
    // holds a reference to each. A deleted document can be neither read nor
    // referenced, so the firing claims none.
    const [created, , deleted] = await fired(
      watching(["created", "updated", "deleted"]),
      journal(),
    );
    expect(created?.documentIds).toEqual(["d0c00000-0000-4000-8000-000000000001"]);
    expect(deleted?.documentIds, "a deleted document was offered as evidence").toEqual([]);
  });

  it("is one of several things a watch can ask for at once", async () => {
    expect(await firings(watching(["created", "updated", "deleted"]), journal())).toBe(3);
  });

  it("cannot be matched semantically, and the validator says so", () => {
    const definition = watching(["deleted"]);
    const node = definition.watch.nodes[0] as Record<string, unknown>;
    node["recall"] = { semantic: { query: "a meeting was cancelled", threshold: 0.35 } };
    node["judge"] = { proposition: "A meeting was cancelled.", output_schema: {} };
    const result = validateWatch(definition, ontology);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain("EVENT_OP_UNSUPPORTED");
  });

  it("cannot prove an exact lexical term, because only its title is left", () => {
    const definition = watching(["deleted"]);
    const node = definition.watch.nodes[0] as Record<string, unknown>;
    node["recall"] = { lexical: { terms: ["ZX-5042"], match: "token", exact: true } };
    const result = validateWatch(definition, ontology);
    expect(result.valid).toBe(false);
    const refusal = result.diagnostics.find((d) => d.code === "EVENT_OP_UNSUPPORTED");
    expect(refusal?.message).toContain("only its title left");
  });

  it("lets lexical terms nominate it by title, with a warning that the body is gone", () => {
    const definition = watching(["created", "deleted"]);
    const node = definition.watch.nodes[0] as Record<string, unknown>;
    node["recall"] = { lexical: { terms: ["ZX-5042"], match: "token" } };
    node["judge"] = { proposition: "The message was about order ZX-5042.", output_schema: {} };
    const result = validateWatch(definition, ontology);
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "LEXICAL_DELETED_TITLE_ONLY",
        severity: "warning",
        path: "/watch/nodes/0/filter/event/1",
      }),
    ]);
  });
});
