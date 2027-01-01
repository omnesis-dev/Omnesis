// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLogger } from "@omnesis/core";
import { resolveBrainSettings } from "../config.js";
import { createBrainSourceFence } from "../source-exclusion.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { getKnowledgeCandidate, proposeKnowledgeCandidate } from "./discovery.js";
import { KnowledgeService } from "./service.js";
import { createKnowledgeTables, getKnowledgeNode } from "./storage.js";
import { buildKnowledgeTools } from "./tools.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { directKnowledgeGate } from "./writer.js";

let db: Database.Database;
let service: KnowledgeService;
let excluded: string[];

const proposal = {
  identityKey: "orchard",
  title: "Orchard",
  scope: "Community planting",
  evidenceVersions: { plan: "v1" },
};
const hidden = {
  ...proposal,
  id: "a-private",
  title: "Restricted orchard notes",
  scope: "Unreleased survey",
  evidenceVersions: { plan: "v1", survey: "v3" },
};
const decision = { id: hidden.id, expectedRevision: 1, status: "dismissed" };
// A candidate may name more documents than the completed page. Checking
// only the actual claims on this new page would miss the survey.
const publication = {
  candidateId: hidden.id,
  creationAssessment: {
    reason: "Planting dates and materials have their own reference scope.",
    relatedPageIds: [],
  },
  node: {
    id: "orchard-page",
    kind: "wiki",
    title: "Orchard",
    expectedRevision: 0,
    markdown:
      '<claim id="date" refs="source:plan">Planting starts Friday.</claim><claim id="kit" refs="source:kit">Six spades are available.</claim>',
    inputVersions: { "source:plan": "v1", "source:kit": "v2" },
  },
};
beforeEach(() => {
  excluded = [];
  db = new Database(":memory:");
  db.exec(`CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT,content TEXT,content_hash TEXT);
    INSERT INTO documents VALUES
      ('plan','board:orchard','Planting starts Friday.','v1'),
      ('kit','board:depot','Six spades are available.','v2'),
      ('survey','dispatch:personal','The survey is embargoed.','v3'),
      ('roster','dispatch:club','The roster is posted.','v4'),
      ('rota','dispatch-extra:club','The rota is posted.','v5')`);
  createBriefsStorageTables(db);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  service = new KnowledgeService({
    db,
    writeGate: directKnowledgeGate(db),
    tasksEnabled: () => true,
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log: createLogger("candidate-fence-test"),
  });
  proposeKnowledgeCandidate(db, hidden, 1);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

function tools(mode: "background" | "parallel" | "interactive" = "background") {
  if (mode === "parallel")
    db.exec(`INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
      VALUES('batch','orchard-run','plan','routine','running',1,1)`);
  const entries = buildKnowledgeTools(service, {
    runId: "orchard-run",
    ...(mode === "interactive" ? {} : { sourceFence: createBrainSourceFence(db, () => excluded) }),
    ...(mode === "parallel" ? { parallel: true, batchId: "batch" } : {}),
  });
  return (name: string, args: unknown) =>
    entries.find((t) => t.name === name)!.invoke(args, { sessionId: "s", messageId: "m" });
}
async function inspect(call: ReturnType<typeof tools>) {
  expect(await call("knowledge_list", { kind: "wiki" })).toMatchObject({ kind: "structured" });
  expect(await call("knowledge_candidates", {})).toMatchObject({ kind: "structured" });
}

it("filters mixed candidates before LIMIT without leaking the cursor and rereads exact or type exclusions on each call", async () => {
  proposeKnowledgeCandidate(
    db,
    { ...proposal, id: "b-club", identityKey: "club", evidenceVersions: { roster: "v4" } },
    1,
  );
  proposeKnowledgeCandidate(
    db,
    { ...proposal, id: "c-extra", identityKey: "extra", evidenceVersions: { rota: "v5" } },
    1,
  );
  const call = tools();
  const list = (afterId?: string) =>
    call("knowledge_candidates", { limit: 1, status: "proposed", afterId });
  expect(await list()).toMatchObject({ data: { items: [{ id: hidden.id }] } });
  excluded = ["dispatch:personal"];
  expect(await list()).toMatchObject({ data: { items: [{ id: "b-club" }], nextCursor: "b-club" } });
  expect(await list("b-club")).toMatchObject({ data: { items: [{ id: "c-extra" }] } });
  excluded = ["dispatch"];
  expect(await list()).toMatchObject({
    data: { items: [{ id: "c-extra" }], nextCursor: "c-extra" },
  });
  expect(await tools("interactive")("knowledge_candidates", { limit: 1 })).toMatchObject({
    data: { items: [{ id: hidden.id }] },
  });
  excluded = [];
  expect(await list()).toMatchObject({ data: { items: [{ id: hidden.id }] } });
});

it("cannot recover a hidden identity through a public proposal or submit restricted evidence directly", async () => {
  excluded = ["dispatch"];
  const call = tools();
  await inspect(call);
  const collision = await call("knowledge_propose_page", proposal);
  expect(collision.kind).toBe("error");
  for (const value of [hidden.title, hidden.scope, hidden.id, "survey"])
    expect(JSON.stringify(collision)).not.toContain(value);
  expect(
    await call("knowledge_propose_page", {
      ...proposal,
      identityKey: "other",
      evidenceVersions: { survey: "v3" },
    }),
  ).toMatchObject({ kind: "error" });
  expect(await call("knowledge_propose_page", { ...proposal, excludedSources: [] })).toMatchObject({
    kind: "error",
    code: "invalid_arguments",
  });
  expect(db.prepare("SELECT count(*) AS n FROM knowledge_candidates").get()).toEqual({ n: 1 });
  excluded = [];
  // Filtering and the failed proposal must not have granted a candidate read.
  expect(await call("knowledge_save", publication)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
  await inspect(call);
  expect(await call("knowledge_save", publication)).toMatchObject({ kind: "structured" });
});

it("an earlier receipt cannot authorize deciding or publishing after a settings change", async () => {
  const call = tools();
  await inspect(call);
  excluded = ["dispatch:personal"];
  const verify = vi.fn(async () => null);
  service.deps.getEntailmentVerifier = verify;
  expect(await call("knowledge_save", publication)).toMatchObject({ kind: "error" });
  expect(verify).not.toHaveBeenCalled();
  expect(await call("knowledge_candidate_decide", decision)).toMatchObject({ kind: "error" });
  expect(getKnowledgeNode(db, publication.node.id)).toBeNull();
  expect(getKnowledgeCandidate(db, hidden.id)).toMatchObject({ revision: 1, status: "proposed" });
  expect(await tools("interactive")("knowledge_candidate_decide", decision)).toMatchObject({
    kind: "structured",
    data: { status: "dismissed" },
  });
});

it("only grants a parallel decision receipt for a candidate actually returned", async () => {
  const call = tools("parallel");
  excluded = ["dispatch"];
  expect(await call("knowledge_candidates", { limit: 1 })).toMatchObject({
    data: { items: [], nextCursor: null },
  });
  excluded = [];
  expect(await call("knowledge_candidate_decide", decision)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
  await inspect(call);
  expect(await call("knowledge_candidate_decide", decision)).toMatchObject({
    kind: "structured",
    data: { status: "dismissed" },
  });
});

it("rechecks the live exclusion at publication after asynchronous verification and leaves no orphan page", async () => {
  const call = tools();
  await inspect(call);
  service.deps.getEntailmentVerifier = async () => {
    excluded = ["dispatch"];
    return null;
  };
  expect(await call("knowledge_save", publication)).toMatchObject({ kind: "error" });
  expect(excluded).toEqual(["dispatch"]);
  expect(getKnowledgeNode(db, publication.node.id)).toBeNull();
  expect(getKnowledgeCandidate(db, hidden.id)).toMatchObject({ revision: 1, status: "proposed" });
});

it("withholds a proposal result when its evidence became excluded while waiting for the writer", async () => {
  const call = tools();
  excluded = ["dispatch"];
  await inspect(call);
  excluded = [];
  const original = service.deps.writeGate["knowledge.proposeCandidate"];
  vi.spyOn(service.deps.writeGate, "knowledge.proposeCandidate").mockImplementation(
    async (...args: Parameters<typeof original>) => {
      const result = await original(...args);
      excluded = ["dispatch"];
      return result;
    },
  );
  expect(await call("knowledge_propose_page", proposal)).toMatchObject({ kind: "error" });
  expect(excluded).toEqual(["dispatch"]);
  excluded = [];
  expect(await call("knowledge_save", publication)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
});

it("withholds a committed decision when the policy changes before its result is delivered", async () => {
  const call = tools();
  await inspect(call);
  const original = service.deps.writeGate["knowledge.settleCandidate"];
  vi.spyOn(service.deps.writeGate, "knowledge.settleCandidate").mockImplementation(
    async (...args: Parameters<typeof original>) => {
      const result = await original(...args);
      excluded = ["dispatch"];
      return result;
    },
  );
  expect(await call("knowledge_candidate_decide", decision)).toMatchObject({ kind: "error" });
  expect(getKnowledgeCandidate(db, hidden.id)?.status).toBe("dismissed");
});

it("withholds a committed publication after exclusion during mirror projection without hiding the existing wiki", async () => {
  const call = tools();
  await inspect(call);
  service.deps.mirror = {
    refresh: async () => {
      excluded = ["dispatch"];
    },
  };
  expect(await call("knowledge_save", publication)).toMatchObject({ kind: "error" });
  expect(getKnowledgeCandidate(db, hidden.id)?.status).toBe("published");
  expect(await call("knowledge_fetch", { id: publication.node.id })).toMatchObject({
    kind: "structured",
    data: { title: publication.node.title },
  });
});
