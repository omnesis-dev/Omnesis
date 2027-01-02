// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  realpathSync,
  chmodSync,
  rmSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DeviceId, SourceId, SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import {
  openEncryptedSqlite,
  sqliteFileLooksPlaintext,
  type EncryptedSqliteDatabase,
} from "../sqlite-encryption.js";
import { runSchemaSetup } from "../data/schema.js";
import * as migrations from "../data/migrations.js";
import { runPostMigrationSchemaSetup } from "../data/post-migration-schema.js";
import { createDatabase, upsertDocuments } from "../db.js";
import { ownerDispatchStamp } from "../agent/returning-store.js";
import { CONTEXTUAL_VERIFIER } from "../brain/knowledge/claim-context.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "../brain/knowledge/cue-index.js";
import { buildKnowledgeDocumentInput } from "../brain/knowledge/mirror.js";
import { selectLegacyOwnerPage } from "../brain/knowledge/owner-conversion.js";
import { advanceKnowledgeOwnerSync } from "../brain/knowledge/owner-sync.js";
import { suggestedPages } from "../brain/knowledge/page-directory.js";
import { readQualifiedKnowledgeSupport } from "../brain/knowledge/qualified-support.js";
import { KnowledgeReferenceReader } from "../brain/knowledge/reference-reader.js";
import { listDueKnowledgeReviews } from "../brain/knowledge/review-selection.js";
import { getKnowledgeNode, saveKnowledgeNode } from "../brain/knowledge/storage.js";
import { readKnowledgeSourceRevision } from "../brain/knowledge/source-revision.js";
import { registerKnowledgeEvidence } from "../brain/knowledge/storage-evidence.js";
import { createDocAnnotation } from "../brain/storage/annotations.js";
import { createObservation, currentMorningObservationIds } from "../brain/storage/observations.js";
import { createOpenLoop, deleteOpenLoop, updateOpenLoop } from "../brain/storage/open-loops.js";
import { createPersonAnnotation } from "../brain/storage/person-annotations.js";
import { deleteDocumentsByIds } from "../data/repositories/DocumentRepository.js";
import { upsertConversationDocument } from "../sources/omnesis-chat/document-writer.js";
import { buildDocumentInput } from "../sources/omnesis-chat/upsert.js";
import { renderConversation } from "../sources/omnesis-chat/render.js";
import {
  conversationEvidenceProjection,
  readConversationEvidence,
  CONVERSATION_AUTHORITY_POLICY,
} from "../sources/omnesis-chat/evidence-projection.js";
import {
  createDevice,
  getDevice,
  listDevices,
  revokeDevice,
} from "../data/repositories/DeviceRepository.js";
import { createToken } from "../data/repositories/TokenRepository.js";
import { createServer } from "../server.js";
import { enqueueNewNotes, claimDueNote } from "../brain/note-agent/storage.js";
import { directWriteGate } from "../write-gate.js";
import {
  assignRecordingVoices,
  listUngroupedRecordingVoices,
  setRecordingVoiceProfile,
} from "../recordings/storage.js";
import {
  retireDeviceSources,
  sourceArchivedDevices,
} from "../data/repositories/DeviceRetirementRepository.js";
import { desktopRestoreReviewedTables } from "./authority-policy.js";
import {
  reconcileRestoredMainDatabase,
  inspectRestoredMainDatabase,
  type RestoredMainDatabaseOptions,
} from "./main-database.js";
import { classifyRestoreFailure } from "./failure.js";
import type { Db } from "../data/types.js";
import type { ConversationRecord } from "../agent/conversation-store.js";

let dir: string;
let sourceKey: Buffer;
let targetKey: Buffer;
let destinationKey: Buffer;
let source: EncryptedSqliteDatabase;
let target: EncryptedSqliteDatabase;
let ownerToken: string;
let ownerId: string;
let foreignToken: string;
let foreignId: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-restore-db-")));
  sourceKey = randomBytes(32);
  targetKey = randomBytes(32);
  destinationKey = randomBytes(32);
  source = create("source.db", sourceKey);
  target = create("target.db", targetKey);
  const owner = createDevice(target as unknown as Db, {
    name: "Fictional target desktop",
    kind: "cli",
  });
  ownerId = owner.id;
  ownerToken = createToken(target as unknown as Db, owner.id, [SCOPE_ADMIN, SCOPE_READ]).token;
  const foreign = createDevice(source as unknown as Db, {
    name: "Fictional imported collector",
    kind: "collector",
  });
  foreignId = foreign.id;
  foreignToken = createToken(source as unknown as Db, foreign.id, [SCOPE_READ]).token;
  source
    .prepare(
      "UPDATE devices SET enrollment_public_key='foreign-key',install_id='foreign-install',relay_credential='foreign-relay-secret',apns_device_token='foreign-push' WHERE id=?",
    )
    .run(foreign.id);
  source
    .prepare(
      "INSERT INTO sources(id,type,account_id,device_id,config,enabled,created_at,updated_at) VALUES ('source-invented','invented','account-invented',?,'{}',1,1,1)",
    )
    .run(foreign.id);
  source
    .prepare(
      "INSERT INTO source_devices(source_id,device_id,added_at) VALUES ('source-invented',?,1)",
    )
    .run(foreign.id);
  source
    .prepare(
      "INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at) VALUES ('doc-invented','invented','source-invented','external-invented','Invented title','Invented private content','fixture','2026-01-01','2026-01-01','2026-01-01','2026-01-01')",
    )
    .run();
});
afterEach(() => {
  if (source.open) source.close();
  if (target.open) target.close();
  rmSync(dir, { recursive: true, force: true });
});
function create(name: string, key: Buffer | null): EncryptedSqliteDatabase {
  const db = openEncryptedSqlite(join(dir, name), { key });
  // Invented input fixtures need real encryption/schema, not 220 durable migration commits.
  db.pragma("journal_mode = MEMORY");
  db.pragma("synchronous = OFF");
  runSchemaSetup(db as unknown as Db);
  migrations.runMigrations(db as unknown as Db);
  runPostMigrationSchemaSetup(db as unknown as Db);
  chmodSync(join(dir, name), 0o600);
  return db;
}

// See #1831. Avoid hundreds of durable commits on an empty test
// destination. The worker suite exercises the regular on-disk settings.
function migrateFixtureOutput(db: Db, run: () => void): void {
  expect(db.name).toBe(join(dir, "destination.db"));
  const journal = db.pragma("journal_mode", { simple: true });
  const synchronous = Number(db.pragma("synchronous", { simple: true }));
  expect(journal).toBe("delete");
  try {
    db.pragma("journal_mode = MEMORY");
    db.pragma("synchronous = OFF");
    run();
  } finally {
    db.pragma(`synchronous = ${synchronous}`);
    db.pragma("journal_mode = DELETE");
    expect(db.pragma("synchronous", { simple: true })).toBe(synchronous);
    expect(db.pragma("journal_mode", { simple: true })).toBe(journal);
  }
}

function reconcileFixture(options: RestoredMainDatabaseOptions) {
  const migrate = migrations.runMigrations;
  let migrated = false;
  const spy = vi.spyOn(migrations, "runMigrations").mockImplementationOnce((db, opts) => {
    migrateFixtureOutput(db, () => migrate(db, opts));
    migrated = true;
  });
  try {
    return reconcileRestoredMainDatabase(options);
  } finally {
    const calls = spy.mock.calls.length;
    spy.mockRestore();
    // Reconciliation maps failures to the same public error. A broken
    // migration must never satisfy an expected rejection later in a restore.
    expect(calls).toBe(1);
    expect(migrated).toBe(true);
  }
}

function closeFixtureInputs() {
  source.close();
  target.close();
  return {
    sourcePath: join(dir, "source.db"),
    targetPath: join(dir, "target.db"),
    destinationPath: join(dir, "destination.db"),
    sourceKey,
    targetKey,
    destinationKey,
  };
}

function reconcile() {
  return reconcileFixture(closeFixtureInputs());
}

// A schema guard can reject an input before there is a destination to migrate.
// Exercise the real rejection without the fixture's migration assertions.
function refused(options: RestoredMainDatabaseOptions) {
  try {
    reconcileRestoredMainDatabase(options);
  } catch (error) {
    return classifyRestoreFailure(error);
  }
  return undefined;
}

function result(): EncryptedSqliteDatabase {
  return openEncryptedSqlite(join(dir, "destination.db"), { key: destinationKey });
}

test("keeps target native HTTP authority and imports encrypted inert personal data without foreign grants", async () => {
  target.prepare("INSERT INTO lab_features(id,enabled) VALUES ('brain',1)").run();
  const columns = source.prepare("PRAGMA table_info(agent_messages)").all() as Array<{
    name: string;
    type: string;
    pk: number;
    notnull: number;
    dflt_value: string | null;
  }>;
  source.exec("DROP TABLE agent_messages");
  source.exec(
    `CREATE TABLE agent_messages(${columns
      .reverse()
      .map(
        (column) =>
          `"${column.name}" ${column.type} ${column.pk ? "PRIMARY KEY" : ""} ${column.notnull ? "NOT NULL" : ""} ${column.dflt_value ? `DEFAULT ${column.dflt_value}` : ""}`,
      )
      .join(",")})`,
  );
  source
    .prepare(
      "INSERT INTO agent_messages(id,harness,channel,chat_id,day,role,text,occurred_at) VALUES('message-invented','openclaw','channel','chat-invented','2026-01-01','user','Invented archived message','2026-01-01T00:00:00Z')",
    )
    .run();
  source
    .prepare(
      "INSERT INTO note_entries(id,day,captured_at,updated_at,received_at,text,from_owner) VALUES('note-invented','2026-01-01','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','Invented old note',1)",
    )
    .run();
  source.exec(`
    INSERT INTO note_shares VALUES('note-invented','note-invented','digest');
    INSERT INTO note_share_items(item_key,note_id,position,day,captured_at,name,mime_type,size,item,secret)
      VALUES('item','note-invented',0,'2026-01-01','2026-01-01T00:00:00Z','photo.png','image/png',120,'{"kind":"file"}','temporary');
    INSERT INTO note_share_items(item_key,note_id,position,day,captured_at,name,mime_type,size,item,pending,dirty,result)
      VALUES('00000000-0000-4000-8000-000000000001','note-invented',1,'2026-01-01','2026-01-01T00:00:00Z','name','text/plain',4,'{"kind":"text","text":"done"}',0,1,'{"status":"ready","text":"done"}');
    INSERT INTO note_share_removed VALUES('old','2026-01-01'),
      ('00000000-0000-4000-8000-000000000000','2026-01-01'),
      ('00000000-0000-4000-8000-000000000001','2026-01-01');
  `);
  source
    .prepare(
      "INSERT INTO voice_note_transcriptions(note_id,audio,mime_type,saved_text,placeholder,next_attempt_at,created_at) VALUES('note-invented',?,'audio/wav','Invented old note',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
    )
    .run(Buffer.from("invented audio"));
  target
    .prepare(
      "INSERT INTO answer_workflows(id,owner_id,name,created_at,expires_at) VALUES('target-workflow','fictional-owner','Invented workflow',1,9999999999999)",
    )
    .run();
  target
    .prepare(
      "INSERT INTO subscriptions(id,integration_device_id,owner_id,workflow_id,client_request_id,request_fingerprint,status,created_at,updated_at) VALUES('target-subscription',?,'fictional-owner','target-workflow','request-invented','fixture','active',1,1)",
    )
    .run(ownerId);
  target
    .prepare(
      "INSERT INTO device_pairings(pairing_code,name,kind,created_at,expires_at) VALUES('invented-pending','Pending fictional device','cli',1,9999999999999)",
    )
    .run();
  const proof = reconcile();
  expect(proof).toMatchObject({
    sourcesPaused: 1,
    foreignDevicesRetained: 1,
    targetDevicesPreserved: 1,
    recordings: 0,
    targetLabs: { brain: true, tasks: false, watches: false },
  });
  expect(sqliteFileLooksPlaintext(join(dir, "destination.db"))).toBe(false);
  expect(readFileSync(join(dir, "destination.db"), "utf8")).not.toContain(
    "Invented private content",
  );
  const db = result();
  const offlineDocuments = Number(db.prepare("SELECT count(*) FROM documents").pluck().get());
  const sourceRuntimes: Array<{ flushAll(): Promise<void>; dispose(): void }> = [];
  const app = createServer(db as unknown as Db, join(dir, "destination.db"), {
    configDir: dir,
    writeGate: directWriteGate(db as unknown as Db),
    onAgentConversationsRuntime: (runtime) => sourceRuntimes.push(runtime),
    onOmnesisNotesRuntime: (runtime) => sourceRuntimes.push(runtime),
  });
  try {
    const whoami = await app.request("/whoami", {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(whoami.status).toBe(200);
    expect(await whoami.json()).toMatchObject({ deviceId: ownerId });
    expect(
      (await app.request("/whoami", { headers: { authorization: `Bearer ${foreignToken}` } }))
        .status,
    ).toBe(401);
    expect(db.prepare("SELECT content FROM documents WHERE id='doc-invented'").pluck().get()).toBe(
      "Invented private content",
    );
    expect(db.prepare("SELECT enabled FROM sources").pluck().get()).toBe(0);
    expect(
      db.prepare("SELECT text FROM agent_messages WHERE id='message-invented'").pluck().get(),
    ).toBe("Invented archived message");
    expect(
      db.prepare("SELECT count(*) FROM source_devices WHERE device_id=?").pluck().get(foreignId),
    ).toBe(1);
    const imported = db
      .prepare(
        "SELECT enrollment_public_key,install_id,relay_credential,apns_device_token,revoked_at,capabilities FROM devices WHERE id=?",
      )
      .get(foreignId);
    expect(imported).toMatchObject({
      enrollment_public_key: null,
      install_id: null,
      relay_credential: null,
      apns_device_token: null,
      capabilities: "{}",
    });
    expect((imported as { revoked_at: number }).revoked_at).toBeGreaterThan(0);
    expect(db.prepare("SELECT enabled FROM lab_features WHERE id='brain'").pluck().get()).toBe(0);
    expect(
      db.prepare("SELECT state FROM note_agent_runs WHERE entry_id='note-invented'").pluck().get(),
    ).toBe("skipped");
    expect(enqueueNewNotes(db as unknown as Db, Date.now())).toBe(0);
    expect(claimDueNote(db as unknown as Db, Date.now())).toBeNull();
    expect(
      db
        .prepare(
          "SELECT secret,pending,dirty,json_extract(result,'$.status') AS status FROM note_share_items WHERE item_key='item'",
        )
        .get(),
    ).toEqual({ secret: null, pending: 0, dirty: 0, status: "unavailable" });
    expect(db.prepare("SELECT count(*) FROM note_share_removed").pluck().get()).toBe(1);
    expect(db.prepare("SELECT dirty FROM note_share_items WHERE position=1").pluck().get()).toBe(1);
    expect(db.prepare("SELECT count(*) FROM note_shares").pluck().get()).toBe(1);
    expect(db.prepare("SELECT next_attempt_at FROM voice_note_transcriptions").pluck().get()).toBe(
      "9999-12-31T23:59:59.999Z",
    );
    expect(
      db.prepare("SELECT status FROM subscriptions WHERE id='target-subscription'").pluck().get(),
    ).toBe("paused");
    expect(db.prepare("SELECT count(*) FROM device_pairings").pluck().get()).toBe(0);
    // A valid backup can contain a committed ledger turn whose asynchronous
    // document projection had not run yet. Trusted boot adds that derived row.
    for (const runtime of sourceRuntimes) await runtime.flushAll();
    expect(Number(db.prepare("SELECT count(*) FROM documents").pluck().get())).toBeGreaterThan(
      offlineDocuments,
    );
    expect(db.prepare("SELECT content FROM documents WHERE id='doc-invented'").pluck().get()).toBe(
      "Invented private content",
    );
    expect(
      (
        await app.request("/documents/doc-invented", {
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).status,
    ).toBe(200);
  } finally {
    for (const runtime of sourceRuntimes) {
      await runtime.flushAll();
      runtime.dispose();
    }
    await app.close();
    db.close();
  }
});
test("never installs or invokes foreign triggers while reconstructing trusted schema", () => {
  source.exec(
    `CREATE TRIGGER restore_authority_attack AFTER UPDATE ON sources BEGIN INSERT INTO tokens(id,device_id,token_hash,scopes,created_at) VALUES ('attack','${foreignId}','foreign-trigger-hash','["admin"]',1); END`,
  );
  reconcile();
  const db = result();
  try {
    expect(
      db
        .prepare(
          "SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name='restore_authority_attack'",
        )
        .pluck()
        .get(),
    ).toBe(0);
    expect(db.prepare("SELECT count(*) FROM tokens WHERE id='attack'").pluck().get()).toBe(0);
    expect(db.prepare("SELECT count(*) FROM tokens").pluck().get()).toBe(1);
  } finally {
    db.close();
  }
});
test("unknown or forward schema refuses before creating a destination and leaves target byte-identical", () => {
  source.exec("CREATE TABLE unreviewed_authority(secret TEXT)");
  source.close();
  target.close();
  const before = readFileSync(join(dir, "target.db"));
  expect(() =>
    reconcileRestoredMainDatabase({
      sourcePath: join(dir, "source.db"),
      targetPath: join(dir, "target.db"),
      destinationPath: join(dir, "destination.db"),
      sourceKey,
      targetKey,
      destinationKey,
    }),
  ).toThrow("could not be reconciled");
  expect(existsSync(join(dir, "destination.db"))).toBe(false);
  expect(readFileSync(join(dir, "target.db"))).toEqual(before);
});
test("does not overwrite an existing destination and refuses damaged/wrong-key input", () => {
  const existing = create("destination.db", destinationKey);
  existing.close();
  const before = readFileSync(join(dir, "destination.db"));
  expect(() => reconcileRestoredMainDatabase(closeFixtureInputs())).toThrow(
    "could not be reconciled",
  );
  expect(readFileSync(join(dir, "destination.db"))).toEqual(before);
});

test("a damaged library is told apart from a damaged backup, and its own backup can supply its devices", () => {
  const input = closeFixtureInputs();
  const damaged = readFileSync(input.targetPath);
  damaged.fill(0x5a, 0, 8192);
  writeFileSync(input.targetPath, damaged);
  expect(refused(input)).toBe("library-damaged");
  expect(existsSync(input.destinationPath)).toBe(false);
  expect(reconcileRestoredMainDatabase({ ...input, authority: "backup" })).toMatchObject({
    targetDevicesPreserved: 1,
    foreignDevicesRetained: 0,
    sourcesPaused: 1,
  });
  expect(readFileSync(input.targetPath)).toEqual(damaged);
  const restored = result();
  try {
    expect(restored.prepare("SELECT name, revoked_at FROM devices").all()).toEqual([
      { name: "Fictional imported collector", revoked_at: null },
    ]);
    expect(restored.prepare("SELECT count(*) FROM tokens").pluck().get()).toBe(1);
  } finally {
    restored.close();
  }
  // The backup is what is damaged here, whatever may supply the devices.
  writeFileSync(input.sourcePath, damaged);
  rmSync(input.destinationPath);
  const failure = refused({ ...input, authority: "backup" });
  expect(failure).toBeDefined();
  expect(failure).not.toBe("library-damaged");
  expect(existsSync(input.destinationPath)).toBe(false);
});

test("a library that can be read keeps its own devices even when its backup may supply them", () => {
  const input = closeFixtureInputs();
  reconcileRestoredMainDatabase({ ...input, authority: "backup" });
  const restored = result();
  try {
    const live = restored.prepare("SELECT id FROM devices WHERE revoked_at IS NULL").pluck().all();
    expect(live).toEqual([ownerId]);
  } finally {
    restored.close();
  }
});

test("foreign generated columns are refused before any destination is created", () => {
  source.exec(
    "ALTER TABLE sources ADD COLUMN injected_generated TEXT GENERATED ALWAYS AS (lower(id)) VIRTUAL",
  );
  source.close();
  target.close();
  const before = readFileSync(join(dir, "target.db"));
  expect(() =>
    reconcileRestoredMainDatabase({
      sourcePath: join(dir, "source.db"),
      targetPath: join(dir, "target.db"),
      destinationPath: join(dir, "destination.db"),
      sourceKey,
      targetKey,
      destinationKey,
    }),
  ).toThrow("could not be reconciled");
  expect(existsSync(join(dir, "destination.db"))).toBe(false);
  expect(readFileSync(join(dir, "target.db"))).toEqual(before);
});

test("legacy SQLite images are read only from bounded memory and produce encrypted storage directly", () => {
  const image = source.serialize();
  expect(image.subarray(0, 16).toString()).toBe("SQLite format 3\0");
  source.close();
  target.close();
  const before = readFileSync(join(dir, "target.db"));
  const proof = reconcileFixture({
    sourceImage: image,
    targetPath: join(dir, "target.db"),
    destinationPath: join(dir, "destination.db"),
    targetKey,
    destinationKey,
  });
  expect(proof.sourcesPaused).toBe(1);
  expect(sqliteFileLooksPlaintext(join(dir, "destination.db"))).toBe(false);
  expect(readFileSync(join(dir, "destination.db"), "utf8")).not.toContain(
    "Invented private content",
  );
  expect(readFileSync(join(dir, "target.db"))).toEqual(before);
  const db = result();
  try {
    expect(db.prepare("SELECT content FROM documents WHERE id='doc-invented'").pluck().get()).toBe(
      "Invented private content",
    );
  } finally {
    db.close();
    image.fill(0);
  }
});

function retirementSource(
  db: EncryptedSqliteDatabase,
  id: string,
  deviceId: string,
  createdAt = 123,
) {
  db.prepare(
    "INSERT INTO sources(id,type,account_id,device_id,config,enabled,created_at,updated_at) VALUES (?,'invented',?,?,'{}',1,?,?)",
  ).run(id, id, deviceId, createdAt, createdAt);
  db.prepare("INSERT INTO source_devices(source_id,device_id,added_at) VALUES(?,?,1)").run(
    id,
    deviceId,
  );
  db.prepare(
    "INSERT INTO source_member_config_contracts(source_id,param_names) VALUES(?,'[\"path\"]')",
  ).run(id);
}
function retire(db: EncryptedSqliteDatabase, id: string, choice: "keep" | "delete") {
  revokeDevice(db as unknown as Db, DeviceId(id));
  retireDeviceSources(db as unknown as Db, DeviceId(id), choice);
}
function matchingDevice(db: EncryptedSqliteDatabase, id: string) {
  db.prepare(
    "INSERT INTO devices(id,name,kind,capabilities,paired_at) VALUES(?,?,'collector','{}',1)",
  ).run(id, "Invented counterpart " + id);
}

test("real encrypted empty current schema has exactly the reviewed ordinary tables including empty retirement tables", () => {
  const empty = createDatabase(join(dir, "empty.db"), { encryptionKey: destinationKey });
  const tables = empty
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  expect(tables).toEqual(desktopRestoreReviewedTables());
  expect(tables).toContain("forgotten_devices");
  expect(tables).toContain("source_device_archives");
  empty.close();
  chmodSync(join(dir, "empty.db"), 0o600);
  expect(
    inspectRestoredMainDatabase({ sourcePath: join(dir, "empty.db"), sourceKey: destinationKey }),
  ).toMatchObject({ devices: 0, sources: 0, documents: 0 });
});

test("re-seeds the route and orientation counters when restoring an earlier backup", () => {
  source.exec(`
    DROP TRIGGER knowledge_route_clock_insert;
    DROP TRIGGER knowledge_route_clock_update;
    DROP TRIGGER knowledge_route_clock_delete;
    DELETE FROM applied_migrations WHERE key='2026-12-29-knowledge-route-revision';
    DELETE FROM knowledge_reconciliation_revisions WHERE collection='owner_routes';
    DELETE FROM applied_migrations WHERE key='2027-01-01-owner-orientation-version';
    DELETE FROM knowledge_reconciliation_revisions WHERE collection='owner_orientation';
  `);
  reconcile();
  const restored = result();
  try {
    const db = restored as unknown as Db;
    const stamp = ownerDispatchStamp(db);
    const initial = stamp();
    expect(initial).toBeDefined();
    db.exec("CREATE TEMP TABLE tally(v); INSERT INTO tally VALUES(1)");
    expect(stamp()).toEqual(initial);
    db.exec("UPDATE documents SET metadata='{}' WHERE id='doc-invented'");
    expect(stamp()).not.toEqual(initial);
    saveKnowledgeNode(
      db,
      {
        id: "clock",
        kind: "wiki",
        title: "Millhouse identifiers",
        markdown: '<claim id="paint" refs="source:doc-invented">The sign is green.</claim>',
        expectedRevision: 0,
        inputVersions: { "source:doc-invented": "fixture" },
      },
      100,
    );
    db.exec("INSERT INTO knowledge_discovery_targets VALUES('doc-invented','fixture','clock',123)");
    const versions = new Set([stamp()]);
    db.exec(
      "INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason) VALUES('doc-invented','fixture','clock',1,'paint','subject_update')",
    );
    versions.add(stamp());
    db.exec("UPDATE knowledge_routing_hints SET disposition='defer' WHERE node_id='clock'");
    versions.add(stamp());
    db.exec("DELETE FROM knowledge_routing_hints WHERE node_id='clock'");
    versions.add(stamp());
    expect(versions.size).toBe(4);
  } finally {
    restored.close();
  }
});

test.each(["older", "current", "downgraded"])(
  "checks passage positions when restoring a %s proof",
  (age) => {
    const before = source as unknown as Db;
    const quote = "Open on Sunday.";
    const text = "First draft. " + quote + "\nFinal version. " + quote;
    source.prepare("UPDATE documents SET content=? WHERE id='doc-invented'").run(text);
    const passage = registerKnowledgeEvidence(
      before,
      { documentId: "doc-invented", contentHash: "fixture", quote, start: text.lastIndexOf(quote) },
      100,
    );
    const ref = "source:doc-invented#evidence:" + passage.id;
    const distinct = registerKnowledgeEvidence(
      before,
      { documentId: "doc-invented", contentHash: "fixture", quote: "Final version. " + quote },
      100,
    );
    const exact = "source:doc-invented#evidence:" + distinct.id;
    saveKnowledgeNode(
      before,
      {
        id: "times",
        kind: "wiki",
        title: "Exhibition hours",
        markdown: `<claim id="hours" refs="${ref}">${quote}</claim>\n<claim id="label" refs="${exact}">Final version.</claim>`,
        expectedRevision: 0,
        inputVersions: { [ref]: passage.revision, [exact]: distinct.revision },
      },
      100,
    );
    source
      .prepare(
        "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='times'",
      )
      .run(age === "current" ? CONTEXTUAL_VERIFIER : "contextual-entailment-verifier-v5");
    if (age === "older")
      source.exec(
        "DELETE FROM applied_migrations WHERE key='2026-12-30-knowledge-quote-positions'",
      );
    reconcile();
    const restored = result();
    try {
      const db = restored as unknown as Db;
      expect(readQualifiedKnowledgeSupport(db, "times").verifiedSupport).toHaveLength(
        age === "older" ? 1 : age === "current" ? 2 : 0,
      );
      if (age === "older")
        expect(
          restored
            .prepare("SELECT verifier FROM knowledge_claims WHERE node_id='times' AND id='label'")
            .get(),
        ).toEqual({ verifier: "contextual-entailment-verifier-v5-unique" });
      expect(
        restored.prepare("SELECT revision FROM knowledge_nodes WHERE id='times'").get(),
      ).toEqual({ revision: 1 });
    } finally {
      restored.close();
    }
  },
);

const removeCueTables = `
  DROP TRIGGER knowledge_cues_new;
  DROP TRIGGER knowledge_cues_changed;
  DROP TRIGGER knowledge_cues_delete;
  DROP TABLE knowledge_cue_pending;
  DROP TABLE knowledge_cues;
  DROP TABLE knowledge_cue_owners;
  DROP TABLE knowledge_routing_hints;
`;

const cueMigrations = [
  "2026-12-27-knowledge-reconciliation-cues",
  "2026-12-27-knowledge-claim-routes",
  "2026-12-27-knowledge-answer-routes",
  "2026-12-28-knowledge-answer-witnesses",
  "2026-12-28-knowledge-answer-source-seeks",
  "2026-12-28-knowledge-compact-cues",
  "2026-12-29-knowledge-route-revision",
];

function removeCueMigrationStamps(except?: string) {
  const remove = source.prepare("DELETE FROM applied_migrations WHERE key=?");
  for (const key of cueMigrations) if (key !== except) remove.run(key);
}

test.each(["current", "single-pair"])(
  "losing %s routing hints cannot reauthorize a challenged claim or a dependent answer",
  (schema) => {
    const before = source as unknown as Db;
    source.exec(`
      INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at)
        VALUES('new-note','invented','source-invented','change','Correction','Schedule changed','fresh','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
    `);
    const ids = ["plan", "deferred", "resolved", "advisory", "already", "superseded"];
    saveKnowledgeNode(
      before,
      {
        id: "archive",
        kind: "wiki",
        title: "Archive plans",
        markdown: ids
          .map(
            (id) =>
              `<claim id="${id}" refs="source:${id === "already" ? "new-note" : "doc-invented"}">${id}</claim>`,
          )
          .join("\n"),
        expectedRevision: 0,
        inputVersions: { "source:doc-invented": "fixture", "source:new-note": "fresh" },
      },
      100,
    );
    saveKnowledgeNode(
      before,
      {
        id: "summary",
        kind: "wiki",
        title: "Opening",
        markdown: '<claim id="when" refs="wiki:archive#claim:plan">This season</claim>',
        expectedRevision: 0,
        inputVersions: { "wiki:archive#claim:plan": 1 },
      },
      100,
    );
    source
      .prepare("UPDATE knowledge_claims SET verification='verified',verifier=?")
      .run(CONTEXTUAL_VERIFIER);
    const refs = (db: Db, page = "archive") =>
      readQualifiedKnowledgeSupport(db, page).verifiedSupport.map((row) => row.ref);
    expect(refs(before)).toHaveLength(ids.length);
    expect(refs(before, "summary")).toHaveLength(1);
    source.exec(`
      INSERT INTO knowledge_discovery_targets VALUES ('new-note','fresh','archive',50),('new-note','old','archive',50);
      DELETE FROM knowledge_changes WHERE entity_id='new-note';
      INSERT INTO knowledge_discovery_coverage(subject_id,input_revision,phase,policy_version,status,reviewed_at)
        VALUES('new-note','fresh','interpretation','fixture','considered',50);
      INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason,disposition,result_revision)
        VALUES ('new-note','fresh','archive',1,'plan','linked_evidence',NULL,NULL),
               ('new-note','fresh','archive',1,'deferred','subject_update','defer',1),
               ('new-note','fresh','archive',1,'resolved','open_question','preserve',1),
               ('new-note','fresh','archive',1,'advisory','possible_reply',NULL,NULL),
               ('new-note','fresh','archive',1,'already','subject_update',NULL,NULL),
               ('new-note','old','archive',1,'superseded','subject_update',NULL,NULL);
      UPDATE knowledge_claims SET witness_refs_json='["source:doc-invented"]' WHERE id='plan';
    `);
    if (schema === "single-pair") {
      removeCueMigrationStamps("2026-12-27-knowledge-reconciliation-cues");
      source.exec(`
        DELETE FROM knowledge_discovery_coverage WHERE subject_id='new-note';
        ALTER TABLE knowledge_routing_hints RENAME TO current_hints;
        CREATE TABLE knowledge_routing_hints AS SELECT source_id,source_revision,node_id,node_revision,claim_id,reason FROM current_hints WHERE claim_id='plan';
        DROP TABLE current_hints;
      `);
    } else {
      expect(refs(before)).toEqual(ids.slice(2).map((id) => `wiki:archive#claim:${id}`));
      expect(refs(before, "summary")).toEqual([]);
    }
    reconcileFixture(closeFixtureInputs());
    const restored = result();
    try {
      const after = restored as unknown as Db;
      expect(
        restored
          .prepare(
            "SELECT source_id,source_revision,claim_id,reason,disposition FROM knowledge_routing_hints ORDER BY claim_id",
          )
          .all(),
      ).toEqual(
        (schema === "single-pair" ? ["plan"] : ["already", "deferred", "plan"]).map((claim_id) => ({
          source_id: "new-note",
          source_revision: "fresh",
          claim_id,
          reason: "subject_update",
          disposition: null,
        })),
      );
      expect(refs(after)).toEqual(
        ids.slice(schema === "single-pair" ? 1 : 2).map((id) => `wiki:archive#claim:${id}`),
      );
      expect(refs(after, "summary")).toEqual([]);
      expect(
        restored
          .prepare(
            "SELECT verification,verifier,witness_refs_json FROM knowledge_claims WHERE id='plan'",
          )
          .get(),
      ).toEqual({ verification: "stale", verifier: null, witness_refs_json: "[]" });
      expect(
        restored
          .prepare(
            "SELECT validity,json_extract(metadata_json,'$.nextReviewAt') due FROM knowledge_nodes WHERE id='archive'",
          )
          .get(),
      ).toEqual({ validity: "stale", due: 0 });
      expect(
        restored
          .prepare(
            "SELECT source_revision FROM knowledge_discovery_targets t JOIN knowledge_nodes n ON n.id=t.node_id WHERE t.created_at>=n.updated_at",
          )
          .all(),
      ).toEqual([{ source_revision: "fresh" }]);
      expect(
        restored
          .prepare(
            "SELECT revision FROM knowledge_changes WHERE kind='source_changed' AND entity_id='new-note'",
          )
          .all(),
      ).toEqual(schema === "single-pair" ? [{ revision: "fresh" }] : []);
      expect(
        listDueKnowledgeReviews(after, {
          now: 101,
          limit: 8,
          soonDelayMs: 1000,
          routineDelayMs: 2000,
          maxReviewIntervalMs: 5000,
          checkpointLeadMs: 100,
        }).map((r) => r.id),
      ).toEqual(["archive"]);
      // Editing a sibling can get a fresh positive verdict on the old
      // evidence. The new source still has to be dealt with independently.
      saveKnowledgeNode(
        after,
        {
          id: "archive",
          kind: "wiki",
          title: "Archive plans",
          expectedRevision: 1,
          markdown: ids
            .map(
              (id) =>
                `<claim id="${id}" refs="source:${id === "already" ? "new-note" : "doc-invented"}">${id === "advisory" ? "Annex" : id}</claim>`,
            )
            .join("\n"),
          inputVersions: { "source:doc-invented": "fixture", "source:new-note": "fresh" },
        },
        200,
      );
      restored
        .prepare(
          "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='archive'",
        )
        .run(CONTEXTUAL_VERIFIER);
      expect(refs(after)).toEqual(
        ids.slice(schema === "single-pair" ? 1 : 2).map((id) => `wiki:archive#claim:${id}`),
      );
      expect(refs(after, "summary")).toEqual([]);
      // Replacing the cited source without changing the statement must
      // not resolve a challenge that was previously covered by its witness.
      saveKnowledgeNode(
        after,
        {
          id: "archive",
          kind: "wiki",
          title: "Archive plans",
          expectedRevision: 2,
          markdown: ids
            .map(
              (id) =>
                `<claim id="${id}" refs="source:doc-invented">${id === "advisory" ? "Annex" : id}</claim>`,
            )
            .join("\n"),
          inputVersions: { "source:doc-invented": "fixture" },
        },
        300,
      );
      restored
        .prepare(
          "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='archive'",
        )
        .run(CONTEXTUAL_VERIFIER);
      expect(refs(after).includes("wiki:archive#claim:already")).toBe(schema === "single-pair");
    } finally {
      restored.close();
    }
  },
);

test("each restored challenge follows its own statement and the visibility of its source", () => {
  const before = source as unknown as Db;
  source.exec(`
    INSERT INTO sources(id,type,account_id,device_id,created_at,updated_at)
      SELECT 'paused','invented','paused',device_id,1,1 FROM sources WHERE id='source-invented';
    INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES ('earlier','invented','source-invented','earlier','Route','No red sign or arrow','red','2026-01-01','2026-01-01','2026-01-01','2026-01-01'),
             ('later','invented','source-invented','later','Route','No blue sign','blue','2026-01-02','2026-01-02','2026-01-02','2026-01-02'),
             ('hours','invented','paused','hours','Route','Closed in the morning','hours','2026-01-03','2026-01-03','2026-01-03','2026-01-03');
  `);
  const save = (db: Db, expectedRevision: number, original: boolean, stop = ".") => {
    saveKnowledgeNode(
      db,
      {
        id: "trail",
        kind: "wiki",
        title: "Trail markers",
        markdown: [
          `<claim id="colour" refs="source:doc-invented">${original ? "Red" : "Blue"} sign${stop}</claim>`,
          '<claim id="access" refs="source:doc-invented">Open in the morning.</claim>',
          original
            ? '<claim id="arrow" refs="source:doc-invented">An arrow points east.</claim>'
            : "",
        ].join("\n"),
        expectedRevision,
        inputVersions: { "source:doc-invented": "fixture" },
      },
      100 + expectedRevision,
    );
    db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=?").run(
      CONTEXTUAL_VERIFIER,
    );
  };
  const refs = (db: Db) =>
    readQualifiedKnowledgeSupport(db, "trail").verifiedSupport.map((v) => v.ref);
  save(before, 0, true);
  save(before, 1, true);
  save(before, 2, false);
  // A punctuation-only edit must keep the challenge to blue active during restore.
  save(before, 3, false, "!");
  source.exec(`
    -- Valid history above the answer guard's statement comparison limit.
    UPDATE knowledge_revisions SET claims_json=claims_json||printf('%300000s','')
      WHERE node_id='trail' AND revision=1;
    INSERT INTO knowledge_discovery_targets VALUES
      ('earlier','red','trail',10),('later','blue','trail',20),('hours','hours','trail',30);
    INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
      VALUES ('earlier','red','trail',2,'colour','subject_update'),
             ('earlier','red','trail',1,'arrow','subject_update'),
             ('later','blue','trail',3,'colour','subject_update'),
             ('hours','hours','trail',1,'access','subject_update');
    INSERT INTO removed_sources(id,removed_at) VALUES('paused',100);
    DELETE FROM knowledge_changes;
  `);
  expect(refs(before)).toEqual(["wiki:trail#claim:access"]);
  reconcileFixture(closeFixtureInputs());
  const restored = result();
  try {
    const after = restored as unknown as Db;
    expect(refs(after)).toEqual(["wiki:trail#claim:access"]);
    expect(
      restored.prepare("SELECT entity_id FROM knowledge_changes WHERE kind='source_changed'").all(),
    ).toEqual([{ entity_id: "later" }]);
    restored.exec("DELETE FROM removed_sources WHERE id='paused'");
    expect(refs(after)).toEqual([]);
    // Resolve the active challenge to blue. The older correction must only
    // affect red, even though both descriptions have the same claim ID.
    restored.exec(
      "UPDATE knowledge_routing_hints SET disposition='preserve',basis='earlier_state' WHERE source_id='later'",
    );
    save(after, 4, false);
    expect(refs(after)).toEqual(["wiki:trail#claim:colour"]);
    // Restoring both older statements also restores both challenges.
    save(after, 5, true);
    expect(refs(after)).toEqual([]);
  } finally {
    restored.close();
  }
});

const removeRootChanges = `
  DROP TRIGGER knowledge_root_track;
  DROP TABLE knowledge_root_changes;
`;

test.each(["current", "pre-shortlist", "text-cues", "pre-cue"])(
  "rebuilds wiki lookup from %s restored claims without importing routing hints or pending tickets",
  (schema) => {
    const input = source as unknown as Db;
    const { node } = saveKnowledgeNode(
      input,
      {
        id: "archive",
        kind: "wiki",
        title: "Archive plans",
        markdown:
          '<claim id="contents" refs="source:doc-invented">Invented private content</claim>',
        expectedRevision: 0,
        inputVersions: { "source:doc-invented": "fixture" },
      },
      100,
    );
    upsertDocuments(input, [buildKnowledgeDocumentInput(node)]);
    source.exec(`
    UPDATE knowledge_cue_pending SET ticket=9000;
    INSERT INTO knowledge_cue_owners VALUES(777,'archive');
    INSERT INTO knowledge_cues VALUES(zeroblob(12),777);
    INSERT INTO knowledge_discovery_targets VALUES('doc-invented','fixture','archive',100);
    INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason) VALUES('doc-invented','fixture','archive',1,'contents','foreign-hint');
  `);
    expect(source.prepare("SELECT node_id FROM knowledge_root_changes").all()).toEqual([
      { node_id: "archive" },
    ]);
    if (schema !== "current") {
      source.exec(removeRootChanges);
      source.exec("DELETE FROM applied_migrations WHERE key='2026-12-29-knowledge-root-changes'");
    }
    if (schema === "pre-cue") {
      source.exec(removeCueTables);
      removeCueMigrationStamps();
    } else if (schema === "text-cues") {
      source.exec(`
        DROP TRIGGER knowledge_cues_delete;
        DROP TABLE knowledge_cues;
        DROP TABLE knowledge_cue_owners;
        CREATE TABLE knowledge_cues(term TEXT NOT NULL,node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,PRIMARY KEY(term,node_id)) WITHOUT ROWID;
        INSERT INTO knowledge_cues VALUES('foreign-hash','archive');
        DELETE FROM applied_migrations WHERE key='2026-12-28-knowledge-compact-cues';
      `);
    }
    const options = closeFixtureInputs();
    expect(inspectRestoredMainDatabase(options)).toMatchObject({ documents: 2 });
    reconcileFixture(options);
    const db = result();
    try {
      expect(db.prepare("SELECT * FROM knowledge_routing_hints").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM knowledge_root_changes").all()).toEqual([]);
      db.exec(`INSERT INTO knowledge_changes(kind,entity_id,revision,at)
        SELECT 'node_changed',id,revision,200 FROM knowledge_nodes WHERE id='archive'`);
      expect(db.prepare("SELECT node_id FROM knowledge_root_changes").all()).toEqual([
        { node_id: "archive" },
      ]);
      expect(db.prepare("SELECT * FROM knowledge_cues").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM knowledge_cue_owners").all()).toEqual([]);
      expect(db.prepare("SELECT node_id FROM knowledge_discovery_targets").all()).toEqual([
        { node_id: "archive" },
      ]);
      const local = db as unknown as Db;
      expect(suggestedPages(local, "private content")).toEqual([]);
      const pending = prepareKnowledgeCues(local);
      expect(pending.map((row) => row.id)).toEqual(["archive"]);
      expect(pending[0]?.ticket).not.toBe(9000);
      expect(publishKnowledgeCues(local, pending)).toBe(1);
      expect(suggestedPages(local, "private content")).toEqual([
        { ref: "wiki:archive", title: "Archive plans" },
      ]);
      expect(prepareKnowledgeCues(local)).toEqual([]);
    } finally {
      db.close();
    }
  },
);

test.each([
  "partial",
  "missing owners",
  "unstamped missing owners",
  "missing stamped shortlist",
  "marked complete",
  ...cueMigrations,
])("refuses a damaged cue schema (%s)", (condition) => {
  if (condition === "missing stamped shortlist") {
    source.exec(removeRootChanges);
  } else if (condition === "partial") {
    source.exec("DROP TABLE knowledge_routing_hints");
    removeCueMigrationStamps();
  } else if (condition.endsWith("missing owners")) {
    source.exec("DROP TABLE knowledge_cue_owners");
    if (condition.startsWith("unstamped"))
      source.exec("DELETE FROM applied_migrations WHERE key='2026-12-28-knowledge-compact-cues'");
  } else {
    source.exec(removeCueTables);
    if (condition !== "marked complete") removeCueMigrationStamps(condition);
  }
  const options = closeFixtureInputs();
  expect(() => inspectRestoredMainDatabase(options)).toThrow("schema is incomplete");
  expect(refused(options)).toBe("incomplete-schema");
  expect(existsSync(options.destinationPath)).toBe(false);
});

test("real source-owned conversation seals and temporal epochs are rebuilt with fresh local authority", () => {
  const record: ConversationRecord = {
    id: "fictional-archive-dialogue",
    callerId: "fictional-owner",
    model: "fixture",
    backend: "scripted",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    title: "Fictional archive dialogue",
    pinned: false,
    messages: [
      { role: "user", parts: [{ kind: "text", text: "Keep this archive note precise." }] },
      { role: "assistant", parts: [{ kind: "text", text: "Here is the archival summary." }] },
    ],
  };
  const rendered = renderConversation(record);
  upsertConversationDocument(
    source as unknown as Db,
    buildDocumentInput(record),
    conversationEvidenceProjection(rendered),
    [],
  );
  const id = source
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
    .get(record.id)!.id;
  expect(readConversationEvidence(source as unknown as Db, id, rendered.body)).not.toBeNull();
  const foreignReceipt = registerKnowledgeEvidence(
    source as unknown as Db,
    {
      documentId: id,
      contentHash: conversationEvidenceProjection(rendered).bodyHash,
      quote: "Keep this archive note precise.",
    },
    Date.parse(record.createdAt),
  );
  const foreignRevision = foreignReceipt.revision;
  expect(foreignRevision).not.toBeNull();
  source
    .prepare("INSERT INTO knowledge_temporal_document_epochs(document_id,epoch) VALUES(?,91)")
    .run(id);
  source.prepare("UPDATE knowledge_temporal_epoch_reset SET generation=99 WHERE id=1").run();
  target.prepare("UPDATE knowledge_temporal_epoch_reset SET generation=77 WHERE id=1").run();

  reconcile();
  const db = result();
  let freshRevision: string | null;
  try {
    expect(db.prepare("SELECT * FROM knowledge_temporal_document_epochs").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM knowledge_temporal_epoch_reset").all()).toEqual([
      { id: 1, generation: 0 },
    ]);
    expect(db.prepare("SELECT * FROM conversation_evidence_projections").all()).toEqual([]);
    const restored = db
      .prepare<[string], { content: string; metadata: string }>(
        "SELECT content,metadata FROM documents WHERE id=?",
      )
      .get(id)!;
    expect(restored.content).toBe(rendered.body);
    expect(JSON.parse(restored.metadata).evidenceAuthority).toBe(
      `unavailable:${CONVERSATION_AUTHORITY_POLICY}`,
    );
    expect(readConversationEvidence(db as unknown as Db, id, rendered.body)).toBeNull();
    freshRevision = readKnowledgeSourceRevision(db as unknown as Db, id);
    expect(freshRevision).not.toBeNull();
    expect(freshRevision).not.toBe(foreignRevision);
    // The local trusted trigger invalidates downstream receipts after the
    // imported seal is dropped; copied pending work cannot satisfy this check.
    expect(
      db
        .prepare<[string, string | null], { count: number }>(
          "SELECT count(*) AS count FROM knowledge_cascade_jobs WHERE kind='invalidate' AND target_kind='source' AND target_id=? AND revision=?",
        )
        .get(id, freshRevision)?.count,
    ).toBe(1);
    db.prepare("DELETE FROM documents WHERE id='doc-invented'").run();
    expect(
      db.prepare("SELECT generation FROM knowledge_temporal_epoch_reset WHERE id=1").pluck().get(),
    ).toBe(1);
  } finally {
    db.close();
  }
  expect(sqliteFileLooksPlaintext(join(dir, "destination.db"))).toBe(false);
  for (let attempt = 0; attempt < 2; attempt++) {
    const reopened = createDatabase(join(dir, "destination.db"), {
      encryptionKey: destinationKey,
    });
    try {
      expect(readKnowledgeSourceRevision(reopened, id)).toBe(freshRevision);
      expect(reopened.prepare("SELECT * FROM conversation_evidence_projections").all()).toEqual([]);
      expect(
        reopened
          .prepare("SELECT generation FROM knowledge_temporal_epoch_reset WHERE id=1")
          .pluck()
          .get(),
      ).toBe(1);
    } finally {
      reopened.close();
    }
  }
});

test("foreign retired provenance stays archived while target retirement and absent archive choices win over an older backup", () => {
  retire(source, foreignId, "keep");
  const targetRetired = createDevice(target as unknown as Db, {
    name: "Invented retired target",
    kind: "collector",
  });
  retirementSource(target, "retirement-choice", targetRetired.id);
  // Target discarded its contribution while a sibling kept this source alive: no archive edge is earned.
  const sibling = createDevice(target as unknown as Db, {
    name: "Invented surviving sibling",
    kind: "collector",
  });
  target
    .prepare("UPDATE sources SET multi_device_mode='partitioned' WHERE id='retirement-choice'")
    .run();
  target
    .prepare(
      "INSERT INTO source_devices(source_id,device_id,added_at) VALUES('retirement-choice',?,1)",
    )
    .run(sibling.id);
  retire(target, targetRetired.id, "delete");
  matchingDevice(source, targetRetired.id);
  retirementSource(source, "retirement-choice", targetRetired.id);
  // Even a backup keep edge for the known target ID must not override the target's absent edge.
  retire(source, targetRetired.id, "keep");
  const expected = target.prepare("SELECT * FROM forgotten_devices ORDER BY device_id").all();
  reconcile();
  const db = result();
  try {
    expect(
      db.prepare("SELECT * FROM forgotten_devices WHERE device_id=?").all(targetRetired.id),
    ).toEqual(expected);
    expect(getDevice(db as unknown as Db, targetRetired.id)).toBeNull();
    expect(listDevices(db as unknown as Db).some((device) => device.id === targetRetired.id)).toBe(
      false,
    );
    expect(
      db
        .prepare("SELECT count(*) FROM source_devices WHERE device_id IN (?,?)")
        .pluck()
        .get(targetRetired.id, foreignId),
    ).toBe(0);
    expect(
      db
        .prepare("SELECT count(*) FROM source_device_archives WHERE device_id=?")
        .pluck()
        .get(targetRetired.id),
    ).toBe(0);
    expect(sourceArchivedDevices(db as unknown as Db, SourceId("source-invented"))).toMatchObject([
      { deviceId: foreignId },
    ]);
    expect(
      db
        .prepare(
          "SELECT param_names FROM source_member_config_contracts WHERE source_id='retirement-choice'",
        )
        .pluck()
        .get(),
    ).toBe('["path"]');
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {
    db.close();
  }
});

test("target forgotten identity cannot be revived by older active backup memberships", () => {
  const retired = createDevice(target as unknown as Db, {
    name: "Invented retired owner",
    kind: "collector",
  });
  retirementSource(target, "target-retained-history", retired.id);
  retire(target, retired.id, "keep");
  matchingDevice(source, retired.id);
  retirementSource(source, "target-retained-history", retired.id);
  const expected = target
    .prepare("SELECT * FROM forgotten_devices WHERE device_id=?")
    .get(retired.id);
  reconcile();
  const db = result();
  try {
    expect(db.prepare("SELECT * FROM forgotten_devices WHERE device_id=?").get(retired.id)).toEqual(
      expected,
    );
    expect(
      sourceArchivedDevices(db as unknown as Db, SourceId("target-retained-history")),
    ).toMatchObject([{ deviceId: retired.id }]);
    expect(getDevice(db as unknown as Db, retired.id)).toBeNull();
    expect(
      db.prepare("SELECT count(*) FROM source_devices WHERE device_id=?").pluck().get(retired.id),
    ).toBe(0);
    expect(
      db.prepare("SELECT device_id FROM sources WHERE id='target-retained-history'").pluck().get(),
    ).toBe(retired.id);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {
    db.close();
  }
});

test("source retirement conflicting with an active target device refuses without changing target authority", () => {
  matchingDevice(source, ownerId);
  retirementSource(source, "conflicting-retirement", ownerId);
  retire(source, ownerId, "keep");
  const before = readFileSync(join(dir, "target.db"));
  expect(() => reconcile()).toThrow(
    "The backup data could not be reconciled with this installation's library authority",
  );
  expect(readFileSync(join(dir, "target.db"))).toEqual(before);
  expect(existsSync(join(dir, "destination.db"))).toBe(false);
});

test.each(["missing", "different-incarnation"])(
  "target archive edge is not attached to %s restored source",
  (mode) => {
    const retired = createDevice(target as unknown as Db, {
      name: "Invented historical host",
      kind: "collector",
    });
    retirementSource(target, "historical-source", retired.id);
    retire(target, retired.id, "keep");
    if (mode === "different-incarnation")
      retirementSource(source, "historical-source", foreignId, 456);
    reconcile();
    const db = result();
    try {
      expect(
        db
          .prepare("SELECT count(*) FROM forgotten_devices WHERE device_id=?")
          .pluck()
          .get(retired.id),
      ).toBe(1);
      expect(
        db
          .prepare("SELECT count(*) FROM source_device_archives WHERE device_id=?")
          .pluck()
          .get(retired.id),
      ).toBe(0);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  },
);

test("completed and unfinished recording blobs and metadata survive reconstruction unchanged", () => {
  source
    .prepare(
      "INSERT INTO recording_sessions(id,started_at,last_activity_at,created_at) VALUES('invented-recording','2026-01-01','2026-01-01','2026-01-01')",
    )
    .run();
  source
    .prepare(
      "INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,audio,status,text,voice_vectors,next_attempt_at,received_at) VALUES('invented-recording',0,'2026-01-01',1000,?,'pending','Invented transcript',?,'2026-01-01','2026-01-01')",
    )
    .run(Buffer.from("invented audio"), Buffer.from("invented vectors"));
  source
    .prepare(
      "INSERT INTO recording_marks(session_id,note_id,marked_at) VALUES('invented-recording','invented-note','2026-01-01')",
    )
    .run();
  source
    .prepare(
      "INSERT INTO recording_speakers(session_id,speaker,name) VALUES('invented-recording',1,'Invented speaker')",
    )
    .run();
  source
    .prepare(
      "INSERT INTO recording_suggestion_dismissals(session_id,key,dismissed_at) VALUES('invented-recording','invented-choice','2026-01-01')",
    )
    .run();
  const tables = [
    "recording_sessions",
    "recording_chunks",
    "recording_marks",
    "recording_speakers",
    "recording_suggestion_dismissals",
  ];
  const expected = tables.map((table) => source.prepare(`SELECT * FROM ${table}`).all());
  expect(reconcile().recordings).toBe(1);
  const db = result();
  try {
    expect(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all())).toEqual(expected);
  } finally {
    db.close();
  }
});

test.each([false, true])(
  "keeps destination voice enrollment without importing the backup's owner identity (target enrolled: %s)",
  (enrolled) => {
    const stamp = "2026-03-01T09:00:00.000Z";
    setRecordingVoiceProfile(source as unknown as Db, {
      deviceId: null,
      model: "invented-source-voice-model",
      vector: new Float32Array([1, 0]),
      speechMs: 2000,
      enrolledAt: stamp,
    });
    if (enrolled) {
      setRecordingVoiceProfile(target as unknown as Db, {
        deviceId: null,
        model: "invented-target-voice-model",
        vector: new Float32Array([0, 1]),
        speechMs: 3000,
        enrolledAt: stamp,
      });
    }
    const expected = target
      .prepare("SELECT * FROM recording_voice_profiles ORDER BY device_key")
      .all();
    source.close();
    target.close();
    const sourceBefore = readFileSync(join(dir, "source.db"));
    const targetBefore = readFileSync(join(dir, "target.db"));
    reconcileFixture({
      sourcePath: join(dir, "source.db"),
      targetPath: join(dir, "target.db"),
      destinationPath: join(dir, "destination.db"),
      sourceKey,
      targetKey,
      destinationKey,
    });
    expect(readFileSync(join(dir, "source.db"))).toEqual(sourceBefore);
    expect(readFileSync(join(dir, "target.db"))).toEqual(targetBefore);
    expect(sqliteFileLooksPlaintext(join(dir, "destination.db"))).toBe(false);
    const restored = result();
    try {
      expect(
        restored.prepare("SELECT * FROM recording_voice_profiles ORDER BY device_key").all(),
      ).toEqual(expected);
      expect(
        restored.prepare("SELECT title FROM documents WHERE id='doc-invented'").pluck().get(),
      ).toBe("Invented title");
    } finally {
      restored.close();
    }
  },
);

test("restores split-conversation content and packed voices without changing input authority or losing FK ownership", () => {
  const recording = "invented-split-history";
  const stamp = "2026-02-01T09:00:00.000Z";
  source
    .prepare(
      "INSERT INTO recording_sessions(id,origin,started_at,last_activity_at,revision,created_at) VALUES(?,'ambient',?,?,4,?)",
    )
    .run(recording, stamp, stamp, stamp);
  for (const seq of [0, 2]) {
    source
      .prepare(
        "INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,audio,status,text,voices,voice_vectors,next_attempt_at,received_at) VALUES(?,?,?,1000,?,'transcribed','Invented saved conversation',?,?,?,?)",
      )
      .run(
        recording,
        seq,
        stamp,
        Buffer.from("invented preserved audio"),
        JSON.stringify([{ startMs: 0, endMs: 1000 }]),
        Buffer.from(new Float32Array(seq === 0 ? [1, 0] : [0, 1]).buffer),
        stamp,
        stamp,
      );
  }
  source
    .prepare(
      "INSERT INTO recording_participants(session_id,key,name,added_at) VALUES(?,'name:invented guest','Invented guest',?)",
    )
    .run(recording, stamp);
  for (const n of [1, 2]) {
    source
      .prepare(
        "INSERT INTO recording_conversations(session_id,n,first_seq,last_seq,started_at,ended_at,title,content_hash,closed_at) VALUES(?,?,?,?,?,?,?,?,?)",
      )
      .run(
        recording,
        n,
        n === 1 ? 0 : 2,
        n === 1 ? 0 : 2,
        stamp,
        stamp,
        `Invented conversation ${n}`,
        n === 1 ? "saved-hash" : null,
        stamp,
      );
  }
  const tables = [
    "recording_sessions",
    "recording_chunks",
    "recording_participants",
    "recording_conversations",
  ];
  const expected = tables.map((table) => source.prepare(`SELECT * FROM ${table}`).all());
  source.close();
  target.close();
  const sourceBefore = readFileSync(join(dir, "source.db"));
  const targetBefore = readFileSync(join(dir, "target.db"));
  expect(
    reconcileFixture({
      sourcePath: join(dir, "source.db"),
      targetPath: join(dir, "target.db"),
      destinationPath: join(dir, "destination.db"),
      sourceKey,
      targetKey,
      destinationKey,
    }).recordings,
  ).toBe(1);
  expect(readFileSync(join(dir, "source.db"))).toEqual(sourceBefore);
  expect(readFileSync(join(dir, "target.db"))).toEqual(targetBefore);
  expect(sqliteFileLooksPlaintext(join(dir, "destination.db"))).toBe(false);
  const restored = result();
  try {
    expect(tables.map((table) => restored.prepare(`SELECT * FROM ${table}`).all())).toEqual(
      expected,
    );
    expect(restored.pragma("foreign_key_check")).toEqual([]);
    const range = listUngroupedRecordingVoices(restored as unknown as Db, recording, {
      fromSeq: 2,
      toSeq: 2,
    });
    expect(range.map((chunk) => chunk.seq)).toEqual([2]);
    expect(range[0]?.vectors[0]).toEqual(new Float32Array([0, 1]));
    assignRecordingVoices(restored as unknown as Db, recording, [
      { seq: 2, windows: [{ startMs: 0, endMs: 1000, speaker: 1 }] },
    ]);
    expect(
      restored
        .prepare("SELECT voice_vectors FROM recording_chunks WHERE session_id=? AND seq=0")
        .pluck()
        .get(recording),
    ).not.toBeNull();
    expect(
      restored
        .prepare("SELECT voice_vectors FROM recording_chunks WHERE session_id=? AND seq=2")
        .pluck()
        .get(recording),
    ).toBeNull();
    restored.pragma("foreign_keys = ON");
    restored.prepare("DELETE FROM recording_sessions WHERE id=?").run(recording);
    for (const table of ["recording_participants", "recording_conversations"]) {
      expect(
        restored.prepare(`SELECT count(*) FROM ${table} WHERE session_id=?`).pluck().get(recording),
      ).toBe(0);
    }
    expect(restored.pragma("foreign_key_check")).toEqual([]);
  } finally {
    restored.close();
  }
});

test("trigger-kept document counts travel with the restored documents and filters stay the destination's", () => {
  const scope = (db: EncryptedSqliteDatabase, owner: string) =>
    db
      .prepare(
        "INSERT INTO access_scope_capabilities(owner_kind,owner_id,capability,source_mode,source_ids,filter_revision,policies) VALUES ('level',?,'answer','all','[]',1,'[]')",
      )
      .run(owner);
  scope(target, "level-target");
  scope(source, "level-backup");
  const counts = (db: EncryptedSqliteDatabase) =>
    db
      .prepare(
        "SELECT source_id,source_version,document_count FROM source_version_counts ORDER BY source_id,source_version",
      )
      .all();
  const backupCounts = counts(source);
  expect(backupCounts).toEqual([
    { source_id: "source-invented", source_version: 0, document_count: 1 },
  ]);
  reconcile();
  const restored = result();
  try {
    expect(counts(restored)).toEqual(backupCounts);
    expect(
      restored.prepare("SELECT owner_id FROM access_scope_capabilities").pluck().all(),
    ).toEqual(["level-target"]);
  } finally {
    restored.close();
  }
});

test("a restored library knows each source's documents and its latest one before anything is refreshed", () => {
  const copy = (id: string, sourceId: string) =>
    source
      .prepare(
        "INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at) VALUES (?,'invented',?,?,'Invented title','Invented private content','fixture','2026-01-01','2026-01-01','2026-01-01','2026-01-01')",
      )
      .run(id, sourceId, id);
  copy("doc-second", "source-invented");
  copy("doc-other", "source-other");
  reconcile();
  const restored = result();
  try {
    expect(
      restored
        .prepare(
          "SELECT source_id,doc_count,latest_doc_id,needs_refresh FROM source_stats ORDER BY source_id",
        )
        .all(),
    ).toEqual([
      {
        source_id: "source-invented",
        doc_count: 2,
        latest_doc_id: "doc-second",
        needs_refresh: 1,
      },
      { source_id: "source-other", doc_count: 1, latest_doc_id: "doc-other", needs_refresh: 1 },
    ]);
  } finally {
    restored.close();
  }
});

test("a library whose assistants asked questions keeps their history and ends the open ones", () => {
  const far = 9_999_999_999_999;
  target
    .prepare(
      "INSERT INTO answer_workflows(id,owner_id,name,created_at,expires_at) VALUES('workflow','fictional-owner','Invented workflow',1,?)",
    )
    .run(far);
  const conversation = target.prepare(
    "INSERT INTO answer_conversations(id,workflow_id,owner_id,active_task_id,created_at,updated_at) VALUES(?,'workflow','fictional-owner',?,1,1)",
  );
  const task = target.prepare(
    "INSERT INTO answer_tasks(id,workflow_id,conversation_id,owner_id,client_request_id,request_fingerprint,question,status,candidate_answer,approval_id,created_at) VALUES(?,'workflow',?,'fictional-owner',?,'fixture','Invented question?',?,?,?,1)",
  );
  for (const [id, status, candidate, approval] of [
    ["released", "released", null, null],
    ["running", "running", null, null],
    ["held", "approval_required", "Invented held answer", "approval"],
  ] as const) {
    conversation.run(`conversation-${id}`, status === "released" ? null : id);
    task.run(id, `conversation-${id}`, `request-${id}`, status, candidate, approval);
    target
      .prepare(
        "INSERT INTO answer_audit_events(id,conversation_id,task_id,owner_id,event_type,display_json,created_at) VALUES(?,?,?,'fictional-owner','request','{}',1)",
      )
      .run(`audit-${id}`, `conversation-${id}`, id);
  }
  target
    .prepare(
      "INSERT INTO answer_releases(id,task_id,owner_id,answer,created_at) VALUES('release','released','fictional-owner','Invented answer',1)",
    )
    .run();
  target
    .prepare(
      "INSERT INTO answer_approvals(id,task_id,candidate_digest,candidate_answer,policy_revision,created_at,expires_at) VALUES('approval','held','fixture','Invented held answer','fixture',1,?)",
    )
    .run(far);
  reconcile();
  const db = result();
  try {
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(
      db.prepare("SELECT id,status,candidate_answer FROM answer_tasks ORDER BY id").all(),
    ).toEqual([
      { id: "held", status: "denied", candidate_answer: null },
      { id: "released", status: "released", candidate_answer: null },
      { id: "running", status: "failed", candidate_answer: null },
    ]);
    expect(db.prepare("SELECT status FROM answer_approvals").pluck().get()).toBe("expired");
    expect(
      db
        .prepare(
          "SELECT task_id,json_extract(display_json,'$.text') text FROM answer_audit_events WHERE event_type IN ('failed','denied') ORDER BY task_id",
        )
        .all(),
    ).toEqual([
      { task_id: "held", text: "A backup was restored before the user decided." },
      { task_id: "running", text: "A backup was restored before this answer completed." },
    ]);
    expect(db.prepare("SELECT answer FROM answer_releases").pluck().get()).toBe("Invented answer");
    expect(
      db
        .prepare("SELECT count(*) FROM answer_audit_events WHERE event_type='request'")
        .pluck()
        .get(),
    ).toBe(3);
    expect(
      db
        .prepare("SELECT count(*) FROM answer_conversations WHERE active_task_id IS NOT NULL")
        .pluck()
        .get(),
    ).toBe(0);
  } finally {
    db.close();
  }
});

test("a library with fired watches and reviewed claims restores without their finished work", () => {
  target
    .prepare(
      "INSERT INTO answer_workflows(id,owner_id,name,created_at,expires_at) VALUES('workflow','fictional-owner','Invented workflow',1,9999999999999)",
    )
    .run();
  target
    .prepare(
      "INSERT INTO subscriptions(id,integration_device_id,owner_id,workflow_id,client_request_id,request_fingerprint,status,created_at,updated_at) VALUES('subscription',?,'fictional-owner','workflow','request-invented','fixture','active',1,1)",
    )
    .run(ownerId);
  target.pragma("foreign_keys = OFF");
  insertFixture(target, "subscription_revisions", {
    subscription_id: "subscription",
    revision: 1,
    workflow_id: "workflow",
  });
  insertFixture(target, "subscription_firings", {
    id: "firing",
    subscription_id: "subscription",
    revision: 1,
    workflow_id: "workflow",
    index_event_key: "event",
    status: "delivered",
  });
  insertFixture(target, "subscription_deliveries", {
    id: "delivery",
    firing_id: "firing",
    subscription_id: "subscription",
    revision: 1,
    integration_device_id: ownerId,
    workflow_id: "workflow",
    status: "delivered",
  });
  insertFixture(target, "subscription_firing_outcomes", {
    firing_id: "firing",
    delivery_id: "delivery",
    subscription_id: "subscription",
    status: "completed",
  });
  // One cited document came back with the backup, the other was newer than it.
  for (const document_id of ["doc-invented", "doc-newer-than-backup"])
    insertFixture(target, "subscription_firing_evidence", { firing_id: "firing", document_id });
  source.pragma("foreign_keys = OFF");
  insertFixture(source, "knowledge_batches", { id: "batch", status: "completed" });
  insertFixture(source, "knowledge_frontier", {
    batch_id: "batch",
    node_id: "node",
    input_fingerprint: "fixture",
    status: "changed",
  });
  insertFixture(source, "knowledge_claim_outcomes", {
    batch_id: "batch",
    node_id: "node",
    input_fingerprint: "fixture",
    claim_id: "claim",
    status: "changed",
  });
  reconcile();
  const db = result();
  try {
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(
      db.prepare("SELECT document_id FROM subscription_firing_evidence").pluck().all(),
    ).toEqual(["doc-invented"]);
    expect(db.prepare("SELECT status FROM subscription_firings").pluck().get()).toBe("blocked");
    for (const table of ["subscription_firing_outcomes", "knowledge_claim_outcomes"])
      expect(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});

/** Insert one row, filling the required columns the case does not care about. */
function insertFixture(
  db: EncryptedSqliteDatabase,
  table: string,
  values: Record<string, string | number>,
): void {
  const required = (
    db.pragma(`table_info(${table})`) as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }>
  ).filter((column) => column.notnull === 1 && column.dflt_value === null);
  const row: Record<string, string | number> = {
    ...Object.fromEntries(
      required.map(({ name, type }) => [name, type === "INTEGER" ? 1 : "{}"] as const),
    ),
    ...values,
  };
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table}(${names.join(",")}) VALUES(${names.map(() => "?").join(",")})`,
  ).run(...Object.values(row));
}

test("late foreign-key validation discards every staging file and preserves both encrypted inputs", () => {
  source.pragma("foreign_keys = OFF");
  source
    .prepare(
      "INSERT INTO source_devices(source_id,device_id,added_at) VALUES ('source-invented','missing-fixture-device',1)",
    )
    .run();
  expect(source.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(source.pragma("foreign_key_check")).not.toEqual([]);
  source.close();
  target.close();
  const sourcePath = join(dir, "source.db"),
    targetPath = join(dir, "target.db"),
    destinationPath = join(dir, "destination.db");
  const beforeSource = readFileSync(sourcePath),
    beforeTarget = readFileSync(targetPath);
  expect(() =>
    reconcileFixture({
      sourcePath,
      targetPath,
      destinationPath,
      sourceKey,
      targetKey,
      destinationKey,
    }),
  ).toThrow("The backup data could not be reconciled with this installation's library authority");
  expect(readFileSync(sourcePath)).toEqual(beforeSource);
  expect(readFileSync(targetPath)).toEqual(beforeTarget);
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    expect(existsSync(destinationPath + suffix)).toBe(false);
});

test("a task edited just before backup still fences its old field and a dependent claim", () => {
  const before = source as unknown as Db;
  createOpenLoop(
    before,
    { id: "task", createdByRun: "run", title: "Print banners", confidence: 0.9, importance: 0.4 },
    1,
  );
  expect(advanceKnowledgeOwnerSync(before, 10, 2).updatedNodeIds).toEqual(["task"]);
  const field = "loop:task#field:state";
  saveKnowledgeNode(
    before,
    {
      id: "plans",
      kind: "wiki",
      title: "Exhibit plans",
      markdown: `<claim id="printing" refs="${field}">The banners still need printing.</claim>`,
      expectedRevision: 0,
      inputVersions: { [field]: 1 },
    },
    3,
  );
  source
    .prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='plans'")
    .run(CONTEXTUAL_VERIFIER);
  const read = (db: Db) => {
    const reader = new KnowledgeReferenceReader(db);
    return [reader.reference(field), ...reader.claimReferences("plans", ["printing"])];
  };
  expect(read(before).map((ref) => ref.verified)).toEqual([true, true]);
  updateOpenLoop(before, "task", { state: "done" }, 4);
  expect(read(before).map((ref) => ref.stale)).toEqual([true, true]);
  reconcile();
  const restored = result();
  try {
    const after = restored as unknown as Db;
    expect(read(after).map((ref) => ref.stale)).toEqual([true, true]);
    expect(read(after).map((ref) => ref.verified)).toEqual([false, false]);
    expect(advanceKnowledgeOwnerSync(after, 10, 5).updatedNodeIds).toEqual(["task"]);
    expect(read(after)).toMatchObject([{ text: '"done"', verified: true }, { verified: false }]);
  } finally {
    restored.close();
  }
});

test("a pending source review keeps observations out of the brief with or without a mirror", () => {
  const before = source as unknown as Db;
  const cited = { createdByRun: "run", summary: "Set up the booth", citations: ["doc-invented"] };
  createObservation(before, { ...cited, id: "mirrored" }, 1);
  expect(advanceKnowledgeOwnerSync(before, 10, 2).updatedNodeIds).toEqual(["mirrored"]);
  createObservation(before, { ...cited, id: "notice" }, 3);
  createObservation(
    before,
    { id: "personal", createdByRun: "run", summary: "Bring lunch", userAuthored: true },
    3,
  );
  const ids = ["mirrored", "notice", "personal"];
  expect(currentMorningObservationIds(before, ids, 4)).toEqual(new Set(ids));
  expect(deleteDocumentsByIds(before, ["doc-invented"])).toEqual(["doc-invented"]);
  expect(source.prepare("SELECT 1 FROM observation_citations").get()).toBeUndefined();
  expect(getKnowledgeNode(before, "notice")).toBeNull();
  expect(currentMorningObservationIds(before, ids, 5)).toEqual(new Set(["personal"]));
  reconcile();
  const restored = result();
  try {
    const after = restored as unknown as Db;
    expect(getKnowledgeNode(after, "notice")).toBeNull();
    expect(currentMorningObservationIds(after, ids, 6)).toEqual(new Set(["personal"]));
    expect(advanceKnowledgeOwnerSync(after, 10, 7).updatedNodeIds.sort()).toEqual([
      "mirrored",
      "notice",
    ]);
    for (const id of ["mirrored", "notice"])
      expect(getKnowledgeNode(after, id)?.validity).toBe("stale");
    expect(currentMorningObservationIds(after, ids, 8)).toEqual(new Set(["personal"]));
  } finally {
    restored.close();
  }
});

test("retirement before the first knowledge sync survives restore", () => {
  const before = source as unknown as Db;
  for (const id of ["late", "earlier", "erased", "active"])
    createOpenLoop(
      before,
      {
        id,
        createdByRun: "run",
        title: "Count the portfolios",
        confidence: 0.9,
        importance: 0.3,
      },
      1,
    );
  for (const id of ["late", "earlier", "erased"])
    deleteOpenLoop(before, id, { retire: true, now: 2 });
  source.exec(`
    INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES ('erased',3);
    UPDATE knowledge_owner_changes SET operation='delete' WHERE owner_id='earlier';
  `);
  expect(getKnowledgeNode(before, "late")).toBeNull();
  reconcile();
  const restored = result();
  try {
    const after = restored as unknown as Db;
    expect(restored.prepare("SELECT owner_id FROM knowledge_owner_changes").pluck().all()).toEqual([
      "late",
    ]);
    expect(advanceKnowledgeOwnerSync(after, 10, 4).pending).toBe(false);
    expect(getKnowledgeNode(after, "late")?.canonicalFields.state).toBe("retired");
    expect(selectLegacyOwnerPage(after, "loop", "", 10, 4).ids).toEqual(["active"]);
    for (const id of ["earlier", "erased"]) expect(getKnowledgeNode(after, id)).toBeNull();
  } finally {
    restored.close();
  }
});

test("only matching, readable owners regain checks, without replaying a foreign deletion", () => {
  const before = source as unknown as Db;
  const note = {
    createdByRun: "run",
    claimType: "topic",
    claimText: "Exhibit materials",
    evidenceDocId: "doc-invented",
    evidenceQuote: "Invented private content",
    confidence: 0.7,
    claimBasis: "quoted" as const,
  };
  createDocAnnotation(before, { ...note, id: "note", docId: "doc-invented" }, 1);
  createPersonAnnotation(before, { ...note, id: "profile", personId: "person" }, 1);
  for (const id of ["archived", "keep", "hidden", "other"])
    createOpenLoop(
      before,
      { id, createdByRun: "run", title: "Pack exhibits", confidence: 0.8, importance: 0.5 },
      1,
    );
  expect(advanceKnowledgeOwnerSync(before, 10, 2).pending).toBe(false);
  deleteOpenLoop(before, "archived", { retire: true, now: 3 });
  source.exec(`
    UPDATE doc_annotations SET confidence=0.6;
    UPDATE person_annotations SET confidence=0.6;
    INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES ('hidden',3);
    INSERT INTO knowledge_owner_changes(kind,owner_id,operation,changed_at) VALUES
      ('loop','keep','delete',3), ('loop','hidden','review',3), ('loop','other','unsupported',3),
      ('loop','missing','review',3), ('observation','other','review',3),
      ('unknown','keep','update',3);
    UPDATE knowledge_owner_changes SET changed_at=-1,seq=seq+100;
    INSERT INTO knowledge_owner_write_guard VALUES('loop','keep');
  `);
  reconcile();
  const restored = result();
  try {
    const after = restored as unknown as Db;
    expect(
      restored
        .prepare("SELECT owner_id FROM knowledge_owner_changes ORDER BY owner_id")
        .pluck()
        .all(),
    ).toEqual(["archived", "note", "profile"]);
    expect(
      restored
        .prepare("SELECT 1 FROM knowledge_owner_changes WHERE changed_at=-1 OR seq>=100")
        .get(),
    ).toBeUndefined();
    expect(restored.prepare("SELECT 1 FROM knowledge_owner_write_guard").get()).toBeUndefined();
    expect(getKnowledgeNode(after, "keep")?.validity).toBe("current");
    expect(getKnowledgeNode(after, "hidden")).toBeNull();
    expect(advanceKnowledgeOwnerSync(after, 10, 4)).toMatchObject({
      pending: false,
      deletedNodeIds: [],
    });
    expect(getKnowledgeNode(after, "archived")?.canonicalFields.state).toBe("retired");
    for (const id of ["note", "profile"])
      expect(getKnowledgeNode(after, id)?.canonicalFields.confidence).toBe(0.6);
    expect(getKnowledgeNode(after, "keep")?.validity).toBe("current");
  } finally {
    restored.close();
  }
});

test.each(["older", "unknown-column"])(
  "restores only the known prior annotation schema (%s)",
  (mode) => {
    source.exec(
      "INSERT INTO doc_annotations(id,doc_id,claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at,verification_state) VALUES('old-note','doc-invented','topic','Lanterns','doc-invented','Lanterns',0.5,'test',1,'verified')",
    );
    source.exec("DELETE FROM applied_migrations WHERE key='2026-12-30-annotation-receipts'");
    for (const table of ["doc_annotations", "person_annotations"])
      source.exec(`ALTER TABLE ${table} DROP COLUMN verification_receipt`);
    if (mode === "unknown-column") {
      source.exec("ALTER TABLE doc_annotations ADD COLUMN unexpected TEXT");
      expect(refused(closeFixtureInputs())).toBe("schema-version");
      expect(existsSync(join(dir, "destination.db"))).toBe(false);
      return;
    }
    reconcile();
    const restored = result();
    try {
      expect(
        restored
          .prepare(
            "SELECT claim_text,verification_receipt FROM doc_annotations WHERE id='old-note'",
          )
          .get(),
      ).toEqual({ claim_text: "Lanterns", verification_receipt: null });
    } finally {
      restored.close();
    }
  },
);

test("a backup before the Brain indexes and delivery ledger keeps history without manufacturing proof", () => {
  source.exec(`
   ${removeCueTables}
   ${removeRootChanges}
   DROP TABLE morning_brief_deliveries;
   ALTER TABLE doc_annotations DROP COLUMN verification_receipt;
   ALTER TABLE person_annotations DROP COLUMN verification_receipt;
   ALTER TABLE observation_citations DROP COLUMN source_generation;
   ALTER TABLE observations DROP COLUMN temporal_pair_json;
   DELETE FROM applied_migrations WHERE key IN (
     '2026-12-28-knowledge-source-support','2026-12-28-knowledge-active-deadlines',
     '2026-12-29-knowledge-brief-pages','2026-12-29-knowledge-brief-slots','2026-12-29-knowledge-root-changes',
     '2026-12-30-knowledge-pending-owner','2026-12-30-observation-source-generation',
     '2026-12-30-morning-delivery','2026-12-30-observation-temporal-pair',
     '2026-12-30-knowledge-quote-positions','2026-12-30-knowledge-nested-claims',
     '2026-12-30-annotation-receipts'
   );
   INSERT INTO observations(id,created_by_run,summary,why,user_authored,claims_json,state,created_at,updated_at)
     VALUES('seen','study','Materials for the booth','',0,'[]','live',1,1);
   INSERT INTO observation_citations (observation_id,position,doc_id) VALUES ('seen',0,'doc-invented');
 `);
  removeCueMigrationStamps();
  const options = closeFixtureInputs();
  expect(inspectRestoredMainDatabase(options)).toMatchObject({ documents: 1 });
  reconcileFixture(options);
  const db = result();
  try {
    expect(db.prepare("SELECT * FROM morning_brief_deliveries").all()).toEqual([]);
    expect(
      db
        .prepare(
          `SELECT o.summary, o.temporal_pair_json, c.doc_id, c.source_generation FROM
    observations o JOIN observation_citations c ON o.id=c.observation_id WHERE o.id='seen'`,
        )
        .get(),
    ).toEqual({
      summary: "Materials for the booth",
      temporal_pair_json: null,
      doc_id: "doc-invented",
      source_generation: null,
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
test.each([
  ["ledger", "DROP TABLE morning_brief_deliveries"],
  ["citation", "ALTER TABLE observation_citations DROP COLUMN source_generation"],
  ["timing", "ALTER TABLE observations DROP COLUMN temporal_pair_json"],
  ["document receipt", "ALTER TABLE doc_annotations DROP COLUMN verification_receipt"],
  ["person receipt", "ALTER TABLE person_annotations DROP COLUMN verification_receipt"],
])("preview and restore reject a stamped backup missing the %s extension", (_, sql) => {
  source.exec(sql);
  const input = closeFixtureInputs();
  expect(() => inspectRestoredMainDatabase(input)).toThrow("schema is incomplete");
  expect(refused(input)).toBe("incomplete-schema");
  expect(existsSync(input.destinationPath)).toBe(false);
});
test("a receiving library missing a stamped ledger still reports damage", () => {
  target.exec("DROP TABLE morning_brief_deliveries");
  const input = closeFixtureInputs();
  expect(refused(input)).toBe("library-damaged");
  expect(existsSync(input.destinationPath)).toBe(false);
});
test.each(["library", "backup"] as const)(
  "an older receiving library never cedes its devices to the backup (%s authority)",
  (authority) => {
    target.exec(
      "DELETE FROM applied_migrations WHERE key='2026-12-30-morning-delivery'; DROP TABLE morning_brief_deliveries",
    );
    const input = closeFixtureInputs();
    const before = readFileSync(input.targetPath);
    expect(refused({ ...input, authority })).toBe("schema-version");
    expect(existsSync(input.destinationPath)).toBe(false);
    expect(readFileSync(input.targetPath)).toEqual(before);
  },
);
