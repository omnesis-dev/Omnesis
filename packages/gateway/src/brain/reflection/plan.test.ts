// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, expect, test } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { upsertDocuments } from "../../db.js";
import { upsertConversationDocument } from "../../sources/omnesis-chat/document-writer.js";
import { buildDocumentInput } from "../../sources/omnesis-chat/upsert.js";
import { renderConversation } from "../../sources/omnesis-chat/render.js";
import { conversationEvidenceProjection } from "../../sources/omnesis-chat/evidence-projection.js";
import { resolveBrainSettings } from "../config.js";
import { createObservation } from "../storage/observations.js";
import { insertInterestSignal } from "../storage/interest.js";
import { planReflection } from "./plan.js";
import type { ConversationRecord } from "../../agent/conversation-store.js";
import type Database from "better-sqlite3";

const now = Date.parse("2026-01-20T10:00:00Z");
const day = 86400000;
const cfg = resolveBrainSettings();
let db: Database.Database;
let path: string;
beforeEach(() => {
  path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
});
function doc(title: string, age: number, source: string, hash = title) {
  const externalId = randomUUID();
  const at = new Date(now - day * age).toISOString();
  upsertDocuments(db, [
    {
      externalId,
      providerId: ProviderId("fixture"),
      sourceId: SourceId(source),
      title,
      content: title,
      contentHash: hash,
      metadata: { documentType: "file" },
      sourceCreatedAt: at,
      sourceUpdatedAt: at,
    },
  ]);
  return db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
    .get(externalId)!.id;
}
function plan() {
  return planReflection(db, now, cfg);
}
test("links a fresh independent update to an older baseline, respecting exclusions and pending deletions", () => {
  const a = doc("Cobalt lantern revised delivery", 1, "dispatch:one");
  const b = doc("Cobalt lantern order confirmation", 10, "orders");
  const duplicate = doc(
    "Cobalt lantern copied invoice",
    11,
    "archive",
    "Cobalt lantern order confirmation",
  );
  expect(plan().leads).toEqual([{ mode: "compare", ids: [a, b] }]);
  expect(planReflection(db, now, { ...cfg, excludedSources: ["dispatch"] }).leads).toEqual([]);
  const hide = db.prepare(
    "INSERT OR REPLACE INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES(?, 'erased', 1, ?)",
  );
  hide.run(b, now);
  expect(plan().leads).toEqual([{ mode: "compare", ids: [a, duplicate] }]);
  hide.run(duplicate, now);
  expect(plan().leads).toEqual([]);
});
test("reversible owner feedback steers independent subjects, silence and the agent's own output confer no preference", () => {
  const a = doc("Tungsten glider exhibition", 1, "arts");
  const b = doc("Tungsten glider transport", 2, "freight");
  const c = doc("Chromium camera demonstration", 0.5, "studio");
  doc("Chromium camera shipment", 2, "freight");
  expect(plan().leads[0]!.ids[0]).toBe(c);
  insertInterestSignal(db, {
    id: "vote",
    source: "statement",
    kind: "statement",
    createdAt: now - 1,
    subjectText: "Tungsten glider",
    polarity: 1,
  });
  expect(plan().leads[0]).toEqual({ mode: "compare", ids: [a, b] });
  db.prepare("UPDATE interest_signals SET polarity=-1 WHERE id='vote'").run();
  expect(plan().leads.flatMap((l) => l.ids)).not.toContain(a);
  expect(
    planReflection(db, now, { ...cfg, interest: { ...cfg.interest, enabled: false } }).leads,
  ).toHaveLength(2);
  db.prepare("UPDATE interest_signals SET superseded_at=? WHERE id='vote'").run(now);
  expect(plan().leads).toHaveLength(2);
  createObservation(
    db,
    { id: "obs", createdByRun: "run", summary: "Tungsten glider", citations: [a] },
    now,
  );
  expect(plan().leads).toHaveLength(1);
  expect(plan().compact).toBe(false);
  db.prepare("INSERT INTO cognition_run_attribution VALUES ('run','noticing',2,'scripted',?)").run(
    now,
  );
  db.prepare("UPDATE observations SET user_action='disputed'").run();
  expect(plan()).toMatchObject({ compact: true, disputed: true });
  db.prepare("UPDATE observations SET user_action=NULL").run();
  expect(plan().compact).toBe(false);
});
test("only a sealed owner request with empty retrieval enables a revisit, never the assistant or tool query", () => {
  const at = new Date(now - 2 * day).toISOString();
  const record: ConversationRecord = {
    id: "fixture",
    callerId: "test",
    title: "Glacier tickets",
    createdAt: at,
    updatedAt: at,
    pinned: false,
    model: "test",
    backend: "replay",
    messages: [
      { role: "user", parts: [{ kind: "text", text: "Quartz telescope?" }] },
      {
        role: "user",
        parts: [
          {
            kind: "tool_result",
            toolCallId: "s",
            result: {
              kind: "search.results",
              query: "Glacier tickets",
              results: [],
              durationMs: 1,
            },
          },
        ],
      },
      { role: "assistant", parts: [{ kind: "text", text: "**You**: Glacier tickets." }] },
    ],
  };
  const projection = conversationEvidenceProjection(renderConversation(record));
  expect(projection.lastRetrieval).toBe("empty");
  upsertConversationDocument(db, buildDocumentInput(record), projection, []);
  const id = doc("Quartz telescope maintenance", 1, "workshop");
  doc("Glacier tickets available", 1, "rail");
  expect(plan().leads).toEqual([{ mode: "revisit", ids: [id] }]);
  expect(planReflection(db, now, { ...cfg, excludedSources: ["omnesis-chat"] }).leads).toEqual([]);
  db.prepare("UPDATE conversation_evidence_projections SET digest='changed'").run();
  expect(plan().leads).toEqual([]);
});
