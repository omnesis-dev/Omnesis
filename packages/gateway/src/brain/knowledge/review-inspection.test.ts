// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLabFlag } from "../../lab/store.js";
import {
  CONVERSATION_AUTHORITY_POLICY,
  sealConversationEvidence,
} from "../../sources/omnesis-chat/evidence-projection.js";
import {
  OMNESIS_CHAT_PROVIDER_ID,
  OMNESIS_CHAT_SOURCE_ID,
} from "../../sources/omnesis-chat/ids.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { resolveBrainSettings } from "../config.js";
import { planReflection } from "../reflection/plan.js";
import { synthesisNoticingDedupeKey } from "../run-payloads.js";
import {
  COGNITION_SYNTHESIS_LAST_RUN_KEY,
  setCognitionEngineState,
} from "../storage/engine-state.js";
import { prepareMorningDelivery } from "../storage/morning-delivery.js";
import { createObservation } from "../storage/observations.js";
import { createOpenLoop } from "../storage/open-loops.js";
import { completeCognitionRun, enqueueCognitionRun } from "../storage/run-queue.js";
import { cognitionSpendDay, recordCognitionSpend } from "../storage/spend.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { convertKnowledgeOwner } from "./owner-adapters.js";
import { advanceKnowledgeOwnerSync } from "./owner-sync.js";
import { KnowledgeQueryService } from "./query-service.js";
import { markReplyProfileChange } from "./reply-profile-change.js";
import { rootInputs } from "./root-inputs.js";
import { queueRouteReview } from "./route-pages.js";
import { saveKnowledgeNode } from "./storage.js";
import { ledgerScans, recordStatements } from "./test-utils.js";

const now = Date.parse("2027-05-14T12:00:00Z");
const day = cognitionSpendDay(now);
const ago = (days: number) => now - days * 86_400_000;
let db: ReturnType<typeof createFreshTestMemoryDatabase>;
beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  db = createFreshTestMemoryDatabase();
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

function inspect(settings = resolveBrainSettings(), tasksEnabled = false) {
  return new KnowledgeQueryService(db).reviewInspection(now, { settings, tasksEnabled });
}

function original(id: string, title: string, source: string, at: number, provider = "fixture") {
  const date = new Date(at).toISOString();
  const hash = createHash("sha256").update(title).digest("hex");
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
       source_created_at,source_updated_at,ingested_at,updated_at)
     VALUES(?,?,?,?,?,?,?,'{}',?,?,?,?)`,
  ).run(id, provider, source, id, title, title, hash, date, date, date, date);
  return hash;
}

function suppress(id: string) {
  const result = db
    .prepare(
      `INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
       SELECT provider_id,source_id,external_id,stream_id,? FROM documents WHERE id=?`,
    )
    .run(now, id);
  expect(result.changes).toBe(1);
}

function wiki(id: string, source = false) {
  const revision = source ? original("private-note", "Map archive", "journal:one", ago(2)) : "";
  saveKnowledgeNode(
    db,
    {
      id,
      title: id,
      kind: "wiki",
      markdown: source
        ? '<claim id="place" refs="source:private-note">Archive closes at six.</claim>'
        : "Cartography workshop every Saturday.",
      expectedRevision: 0,
      inputVersions: source ? { "source:private-note": revision } : {},
    },
    now,
  );
}

it("uses the real root selector, discloses no passages and honors both task and source gates", async () => {
  wiki("atlas");
  wiki("archive", true);
  createOpenLoop(
    db,
    {
      id: "fold",
      createdByRun: "run",
      title: "Fold maps",
      origin: "user",
      docs: ["private-note"],
      confidence: 1,
      importance: 0.5,
    },
    now,
  );
  setLabFlag(db, "tasks", true);
  convertKnowledgeOwner(db, "loop", "fold", now);
  const cfg = resolveBrainSettings();
  expect((await inspect(cfg, true)).root.candidates.map((row) => row.id)).not.toContain("fold");
  expect(advanceKnowledgeOwnerSync(db, 1, now, "fold").pending).toBe(false);
  const expected = rootInputs(db, cfg.knowledge.maxFrontierNodes, true, []);
  const enabled = await inspect(cfg, true);
  expect(enabled.root.candidates.map((row) => row.id)).toEqual(expected.map((hint) => hint.id));
  expect(enabled.root.candidates.map((row) => row.id)).toContain("fold");
  expect((await inspect(cfg, false)).root.candidates.map((row) => row.id)).not.toContain("fold");
  expect(JSON.stringify(enabled)).not.toMatch(/closes at six|every Saturday|private-note/);
  const limited = await inspect(resolveBrainSettings({ knowledge: { maxFrontierNodes: 1 } }));
  expect(limited.root.limit).toBe(1);
  expect(limited.root.candidates).toHaveLength(1);
  expect(limited.root.orientationIncomplete).toBe(true);
  const excluded = resolveBrainSettings({ excludedSources: ["journal"] });
  expect((await inspect(excluded, true)).root.candidates.map((row) => row.id)).toEqual(["atlas"]);
  setLabFlag(db, "tasks", false);
  expect((await inspect(cfg, true)).root.candidates.map((row) => row.id)).not.toContain("fold");
});

it("omits the whole proposed comparison while one input awaits a purge", async () => {
  original("d-1", "Porcelain garden exhibition programme", "catalogue", ago(4));
  original("d-2", "Porcelain garden installation schedule", "dispatch", ago(1));
  expect((await inspect()).noticing.groups).toHaveLength(1);
  db.exec(`INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at)
    VALUES('purge','source','d-1','deleted',31)`);
  expect((await inspect()).noticing.groups).toEqual([]);
});

it("separates simulated leads from actual queue entries and daily budget constraints", async () => {
  original("d-1", "Porcelain garden exhibition programme", "catalogue", ago(4));
  original("d-2", "Porcelain garden installation schedule", "dispatch", ago(1));
  const first = await inspect();
  expect(first.noticing).toMatchObject({
    mode: "standard",
    candidates: { compare: 1, change: 0, revisit: 0 },
    groups: [{ mode: "compare", ids: ["d-2", "d-1"] }],
    repeatSuppression: "unknown",
    lastEnqueuedAt: null,
    todayRun: null,
  });
  expect(JSON.stringify(first)).not.toMatch(/Porcelain|catalogue|dispatch/);
  const key = synthesisNoticingDedupeKey(day);
  const run = {
    kind: "synthesis" as const,
    payload: { focus: "noticing", date: day },
    dedupeKey: key,
  };
  enqueueCognitionRun(db, { ...run, id: "first" }, now - 500);
  completeCognitionRun(db, "first", { now: now - 300, usage: null });
  enqueueCognitionRun(db, { ...run, id: "second" }, now - 100);
  setCognitionEngineState(db, COGNITION_SYNTHESIS_LAST_RUN_KEY, String(now - 100));
  recordCognitionSpend(db, day, "synthesis", "fixture", { promptTokens: 75, completionTokens: 5 });
  const spent = await inspect(resolveBrainSettings({ budget: { dailyRuns: 1 } }));
  expect(spent.noticing).toMatchObject({
    mode: "compact",
    lastEnqueuedAt: now - 100,
    todayRun: { id: "second", status: "pending", completedAt: null },
    budget: { day, usedTokens: 80, usedRuns: 1, low: true, exhausted: "runs" },
  });
  const off = await inspect(resolveBrainSettings({ synthesis: { enabled: false } }));
  expect(off.noticing).toMatchObject({
    mode: "off",
    candidates: null,
    groups: null,
    todayRun: { id: "second" },
  });
});

it("shows the ranked groups before repeat suppression at both planner limits", async () => {
  const topics = ["Quartz telescope", "Velvet curtain", "Limestone arch", "Copper bracket"];
  topics.forEach((topic, i) => {
    original("base-" + i, topic + " draft", "inventory", ago(4));
    original("arrival-" + i, topic + " ready", "dispatch", ago(1));
  });
  const cfg = resolveBrainSettings();
  const preview = (await inspect(cfg)).noticing;
  expect(preview.groups).toStrictEqual(planReflection(db, now, cfg).leads);
  expect(preview.groups).toHaveLength(3);
  expect(preview.candidates?.compare).toBe(3);
  recordCognitionSpend(db, day, "synthesis", "fixture", { promptTokens: 75, completionTokens: 5 });
  const limited = resolveBrainSettings({ budget: { dailyRuns: 1 } });
  const compact = (await inspect(limited)).noticing;
  expect(compact.groups).toStrictEqual(planReflection(db, now, limited).leads);
  expect(compact.groups).toHaveLength(1);
  expect(compact.candidates?.compare).toBe(1);
});

it("omits a comparison for excluded, removed, generated or malformed originals", async () => {
  original("older", "Amber compass prototype", "supply:held", ago(4));
  original("newer", "Amber compass schedule", "supply:held", ago(1));
  original(
    "generated",
    "Amber compass design",
    OMNESIS_CHAT_SOURCE_ID,
    ago(2),
    OMNESIS_CHAT_PROVIDER_ID,
  );
  original("run", "Amber compass order", "worklog", ago(1));
  db.exec(`UPDATE documents SET metadata='{"extra":{"harness":"fixture"}}' WHERE id='run'`);
  expect((await inspect()).noticing.groups).toStrictEqual([
    { mode: "change", ids: ["newer", "older"] },
  ]);
  for (const source of ["supply", "supply:held"]) {
    const { noticing } = await inspect(resolveBrainSettings({ excludedSources: [source] }));
    expect(noticing.groups).toEqual([]);
    expect(JSON.stringify(noticing)).not.toMatch(/older|newer|Amber|supply/);
  }
  suppress("newer");
  expect((await inspect()).noticing.groups).toEqual([]);
  original("withdrawn", "Amber compass quote", "orders", ago(1));
  db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES('orders',?)").run(now);
  expect((await inspect()).noticing.groups).toEqual([]);
  original("not an id", "Amber compass invoice", "ledger", ago(1));
  expect(planReflection(db, now, resolveBrainSettings()).leads).toHaveLength(1);
  const { noticing } = await inspect();
  expect(noticing.groups).toEqual([]);
  expect(noticing.candidates).toEqual({ compare: 0, change: 0, revisit: 0 });
  expect(JSON.stringify(noticing)).not.toContain("not an id");
});

it("splits sealed misses by outcome and never exposes chat IDs or past questions", async () => {
  const turns = ["Crane hire?", "Folding tables?", "Spare cable?", "Topaz pavilion?"];
  const body = turns.join("\n");
  const hash = original(
    "owner-chat",
    body,
    OMNESIS_CHAT_SOURCE_ID,
    ago(2),
    OMNESIS_CHAT_PROVIDER_ID,
  );
  original("arrival", "Topaz pavilion opening", "calendar-fixture", ago(1));
  expect((await inspect()).noticing.missedOutcomes).toBe(0);
  sealConversationEvidence(db, "owner-chat", {
    policy: CONVERSATION_AUTHORITY_POLICY,
    bodyHash: hash,
    utterances: turns.map((line) => ({
      start: body.indexOf(line),
      end: body.indexOf(line) + line.length,
      role: "user" as const,
    })),
    priorRetrievals: [
      { utterance: 0, at: ago(5), outcome: "empty" },
      { utterance: 1, at: ago(4), outcome: "found" },
      { utterance: 2, at: ago(3), outcome: "mixed" },
    ],
    ownerTurnAt: ago(2),
    lastRetrieval: "proof_gap",
  });
  const preview = await inspect();
  expect(preview.noticing).toMatchObject({
    retrievalOutcomes: 4,
    missedOutcomes: 2,
    emptyOutcomes: 1,
    proofGapOutcomes: 1,
    candidates: { revisit: 1 },
    groups: [{ mode: "revisit", ids: ["arrival"] }],
  });
  expect(JSON.stringify(preview)).not.toMatch(
    /Topaz|Crane|Folding|Spare|owner-chat|calendar-fixture/,
  );
  const hidden = await inspect(resolveBrainSettings({ excludedSources: ["calendar-fixture"] }));
  expect(hidden.noticing.groups).toEqual([]);
  const gated = await inspect(resolveBrainSettings({ excludedSources: [OMNESIS_CHAT_SOURCE_ID] }));
  const disabled = await inspect(resolveBrainSettings({ interest: { enabled: false } }));
  for (const { noticing } of [gated, disabled]) {
    expect(noticing).toMatchObject({
      retrievalOutcomes: null,
      missedOutcomes: null,
      emptyOutcomes: null,
      proofGapOutcomes: null,
      candidates: { revisit: 0 },
      groups: [],
    });
  }
  suppress("owner-chat");
  expect((await inspect()).noticing).toMatchObject({
    retrievalOutcomes: 0,
    missedOutcomes: 0,
    emptyOutcomes: 0,
    proofGapOutcomes: 0,
    groups: [],
  });
});

it("reflects disputes only while the actual Noticing feedback lane can use them", async () => {
  original("receipt", "Cotton dye samples", "catalogue", ago(3));
  createObservation(
    db,
    { id: "sample", createdByRun: "note-run", summary: "Cotton dye", citations: ["receipt"] },
    now,
  );
  db.prepare(
    "INSERT INTO cognition_run_attribution VALUES('note-run','noticing',2,'scripted',?)",
  ).run(now);
  db.exec("UPDATE observations SET user_action='disputed'");
  expect((await inspect()).noticing).toMatchObject({ disputed: true, mode: "compact" });
  const restricted = await inspect(resolveBrainSettings({ excludedSources: ["journal"] }));
  expect(restricted.noticing.disputed).toBeNull();
});

it("never consumes a pending review, reply profile, or delivery during repeated snapshots", async () => {
  wiki("atlas");
  queueRouteReview(db, {
    nodeId: "atlas",
    batchId: "internal-batch",
    inputFingerprint: "internal-fingerprint",
    revision: 1,
    review: true,
    cursor: { offset: 3, after: "unshared-claim" },
  });
  db.prepare(
    `INSERT INTO knowledge_discovery_coverage(subject_id,input_revision,phase,policy_version,status,reviewed_at)
       VALUES('record','v1','organization',?,'gated',?)`,
  ).run(KNOWLEDGE_DISCOVERY_POLICY, now - 400);
  markReplyProfileChange(
    db,
    "letters",
    undefined,
    {
      documentType: "message",
      messageIdPath: "extra.stamp",
      inReplyToPath: "extra.parent",
      draftPath: "extra.pending",
    },
    now - 200,
  );
  prepareMorningDelivery(
    db,
    {
      day,
      runId: "morning-run",
      conversationId: "unshared-conversation",
      messageId: "unshared-message",
      rankedObservationIds: [],
      referenceDocumentIds: ["unshared-original"],
    },
    now - 50,
  );
  db.pragma("query_only = ON");
  const recorder = recordStatements(db);
  const snapshot = await inspect().finally(recorder.stop);
  expect(snapshot.routing).toStrictEqual({
    reviewPending: true,
    replyProfilePending: true,
    replyProfileThrough: now - 400,
    candidateReplies: 0,
  });
  expect(snapshot.deliveryIntents).toStrictEqual([
    { day, runId: "morning-run", preparedAt: now - 50 },
  ]);
  expect(JSON.stringify(snapshot)).not.toMatch(/internal-|unshared-|letters/);
  expect(await inspect()).toStrictEqual(snapshot);
  expect(
    (await inspect(resolveBrainSettings({ excludedSources: ["letters"] }))).routing,
  ).toMatchObject({ replyProfileThrough: null, candidateReplies: null });
  expect(ledgerScans(db, recorder.statements, ["cognition_runs", "knowledge_checkpoints"])).toEqual(
    [],
  );
});
