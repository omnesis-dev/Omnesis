// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Write-time grounding teeth for durable writes:
 *
 *  - `temporal_annotation_add` / `temporal_annotation_update` conditional
 *    evidence — a write declaring its grounding gets the quote + entailment
 *    teeth; a write without evidence is never gated.
 *  - document/person annotation evidence, including multi-evidence claims.
 *  - output writes (loops and observations) declare the annotation priors
 *    they rest on, and record consumption edges only for those.
 *
 * Fixture data is invented — no corpus content.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { createLogger } from "@omnesis/core";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import Database from "better-sqlite3";
import { createBrainSourceFence } from "../source-exclusion.js";
import { trackSourceUse } from "../knowledge/source-use.js";
import { withPersonProfileRead } from "../person-profile-test-tools.js";
import { upsertDocuments } from "../../db.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import {
  breakTemporalAnnotationEvidenceForDeletedDocs,
  getTemporalAnnotationById,
  listTemporalAnnotationEvidence,
} from "../../enrichment/temporal-annotations/storage.js";
import { createDocAnnotation } from "../storage/annotations.js";
import { annotationEvidenceFrame } from "../annotation-verification.js";
import { contextualEvidence } from "./annotation-gate-evidence.js";
import { RunConsumptionTracker } from "./consumption.js";
import { createOpenLoopMirror } from "./mirror.js";
import { buildCognitionOwnTools, type CognitionToolDeps } from "./tools.js";
import type { EntailCapability, ToolResult } from "@omnesis/core";
import type { SearchPort, ToolHandle } from "@omnesis/agent";

type Db = Database.Database;

const log = createLogger("test").child("grounding-teeth");
const CTX = { sessionId: "S", messageId: "M" };
const NOW = Date.parse("2026-07-02T10:00:00.000Z");

function testDbPath(): string {
  return fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
}
function cleanupDb(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
  }
}

function sourceDoc(externalId: string, content: string): DocumentInput {
  return {
    providerId: ProviderId("google"),
    sourceId: SourceId("gmail-test"),
    externalId,
    title: `Message ${externalId}`,
    content,
    contentHash: createHash("sha256").update(content).digest("hex"),
    sourceCreatedAt: "2026-07-01T09:00:00.000Z",
    sourceUpdatedAt: "2026-07-01T09:00:00.000Z",
    metadata: { documentType: "email" },
  };
}

function insertDoc(db: Db, externalId: string, content: string): string {
  upsertDocuments(db, [sourceDoc(externalId, content)]);
  const row = db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
    .get(externalId);
  if (!row) throw new Error("insert failed");
  return row.id;
}

const emptySearchPort: SearchPort = {
  // eslint-disable-next-line @typescript-eslint/require-await
  async search(input) {
    return { query: input.query, durationMs: 0, results: [] };
  },
};

/** A fake verifier returning a fixed verdict, recording what it was asked. */
function fakeVerifier(
  label: "entailment" | "neutral" | "contradiction",
): EntailCapability & { calls: Array<{ claim: string; evidence: string }> } {
  const calls: Array<{ claim: string; evidence: string }> = [];
  return {
    calls,
    // eslint-disable-next-line @typescript-eslint/require-await
    async verify(input) {
      calls.push(input);
      return { label };
    },
    dispose() {},
  };
}

function structured(result: ToolResult): { resultType: string; data: Record<string, unknown> } {
  if (result.kind !== "structured") {
    throw new Error(`expected a structured result, got ${JSON.stringify(result)}`);
  }
  return { resultType: result.resultType, data: result.data as Record<string, unknown> };
}

function errorResult(result: ToolResult): { code: string; message: string } {
  if (result.kind !== "error") {
    throw new Error(`expected an error result, got ${JSON.stringify(result)}`);
  }
  return { code: result.code, message: result.message };
}

describe("grounding teeth (output dependencies + temporal annotation evidence)", () => {
  let path: string;
  let db: Db;
  let seq: number;

  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
    seq = 0;
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  function buildTools(overrides: Partial<CognitionToolDeps> = {}): ToolHandle[] {
    const writeGate = directWriteGate(db);
    return buildCognitionOwnTools({
      db,
      writeGate,
      searchPort: emptySearchPort,
      mirror: createOpenLoopMirror({ db, writeGate, log }),
      getNotesMaxBytes: () => 8192,
      clock: () => NOW,
      runId: "run_teeth_1",
      idGen: () => `id${++seq}`,
      log,
      ...overrides,
    });
  }
  function tool(tools: ToolHandle[], name: string): ToolHandle {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`no tool ${name}`);
    return withPersonProfileRead(db, tools, t);
  }

  test.each(["value", "resolver", "verifier"] as const)(
    "document annotation cancellation during %s cannot write or start the next paid stage",
    async (stage) => {
      const doc = insertDoc(db, "cancel-observation", "The workshop installed a new kiln.");
      const controller = new AbortController();
      let resolved = 0;
      let verified = 0;
      const tools = buildTools({
        annotationsEnabled: true,
        checkRecord: async () => {
          if (stage === "value") controller.abort(new Error("cancelled fixture"));
          return { save: true };
        },
        getEntailmentVerifier: async (signal) => {
          expect(signal).toBeInstanceOf(AbortSignal);
          resolved++;
          if (stage === "resolver") {
            controller.abort(new Error("cancelled fixture"));
            expect(signal?.aborted).toBe(true);
          }
          return {
            verify: async (input) => {
              verified++;
              expect(input.signal).toBeDefined();
              controller.abort(new Error("cancelled fixture"));
              return { label: "entailment" as const };
            },
            dispose() {
              throw new Error("shared verifier must not be disposed");
            },
          };
        },
      });
      await expect(
        tool(tools, "annotate_durable").invoke(
          {
            docId: doc,
            claimType: "equipment",
            claimText: "The workshop installed a new kiln.",
            evidenceDocId: doc,
            evidenceQuote: "The workshop installed a new kiln.",
            confidence: 0.8,
            claimBasis: "quoted",
          },
          { ...CTX, abortSignal: controller.signal },
        ),
      ).rejects.toThrow("cancelled fixture");
      expect(resolved).toBe(stage === "value" ? 0 : 1);
      expect(verified).toBe(stage === "verifier" ? 1 : 0);
      expect(db.prepare("SELECT id FROM doc_annotations").all()).toEqual([]);
    },
  );

  test.each(["changed", "deleted"] as const)(
    "source %s during value admission never reaches the verifier",
    async (change) => {
      const doc = insertDoc(db, "changing-source", "The workshop installed a new kiln.");
      let resolutions = 0;
      const tools = buildTools({
        annotationsEnabled: true,
        checkRecord: async () => {
          if (change === "deleted") db.prepare("DELETE FROM documents WHERE id=?").run(doc);
          else
            db.prepare(
              "UPDATE documents SET content='Different evidence', content_hash='new-version' WHERE id=?",
            ).run(doc);
          return { save: true };
        },
        getEntailmentVerifier: async () => {
          resolutions++;
          return fakeVerifier("entailment");
        },
      });
      const result = await tool(tools, "annotate_durable").invoke(
        {
          docId: doc,
          claimType: "equipment",
          claimText: "The workshop installed a new kiln.",
          evidenceDocId: doc,
          evidenceQuote: "The workshop installed a new kiln.",
          confidence: 0.8,
          claimBasis: "quoted",
        },
        CTX,
      );
      expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
      expect(resolutions).toBe(0);
      expect(db.prepare("SELECT id FROM doc_annotations").all()).toEqual([]);
    },
  );

  test("an output write must make an explicit annotation-dependency judgment", async () => {
    const ev = insertDoc(db, "venue-update", "The venue confirmed the booking for Saturday.");
    const res = await tool(buildTools(), "observation_note").invoke(
      { summary: "Venue booking confirmed", citations: [ev] },
      CTX,
    );
    expect(errorResult(res)).toMatchObject({ code: "invalid_args" });
    expect(errorResult(res).message).toContain("annotationDependencies");
  });

  // ── temporal-annotation conditional teeth ────────────────────────────────

  const TIX_QUOTE = "your passport expires on 23 February 2027";
  function tixArgs(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      when: "2027-02-23",
      sentence: "passport expires",
      kind: "expiry",
      ...over,
    };
  }

  test.each(["initial", "value", "resolution", "verification"] as const)(
    "a source excluded during %s cannot ground a timeline entry",
    async (stage) => {
      const docId = insertDoc(db, "moving-visibility", TIX_QUOTE);
      let blocked = stage === "initial",
        values = 0,
        requested = 0,
        assessed = 0;
      const sourceFence = createBrainSourceFence(db, () => (blocked ? ["gmail-test"] : []));
      const tools = buildTools({
        sourceFence,
        checkRecord: async () => {
          values++;
          blocked = stage === "value";
          return { save: true };
        },
        getEntailmentVerifier: async () => {
          requested++;
          blocked = stage === "resolution";
          return {
            verify: async () => {
              assessed++;
              blocked = stage === "verification";
              return { label: "entailment" as const };
            },
            dispose() {},
          };
        },
      });
      const result = await tool(tools, "temporal_annotation_add").invoke(
        tixArgs({ evidence: { docId, quote: TIX_QUOTE } }),
        CTX,
      );
      expect(result).toMatchObject({ kind: "error" });
      expect(values).toBe(stage === "initial" ? 0 : 1);
      expect(requested).toBe(stage === "resolution" || stage === "verification" ? 1 : 0);
      expect(assessed).toBe(stage === "verification" ? 1 : 0);
      expect(db.prepare("SELECT id FROM temporal_annotations").all()).toEqual([]);
    },
  );

  test.each(["evidence", "link"] as const)(
    "an edit cannot attach an excluded replacement %s",
    async (tag) => {
      const docId = insertDoc(db, "change-during-edit", TIX_QUOTE);
      const linked = sourceDoc("other", "The folder was moved.");
      upsertDocuments(db, [{ ...linked, sourceId: SourceId("other-calendar") }]);
      const link = db
        .prepare<[], { id: string }>("SELECT id FROM documents WHERE external_id='other'")
        .get()!.id;
      let hidden: string[] = [];
      const tools = buildTools({
        sourceFence: createBrainSourceFence(db, () => hidden),
        getEntailmentVerifier: async () => ({
          verify: async () => {
            hidden = [tag === "link" ? "other-calendar" : "gmail-test"];
            return { label: "entailment" as const };
          },
          dispose() {},
        }),
      });
      const annotationId = structured(
        await tool(tools, "temporal_annotation_add").invoke(tixArgs(), CTX),
      ).data.id as string;
      const result = await tool(tools, "temporal_annotation_update").invoke(
        {
          annotationId,
          documentIds: [link],
          evidence: { docId, quote: TIX_QUOTE },
        },
        CTX,
      );
      expect(result).toMatchObject({ kind: "error" });
      expect(getTemporalAnnotationById(db, annotationId)).toMatchObject({
        documentIds: [],
        revision: 1,
      });
      expect(listTemporalAnnotationEvidence(db, annotationId)).toEqual([]);
    },
  );

  test("a legacy entry cannot silently drop the last link to its original", async () => {
    const docId = insertDoc(db, "legacy-time", TIX_QUOTE);
    const edit = tool(buildTools(), "temporal_annotation_update");
    const { id: annotationId } = await directWriteGate(db).createTemporalAnnotation(
      {
        id: "legacy-time",
        sentence: "passport expires",
        kind: "expiry",
        documentIds: [docId],
        precision: "day",
        canonical: "2027-02-23",
        intervalStartMs: Date.UTC(2027, 1, 23),
        intervalEndMs: Date.UTC(2027, 1, 24) - 1,
        createdByRun: "legacy",
      },
      NOW,
    );
    for (const change of [{ documentIds: [] }, { when: "2027-02-24" }]) {
      expect(await edit.invoke({ annotationId, ...change }, CTX)).toMatchObject({
        kind: "error",
        code: "invalid_args",
      });
    }
    expect(getTemporalAnnotationById(db, annotationId)).toMatchObject({
      documentIds: [docId],
      revision: 1,
    });
    expect(
      await edit.invoke(
        { annotationId, documentIds: [], evidence: { docId, quote: TIX_QUOTE } },
        CTX,
      ),
    ).toMatchObject({ kind: "structured" });
    expect(getTemporalAnnotationById(db, annotationId)?.documentIds).toEqual([docId]);
  });

  test("reversed endpoints do not reach the verifier, and instants name the effective moment", async () => {
    const quote = "Doors open at 00:10 on 29 February 2028 (UTC+03:00).";
    const docId = insertDoc(db, "doors-time", quote);
    const verifier = fakeVerifier("entailment");
    const tools = buildTools({ getEntailmentVerifier: async () => verifier });
    const value = {
      sentence: "Doors open",
      evidence: { docId, quote },
      kind: "event",
      when: "2028-02-29T00:10+03:00",
    };
    const add = tool(tools, "temporal_annotation_add");
    expect(await add.invoke({ ...value, until: "2028-02-02" }, CTX)).toMatchObject({
      kind: "error",
      code: "invalid_args",
    });
    const annotationId = structured(await add.invoke(value, CTX)).data.id as string;
    const existing = getTemporalAnnotationById(db, annotationId);
    // Queries display absolute instants in UTC. Copying their value back
    // must not change the stored spelling or require another quotation.
    expect(
      (
        await tool(tools, "temporal_annotation_update").invoke(
          {
            annotationId,
            when: "2028-02-28T21:10:00.000Z",
          },
          CTX,
        )
      ).kind,
    ).toBe("structured");
    expect(getTemporalAnnotationById(db, annotationId)).toEqual(existing);
    expect(
      await tool(tools, "temporal_annotation_update").invoke(
        { ...value, annotationId, when: "2028-02-31" },
        CTX,
      ),
    ).toMatchObject({ kind: "error", code: "invalid_args" });
    expect(verifier.calls.map((c) => c.claim)).toEqual([
      "[event, instant 2028-02-28T21:10:00.000Z] Doors open",
    ]);
  });

  test("a quotation barred by the source cannot establish or move a time", async () => {
    const docId = insertDoc(db, "unattributed", TIX_QUOTE);
    const blocked = { code: "unsupported_evidence", message: "No owner attribution" };
    const evidence = { docId, quote: TIX_QUOTE };
    let seen = 0;
    const tools = buildTools({
      validateAnnotationEvidence: async (id, quote) => {
        expect({ docId: id, quote }).toEqual(evidence);
        seen++;
        return blocked;
      },
      checkRecord: async () => {
        throw new Error("unexpected value check");
      },
      getEntailmentVerifier: async () => {
        throw new Error("unexpected verifier");
      },
    });
    const add = tool(tools, "temporal_annotation_add");
    expect(await add.invoke(tixArgs({ evidence }), CTX)).toMatchObject({
      kind: "error",
      ...blocked,
    });
    const annotationId = structured(await add.invoke(tixArgs(), CTX)).data.id as string;
    expect(
      await tool(tools, "temporal_annotation_update").invoke({ annotationId, evidence }, CTX),
    ).toMatchObject({ kind: "error", ...blocked });
    expect(seen).toBe(2);
    expect(getTemporalAnnotationById(db, annotationId)?.revision).toBe(1);
  });

  test("temporal value refusal precedes verifier resolution and leaves no entry", async () => {
    const ev = insertDoc(db, "temporal-value", TIX_QUOTE);
    let values = 0,
      resolutions = 0;
    const tools = buildTools({
      checkRecord: async () => {
        values++;
        return { save: false, decisionId: "decision", score: 0.1, threshold: 0.5 };
      },
      getEntailmentVerifier: async () => {
        resolutions++;
        return fakeVerifier("entailment");
      },
    });
    const result = await tool(tools, "temporal_annotation_add").invoke(
      tixArgs({ evidence: { docId: ev, quote: TIX_QUOTE } }),
      CTX,
    );
    expect(structured(result).resultType).toBe("record.not_saved");
    expect(values).toBe(1);
    expect(resolutions).toBe(0);
    expect(db.prepare("SELECT id FROM temporal_annotations").all()).toEqual([]);
  });

  test("invalid temporal evidence spends neither value nor entailment checks", async () => {
    const ev = insertDoc(db, "temporal-invalid", TIX_QUOTE);
    let values = 0,
      resolutions = 0;
    const tools = buildTools({
      checkRecord: async () => {
        values++;
        return { save: true };
      },
      getEntailmentVerifier: async () => {
        resolutions++;
        return fakeVerifier("entailment");
      },
    });
    const result = await tool(tools, "temporal_annotation_add").invoke(
      tixArgs({ evidence: { docId: ev, quote: "Invented unrelated passage" } }),
      CTX,
    );
    expect(errorResult(result).code).toBe("evidence_not_found");
    expect(values).toBe(0);
    expect(resolutions).toBe(0);
  });

  test.each(["initial", "value", "resolver", "verifier"] as const)(
    "temporal cancellation during %s prevents the next paid stage and write",
    async (stage) => {
      const ev = insertDoc(db, "temporal-cancel", TIX_QUOTE);
      const controller = new AbortController();
      const cancel = () => controller.abort(new Error("cancelled temporal fixture"));
      if (stage === "initial") cancel();
      let values = 0,
        resolutions = 0,
        verifications = 0;
      const tools = buildTools({
        checkRecord: async () => {
          values++;
          if (stage === "value") cancel();
          return { save: true };
        },
        getEntailmentVerifier: async () => {
          resolutions++;
          if (stage === "resolver") cancel();
          return {
            verify: async (input) => {
              verifications++;
              expect(input.signal).toBeDefined();
              cancel();
              return { label: "entailment" as const };
            },
            dispose() {
              throw new Error("shared verifier disposed");
            },
          };
        },
      });
      await expect(
        tool(tools, "temporal_annotation_add").invoke(
          tixArgs({ evidence: { docId: ev, quote: TIX_QUOTE } }),
          { ...CTX, abortSignal: controller.signal },
        ),
      ).rejects.toThrow("cancelled temporal fixture");
      expect(values).toBe(stage === "initial" ? 0 : 1);
      expect(resolutions).toBe(stage === "resolver" || stage === "verifier" ? 1 : 0);
      expect(verifications).toBe(stage === "verifier" ? 1 : 0);
      expect(db.prepare("SELECT id FROM temporal_annotations").all()).toEqual([]);
    },
  );

  test.each(["changed", "deleted", "hidden"] as const)(
    "temporal source %s during value assessment never reaches entailment",
    async (change) => {
      const ev = insertDoc(db, "temporal-source-race", TIX_QUOTE);
      let resolutions = 0;
      const tools = buildTools({
        checkRecord: async () => {
          if (change === "deleted") db.prepare("DELETE FROM documents WHERE id=?").run(ev);
          else if (change === "hidden")
            db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES ('gmail-test',?)").run(
              NOW,
            );
          else db.prepare("UPDATE documents SET content_hash='changed' WHERE id=?").run(ev);
          return { save: true };
        },
        getEntailmentVerifier: async () => {
          resolutions++;
          return fakeVerifier("entailment");
        },
      });
      const result = await tool(tools, "temporal_annotation_add").invoke(
        tixArgs({ evidence: { docId: ev, quote: TIX_QUOTE } }),
        CTX,
      );
      expect(errorResult(result).code).toBe("revision_conflict");
      expect(resolutions).toBe(0);
      expect(db.prepare("SELECT id FROM temporal_annotations").all()).toEqual([]);
    },
  );

  test("temporal source revision changes during verification leave no entry", async () => {
    const ev = insertDoc(db, "temporal-verification-race", TIX_QUOTE);
    const tools = buildTools({
      getEntailmentVerifier: async () => ({
        verify: async () => {
          db.prepare(
            "UPDATE documents SET content_hash='changed-during-verification' WHERE id=?",
          ).run(ev);
          return { label: "entailment" as const };
        },
        dispose() {},
      }),
    });
    const result = await tool(tools, "temporal_annotation_add").invoke(
      tixArgs({ evidence: { docId: ev, quote: TIX_QUOTE } }),
      CTX,
    );
    expect(errorResult(result).code).toBe("revision_conflict");
    expect(db.prepare("SELECT id FROM temporal_annotations").all()).toEqual([]);
  });

  test("cancelling temporal re-grounding preserves the standing entry", async () => {
    const ev = insertDoc(db, "temporal-update-cancel", TIX_QUOTE);
    const added = structured(
      await tool(buildTools(), "temporal_annotation_add").invoke(tixArgs(), CTX),
    );
    const controller = new AbortController();
    const tools = buildTools({
      getEntailmentVerifier: async () => ({
        verify: async () => {
          controller.abort(new Error("cancelled update"));
          return { label: "entailment" as const };
        },
        dispose() {},
      }),
    });
    await expect(
      tool(tools, "temporal_annotation_update").invoke(
        {
          annotationId: added.data.id,
          sentence: "Changed sentence",
          evidence: { docId: ev, quote: TIX_QUOTE },
        },
        { ...CTX, abortSignal: controller.signal },
      ),
    ).rejects.toThrow("cancelled update");
    expect(getTemporalAnnotationById(db, added.data.id as string)?.sentence).toBe(
      "passport expires",
    );
  });

  test("a temporal-annotation add without evidence stays legal and skips verification", async () => {
    const verifier = fakeVerifier("neutral"); // would refuse if consulted
    const res = await tool(
      buildTools({ getEntailmentVerifier: async () => verifier }),
      "temporal_annotation_add",
    ).invoke(tixArgs(), CTX);
    expect(structured(res).resultType).toBe("temporal_annotation.added");
    expect(verifier.calls).toEqual([]);
  });

  test("with evidence: the pass creates the entry and links the evidence doc as a source", async () => {
    const ev = insertDoc(db, "tix-ev", `Renewal notice: ${TIX_QUOTE}. Renew online.`);
    const verifier = fakeVerifier("entailment");
    const res = await tool(
      buildTools({ getEntailmentVerifier: async () => verifier }),
      "temporal_annotation_add",
    ).invoke(tixArgs({ evidence: { docId: ev, quote: TIX_QUOTE } }), CTX);
    const { data } = structured(res);
    expect(data.documentIds).toEqual([ev]);
    const entry = getTemporalAnnotationById(db, data.id as string);
    expect(entry?.documentIds).toEqual([ev]);
    // The quote is persisted as the entry's grounding atom — surgical
    // invalidation checks against it when the source document churns.
    expect(listTemporalAnnotationEvidence(db, data.id as string)).toEqual([
      {
        annotationId: data.id,
        position: 0,
        documentId: ev,
        quote: TIX_QUOTE,
        brokenAt: null,
      },
    ]);
    // The gate judged the quote against the entry's sentence.
    expect(verifier.calls).toEqual([
      {
        claim: "[expiry, day 2027-02-23] passport expires",
        evidence: TIX_QUOTE,
        beforeAttempt: expect.any(Function),
        signal: expect.any(AbortSignal),
      },
    ]);
  });

  test("update with evidence replaces the grounding atoms and unions the doc link", async () => {
    const evA = insertDoc(db, "tix-ev-a", `Original notice: ${TIX_QUOTE}.`);
    const evB = insertDoc(db, "tix-ev-b", `Corrected notice: ${TIX_QUOTE} after the extension.`);
    const tools = buildTools();
    const added = structured(
      await tool(tools, "temporal_annotation_add").invoke(
        tixArgs({ evidence: { docId: evA, quote: TIX_QUOTE } }),
        CTX,
      ),
    );
    const id = added.data.id as string;

    // An evidence-only update is a real mutation (re-grounding) — no other
    // field is required alongside it.
    const used: string[] = [];
    const res = await tool(tools, "temporal_annotation_update").invoke(
      { annotationId: id, evidence: { docId: evB, quote: TIX_QUOTE } },
      trackSourceUse(CTX, (ids) => used.push(...ids)),
    );
    expect(used).toEqual([evB]);
    expect(structured(res).resultType).toBe("temporal_annotation.updated");
    // The atom set is REPLACED by the new grounding…
    expect(listTemporalAnnotationEvidence(db, id)).toEqual([
      { annotationId: id, position: 0, documentId: evB, quote: TIX_QUOTE, brokenAt: null },
    ]);
    // …while the doc links are UNIONED — the standing source survives.
    expect(getTemporalAnnotationById(db, id)?.documentIds.sort()).toEqual([evA, evB].sort());
  });

  test("a curly-punctuation source quote passes the gate quoted with straight punctuation", async () => {
    // Regression: sources rendered with typographic punctuation (curly
    // apostrophes, em dashes) used to refuse true verbatim quotes retyped
    // with straight characters, teaching the model to omit evidence.
    const ev = insertDoc(
      db,
      "curly-ev",
      "Note from the desk — it’s official: your passport expires on 23 February 2027.",
    );
    const res = await tool(buildTools(), "temporal_annotation_add").invoke(
      tixArgs({ evidence: { docId: ev, quote: "it's official: your passport expires" } }),
      CTX,
    );
    expect(structured(res).resultType).toBe("temporal_annotation.added");
    expect(listTemporalAnnotationEvidence(db, structured(res).data.id as string)).toHaveLength(1);
  });

  test("with evidence: a quote not in the document refuses gate-free; nothing is written", async () => {
    const ev = insertDoc(db, "tix-ev", "Renewal notice: renew online before the deadline.");
    const verifier = fakeVerifier("entailment");
    const res = await tool(
      buildTools({ getEntailmentVerifier: async () => verifier }),
      "temporal_annotation_add",
    ).invoke(tixArgs({ evidence: { docId: ev, quote: TIX_QUOTE } }), CTX);
    expect(errorResult(res).code).toBe("evidence_not_found");
    expect(verifier.calls).toEqual([]);
    const n = db
      .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM temporal_annotations")
      .get()?.n;
    expect(n).toBe(0);
  });

  test("with evidence: an entailment refusal blocks the add, re-askable", async () => {
    const ev = insertDoc(db, "tix-ev", `Renewal notice: ${TIX_QUOTE}.`);
    const res = await tool(
      buildTools({ getEntailmentVerifier: async () => fakeVerifier("contradiction") }),
      "temporal_annotation_add",
    ).invoke(
      tixArgs({ sentence: "driving licence expires", evidence: { docId: ev, quote: TIX_QUOTE } }),
      CTX,
    );
    const err = errorResult(res);
    expect(err.code).toBe("evidence_does_not_entail_claim");
    expect(err.message).toContain("contradiction");
  });

  test("temporal_annotation_update gates the annotation's effective sentence", async () => {
    const ev = insertDoc(db, "tix-ev", `Update: ${TIX_QUOTE} — moved from January.`);
    const verifier = fakeVerifier("entailment");
    const tools = buildTools({ getEntailmentVerifier: async () => verifier });
    const added = structured(await tool(tools, "temporal_annotation_add").invoke(tixArgs(), CTX));

    const res = await tool(tools, "temporal_annotation_update").invoke(
      {
        annotationId: added.data.id,
        when: "2027-02-23",
        evidence: { docId: ev, quote: TIX_QUOTE },
      },
      CTX,
    );
    expect(structured(res).resultType).toBe("temporal_annotation.updated");
    // No new sentence supplied → the standing one is what the gate judged.
    expect(verifier.calls).toEqual([
      {
        claim: "[expiry, day 2027-02-23] passport expires",
        evidence: TIX_QUOTE,
        beforeAttempt: expect.any(Function),
        signal: expect.any(AbortSignal),
      },
    ]);
  });

  test.each([
    { sentence: "passport expires earlier" },
    { when: "2027-02-25" },
    { when: "2027-02-23", until: "2027-02-25" },
    { when: "2027-02" },
    { kind: "appointment" },
    { when: "2027-02-25", documentIds: [] },
  ])("a factual edit cannot carry an old quote forward, case %#", async (patch) => {
    const docId = insertDoc(db, "dated", TIX_QUOTE);
    const verifier = fakeVerifier("entailment");
    const tools = buildTools({ getEntailmentVerifier: async () => verifier });
    const created = structured(
      await tool(tools, "temporal_annotation_add").invoke(
        tixArgs({ evidence: { docId, quote: TIX_QUOTE } }),
        CTX,
      ),
    );
    const annotationId = created.data.id as string;
    const before = getTemporalAnnotationById(db, annotationId);
    const refusal = await tool(tools, "temporal_annotation_update").invoke(
      { annotationId, ...patch },
      CTX,
    );
    expect(refusal).toMatchObject({ kind: "error", code: "invalid_args" });
    expect(verifier.calls).toHaveLength(1);
    expect(getTemporalAnnotationById(db, annotationId)).toEqual(before);
    expect(listTemporalAnnotationEvidence(db, annotationId)).toMatchObject([
      { documentId: docId, quote: TIX_QUOTE, brokenAt: null },
    ]);
  });

  test("a move must support the new time and the unchanged sentence together", async () => {
    const docId = insertDoc(db, "initial-expiry", TIX_QUOTE);
    const quote = "the new passport expiry is 27 February 2027";
    const moved = insertDoc(db, "moved-expiry", quote);
    const initial = structured(
      await tool(buildTools(), "temporal_annotation_add").invoke(
        tixArgs({ evidence: { docId, quote: TIX_QUOTE } }),
        CTX,
      ),
    );
    const annotationId = initial.data.id as string;
    const reject = fakeVerifier("contradiction");
    const accept = fakeVerifier("entailment");
    const tools = buildTools({
      getEntailmentVerifier: async () => (reject.calls.length ? accept : reject),
    });
    const edit = tool(tools, "temporal_annotation_update");
    const when = "2027-02-27";
    const invalid = await edit.invoke(
      { annotationId, when, evidence: { docId, quote: TIX_QUOTE } },
      CTX,
    );
    expect(invalid).toMatchObject({ kind: "error", code: "evidence_does_not_entail_claim" });
    expect(reject.calls[0]?.claim).toBe("[expiry, day 2027-02-27] passport expires");
    expect(getTemporalAnnotationById(db, annotationId)?.canonical).toBe("2027-02-23");
    expect(listTemporalAnnotationEvidence(db, annotationId)).toMatchObject([
      { documentId: docId, quote: TIX_QUOTE },
    ]);
    expect(
      (await edit.invoke({ annotationId, when, evidence: { docId: moved, quote } }, CTX)).kind,
    ).toBe("structured");
    expect(accept.calls[0]).toMatchObject({ claim: reject.calls[0]?.claim, evidence: quote });
    expect(getTemporalAnnotationById(db, annotationId)).toMatchObject({
      canonical: when,
      sentence: "passport expires",
      revision: 2,
    });
    expect(listTemporalAnnotationEvidence(db, annotationId)).toMatchObject([
      { documentId: moved, quote, brokenAt: null },
    ]);
    // Re-formatting links or replaying exactly the same fields introduces no new fact.
    expect(
      (await edit.invoke({ annotationId, when, sentence: "passport expires" }, CTX)).kind,
    ).toBe("structured");
    expect(accept.calls).toHaveLength(1);
    expect(getTemporalAnnotationById(db, annotationId)?.revision).toBe(2);
  });

  test("a verifier sees the inclusive range on add and on a sentence-only edit", async () => {
    const quote = "The print studio closes from 3 to 6 June 2027 for window repairs.";
    const docId = insertDoc(db, "studio-break", quote);
    const evidence = { docId, quote };
    const verifier = fakeVerifier("entailment");
    const tools = buildTools({ getEntailmentVerifier: async () => verifier });
    const created = structured(
      await tool(tools, "temporal_annotation_add").invoke(
        {
          sentence: "Print studio closed",
          kind: "event",
          when: "2027-06-03",
          until: "2027-06-06",
          evidence,
        },
        CTX,
      ),
    );
    await tool(tools, "temporal_annotation_update").invoke(
      { annotationId: created.data.id, sentence: "Closed for repairs", evidence },
      CTX,
    );
    expect(verifier.calls.map((c) => c.claim)).toEqual([
      "[event, range 2027-06-03 .. 2027-06-06 inclusive] Print studio closed",
      "[event, range 2027-06-03 .. 2027-06-06 inclusive] Closed for repairs",
    ]);
  });

  test.each(["add", "update", "other edit"] as const)(
    "the writer rejects a late change during %s and keeps the prior state",
    async (step) => {
      const docId = insertDoc(db, "writer-expiry", TIX_QUOTE);
      const evidence = { docId, quote: TIX_QUOTE };
      const gate = directWriteGate(db);
      const create = gate.createTemporalAnnotation;
      const edit = gate.updateTemporalAnnotation;
      const replaceSource = () =>
        db.prepare("UPDATE documents SET content_hash='other' WHERE id=?").run(docId);
      gate.createTemporalAnnotation = async (input, at) => {
        if (step === "add") replaceSource();
        return create(input, at);
      };
      gate.updateTemporalAnnotation = async (id, patch, at) => {
        if (step === "update") replaceSource();
        else if (step === "other edit") await edit(id, { sentence: "updated independently" }, at);
        return edit(id, patch, at);
      };
      const tools = buildTools({ writeGate: gate });
      const added = await tool(tools, "temporal_annotation_add").invoke(
        tixArgs(step === "add" ? { evidence } : {}),
        CTX,
      );
      if (step === "add") {
        expect(added).toMatchObject({ kind: "error", code: "revision_conflict" });
        expect(db.prepare("SELECT 1 FROM temporal_annotations").get()).toBeUndefined();
        return;
      }
      const annotationId = structured(added).data.id as string;
      const updated = await tool(tools, "temporal_annotation_update").invoke(
        { annotationId, evidence },
        CTX,
      );
      expect(updated).toMatchObject({ kind: "error", code: "revision_conflict" });
      expect(listTemporalAnnotationEvidence(db, annotationId)).toEqual([]);
      expect(getTemporalAnnotationById(db, annotationId)?.sentence).toBe(
        step === "other edit" ? "updated independently" : "passport expires",
      );
    },
  );

  test.each([true, false])(
    "a link replacement cannot outlive its only evidence (remove all %s)",
    async (clear) => {
      const docId = insertDoc(db, "initial-timeline", TIX_QUOTE);
      const other = insertDoc(db, "second-timeline", "Check the binder.");
      const gate = directWriteGate(db);
      const edit = gate.updateTemporalAnnotation;
      gate.updateTemporalAnnotation = async (id, patch, at) => {
        expect(breakTemporalAnnotationEvidenceForDeletedDocs(db, [docId], at)).toEqual([id]);
        return edit(id, patch, at);
      };
      const tools = buildTools({ writeGate: gate });
      const annotationId = structured(
        await tool(tools, "temporal_annotation_add").invoke(
          tixArgs({ evidence: { docId, quote: TIX_QUOTE } }),
          CTX,
        ),
      ).data.id as string;
      const result = await tool(tools, "temporal_annotation_update").invoke(
        { annotationId, documentIds: clear ? [] : [other] },
        CTX,
      );
      expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
      expect(getTemporalAnnotationById(db, annotationId)).toMatchObject({
        revision: 1,
        documentIds: [docId],
      });
    },
  );

  test("temporal_annotation_update refuses an unknown id before verification", async () => {
    const ev = insertDoc(db, "tix-ev", `Renewal notice: ${TIX_QUOTE}.`);
    const verifier = fakeVerifier("entailment");
    // Evidence AND a new sentence: the supplied sentence must not skip the
    // existence read — a dead id refuses without burning a gate call.
    const res = await tool(
      buildTools({ getEntailmentVerifier: async () => verifier }),
      "temporal_annotation_update",
    ).invoke(
      {
        annotationId: "ta_missing",
        sentence: "passport expires",
        evidence: { docId: ev, quote: TIX_QUOTE },
      },
      CTX,
    );
    expect(errorResult(res).code).toBe("not_found");
    expect(verifier.calls).toEqual([]);
  });

  test("temporal link edits credit additions and freshly checked evidence", async () => {
    const original = insertDoc(db, "original", TIX_QUOTE);
    const extra = insertDoc(db, "change", "A reminder of the expiry date.");
    const evidence = { docId: original, quote: TIX_QUOTE };
    const tools = buildTools();
    const added = structured(
      await tool(tools, "temporal_annotation_add").invoke(
        tixArgs({ documentIds: [original], evidence }),
        CTX,
      ),
    );
    const update = async (patch: Record<string, unknown>) => {
      const used: string[] = [];
      const response = await tool(tools, "temporal_annotation_update").invoke(
        { annotationId: added.data.id, ...patch },
        trackSourceUse(CTX, (ids) => used.push(...ids)),
      );
      expect(structured(response).resultType).toBe("temporal_annotation.updated");
      return used;
    };
    expect(await update({ documentIds: [original, extra] })).toEqual([extra]);
    expect(await update({ documentIds: [extra, original] })).toEqual([]);
    expect(await update({ documentIds: [extra, original], evidence })).toEqual([original]);
  });

  test("temporal_annotation_update without evidence never consults the verifier", async () => {
    const verifier = fakeVerifier("neutral");
    const tools = buildTools({ getEntailmentVerifier: async () => verifier });
    const added = structured(await tool(tools, "temporal_annotation_add").invoke(tixArgs(), CTX));
    const res = await tool(tools, "temporal_annotation_update").invoke(
      { annotationId: added.data.id, sentence: "passport expires (renew early)" },
      CTX,
    );
    expect(structured(res).resultType).toBe("temporal_annotation.updated");
    expect(verifier.calls).toEqual([]);
  });
});

// ── multi-evidence annotate teeth + consumption provenance ──────────────────

describe("multi-evidence annotate teeth + consumption provenance", () => {
  let path: string;
  let db: Db;
  let seq: number;

  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
    seq = 0;
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  function buildTools(overrides: Partial<CognitionToolDeps> = {}): ToolHandle[] {
    const writeGate = directWriteGate(db);
    return buildCognitionOwnTools({
      db,
      writeGate,
      searchPort: emptySearchPort,
      mirror: createOpenLoopMirror({ db, writeGate, log }),
      getNotesMaxBytes: () => 8192,
      clock: () => NOW,
      runId: "run_multi_1",
      idGen: () => `id${++seq}`,
      annotationsEnabled: true,
      log,
      ...overrides,
    });
  }
  function tool(tools: ToolHandle[], name: string): ToolHandle {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`no tool ${name}`);
    return withPersonProfileRead(db, tools, t);
  }
  function insertPerson(id: string, name: string): void {
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
       VALUES (?, ?, 'test', 0, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run(id, name);
  }

  const Q1 = "the studio invoice totals four hundred and eighty";
  const Q2 = "the rehearsal room bill also comes to four hundred and eighty";
  const framing = (name: string) => {
    const { title, sourceCreatedAt, sourceUpdatedAt } = sourceDoc(name, "");
    return { title, titleTruncated: false, sourceCreatedAt, sourceUpdatedAt };
  };

  function annotateArgs(subject: string, ev1: string, over: Record<string, unknown> = {}) {
    return {
      docId: subject,
      claimType: "pattern",
      claimText: "both venue bills land at the same amount",
      evidenceDocId: ev1,
      evidenceQuote: Q1,
      confidence: 0.5,
      claimBasis: "synthesized",
      ...over,
    };
  }

  test.each(["doc", "person"] as const)(
    "cannot retire a %s note through a hidden citation on either side",
    async (kind) => {
      const primary = insertDoc(db, "open", Q1);
      const secondary = insertDoc(db, "second", Q2);
      db.prepare("UPDATE documents SET source_id='book:closed' WHERE id=?").run(secondary);
      insertPerson("observer", "Observer");
      const person = kind === "person";
      const prefix = person ? "person_annotation" : "annotation";
      const create = person ? "annotate_person" : "annotate_durable";
      const { docId, ...rest } = annotateArgs(primary, primary);
      const shared = { ...rest, ...(person ? { personId: "observer" } : { docId }) };
      const seed = async (patch: Record<string, unknown>) =>
        structured(await tool(buildTools(), create).invoke({ ...shared, ...patch }, CTX)).data
          .id as string;
      const hidden = await seed({ additionalEvidence: [{ docId: secondary, quote: Q2 }] });
      const visible = await seed({ claimText: Q1, claimType: "fee" });
      const sourceFence = createBrainSourceFence(db, () => ["book"]);
      const restricted = buildTools({ sourceFence });
      const blocked = { kind: "error", code: "excluded_source" };
      for (const [id, supersededBy] of [
        [visible, hidden],
        [hidden, visible],
      ]) {
        expect(
          await tool(restricted, prefix + "_supersede").invoke({ id, supersededBy }, CTX),
        ).toMatchObject(blocked);
      }
      expect(
        await tool(restricted, create).invoke(
          { ...shared, claimText: Q1, supersedes: hidden },
          CTX,
        ),
      ).toMatchObject(blocked);
      expect(await tool(restricted, prefix + "_retract").invoke({ id: hidden }, CTX)).toMatchObject(
        blocked,
      );
      expect(
        await tool(buildTools(), prefix + "_retract").invoke({ id: hidden }, CTX),
      ).toMatchObject({ kind: "structured" });
    },
  );

  test.each(["doc", "person"] as const)(
    "a %s revision checks inherited citations again before releasing work",
    async (kind) => {
      const secondary = insertDoc(db, "loan", Q2);
      const primary = insertDoc(db, "main", Q1);
      db.prepare("UPDATE documents SET source_id='papers:private' WHERE id=?").run(secondary);
      insertPerson("keeper", "Keeper");
      const { docId, ...note } = annotateArgs(primary, primary);
      const person = kind === "person";
      const saved = await tool(
        buildTools(),
        person ? "annotate_person" : "annotate_durable",
      ).invoke(
        {
          ...note,
          ...(person ? { personId: "keeper" } : { docId }),
          additionalEvidence: [{ docId: secondary, quote: Q2 }],
        },
        CTX,
      );
      const id = structured(saved).data.id as string;
      const name = person ? "person_annotation_revise" : "annotation_revise";
      for (const at of ["queued", "validation", "resolve", "before send", "in flight", "enabled"]) {
        let excluded = at === "queued",
          validates = 0,
          sends = 0;
        const sourceFence = createBrainSourceFence(db, () => (excluded ? ["papers"] : []));
        const tools = buildTools({
          sourceFence,
          backgroundEntailmentRechecks: true,
          validateAnnotationEvidence: () => {
            validates++;
            if (at === "validation") excluded = true;
            return Promise.resolve(null);
          },
          getEntailmentVerifier: () => {
            if (at === "resolve") excluded = true;
            return Promise.resolve({
              verify: (input: Parameters<EntailCapability["verify"]>[0]) => {
                if (at === "before send") excluded = true;
                input.beforeAttempt?.();
                sends++;
                if (at === "in flight") excluded = true;
                return Promise.resolve({ label: "entailment" as const });
              },
              dispose() {},
            });
          },
        });
        const outcome = await tool(tools, name).invoke({ id, confidence: 0.45 }, CTX);
        if (at === "enabled") {
          expect(outcome).toMatchObject({ kind: "structured" });
          expect(sends).toBe(1);
          continue;
        }
        expect(outcome, at).toMatchObject({ kind: "error", code: "excluded_source" });
        if (at === "queued") expect(validates).toBe(0);
        if (at === "validation") expect(validates).toBe(1);
        expect(sends).toBe(at === "in flight" ? 1 : 0);
        expect(
          db.prepare(`SELECT confidence FROM ${kind}_annotations WHERE id=?`).pluck().get(id),
        ).toBe(0.5);
      }
    },
  );

  test.each([
    "validation",
    "value",
    "resolution",
    "verification",
    "writer",
    "removal",
    "metadata",
  ] as const)("cannot save an observation against a superseded source during %s", async (stage) => {
    const primary = insertDoc(db, "anchor", Q1),
      secondary = insertDoc(db, "new", Q2);
    let changed = false;
    const edit = () => {
      if (changed) return;
      changed = true;
      if (stage === "removal") {
        db.prepare(
          `INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
             SELECT provider_id,source_id,external_id,stream_id,? FROM documents WHERE id=?`,
        ).run(NOW, secondary);
      } else if (stage === "metadata")
        db.prepare("UPDATE documents SET title='Draft example' WHERE id=?").run(secondary);
      else upsertDocuments(db, [sourceDoc("new", "Illustrative estimate only. " + Q2)]);
    };
    const writer = directWriteGate(db);
    let checked = 0;
    const tools = buildTools({
      validateAnnotationEvidence: () => {
        if (stage === "validation") edit();
        return Promise.resolve(null);
      },
      checkRecord: () => {
        if (stage === "value") edit();
        return Promise.resolve({ save: true });
      },
      getEntailmentVerifier: () => {
        if (stage === "resolution") edit();
        return Promise.resolve({
          verify: () => {
            checked++;
            if (stage === "verification") edit();
            return Promise.resolve({ label: "entailment" as const });
          },
          dispose() {},
        });
      },
      writeGate: {
        ...writer,
        createDocAnnotation: (input, now) => {
          if (stage === "writer" || stage === "removal" || stage === "metadata") edit();
          return writer.createDocAnnotation(input, now);
        },
      },
    });
    const result = await tool(tools, "annotate_durable").invoke(
      annotateArgs(primary, primary, { additionalEvidence: [{ docId: secondary, quote: Q2 }] }),
      CTX,
    );
    expect(changed).toBe(true);
    expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
    expect(checked).toBe(["validation", "value", "resolution"].includes(stage) ? 0 : 1);
    expect(db.prepare("SELECT COUNT(*) n FROM doc_annotations").get()).toEqual({ n: 0 });
  });

  test.each(["doc", "person"] as const)(
    "a late positive cannot undo an evidence correction on a %s revision",
    async (kind) => {
      const primary = insertDoc(db, "first", Q1),
        secondary = insertDoc(db, "held", Q2);
      const person = kind === "person";
      insertPerson("per_1", "Subject");
      const input = annotateArgs(primary, primary, {
        additionalEvidence: [{ docId: secondary, quote: Q2 }],
      });
      const saved = person
        ? await tool(buildTools(), "annotate_person").invoke(
            {
              personId: "per_1",
              claimType: "pattern",
              claimText: input.claimText,
              claimBasis: "synthesized",
              confidence: 0.5,
              evidenceDocId: primary,
              evidenceQuote: Q1,
              additionalEvidence: [{ docId: secondary, quote: Q2 }],
            },
            CTX,
          )
        : await tool(buildTools(), "annotate_durable").invoke(input, CTX);
      const id = structured(saved).data.id as string;
      const verifier: EntailCapability = {
        verify: () => {
          upsertDocuments(db, [sourceDoc("held", "Rehearsal only. " + Q2)]);
          db.prepare(
            `UPDATE ${kind}_annotations SET verification_state='unverified',last_verified_at=NULL WHERE id=?`,
          ).run(id);
          return Promise.resolve({ label: "entailment" });
        },
        dispose() {},
      };
      const outcome = await tool(
        buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
        person ? "person_annotation_revise" : "annotation_revise",
      ).invoke({ id, claimText: "Both bills are now final." }, CTX);
      expect(outcome).toMatchObject({ kind: "error", code: "revision_conflict" });
      expect(
        db
          .prepare(
            `SELECT claim_text,verification_state,last_verified_at FROM ${kind}_annotations WHERE id=?`,
          )
          .get(id),
      ).toEqual({
        claim_text: input.claimText,
        verification_state: "unverified",
        last_verified_at: null,
      });
    },
  );

  test("keeps a concurrent owner rewrite even if the timestamp is unchanged", async () => {
    const id = insertDoc(db, "first", Q1);
    const saved = structured(
      await tool(buildTools(), "annotate_durable").invoke(annotateArgs(id, id), CTX),
    ).data.id as string;
    const verifier: EntailCapability = {
      verify: () => {
        db.prepare("UPDATE doc_annotations SET claim_text='An estimate' WHERE id=?").run(saved);
        return Promise.resolve({ label: "entailment" });
      },
      dispose() {},
    };
    const result = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotation_revise",
    ).invoke({ id: saved, claimText: "Both settled." }, CTX);
    expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
    expect(db.prepare("SELECT claim_text FROM doc_annotations WHERE id=?").get(saved)).toEqual({
      claim_text: "An estimate",
    });
  });

  test("nine passages in one source share each local read and keep their own framing", async () => {
    const quotes = Array.from(
      { length: 9 },
      (_, i) => "Receipt for parcel " + (10021 + i) + " arrived.",
    );
    const primary = insertDoc(
      db,
      "parcels",
      ["Mixed   whitespace.", ...quotes, "End of file."].join("\n" + "x".repeat(4800) + "\n"),
    );
    const verifier = fakeVerifier("entailment");
    const toolset = buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) });
    const read = vi.spyOn(db, "prepare");
    try {
      const result = await tool(toolset, "annotate_durable").invoke(
        annotateArgs(primary, primary, {
          evidenceQuote: quotes[0],
          additionalEvidence: quotes.slice(1).map((quote) => ({ docId: primary, quote })),
        }),
        CTX,
      );
      expect(result).toMatchObject({ kind: "structured" });
      const parts = (JSON.parse(verifier.calls[0]!.evidence) as { evidenceParts: string[] })
        .evidenceParts;
      expect(parts).toHaveLength(9);
      for (const [i, part] of parts.entries()) {
        const source = JSON.parse(part).sources[0];
        expect(source.selectedQuotes).toEqual([quotes[i]]);
        expect(source.text).toContain(quotes[i]);
        expect(source.text).not.toContain(quotes[(i + 1) % 9]);
      }
      // No body cache crosses validation awaits. The second lookup supplies
      // the verifier's metadata in the final checked snapshot.
      expect(
        read.mock.calls.filter(([q]) =>
          q.includes("SELECT content, content_hash, json_extract(metadata"),
        ),
      ).toHaveLength(1);
    } finally {
      read.mockRestore();
    }
  });
  test("a combining mark cannot move the selected passage to an earlier lookalike", async () => {
    const quote = "Visit the cafe";
    const conditional = "If approved. " + quote + ".";
    const primary = insertDoc(
      db,
      "draft",
      quote + "\u0301. " + "x".repeat(3800) + " " + conditional + " " + "y".repeat(3800),
    );
    const verifier = fakeVerifier("entailment");
    const result = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotate_durable",
    ).invoke(annotateArgs(primary, primary, { evidenceQuote: quote }), CTX);
    expect(result.kind).toBe("structured");
    expect(JSON.parse(verifier.calls[0]!.evidence).sources[0]).toMatchObject({
      text: expect.stringContaining(conditional),
      selectedQuotes: [quote],
    });
  });

  test.each(["create", "rekey"] as const)(
    "a competing claim takes the same slot during %s",
    async (kind) => {
      const doc = insertDoc(db, "slot", Q1);
      const initial =
        kind === "create"
          ? null
          : (structured(
              await tool(buildTools(), "annotate_durable").invoke(annotateArgs(doc, doc), CTX),
            ).data.id as string);
      const verifier: EntailCapability = {
        verify: async () => {
          const other = await tool(buildTools(), "annotate_durable").invoke(
            annotateArgs(doc, doc, {
              claimType: "Balance",
              claimText: "The amount is an estimate.",
            }),
            CTX,
          );
          expect(other.kind).toEqual("structured");
          return { label: "entailment" };
        },
        dispose() {},
      };
      const result = await tool(
        buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
        initial ? "annotation_revise" : "annotate_durable",
      ).invoke(
        initial
          ? { id: initial, claimType: "balance" }
          : annotateArgs(doc, doc, { claimType: "balance" }),
        CTX,
      );
      expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
      expect(
        db.prepare("SELECT claim_text FROM doc_annotations WHERE claim_type='balance'").all(),
      ).toEqual([{ claim_text: "The amount is an estimate." }]);
      if (initial)
        expect(
          db.prepare("SELECT claim_type FROM doc_annotations WHERE id=?").get(initial),
        ).toEqual({ claim_type: "pattern" });
    },
  );

  test("a writer changes the wording between the first parent and child reads", async () => {
    const doc = insertDoc(db, "snapshot", Q1);
    const saved = structured(
      await tool(buildTools(), "annotate_durable").invoke(annotateArgs(doc, doc), CTX),
    ).data.id as string;
    let edited = false;
    const reader = new Database(path, {
      readonly: true,
      verbose: (sql) => {
        if (!edited && /FROM doc_annotation_evidence\b/i.test(String(sql))) {
          edited = true;
          db.prepare("UPDATE doc_annotations SET claim_text='Revised amount' WHERE id=?").run(
            saved,
          );
        }
      },
    });
    try {
      const verifier = fakeVerifier("entailment");
      const result = await tool(
        buildTools({ db: reader, getEntailmentVerifier: () => Promise.resolve(verifier) }),
        "annotation_revise",
      ).invoke({ id: saved, confidence: 0.4 }, CTX);
      expect(edited).toBe(true);
      expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
      expect(verifier.calls).toHaveLength(0);
      expect(
        db
          .prepare("SELECT claim_text,verification_state FROM doc_annotations WHERE id=?")
          .get(saved),
      ).toEqual({ claim_text: "Revised amount", verification_state: null });
    } finally {
      reader.close();
    }
  });

  test("withdraws an annotation whose owner is purged during verification", async () => {
    const doc = insertDoc(db, "pending", Q1);
    const saved = structured(
      await tool(buildTools(), "annotate_durable").invoke(annotateArgs(doc, doc), CTX),
    ).data.id as string;
    const verifier: EntailCapability = {
      verify: () => {
        db.prepare("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES(?,?)").run(
          saved,
          NOW + 1,
        );
        return Promise.resolve({ label: "entailment" });
      },
      dispose() {},
    };
    const result = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotation_revise",
    ).invoke({ id: saved, claimText: "After withdrawal" }, CTX);
    expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
    expect(
      db.prepare("SELECT verification_state FROM doc_annotations WHERE id=?").get(saved),
    ).toEqual({ verification_state: null });
  });

  test("a normalized quote keeps the original text and nearby conditions", async () => {
    const words = "If approved. " + Q1.toUpperCase();
    const primary = insertDoc(db, "draft", "x".repeat(3800) + " " + words + " " + "y".repeat(3800));
    const verifier = fakeVerifier("entailment");
    const result = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotate_durable",
    ).invoke(annotateArgs(primary, primary), CTX);
    expect(result.kind).toBe("structured");
    expect(JSON.parse(verifier.calls[0]!.evidence).sources[0]).toMatchObject({
      text: expect.stringContaining(words),
      selectedQuotes: [Q1.toUpperCase()],
    });
  });

  test("an ambiguous reflow cannot become a verified source by selecting the first match", async () => {
    const primary = insertDoc(
      db,
      "repeat",
      "Example only. " + Q1 + ". Correction. " + Q1.toUpperCase(),
    );
    const verifier = fakeVerifier("entailment");
    const result = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotate_durable",
    ).invoke(annotateArgs(primary, primary), CTX);
    expect(result).toMatchObject({ kind: "error", code: "reference_invalid" });
    expect(verifier.calls).toHaveLength(0);
  });

  test("additionalEvidence writes the extra atoms and the gate judges the CONCATENATED quotes once", async () => {
    const subject = insertDoc(db, "d1", `Note — ${Q1}.`);
    const ev2 = insertDoc(db, "d2", `Heads up: ${Q2}.`);
    const verifier = fakeVerifier("entailment");
    const res = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotate_durable",
    ).invoke(
      annotateArgs(subject, subject, { additionalEvidence: [{ docId: ev2, quote: Q2 }] }),
      CTX,
    );
    const { resultType, data } = structured(res);
    expect(resultType).toBe("annotation.created");
    expect(data.evidenceCount).toBe(2);
    // ONE gate call, judging the claim against both quotes jointly.
    expect(verifier.calls).toHaveLength(1);
    expect(verifier.calls[0]).toHaveProperty("assessment", "annotation_atomic");
    expect(verifier.calls[0]!.evidence).toBe(
      annotationEvidenceFrame([
        { quote: Q1, source: `Note — ${Q1}.`, metadata: framing("d1") },
        { quote: Q2, source: `Heads up: ${Q2}.`, metadata: framing("d2") },
      ]),
    );
    const atoms = db
      .prepare<[], { position: number; evidence_doc_id: string }>(
        "SELECT position, evidence_doc_id FROM doc_annotation_evidence ORDER BY position",
      )
      .all();
    expect(atoms).toEqual([
      { position: 0, evidence_doc_id: subject },
      { position: 1, evidence_doc_id: ev2 },
    ]);
  });

  test("a scalar-only annotation preserves its surrounding source context", async () => {
    const subject = insertDoc(db, "d1", `Note — ${Q1}.`);
    const verifier = fakeVerifier("entailment");
    const res = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotate_durable",
    ).invoke(annotateArgs(subject, subject, { claimBasis: "quoted" }), CTX);
    expect(structured(res).data.evidenceCount).toBeUndefined();
    expect(verifier.calls).toHaveLength(1);
    expect(verifier.calls[0]).toHaveProperty("assessment", "annotation_atomic");
    expect(verifier.calls[0]!.evidence).toBe(
      annotationEvidenceFrame([{ quote: Q1, source: `Note — ${Q1}.`, metadata: framing("d1") }]),
    );
  });

  test("a missing additional-evidence doc refuses naming the failing index, before any verifier call", async () => {
    const subject = insertDoc(db, "d1", `Note — ${Q1}.`);
    const verifier = fakeVerifier("entailment");
    const res = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotate_durable",
    ).invoke(
      annotateArgs(subject, subject, {
        additionalEvidence: [{ docId: "doc_missing", quote: Q2 }],
      }),
      CTX,
    );
    const err = errorResult(res);
    expect(err.code).toBe("not_found");
    expect(err.message).toContain("additionalEvidence[0]");
    expect(err.message).toContain("doc_missing");
    expect(verifier.calls).toHaveLength(0);
  });

  test("an additional quote absent from its document refuses naming the failing index", async () => {
    const subject = insertDoc(db, "d1", `Note — ${Q1}.`);
    const ev2 = insertDoc(db, "d2", `Heads up: ${Q2}.`);
    const ev3 = insertDoc(db, "d3", "unrelated content entirely");
    const verifier = fakeVerifier("entailment");
    const res = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotate_durable",
    ).invoke(
      annotateArgs(subject, subject, {
        additionalEvidence: [
          { docId: ev2, quote: Q2 },
          { docId: ev3, quote: "a quote that is nowhere in there" },
        ],
      }),
      CTX,
    );
    const err = errorResult(res);
    expect(err.code).toBe("evidence_not_found");
    expect(err.message).toContain("additionalEvidence[1]");
    expect(verifier.calls).toHaveLength(0);
    expect(
      db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM doc_annotations").get()!.n,
    ).toBe(0);
  });

  test("annotate_person accepts additionalEvidence with the same teeth", async () => {
    insertPerson("per_1", "Maya Reeves");
    const ev1 = insertDoc(db, "d1", `Note — ${Q1}.`);
    const ev2 = insertDoc(db, "d2", `Heads up: ${Q2}.`);
    const verifier = fakeVerifier("entailment");
    const res = await tool(
      buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
      "annotate_person",
    ).invoke(
      {
        personId: "per_1",
        claimType: "pattern",
        claimText: "books both venues at the same rate",
        evidenceDocId: ev1,
        evidenceQuote: Q1,
        confidence: 0.5,
        claimBasis: "synthesized",
        additionalEvidence: [{ docId: ev2, quote: Q2 }],
      },
      CTX,
    );
    expect(structured(res).data.evidenceCount).toBe(2);
    expect(verifier.calls).toHaveLength(1);
    expect(verifier.calls[0]).toHaveProperty("assessment", "annotation_atomic");
    expect(verifier.calls[0]!.evidence).toBe(
      annotationEvidenceFrame([
        { quote: Q1, source: `Note — ${Q1}.`, metadata: framing("d1") },
        { quote: Q2, source: `Heads up: ${Q2}.`, metadata: framing("d2") },
      ]),
    );
    expect(
      db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM person_annotation_evidence").get()!
        .n,
    ).toBe(2);
  });

  test("a multi-atom claim re-affirms via a stamps-only revise gated on the JOINT evidence (doc store)", async () => {
    const subject = insertDoc(db, "d1", `Note — ${Q1}.`);
    const ev2 = insertDoc(db, "d2", `Heads up: ${Q2}.`);
    const joint = annotationEvidenceFrame([
      { quote: Q1, source: `Note — ${Q1}.`, metadata: framing("d1") },
      { quote: Q2, source: `Heads up: ${Q2}.`, metadata: framing("d2") },
    ]);
    // A verifier that entails ONLY on the concatenated atom set — a
    // synthesized claim whose atoms only jointly establish it. Gating the
    // revise on the scalar mirror alone would refuse forever (a livelock:
    // the row could never re-affirm, so the sweep re-enqueues it endlessly).
    const calls: Array<{ claim: string; evidence: string }> = [];
    const verifier: EntailCapability = {
      // eslint-disable-next-line @typescript-eslint/require-await
      async verify(input) {
        calls.push(input);
        return { label: input.evidence === joint ? "entailment" : "neutral" };
      },
      dispose() {},
    };
    const created = structured(
      await tool(
        buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
        "annotate_durable",
      ).invoke(
        annotateArgs(subject, subject, { additionalEvidence: [{ docId: ev2, quote: Q2 }] }),
        CTX,
      ),
    );
    expect(created.resultType).toBe("annotation.created");
    const id = created.data.id as string;
    const stamps = () =>
      db
        .prepare<[string], { s: string | null; t: number | null }>(
          "SELECT verification_state AS s, last_verified_at AS t FROM doc_annotations WHERE id = ?",
        )
        .get(id)!;
    expect(stamps()).toEqual({ s: "verified", t: NOW });
    // A stamps-only revise (standing confidence re-supplied) at a later time.
    const used: string[] = [];
    const revised = await tool(
      buildTools({
        getEntailmentVerifier: () => Promise.resolve(verifier),
        clock: () => NOW + 5_000,
      }),
      "annotation_revise",
    ).invoke(
      { id, confidence: 0.5 },
      trackSourceUse(CTX, (ids) => used.push(...ids)),
    );
    expect(used).toEqual([subject, ev2]);
    expect(structured(revised).resultType).toBe("annotation.revised");
    // The revise gate judged the same joint text the create gate did.
    expect(calls).toHaveLength(2);
    expect(calls[1]!.evidence).toBe(joint);
    // Re-affirmed: the last-checked stamp advanced.
    expect(stamps()).toEqual({ s: "verified", t: NOW + 5_000 });
  });

  test("a multi-atom claim re-affirms via a stamps-only revise gated on the JOINT evidence (person store)", async () => {
    insertPerson("per_1", "Maya Reeves");
    const ev1 = insertDoc(db, "d1", `Note — ${Q1}.`);
    const ev2 = insertDoc(db, "d2", `Heads up: ${Q2}.`);
    const joint = annotationEvidenceFrame([
      { quote: Q1, source: `Note — ${Q1}.`, metadata: framing("d1") },
      { quote: Q2, source: `Heads up: ${Q2}.`, metadata: framing("d2") },
    ]);
    const calls: Array<{ claim: string; evidence: string }> = [];
    const verifier: EntailCapability = {
      // eslint-disable-next-line @typescript-eslint/require-await
      async verify(input) {
        calls.push(input);
        return { label: input.evidence === joint ? "entailment" : "neutral" };
      },
      dispose() {},
    };
    const created = structured(
      await tool(
        buildTools({ getEntailmentVerifier: () => Promise.resolve(verifier) }),
        "annotate_person",
      ).invoke(
        {
          personId: "per_1",
          claimType: "pattern",
          claimText: "books both venues at the same rate",
          evidenceDocId: ev1,
          evidenceQuote: Q1,
          confidence: 0.5,
          claimBasis: "synthesized",
          additionalEvidence: [{ docId: ev2, quote: Q2 }],
        },
        CTX,
      ),
    );
    expect(created.resultType).toBe("person_annotation.created");
    const id = created.data.id as string;
    const stamps = () =>
      db
        .prepare<[string], { s: string | null; t: number | null }>(
          "SELECT verification_state AS s, last_verified_at AS t FROM person_annotations WHERE id = ?",
        )
        .get(id)!;
    expect(stamps()).toEqual({ s: "verified", t: NOW });
    const used: string[] = [];
    const revised = await tool(
      buildTools({
        getEntailmentVerifier: () => Promise.resolve(verifier),
        clock: () => NOW + 5_000,
      }),
      "person_annotation_revise",
    ).invoke(
      { id, confidence: 0.5 },
      trackSourceUse(CTX, (ids) => used.push(...ids)),
    );
    expect(used).toEqual([ev1, ev2]);
    expect(structured(revised).resultType).toBe("person_annotation.revised");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.evidence).toBe(joint);
    expect(stamps()).toEqual({ s: "verified", t: NOW + 5_000 });
  });

  test("outputs record only the surfaced annotation dependencies they declare", async () => {
    const subject = insertDoc(db, "d1", `Note — ${Q1}.`);
    createDocAnnotation(
      db,
      {
        id: "anno_seen",
        docId: subject,
        claimType: "topic",
        claimText: "about venue billing",
        evidenceDocId: subject,
        evidenceQuote: Q1,
        confidence: 0.7,
        claimBasis: "quoted",
        createdByRun: "run_prev",
      },
      NOW - 1000,
    );
    const consumption = new RunConsumptionTracker();
    const tools = buildTools({ consumption });
    const search = await tool(tools, "annotation_search").invoke({ docId: subject }, CTX);
    expect(structured(search).resultType).toBe("annotation.search_results");
    const created = await tool(tools, "observation_note").invoke(
      {
        summary: "Venue bills match",
        citations: [subject],
        annotationDependencies: [{ store: "doc", annotationId: "anno_seen" }],
      },
      CTX,
    );
    const observationId = structured(created).data.id as string;
    const edges = db
      .prepare<[], Record<string, unknown>>(
        "SELECT prior_store, prior_annotation_id, dependent_kind, dependent_id, run_id FROM cognition_consumption_edges",
      )
      .all();
    expect(edges).toEqual([
      {
        prior_store: "doc",
        prior_annotation_id: "anno_seen",
        dependent_kind: "observation",
        dependent_id: observationId,
        run_id: "run_multi_1",
      },
    ]);
    // Merely having seen the prior does not attach it to an unrelated output.
    const loop = await tool(tools, "open_loop_create").invoke(
      {
        title: "Review the studio schedule",
        confidence: 0.7,
        importance: 0.5,
        annotationDependencies: [],
      },
      CTX,
    );
    const loopId = (structured(loop).data.loop as { id: string }).id;
    expect(
      db
        .prepare<[string], { n: number }>(
          "SELECT COUNT(*) AS n FROM cognition_consumption_edges WHERE dependent_kind = 'loop' AND dependent_id = ?",
        )
        .get(loopId)!.n,
    ).toBe(0);

    const refused = await tool(tools, "open_loop_create").invoke(
      {
        title: "Review an unseen prior",
        confidence: 0.7,
        importance: 0.5,
        annotationDependencies: [{ store: "person", annotationId: "panno_unseen" }],
      },
      CTX,
    );
    expect(errorResult(refused)).toMatchObject({ code: "invalid_args" });
  });

  test("same-run annotations can support every output mutation, but dead priors cannot", async () => {
    const subject = insertDoc(db, "same-run", `Invoice note — ${Q1}.`);
    const consumption = new RunConsumptionTracker();
    const tools = buildTools({ consumption });
    const annotation = structured(
      await tool(tools, "annotate_durable").invoke(
        annotateArgs(subject, subject, {
          claimType: "amount",
          claimText: "the studio invoice totals four hundred and eighty",
          claimBasis: "quoted",
        }),
        CTX,
      ),
    );
    const annotationId = annotation.data.id as string;
    const annotationDependencies = [{ store: "doc", annotationId }];

    const loop = structured(
      await tool(tools, "open_loop_create").invoke(
        {
          title: "Review the studio invoice",
          confidence: 0.7,
          importance: 0.5,
          annotationDependencies,
        },
        CTX,
      ),
    );
    const loopId = (loop.data.loop as { id: string }).id;
    expect(
      structured(
        await tool(tools, "open_loop_update").invoke(
          { id: loopId, importance: 0.6, annotationDependencies },
          CTX,
        ),
      ).resultType,
    ).toBe("open_loop.updated");

    expect(
      structured(
        await tool(tools, "observation_note").invoke(
          {
            summary: "Studio invoice ready for review",
            citations: [subject],
            annotationDependencies,
          },
          CTX,
        ),
      ).resultType,
    ).toBe("observation.noted");
    expect(
      db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM cognition_consumption_edges").get()
        ?.n,
    ).toBe(2);

    expect(
      structured(await tool(tools, "annotation_retract").invoke({ id: annotationId }, CTX))
        .resultType,
    ).toBe("annotation.retracted");
    const refused = await tool(tools, "observation_note").invoke(
      { summary: "Stale invoice prior", citations: [subject], annotationDependencies },
      CTX,
    );
    expect(errorResult(refused).message).toContain("dead or missing");
  });

  test("an invalidation queued at the output boundary rolls back the output and its edges", async () => {
    const subject = insertDoc(db, "raced", `Invoice note — ${Q1}.`);
    const consumption = new RunConsumptionTracker();
    const baseGate = directWriteGate(db);
    const initialTools = buildTools({ consumption, writeGate: baseGate });
    const annotation = structured(
      await tool(initialTools, "annotate_durable").invoke(
        annotateArgs(subject, subject, {
          claimType: "amount",
          claimText: "the equipment invoice totals four hundred and eighty",
          claimBasis: "quoted",
        }),
        CTX,
      ),
    );
    const annotationId = annotation.data.id as string;
    const racingGate = {
      ...baseGate,
      async createObservation(
        ...args: Parameters<typeof baseGate.createObservation>
      ): ReturnType<typeof baseGate.createObservation> {
        await baseGate.deleteDocAnnotation(annotationId, NOW + 10);
        return baseGate.createObservation(...args);
      },
    };
    const racingTools = buildTools({ consumption, writeGate: racingGate });
    const refused = await tool(racingTools, "observation_note").invoke(
      {
        summary: "Equipment invoice review",
        citations: [subject],
        annotationDependencies: [{ store: "doc", annotationId }],
      },
      CTX,
    );
    expect(errorResult(refused).message).toContain("dead or missing");
    expect(
      db.prepare("SELECT 1 FROM observations WHERE summary = ?").get("Equipment invoice review"),
    ).toBe(undefined);
    expect(
      db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM cognition_consumption_edges").get()
        ?.n,
    ).toBe(0);
  });

  test("with nothing consumed (or no tracker), an observation write records no edges", async () => {
    const doc = insertDoc(db, "d1", "plain note");
    // Tracker present but empty.
    const tools = buildTools({ consumption: new RunConsumptionTracker() });
    const first = await tool(tools, "observation_note").invoke(
      { summary: "Quiet observation", citations: [doc], annotationDependencies: [] },
      CTX,
    );
    expect(structured(first).resultType).toBe("observation.noted");
    // No tracker at all (pure-composition callers).
    const second = await tool(buildTools(), "observation_note").invoke(
      { summary: "Second quiet observation", citations: [doc], annotationDependencies: [] },
      CTX,
    );
    expect(structured(second).resultType).toBe("observation.noted");
    expect(
      db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM cognition_consumption_edges").get()!
        .n,
    ).toBe(0);
  });
});
