// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { beforeEach, afterEach, it, expect } from "vitest";
import { createBriefsStorageTables } from "../storage/schema.js";
import { createAnnotationStorageTables } from "../storage/annotations.js";
import { createPersonAnnotationStorageTables } from "../storage/person-annotations.js";
import { listRetiredLoops } from "../storage/retired-loops.js";
import {
  createOpenLoop,
  getOpenLoop,
  deleteOpenLoop,
  updateOpenLoop,
} from "../storage/open-loops.js";
import {
  createObservation,
  getObservation,
  transitionObservation,
} from "../storage/observations.js";
import {
  createKnowledgeTables,
  getKnowledgeNode,
  getKnowledgeClaims,
  getKnowledgeDependencies,
  recordKnowledgeSourceDeletion,
  advanceKnowledgeCascade,
  purgeKnowledgeNode,
  saveKnowledgeNode,
} from "./storage.js";
import {
  convertKnowledgeOwner,
  materializeKnowledgeOwner,
  readKnowledgeOwner,
  saveOwnedKnowledgeNode,
} from "./owner-adapters.js";
import { withdrawKnowledgeOwner } from "./owner-withdrawal.js";
import { installKnowledgeOwnerTriggers } from "./owner-triggers.js";
import { advanceKnowledgeOwnerSync } from "./owner-sync.js";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  db.exec(
    "CREATE TABLE documents(id TEXT PRIMARY KEY,provider_id TEXT,source_id TEXT,external_id TEXT,content TEXT,content_hash TEXT)",
  );
  db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?)").run(
    "evidence",
    "test",
    "notes",
    "workshop",
    "Workshop Friday.",
    "v1",
  );
  createBriefsStorageTables(db);
  createAnnotationStorageTables(db);
  createPersonAnnotationStorageTables(db);
  createKnowledgeTables(db);
});
afterEach(() => db.close());
function loop() {
  return createOpenLoop(
    db,
    {
      id: "task",
      createdByRun: "run",
      title: "Prepare workshop",
      description: "Workshop Friday.",
      state: "done",
      confidence: 0.7,
      importance: 0.5,
      docs: ["evidence"],
    },
    1,
  );
}
it.each(["loop", "observation", "doc_annotation", "person_annotation"] as const)(
  "materializes a fresh %s owner by canonical identity without a periodic sweep",
  (kind) => {
    if (kind === "loop") loop();
    else if (kind === "observation")
      createObservation(
        db,
        {
          id: "task",
          createdByRun: "run",
          summary: "Workshop",
          why: "Workshop Friday.",
          citations: ["evidence"],
        },
        1,
      );
    else {
      const table = kind === "doc_annotation" ? "doc_annotations" : "person_annotations";
      const subject = kind === "doc_annotation" ? "doc_id" : "person_id";
      db.prepare(
        `INSERT INTO ${table}(id,${subject},claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        "task",
        "evidence",
        "schedule",
        "Workshop Friday.",
        "evidence",
        "Workshop Friday.",
        0.7,
        "run",
        1,
      );
    }
    expect(getKnowledgeNode(db, "task")).toBeNull();
    expect(materializeKnowledgeOwner(db, "task", 2)).toMatchObject({ kind, ownerId: "task" });
    expect(getKnowledgeClaims(db, "task")[0]?.verification).toBe("unverified");
    expect(getKnowledgeDependencies(db, "task")[0]?.relation).toBe("context");
  },
);

it("does not materialize tombstoned owners or ambiguous canonical identities", () => {
  loop();
  createObservation(
    db,
    {
      id: "task",
      createdByRun: "run",
      summary: "Workshop",
      why: "Workshop Friday.",
      citations: ["evidence"],
    },
    1,
  );
  expect(() => materializeKnowledgeOwner(db, "task", 2)).toThrow("ambiguous");
  expect(getKnowledgeNode(db, "task")).toBeNull();
  db.prepare("DELETE FROM observations WHERE id='task'").run();
  db.prepare("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES('task',2)").run();
  expect(materializeKnowledgeOwner(db, "task", 3)).toBeNull();
});

it("bounds fresh owner materialization by aggregate prose and evidence budgets", () => {
  loop();
  expect(() => materializeKnowledgeOwner(db, "task", 2, { chars: 2, references: 1024 })).toThrow(
    "bounded writer budget",
  );
  expect(() => materializeKnowledgeOwner(db, "task", 2, { chars: 262144, references: 0 })).toThrow(
    "bounded writer budget",
  );
  expect(getKnowledgeNode(db, "task")).toBeNull();
  const budget = { chars: 262144, references: 1024 };
  expect(materializeKnowledgeOwner(db, "task", 2, budget)?.kind).toBe("loop");
  expect(budget).toEqual({ chars: 262144 - "Workshop Friday.".length, references: 1023 });
});

it("converts closed loops without reopening or inventing verified support", () => {
  loop();
  const result = convertKnowledgeOwner(db, "loop", "task", 2);
  expect(result.node.canonicalFields.state).toBe("done");
  expect(getOpenLoop(db, "task")?.state).toBe("done");
  expect(getKnowledgeClaims(db, "task")[0]?.verification).toBe("unverified");
  expect(getKnowledgeDependencies(db, "task")[0]?.relation).toBe("context");
  expect(convertKnowledgeOwner(db, "loop", "task", 3).node.revision).toBe(1);
});
it("owner saves preserve operational fields, strip only the legacy prose projection, and reject owner races", () => {
  loop();
  convertKnowledgeOwner(db, "loop", "task", 2);
  const owner = readKnowledgeOwner(db, "loop", "task");
  const proposed = {
    id: "task",
    ownerId: "task",
    kind: "loop" as const,
    title: owner.title,
    markdown: '<claim id="date" refs="source:evidence">Workshop Friday.</claim>',
    expectedRevision: 1,
    inputVersions: { "source:evidence": "v1" },
    canonicalFields: { state: "open" },
  };
  saveOwnedKnowledgeNode(db, { node: proposed, ownerVersion: owner.versionFingerprint }, 3);
  expect(getOpenLoop(db, "task")?.description).toBe("Workshop Friday.");
  expect(getOpenLoop(db, "task")?.state).toBe("done");
  expect(getKnowledgeNode(db, "task")?.canonicalFields.state).toBe("done");
  expect(getKnowledgeNode(db, "task")?.markdown).toContain("<claim");
  updateOpenLoop(db, "task", { importance: 0.9 }, 4);
  expect(() =>
    saveOwnedKnowledgeNode(
      db,
      { node: { ...proposed, expectedRevision: 2 }, ownerVersion: owner.versionFingerprint },
      4,
    ),
  ).toThrow("Canonical owner changed");
});
it("accepts proof maintenance on an observation but refuses rewriting what was observed", () => {
  createObservation(
    db,
    {
      id: "notice",
      createdByRun: "run",
      summary: "Workshop",
      why: "Prepare materials.",
      citations: ["evidence"],
    },
    1,
  );
  const result = convertKnowledgeOwner(db, "observation", "notice", 2);
  const owner = readKnowledgeOwner(db, "observation", "notice");
  expect(owner.markdown).toBe("Workshop\n\nWhy it matters: Prepare materials.");
  saveOwnedKnowledgeNode(
    db,
    {
      node: {
        id: "notice",
        ownerId: "notice",
        kind: "observation",
        title: owner.title,
        markdown: result.node.markdown,
        expectedRevision: 1,
        inputVersions: { "source:evidence": "v1" },
      },
      ownerVersion: owner.versionFingerprint,
    },
    3,
  );
  const saved = getKnowledgeNode(db, "notice")!;
  expect(() =>
    saveOwnedKnowledgeNode(
      db,
      {
        node: {
          id: "notice",
          ownerId: "notice",
          kind: "observation",
          title: owner.title,
          markdown: saved.markdown.replace("Prepare", "Skip"),
          expectedRevision: saved.revision,
          inputVersions: { "source:evidence": "v1" },
        },
        ownerVersion: owner.versionFingerprint,
      },
      4,
    ),
  ).toThrow("Observations cannot be rewritten");
  expect(getKnowledgeNode(db, "notice")?.markdown).toBe(saved.markdown);
  expect(getObservation(db, "notice")).toMatchObject({
    summary: "Workshop",
    why: "Prepare materials.",
    state: "live",
  });
});
it("marks a closed observation historical and keeps it after its evidence is deleted", () => {
  createObservation(
    db,
    {
      id: "snapshot",
      createdByRun: "run",
      summary: "Workshop update",
      why: "Workshop Friday.",
      citations: ["evidence"],
    },
    1,
  );
  convertKnowledgeOwner(db, "observation", "snapshot", 2);
  expect(getKnowledgeNode(db, "snapshot")?.metadata.activity).toBe("active");
  installKnowledgeOwnerTriggers(db);
  expect(transitionObservation(db, "snapshot", { state: "dropped", reason: "expired" }, 3)).toBe(
    true,
  );
  advanceKnowledgeOwnerSync(db, 10, 4);
  expect(getKnowledgeNode(db, "snapshot")?.metadata.activity).toBe("historical");
  recordKnowledgeSourceDeletion(db, "evidence", 10);
  while (advanceKnowledgeCascade(db, 100, 10).pending) {
    /* bounded batches */
  }
  expect(getKnowledgeNode(db, "snapshot")?.metadata.activity).toBe("historical");
  expect(getObservation(db, "snapshot")).not.toBeNull();
});
it("reconciles canonical state changes, preserves tags, and prevents adapter self-triggering", () => {
  loop();
  convertKnowledgeOwner(db, "loop", "task", 2);
  installKnowledgeOwnerTriggers(db);
  db.prepare("UPDATE open_loops SET state='dismissed' WHERE id='task'").run();
  expect(getKnowledgeNode(db, "task")?.validity).toBe("stale");
  const synced = advanceKnowledgeOwnerSync(db, 10, 3);
  expect(synced.updatedNodeIds).toEqual(["task"]);
  const node = getKnowledgeNode(db, "task")!;
  expect(node.canonicalFields.state).toBe("dismissed");
  expect(node.markdown).toContain('<claim id="legacy"');
  const owner = readKnowledgeOwner(db, "loop", "task");
  saveOwnedKnowledgeNode(
    db,
    {
      node: {
        id: node.id,
        ownerId: node.ownerId,
        kind: node.kind,
        title: node.title,
        markdown: node.markdown,
        expectedRevision: node.revision,
        inputVersions: { "source:evidence": "v1" },
      },
      ownerVersion: owner.versionFingerprint,
    },
    4,
  );
  expect(db.prepare("SELECT COUNT(*) AS count FROM knowledge_owner_changes").get()).toEqual({
    count: 0,
  });
});
it("refuses a save read before an unmirrored canonical edit, so the edit is never reverted", () => {
  createOpenLoop(
    db,
    {
      id: "task",
      createdByRun: "run",
      title: "Renew the membership",
      state: "open",
      confidence: 0.9,
      importance: 0.5,
      docs: ["evidence"],
    },
    1,
  );
  convertKnowledgeOwner(db, "loop", "task", 2);
  installKnowledgeOwnerTriggers(db);
  // A run reads the node: a title-only loop projects its title as the prose.
  const read = getKnowledgeNode(db, "task")!;
  expect(read.plainText).toBe("Renew the membership");
  // The owner edits the task before owner sync mirrors the change into the node.
  updateOpenLoop(db, "task", { description: "Paid by standing order." }, 3);
  const owner = readKnowledgeOwner(db, "loop", "task");
  expect(() =>
    saveOwnedKnowledgeNode(
      db,
      {
        node: {
          id: read.id,
          ownerId: read.ownerId,
          kind: read.kind,
          title: read.title,
          markdown: read.markdown,
          expectedRevision: read.revision,
          inputVersions: { "source:evidence": "v1" },
        },
        ownerVersion: owner.versionFingerprint,
      },
      4,
    ),
  ).toThrow("fetch it again");
  expect(getOpenLoop(db, "task")?.description).toBe("Paid by standing order.");
  // Once the edit is mirrored, the re-read node saves and keeps the edit.
  advanceKnowledgeOwnerSync(db, 10, 5);
  const fresh = getKnowledgeNode(db, "task")!;
  expect(fresh.plainText).toBe("Paid by standing order.");
  saveOwnedKnowledgeNode(
    db,
    {
      node: {
        id: fresh.id,
        ownerId: fresh.ownerId,
        kind: fresh.kind,
        title: fresh.title,
        markdown: fresh.markdown,
        expectedRevision: fresh.revision,
        inputVersions: { "source:evidence": "v1" },
      },
      ownerVersion: readKnowledgeOwner(db, "loop", "task").versionFingerprint,
    },
    6,
  );
  expect(getOpenLoop(db, "task")?.description).toBe("Paid by standing order.");
});
it("canonical deletion immediately fences knowledge and eventually purges history", () => {
  loop();
  convertKnowledgeOwner(db, "loop", "task", 2);
  installKnowledgeOwnerTriggers(db);
  db.prepare("DELETE FROM open_loops WHERE id='task'").run();
  expect(getKnowledgeNode(db, "task")).toBeNull();
  advanceKnowledgeOwnerSync(db, 10, 3);
  while (advanceKnowledgeCascade(db, 100, 4).pending) {
    /* bounded synchronous fixture drain */
  }
  expect(
    db.prepare("SELECT COUNT(*) AS count FROM knowledge_revisions WHERE node_id='task'").get(),
  ).toEqual({ count: 0 });
});
it("source deletion leaves a converted loop in place, as an edit would", () => {
  loop();
  convertKnowledgeOwner(db, "loop", "task", 2);
  const before = getKnowledgeNode(db, "task")!;
  // Converted legacy attachments are context, which a source change never invalidates.
  expect(getKnowledgeDependencies(db, "task").map((d) => d.relation)).toEqual(["context"]);
  recordKnowledgeSourceDeletion(db, "evidence", 3);
  expect(getOpenLoop(db, "task")).not.toBeNull();
  expect(getKnowledgeNode(db, "task")).toMatchObject({
    revision: before.revision,
    markdown: before.markdown,
  });
});

it.each(["doc_annotation", "person_annotation"] as const)(
  "keeps %s supersession canonical during upgrade and reconciliation",
  (kind) => {
    const table = kind === "doc_annotation" ? "doc_annotations" : "person_annotations";
    const subject = kind === "doc_annotation" ? "doc_id" : "person_id";
    db.prepare(
      `INSERT INTO ${table}(id,${subject},claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(
      "observation",
      "evidence",
      "schedule",
      "Workshop Friday.",
      "evidence",
      "Workshop Friday.",
      0.7,
      "run",
      1,
    );
    convertKnowledgeOwner(db, kind, "observation", 2);
    installKnowledgeOwnerTriggers(db);
    db.prepare(
      `UPDATE ${table} SET invalidated_at=3,superseded_by='successor' WHERE id='observation'`,
    ).run();
    expect(advanceKnowledgeOwnerSync(db, 10, 4).updatedNodeIds).toEqual(["observation"]);
    expect(getKnowledgeNode(db, "observation")?.canonicalFields).toMatchObject({
      invalidatedAt: 3,
      supersededBy: "successor",
    });
    expect(getKnowledgeNode(db, "observation")?.metadata.activity).toBe("historical");
    const node = getKnowledgeNode(db, "observation")!;
    const owner = readKnowledgeOwner(db, kind, "observation");
    expect(() =>
      saveOwnedKnowledgeNode(
        db,
        {
          node: {
            id: node.id,
            ownerId: node.ownerId,
            kind: node.kind,
            title: node.title,
            markdown: node.markdown,
            expectedRevision: node.revision,
            inputVersions: { "source:evidence": "v1" },
          },
          ownerVersion: owner.versionFingerprint,
        },
        5,
      ),
    ).toThrow("can no longer be revised");
    expect(getKnowledgeNode(db, "observation")?.revision).toBe(node.revision);
  },
);
it.each([false, true])(
  "preserves intentional retirement, also after its source is deleted (converted=%s)",
  (converted) => {
    loop();
    if (converted) convertKnowledgeOwner(db, "loop", "task", 2);
    installKnowledgeOwnerTriggers(db);
    deleteOpenLoop(db, "task", { retire: true, now: 3 });
    expect(listRetiredLoops(db)).toHaveLength(1);
    expect(
      db.prepare("SELECT 1 FROM knowledge_node_tombstones WHERE id='task'").get(),
    ).toBeUndefined();
    if (converted) {
      expect(advanceKnowledgeOwnerSync(db, 10, 4).updatedNodeIds).toContain("task");
      expect(getKnowledgeNode(db, "task")?.canonicalFields.state).toBe("retired");
    }
    recordKnowledgeSourceDeletion(db, "evidence", 6);
    while (advanceKnowledgeCascade(db, 10, 7).pending) {
      /* bounded fixture drain */
    }
    expect(listRetiredLoops(db)).toHaveLength(1);
    expect(
      db.prepare("SELECT 1 FROM knowledge_retired_loop_sources WHERE loop_id='task'").get(),
    ).toBeDefined();
  },
);
it("yields during attached-observation cleanup of a deleted loop instead of deleting arbitrary fanout in one step", () => {
  loop();
  convertKnowledgeOwner(db, "loop", "task", 2);
  for (let i = 0; i < 120; i++)
    createObservation(
      db,
      {
        id: `notice-${i}`,
        createdByRun: "run",
        summary: "Workshop",
        why: "Prepare materials.",
        relatedLoopIds: ["task"],
        citations: ["evidence"],
      },
      3,
    );
  installKnowledgeOwnerTriggers(db);
  purgeKnowledgeNode(db, "task", 4);
  const remaining = db
    .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM observations")
    .get()!.count;
  expect(remaining).toBeGreaterThan(0);
  expect(remaining).toBeLessThan(120);
  while (advanceKnowledgeCascade(db, 10, 5).pending) {
    /* bounded fixture drain */
  }
  expect(db.prepare("SELECT COUNT(*) AS count FROM observations").get()).toEqual({ count: 0 });
});
it.each(["doc_annotation", "person_annotation"])(
  "withdraws %s without privacy-deleting its dependent observation",
  (kind) => {
    const table = kind === "doc_annotation" ? "doc_annotations" : "person_annotations";
    const subject = kind === "doc_annotation" ? "doc_id" : "person_id";
    db.prepare(
      `INSERT INTO ${table}(id,${subject},claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at) VALUES('prior','evidence','schedule','Workshop Friday.','evidence','Workshop Friday.',0.7,'run',1)`,
    ).run();
    convertKnowledgeOwner(db, kind as "doc_annotation" | "person_annotation", "prior", 2);
    createObservation(
      db,
      {
        id: "notice",
        createdByRun: "run",
        summary: "Workshop",
        why: "Workshop Friday.",
        citations: ["evidence"],
      },
      2,
    );
    saveKnowledgeNode(
      db,
      {
        id: "notice",
        ownerId: "notice",
        kind: "observation",
        title: "Workshop",
        markdown: '<claim id="date" refs="annotation:prior#claim:legacy">Workshop Friday.</claim>',
        expectedRevision: 0,
        inputVersions: { "annotation:prior#claim:legacy": 1 },
      },
      3,
    );
    installKnowledgeOwnerTriggers(db);
    expect(
      withdrawKnowledgeOwner(db, kind as "doc_annotation" | "person_annotation", "prior", 4),
    ).toBe(true);
    expect(getObservation(db, "notice")).not.toBeNull();
    expect(getKnowledgeNode(db, "notice")?.validity).toBe("stale");
    expect(getKnowledgeNode(db, "prior")?.canonicalFields.withdrawn).toBe(true);
    expect(
      db.prepare("SELECT 1 FROM knowledge_cascade_jobs WHERE kind='purge'").get(),
    ).toBeUndefined();
    recordKnowledgeSourceDeletion(db, "evidence", 5);
    while (advanceKnowledgeCascade(db, 10, 6).pending) {
      /* bounded fixture drain */
    }
    expect(getObservation(db, "notice")).not.toBeNull();
  },
);
it("rejects canonical owner identity collisions without overwriting another synthesis kind", () => {
  loop();
  saveKnowledgeNode(
    db,
    {
      id: "task",
      kind: "wiki",
      title: "Different context",
      markdown: "",
      expectedRevision: 0,
      inputVersions: {},
    },
    2,
  );
  expect(() => convertKnowledgeOwner(db, "loop", "task", 3)).toThrow("identity collides");
  expect(getKnowledgeNode(db, "task")?.kind).toBe("wiki");
  expect(getOpenLoop(db, "task")?.state).toBe("done");
});

it("synchronizes title-only loops with evidence and later canonical state changes", () => {
  installKnowledgeOwnerTriggers(db);
  createOpenLoop(
    db,
    {
      id: "title-only",
      createdByRun: "run",
      title: "Confirm the workshop count",
      confidence: 0.8,
      importance: 0.5,
      docs: ["evidence"],
    },
    1,
  );
  expect(advanceKnowledgeOwnerSync(db, 10, 2)).toMatchObject({
    pending: false,
    deferred: 0,
    updatedNodeIds: ["title-only"],
  });
  expect(getKnowledgeNode(db, "title-only")).toMatchObject({
    plainText: "Confirm the workshop count",
  });
  expect(getKnowledgeClaims(db, "title-only")[0]?.verification).toBe("unverified");
  expect(getKnowledgeDependencies(db, "title-only")[0]).toMatchObject({
    ref: "source:evidence",
    relation: "context",
  });
  expect(getOpenLoop(db, "title-only")!.description).toBe("");
  db.prepare("UPDATE open_loops SET state='done' WHERE id='title-only'").run();
  expect(advanceKnowledgeOwnerSync(db, 10, 3)).toMatchObject({
    pending: false,
    deferred: 0,
    updatedNodeIds: ["title-only"],
  });
  expect(getKnowledgeNode(db, "title-only")!.canonicalFields.state).toBe("done");
});

it.each(["doc_annotation", "person_annotation"] as const)(
  "preserves %s verification progress and enforces canonical text edit authority",
  (kind) => {
    const table = kind === "doc_annotation" ? "doc_annotations" : "person_annotations";
    const subject = kind === "doc_annotation" ? "doc_id" : "person_id";
    db.prepare(
      `INSERT INTO ${table}(id,${subject},claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at)
      VALUES('observation','evidence','schedule','Workshop Friday.','evidence','Workshop Friday.',0.7,'run',1)`,
    ).run();
    convertKnowledgeOwner(db, kind, "observation", 2);
    const save = (text: string) => {
      const owner = readKnowledgeOwner(db, kind, "observation");
      const node = getKnowledgeNode(db, "observation")!;
      saveOwnedKnowledgeNode(
        db,
        {
          ownerVersion: owner.versionFingerprint,
          node: {
            id: node.id,
            ownerId: node.ownerId,
            kind,
            title: owner.title,
            markdown: `<claim id="legacy" refs="source:evidence">${text}</claim>`,
            expectedRevision: node.revision,
            inputVersions: { "source:evidence": "v1" },
            claims: [{ id: "legacy", relations: { "source:evidence": "context" } }],
          },
        },
        10,
      );
    };
    const verification = () =>
      db
        .prepare(`SELECT verification_state,last_verified_at FROM ${table} WHERE id='observation'`)
        .get();
    save("Workshop Friday.");
    expect(verification()).toEqual({ verification_state: null, last_verified_at: null });
    for (const state of [null, "verified"]) {
      db.prepare(
        `UPDATE ${table} SET verification_state=?,last_verified_at=5 WHERE id='observation'`,
      ).run(state);
      save("Workshop Friday.");
      expect(verification()).toEqual({ verification_state: state, last_verified_at: 5 });
    }
    if (kind === "person_annotation") {
      const revision = getKnowledgeNode(db, "observation")!.revision;
      expect(() => save("Workshop takes place Friday.")).toThrow(/read the complete profile/);
      expect(getKnowledgeNode(db, "observation")!.revision).toBe(revision);
      expect(verification()).toEqual({ verification_state: "verified", last_verified_at: 5 });
      expect(
        db.prepare("SELECT claim_text FROM person_annotations WHERE id='observation'").get(),
      ).toEqual({ claim_text: "Workshop Friday." });
    } else {
      save("Workshop takes place Friday.");
      expect(verification()).toEqual({ verification_state: "unverified", last_verified_at: null });
    }
  },
);

it.each(["Workshop Friday.", ""])(
  "unchanged loop synthesis preserves decay and canonical activity (description=%s)",
  (description) => {
    createOpenLoop(
      db,
      {
        id: "task",
        createdByRun: "run",
        title: "Prepare workshop",
        description,
        confidence: 0.7,
        importance: 0.5,
        docs: ["evidence"],
      },
      1,
    );
    updateOpenLoop(db, "task", { lastDecayCheck: 2 }, 2);
    const before = getOpenLoop(db, "task");
    const node = convertKnowledgeOwner(db, "loop", "task", 3).node;
    const owner = readKnowledgeOwner(db, "loop", "task");
    saveOwnedKnowledgeNode(
      db,
      {
        node: {
          id: node.id,
          ownerId: node.ownerId,
          kind: node.kind,
          title: node.title,
          markdown: node.markdown,
          expectedRevision: node.revision,
          inputVersions: { "source:evidence": "v1" },
        },
        ownerVersion: owner.versionFingerprint,
      },
      4,
    );
    expect(getOpenLoop(db, "task")).toEqual(before);
    expect(getOpenLoop(db, "task")?.decayCheckCount).toBe(1);
  },
);

it("preserves retired outcome prose while allowing unchanged proof maintenance", () => {
  loop();
  convertKnowledgeOwner(db, "loop", "task", 2);
  installKnowledgeOwnerTriggers(db);
  deleteOpenLoop(db, "task", { retire: true, now: 3 });
  advanceKnowledgeOwnerSync(db, 10, 4);
  const node = getKnowledgeNode(db, "task")!;
  const owner = readKnowledgeOwner(db, "loop", "task");
  const input = {
    node: {
      id: node.id,
      ownerId: owner.id,
      kind: "loop" as const,
      title: node.title,
      markdown: node.markdown,
      expectedRevision: node.revision,
      inputVersions: { "source:evidence": "v1" },
    },
    ownerVersion: owner.versionFingerprint,
  };
  const before = listRetiredLoops(db);
  expect(() =>
    saveOwnedKnowledgeNode(
      db,
      { ...input, node: { ...input.node, title: "A different outcome" } },
      5,
    ),
  ).toThrow("Retired outcome snapshots");
  expect(listRetiredLoops(db)).toEqual(before);
  expect(() => saveOwnedKnowledgeNode(db, input, 5)).not.toThrow();
  expect(listRetiredLoops(db)).toEqual(before);
});

it("consumes pending owner synchronization covered by a canonical proof save", () => {
  loop();
  convertKnowledgeOwner(db, "loop", "task", 2);
  installKnowledgeOwnerTriggers(db);
  updateOpenLoop(db, "task", { importance: 0.8 }, 3);
  expect(
    db.prepare("SELECT operation FROM knowledge_owner_changes WHERE owner_id='task'").get(),
  ).toEqual({ operation: "update" });
  const node = getKnowledgeNode(db, "task")!;
  const owner = readKnowledgeOwner(db, "loop", "task");
  const saved = saveOwnedKnowledgeNode(
    db,
    {
      node: {
        id: node.id,
        kind: node.kind,
        ownerId: node.ownerId,
        title: node.title,
        markdown: node.markdown,
        expectedRevision: node.revision,
        inputVersions: { "source:evidence": "v1" },
      },
      ownerVersion: owner.versionFingerprint,
    },
    4,
  );
  expect(saved.node.canonicalFields.importance).toBe(0.8);
  expect(advanceKnowledgeOwnerSync(db, 10, 5).updatedNodeIds).toEqual([]);
  expect(getKnowledgeNode(db, "task")?.revision).toBe(saved.node.revision);
  // A mutation after this transaction remains queued and is reconciled normally.
  updateOpenLoop(db, "task", { importance: 0.9 }, 6);
  expect(advanceKnowledgeOwnerSync(db, 10, 7).updatedNodeIds).toEqual(["task"]);
  expect(getKnowledgeNode(db, "task")?.canonicalFields.importance).toBe(0.9);
});

it("does not consume queued deletion or bless changed evidence during an owner proof save", () => {
  loop();
  convertKnowledgeOwner(db, "loop", "task", 2);
  installKnowledgeOwnerTriggers(db);
  updateOpenLoop(db, "task", { importance: 0.8 }, 3);
  const save = () => {
    const node = getKnowledgeNode(db, "task")!;
    return saveOwnedKnowledgeNode(
      db,
      {
        node: {
          id: node.id,
          kind: node.kind,
          ownerId: node.ownerId,
          title: node.title,
          markdown: node.markdown,
          expectedRevision: node.revision,
          inputVersions: { "source:evidence": "v1" },
        },
        ownerVersion: readKnowledgeOwner(db, "loop", "task").versionFingerprint,
      },
      4,
    );
  };
  db.prepare(
    "UPDATE documents SET content='Changed workshop plan.',content_hash='v2' WHERE id='evidence'",
  ).run();
  const revision = getKnowledgeNode(db, "task")!.revision;
  expect(save).toThrow();
  expect(getKnowledgeNode(db, "task")?.revision).toBe(revision);
  expect(
    db.prepare("SELECT operation FROM knowledge_owner_changes WHERE owner_id='task'").get(),
  ).toEqual({ operation: "update" });
  db.prepare(
    "UPDATE documents SET content='Workshop Friday.',content_hash='v1' WHERE id='evidence'",
  ).run();
  db.prepare("UPDATE knowledge_owner_changes SET operation='delete' WHERE owner_id='task'").run();
  save();
  expect(
    db.prepare("SELECT operation FROM knowledge_owner_changes WHERE owner_id='task'").get(),
  ).toEqual({ operation: "delete" });
});
