// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { inspectWindowsPrivatePathSync } from "@omnesis/core";
import { afterEach, describe, expect, it } from "vitest";
import { CONTEXTUAL_VERIFIER } from "../../packages/gateway/src/brain/knowledge/claim-context.js";
import {
  knowledgeCueLookup,
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "../../packages/gateway/src/brain/knowledge/cue-index.js";
import { saveKnowledgeNode } from "../../packages/gateway/src/brain/knowledge/storage.js";
import { readQualifiedKnowledgeSupport } from "../../packages/gateway/src/brain/knowledge/qualified-support.js";
import { createBriefsStorageTables } from "../../packages/gateway/src/brain/storage/schema.js";
import { runSchemaSetup } from "../../packages/gateway/src/data/schema.js";
import { createDatabase, upsertDocuments } from "../../packages/gateway/src/db.js";
import {
  createDevice,
  getDevice,
} from "../../packages/gateway/src/data/repositories/DeviceRepository.js";
import { createToken } from "../../packages/gateway/src/data/repositories/TokenRepository.js";
import {
  deviceForgetImpact,
  sourceArchivedDevices,
} from "../../packages/gateway/src/data/repositories/DeviceRetirementRepository.js";
import { getRecentDocuments } from "../../packages/gateway/src/data/repositories/DocumentRepository.js";
import { forgetDeviceWithPermissionInvalidation } from "../../packages/gateway/src/push/mobile-permission-operations.js";
import { createSource } from "../../packages/gateway/src/data/repositories/SourceRepository.js";
import {
  bindStorageRetentionPolicy,
  readStorageSourceIncarnation,
} from "../../packages/gateway/src/storage/retention-bindings.js";
import {
  startStorageTrimJob,
  readStorageTrimPage,
  applyStorageTrimPage,
} from "../../packages/gateway/src/storage/trim-job-store.js";
import { startHistoryCleanupJob } from "../../packages/gateway/src/storage/history-cleanup-store.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/gateway/src/data/schema-version.js";
import { createTranscriptionVocabularyTables } from "../../packages/gateway/src/transcribe/vocabulary/storage.js";
import { createSourceFilterListTables } from "../../packages/gateway/src/data/repositories/SourceFilterListRepository.js";
import { createIndexDatabase } from "../../packages/gateway/src/indexer/db.js";
import {
  createLiveVoiceUsageTable,
  recordLiveVoiceUsage,
} from "../../packages/gateway/src/realtime/live-voice-usage.js";
import {
  SEEDED_STATE_MANIFEST,
  SEEDED_STATE_MARKER,
  createSeededStateArtifact,
  installSeededStateArtifact,
  readAndVerifySeededStateArtifact,
  seededStateTableSpec,
  sha256File,
} from "../seeded-state/artifact.mjs";

const temporaryDirectories = [];
const openedDatabases = [];
function openFixtureDatabase(...args) {
  const database = new Database(...args);
  openedDatabases.push(database);
  return database;
}
afterEach(() => {
  for (const database of openedDatabases.splice(0)) if (database.open) database.close();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "omnesis-seeded-state-"));
  temporaryDirectories.push(root);
  const sourcePath = join(root, "source.db");
  const seedPath = join(root, "seed.json");
  writeFileSync(seedPath, '{"universe":"fictional-minimal"}\n');
  const source = openFixtureDatabase(sourcePath);
  source.exec(`
    CREATE TABLE documents (id TEXT PRIMARY KEY, title TEXT NOT NULL);
    CREATE INDEX documents_title ON documents(title);
    CREATE TABLE future_unclassified_table (secret TEXT NOT NULL);
    CREATE TABLE tokens (id TEXT PRIMARY KEY, secret TEXT NOT NULL);
    CREATE TABLE devices (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      kind TEXT NOT NULL,
      capabilities TEXT NOT NULL DEFAULT '{}',
      paired_at INTEGER NOT NULL,
      apns_device_token TEXT,
      fcm_registration_token TEXT,
      relay_url TEXT,
      relay_credential TEXT,
      notification_delivery_health TEXT
    );
    INSERT INTO documents VALUES ('doc-1', 'Riverside planning notes');
    INSERT INTO tokens VALUES ('token-1', 'must-not-ship');
    INSERT INTO devices VALUES (
      'device-1', 'Fictional collector', 'collector', '{}', 100,
      'apns-secret', 'fcm-secret', 'https://relay.example', 'relay-secret', 'healthy'
    );
    INSERT INTO devices VALUES (
      'bootstrap-device', 'bootstrap', 'cli', '{}', 101,
      NULL, NULL, NULL, NULL, NULL
    );
    PRAGMA user_version = 17;
  `);
  source.close();
  return {
    root,
    sourcePath,
    seedPath,
    artifact: join(root, "artifact"),
    state: join(root, "state"),
  };
}

function currentSeedTables(source) {
  return source
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .pluck()
    .all()
    .map((name) =>
      seededStateTableSpec(
        name,
        source.prepare("SELECT name FROM pragma_table_info(?)").pluck().all(name),
      ),
    )
    .filter(Boolean);
}

function spec(paths, tables = ["documents"]) {
  return {
    formatVersion: 1,
    productVersion: "0.2.0",
    schemaVersion: 17,
    seed: {
      name: "fictional-minimal",
      inputs: [{ name: "universe.json", path: paths.seedPath }],
    },
    databases: [{ source: paths.sourcePath, target: "omnesis.db", tables }],
    expected: { rowCounts: { "omnesis.db": { documents: 1 } } },
  };
}

function manifestSha(paths) {
  return sha256File(join(paths.artifact, SEEDED_STATE_MANIFEST));
}

function installOptions(paths, overrides = {}) {
  return {
    expectedManifestSha256: manifestSha(paths),
    productVersion: "0.2.0",
    maxSchemaVersion: 17,
    ...overrides,
  };
}

describe("seeded-state artifacts", () => {
  it("installs a current-runtime database at its advertised schema compatibility boundary", () => {
    const paths = fixture();
    const sourcePath = join(paths.root, "current-runtime.db");
    const source = createDatabase(sourcePath);
    const schemaVersion = source.pragma("user_version", { simple: true });
    source.close();
    // The container entrypoint imports this dependency-free module from dist.
    // A migration appended without bumping it must fail before Docker boot.
    expect(schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    createSeededStateArtifact(
      {
        ...spec(paths),
        schemaVersion,
        databases: [{ source: sourcePath, target: "omnesis.db", tables: ["documents"] }],
        expected: { rowCounts: { "omnesis.db": { documents: 0 } } },
      },
      paths.artifact,
    );
    expect(
      installSeededStateArtifact(
        paths.artifact,
        paths.state,
        installOptions(paths, { maxSchemaVersion: LATEST_SCHEMA_VERSION }),
      ).installed,
    ).toBe(true);
    expect(existsSync(join(paths.state, "omnesis.db"))).toBe(true);
    const installed = createDatabase(join(paths.state, "omnesis.db"));
    try {
      expect(installed.pragma("user_version", { simple: true })).toBe(LATEST_SCHEMA_VERSION);
      expect(installed.prepare("SELECT COUNT(*) AS n FROM documents").get()).toEqual({ n: 0 });
    } finally {
      installed.close();
    }
  });

  it("preserves transcription vocabulary and its contribution ledger together", () => {
    const paths = fixture();
    const source = openFixtureDatabase(paths.sourcePath);
    createTranscriptionVocabularyTables(source);
    source.exec(`
      INSERT INTO transcription_vocabulary_terms (
        scope_kind, scope_key, term, text, document_count, benefit, base_score, last_seen
      ) VALUES ('global', '', 'quorvex', 'Quorvex', 1, 3, 2.079,
        '2026-01-01T00:00:00.000Z');
      INSERT INTO transcription_vocabulary_document_terms (
        document_id, scope_kind, scope_key, term
      ) VALUES ('doc-1', 'global', '', 'quorvex');
      INSERT INTO transcription_vocabulary_profiles VALUES ('global','',1);
      INSERT INTO transcription_vocabulary_document_profiles VALUES ('doc-1','global','');
      INSERT INTO transcription_vocabulary_spellings VALUES ('global','','quorvex','Quorvex',1,3);
      UPDATE transcription_vocabulary_terms SET recent_mass=1,evidence_count=1,
        ordinary_document_count=1,spelling_count=1;
      UPDATE transcription_vocabulary_document_terms SET observed_text='Quorvex',
        observed_at='2026-01-01T00:00:00.000Z',observed_automated=0;
      UPDATE transcription_vocabulary_refresh_state SET cursor='doc-1',done=0;
    `);
    source.close();
    const tables = [
      "transcription_vocabulary_terms",
      "transcription_vocabulary_document_terms",
      "transcription_vocabulary_state",
      "transcription_vocabulary_refresh_state",
      "transcription_vocabulary_profiles",
      "transcription_vocabulary_document_profiles",
      "transcription_vocabulary_spellings",
    ];
    createSeededStateArtifact(
      {
        ...spec(paths, tables),
        expected: {
          rowCounts: { "omnesis.db": Object.fromEntries(tables.map((table) => [table, 1])) },
        },
      },
      paths.artifact,
    );
    const output = openFixtureDatabase(join(paths.artifact, "omnesis.db"), { readonly: true });
    expect(
      output.prepare("SELECT text, document_count FROM transcription_vocabulary_terms").get(),
    ).toEqual({ text: "Quorvex", document_count: 1 });
    expect(
      output.prepare("SELECT document_id, term FROM transcription_vocabulary_document_terms").get(),
    ).toEqual({ document_id: "doc-1", term: "quorvex" });
    expect(
      output
        .prepare(
          "SELECT recent_mass,evidence_count,ordinary_document_count,spelling_count FROM transcription_vocabulary_terms",
        )
        .get(),
    ).toEqual({ recent_mass: 1, evidence_count: 1, ordinary_document_count: 1, spelling_count: 1 });
    expect(
      output
        .prepare(
          "SELECT observed_text,observed_at,observed_automated FROM transcription_vocabulary_document_terms",
        )
        .get(),
    ).toEqual({
      observed_text: "Quorvex",
      observed_at: "2026-01-01T00:00:00.000Z",
      observed_automated: 0,
    });
    expect(
      output
        .prepare(
          "SELECT wr FROM pragma_table_list WHERE name='transcription_vocabulary_document_terms'",
        )
        .get(),
    ).toEqual({ wr: 1 });
    expect(
      output.prepare("SELECT algorithm_version, phase FROM transcription_vocabulary_state").get(),
    ).toEqual({ algorithm_version: 1, phase: "ready" });
    expect(
      output.prepare("SELECT cursor,done FROM transcription_vocabulary_refresh_state").get(),
    ).toEqual({ cursor: "doc-1", done: 0 });
    expect(
      output.prepare("SELECT document_count FROM transcription_vocabulary_profiles").get(),
    ).toEqual({ document_count: 1 });
    expect(
      output.prepare("SELECT document_id FROM transcription_vocabulary_document_profiles").get(),
    ).toEqual({ document_id: "doc-1" });
    expect(
      output
        .prepare("SELECT text,document_count,benefit FROM transcription_vocabulary_spellings")
        .get(),
    ).toEqual({ text: "Quorvex", document_count: 1, benefit: 3 });
    output.close();
  });

  it("preserves published filter lists with their items and members", () => {
    const paths = fixture();
    const source = new Database(paths.sourcePath);
    createSourceFilterListTables(source);
    source.exec(`
      INSERT INTO source_filter_lists
        (source_id, field, device_id, generation, digest, item_count, published_at)
        VALUES ('filing:northstar', 'extra.groupId', '', 3, 'digest-3', 1, 1000);
      INSERT INTO source_filter_items
        (source_id, field, device_id, generation, item_id, parent_id, label)
        VALUES ('filing:northstar', 'extra.groupId', '', 3, 'g-team', NULL, 'Atlas team');
      INSERT INTO source_filter_item_members
        (source_id, field, device_id, generation, item_id, identifier_type, identifier_value)
        VALUES ('filing:northstar', 'extra.groupId', '', 3, 'g-team', 'email',
          'maya.reeves@example.com');
    `);
    source.close();
    const tables = ["source_filter_lists", "source_filter_items", "source_filter_item_members"];
    createSeededStateArtifact(
      {
        ...spec(paths, tables),
        expected: {
          rowCounts: { "omnesis.db": Object.fromEntries(tables.map((table) => [table, 1])) },
        },
      },
      paths.artifact,
    );
    const output = new Database(join(paths.artifact, "omnesis.db"), { readonly: true });
    // The join every read makes still resolves in the copy.
    expect(
      output
        .prepare(
          `SELECT l.digest, i.label, m.identifier_value AS member
             FROM source_filter_lists l
             JOIN source_filter_items i
               ON i.source_id = l.source_id AND i.field = l.field
              AND i.device_id = l.device_id AND i.generation = l.generation
             JOIN source_filter_item_members m
               ON m.source_id = i.source_id AND m.field = i.field
              AND m.device_id = i.device_id AND m.generation = i.generation
              AND m.item_id = i.item_id`,
        )
        .get(),
    ).toEqual({ digest: "digest-3", label: "Atlas team", member: "maya.reeves@example.com" });
    output.close();
  });

  it("preserves voice accounting schema without copying installation call records", () => {
    const paths = fixture();
    const source = openFixtureDatabase(paths.sourcePath);
    createLiveVoiceUsageTable(source);
    recordLiveVoiceUsage(source, {
      callId: "00000000-0000-4000-8000-000000000001",
      model: "gpt-live-1",
      seconds: 42,
      confirmed: true,
      day: "2026-01-01",
    });
    const schema = source.prepare("PRAGMA table_info(live_voice_usage)").all();
    source.close();
    createSeededStateArtifact(
      {
        ...spec(paths, ["documents", "live_voice_usage"]),
        expected: { rowCounts: { "omnesis.db": { documents: 1, live_voice_usage: 0 } } },
      },
      paths.artifact,
    );
    const output = openFixtureDatabase(join(paths.artifact, "omnesis.db"), { readonly: true });
    expect(output.prepare("SELECT COUNT(*) FROM live_voice_usage").pluck().get()).toBe(0);
    expect(output.prepare("PRAGMA table_info(live_voice_usage)").all()).toEqual(schema);
    output.close();
    const original = openFixtureDatabase(paths.sourcePath, { readonly: true });
    expect(original.prepare("SELECT seconds FROM live_voice_usage").pluck().get()).toBe(42);
    original.close();
  });

  it("preserves standalone morning brief references with their documents and sent messages", () => {
    const paths = fixture();
    const source = openFixtureDatabase(paths.sourcePath);
    createBriefsStorageTables(source);
    source.exec(`
      INSERT INTO morning_briefs(day,run_id,conversation_id,message_id,item_count,sent_at)
        VALUES ('2026-01-02','run-1','conversation-1','message-1',0,100),
               ('2026-01-03','run-2','conversation-1','message-2',0,200);
      INSERT INTO morning_brief_references(message_id,rank,document_id)
        VALUES ('message-1',1,'doc-1'), ('message-2',1,'doc-1');
    `);
    source.close();
    const tables = [
      "documents",
      "morning_briefs",
      "morning_brief_items",
      "morning_brief_references",
    ];
    createSeededStateArtifact(
      {
        ...spec(paths, tables),
        expected: {
          rowCounts: {
            "omnesis.db": {
              documents: 1,
              morning_briefs: 2,
              morning_brief_items: 0,
              morning_brief_references: 2,
            },
          },
        },
      },
      paths.artifact,
    );
    installSeededStateArtifact(paths.artifact, paths.state, installOptions(paths));
    const installed = openFixtureDatabase(join(paths.state, "omnesis.db"), { readonly: true });
    expect(
      installed
        .prepare(
          `
      SELECT b.day, b.item_count, r.rank, d.id, d.title
      FROM morning_briefs b JOIN morning_brief_references r ON r.message_id=b.message_id
      JOIN documents d ON d.id=r.document_id ORDER BY b.day,r.rank
    `,
        )
        .all(),
    ).toEqual([
      { day: "2026-01-02", item_count: 0, rank: 1, id: "doc-1", title: "Riverside planning notes" },
      { day: "2026-01-03", item_count: 0, rank: 1, id: "doc-1", title: "Riverside planning notes" },
    ]);
    installed.close();
  });

  it("classifies every table in the current gateway and index schemas", () => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-seeded-schema-"));
    temporaryDirectories.push(root);
    // The gateway's own opener: tables installed after migrations count too.
    const gateway = createDatabase(join(root, "omnesis.db"));
    const index = createIndexDatabase(join(root, "index.db"), { skipWal: true });

    for (const database of [gateway, index]) {
      const tables = database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .pluck()
        .all();
      const unclassified = tables.filter((table) => {
        const columns = database
          .prepare("SELECT name FROM pragma_table_info(?)")
          .pluck()
          .all(table);
        try {
          seededStateTableSpec(table, columns);
          return false;
        } catch {
          return true;
        }
      });
      expect(unclassified).toEqual([]);
      database.close();
    }
  });

  it("omits pending brief deliveries, source-filter authority and Answer readsets even on request", () => {
    const paths = fixture();
    const forbidden = [
      "morning_brief_deliveries",
      "access_scope_capabilities",
      "access_scope_legacy_denials",
      "access_scope_policy_sources",
      "scope_policy_mutation_context",
      "answer_task_scope",
      "answer_task_scope_documents",
    ];
    const source = new Database(paths.sourcePath);
    for (const table of forbidden) {
      source.exec(`CREATE TABLE ${table}(private_authority TEXT);`);
      source.prepare(`INSERT INTO ${table} VALUES(?)`).run("must-not-ship");
      expect(seededStateTableSpec(table, ["private_authority"])).toBeNull();
    }
    source.close();
    createSeededStateArtifact(spec(paths), paths.artifact);
    const output = new Database(join(paths.artifact, "omnesis.db"), { readonly: true });
    for (const table of forbidden) {
      expect(output.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
      expect(() =>
        createSeededStateArtifact(spec(paths, ["documents", table]), join(paths.root, table)),
      ).toThrow(/cannot be exported/);
    }
    output.close();
  });

  it("round-trips forgotten source provenance without reviving device credentials", () => {
    const paths = fixture();
    const sourcePath = join(paths.root, "retained-history.db");
    const source = createDatabase(sourcePath);
    const device = createDevice(source, { name: "Fictional retired phone", kind: "android" });
    createToken(source, device.id, ["read"]);
    const current = createDevice(source, { name: "Fictional current client", kind: "cli" });
    createToken(source, current.id, ["read"]);
    const account = createSource(source, {
      type: "fictional-activity",
      accountId: "local",
      deviceId: device.id,
      multiDeviceMode: "partitioned",
    });
    source
      .prepare(
        `
      INSERT INTO documents (id, provider_id, source_id, external_id, stream_id, title,
        content, content_hash, source_created_at, source_updated_at, ingested_at, updated_at)
      VALUES ('retained-document', 'fictional-provider', ?, 'retained-item', ?,
        'Invented activity', 'Fictional historical entry.', 'retained-hash',
        '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')
    `,
      )
      .run(account.id, device.id);
    const impact = deviceForgetImpact(source, device.id);
    expect(
      forgetDeviceWithPermissionInvalidation(source, device.id, {
        data: "keep",
        impactFingerprint: impact.fingerprint,
      }),
    ).toMatchObject({ deleted: true });
    expect(source.prepare("SELECT COUNT(*) AS n FROM tokens").get().n).toBe(1);
    const tables = currentSeedTables(source);
    expect(tables).toContain("forgotten_devices");
    expect(tables).toContain("source_device_archives");
    source.close();
    createSeededStateArtifact(
      {
        ...spec(paths),
        schemaVersion: LATEST_SCHEMA_VERSION,
        databases: [{ source: sourcePath, target: "omnesis.db", tables }],
        expected: {
          rowCounts: {
            "omnesis.db": {
              devices: 2,
              forgotten_devices: 1,
              source_device_archives: 1,
              sources: 1,
              documents: 1,
            },
          },
        },
      },
      paths.artifact,
    );
    installSeededStateArtifact(
      paths.artifact,
      paths.state,
      installOptions(paths, { maxSchemaVersion: LATEST_SCHEMA_VERSION }),
    );
    const installed = createDatabase(join(paths.state, "omnesis.db"));
    try {
      expect(installed.pragma("foreign_key_check")).toEqual([]);
      expect(getDevice(installed, device.id)).toBeNull();
      expect(installed.prepare("SELECT enabled FROM sources WHERE id = ?").get(account.id)).toEqual(
        { enabled: 0 },
      );
      expect(installed.prepare("SELECT COUNT(*) AS n FROM source_devices").get().n).toBe(0);
      expect(installed.prepare("SELECT COUNT(*) AS n FROM tokens").get().n).toBe(0);
      expect(sourceArchivedDevices(installed, account.id)).toEqual([
        {
          deviceId: device.id,
          name: device.name,
          kind: device.kind,
          forgottenAt: expect.any(Number),
        },
      ]);
      expect(getRecentDocuments(installed, account.id)[0]).toMatchObject({
        device_id: device.id,
        device_name: device.name,
        title: "Invented activity",
      });
    } finally {
      installed.close();
    }
  });

  it("copies source data without trim authority and creates fresh identities on first boot", () => {
    const paths = fixture();
    const sourcePath = join(paths.root, "storage-seed.db");
    const source = createDatabase(sourcePath);
    const device = createDevice(source, { name: "Invented seed collector", kind: "collector" });
    const account = createSource(source, {
      type: "fictional-notes",
      accountId: "seed",
      deviceId: device.id,
    });
    const incarnation = readStorageSourceIncarnation(source, account.id);
    for (const [externalId, date] of [
      ["old", "2020-01-01T00:00:00.000Z"],
      ["kept", "2026-01-01T00:00:00.000Z"],
    ]) {
      upsertDocuments(source, [
        {
          providerId: "fictional-provider",
          sourceId: account.id,
          externalId,
          title: "Invented seed entry",
          content: "Fictional reference",
          contentHash: externalId,
          metadata: {},
          sourceCreatedAt: date,
          sourceUpdatedAt: date,
        },
      ]);
    }
    bindStorageRetentionPolicy(source, {
      sourceId: account.id,
      maxAgeDays: 365,
      sourceIncarnation: incarnation,
    });
    const job = startStorageTrimJob(source, {
      sourceId: account.id,
      sourceIncarnation: incarnation,
      kind: "manual",
      before: "2023-01-01T00:00:00.000Z",
      now: Date.parse("2026-01-01T00:00:00.000Z"),
    });
    applyStorageTrimPage(source, {
      jobId: job.id,
      revision: job.revision,
      page: readStorageTrimPage(source, job),
      now: Date.parse("2026-01-01T00:00:01.000Z"),
    });
    startHistoryCleanupJob(source, {
      request: { target: "conversations", before: "2023-01-01T00:00:00.000Z" },
      now: Date.parse("2026-01-01T00:00:00.000Z"),
    });
    const operational = [
      "storage_cleanup_jobs",
      "storage_retention_bindings",
      "storage_source_incarnations",
      "storage_trim_job_cascades",
      "storage_trim_jobs",
    ];
    for (const table of operational) {
      expect(source.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n).toBe(1);
      expect(seededStateTableSpec(table, [])).toBeNull();
      expect(() =>
        createSeededStateArtifact(
          spec(paths, ["documents", table]),
          join(paths.root, `refused-${table}`),
        ),
      ).toThrow(/cannot be exported/u);
    }
    const devices = seededStateTableSpec(
      "devices",
      source.prepare("SELECT name FROM pragma_table_info('devices')").pluck().all(),
    );
    source.close();
    createSeededStateArtifact(
      {
        ...spec(paths),
        schemaVersion: LATEST_SCHEMA_VERSION,
        databases: [
          { source: sourcePath, target: "omnesis.db", tables: [devices, "sources", "documents"] },
        ],
        expected: { rowCounts: { "omnesis.db": { devices: 1, sources: 1, documents: 1 } } },
      },
      paths.artifact,
    );
    installSeededStateArtifact(
      paths.artifact,
      paths.state,
      installOptions(paths, { maxSchemaVersion: LATEST_SCHEMA_VERSION }),
    );
    const installedPath = join(paths.state, "omnesis.db");
    const installed = new Database(installedPath, { readonly: true });
    for (const table of operational)
      expect(installed.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n).toBe(0);
    installed.close();
    const booted = createDatabase(installedPath);
    try {
      expect(readStorageSourceIncarnation(booted, account.id)).toEqual(expect.any(String));
      expect(readStorageSourceIncarnation(booted, account.id)).not.toBe(incarnation);
      for (const table of operational.filter((table) => table !== "storage_source_incarnations"))
        expect(booted.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n).toBe(0);
      expect(booted.prepare("SELECT external_id FROM documents").all()).toEqual([
        { external_id: "kept" },
      ]);
    } finally {
      booted.close();
    }
  });

  it("regenerates wiki cues and preserves challenged claims without exporting routing hints", () => {
    const paths = fixture();
    const sourcePath = join(paths.root, "wiki.db");
    const source = createDatabase(sourcePath);
    const migrations = [
      "2026-12-27-knowledge-reconciliation-cues",
      "2026-12-27-knowledge-claim-routes",
      "2026-12-27-knowledge-answer-routes",
      "2026-12-28-knowledge-answer-witnesses",
      "2026-12-28-knowledge-answer-source-seeks",
      "2026-12-28-knowledge-compact-cues",
      "2026-12-29-knowledge-route-revision",
    ];
    const excluded = ["knowledge_cues", "knowledge_cue_pending", "knowledge_cue_owners"];
    const first = {
      id: "garden",
      kind: "wiki",
      title: "Walled garden",
      markdown:
        '<claim id="colour" refs="source:letter">Red gate.</claim>\n<claim id="bolt" refs="source:letter">With a latch.</claim>\n<claim id="open" refs="">When is the gate delivery?</claim>',
      expectedRevision: 0,
      inputVersions: { "source:letter": "first" },
      claims: [{ id: "open", modality: "question", epistemicStatus: "unsupported" }],
    };
    try {
      const device = createDevice(source, { name: "Fictional seed reader", kind: "collector" });
      const account = createSource(source, {
        type: "fictional-notes",
        accountId: "seed",
        deviceId: device.id,
      });
      const insert =
        source.prepare(`INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at)
        VALUES(?, 'fictional', ?, ?, 'Garden', ?, ?, '2026-01-01','2026-01-01','2026-01-01','2026-01-01')`);
      insert.run("letter", account.id, "letter", "Yellow gate with a bolt.", "first");
      insert.run("receipt", account.id, "receipt", "The gate is now green.", "last");
      saveKnowledgeNode(source, first, 90);
      saveKnowledgeNode(
        source,
        {
          ...first,
          markdown:
            '<claim id="colour" refs="source:letter">Yellow gate.</claim>\n<claim id="bolt" refs="source:letter">With a bolt.</claim>\n<claim id="open" refs="">When is the gate delivery?</claim>',
          expectedRevision: 1,
        },
        100,
      );
      source
        .prepare(
          "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE id IN ('colour','bolt')",
        )
        .run(CONTEXTUAL_VERIFIER);
      expect(readQualifiedKnowledgeSupport(source, "garden").verifiedSupport).toHaveLength(2);
      source.exec(`
        INSERT INTO knowledge_discovery_targets VALUES('receipt','last','garden',50);
        INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason,disposition,result_revision)
          VALUES('receipt','last','garden',1,'colour','linked_evidence','defer',2),
                ('receipt','last','garden',1,'bolt','linked_evidence',NULL,NULL);
        UPDATE knowledge_cue_pending SET ticket=9000;
        INSERT INTO knowledge_cue_owners VALUES(777,'garden');
        INSERT INTO knowledge_cues VALUES(zeroblob(12),777);
      `);
      expect(
        readQualifiedKnowledgeSupport(source, "garden").verifiedSupport.map((v) => v.ref),
      ).toEqual(["wiki:garden#claim:bolt"]);
      expect(source.prepare("SELECT node_id FROM knowledge_root_changes").pluck().all()).toEqual([
        "garden",
      ]);
      const tables = currentSeedTables(source);
      for (const name of excluded) {
        expect(tables).not.toContain(name);
        expect(() =>
          createSeededStateArtifact(spec(paths, [name]), join(paths.root, name)),
        ).toThrow(/must be rebuilt/);
      }
      createSeededStateArtifact(
        {
          ...spec(paths),
          schemaVersion: LATEST_SCHEMA_VERSION,
          databases: [{ source: sourcePath, target: "omnesis.db", tables }],
          expected: { rowCounts: { "omnesis.db": { knowledge_nodes: 1 } } },
        },
        paths.artifact,
      );
    } finally {
      source.close();
    }
    installSeededStateArtifact(
      paths.artifact,
      paths.state,
      installOptions(paths, { maxSchemaVersion: LATEST_SCHEMA_VERSION }),
    );
    const path = join(paths.state, "omnesis.db");
    const raw = openFixtureDatabase(path, { readonly: true });
    for (const name of excluded)
      expect(
        raw.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name),
      ).toBeUndefined();
    expect(raw.prepare("SELECT * FROM knowledge_root_changes").all()).toEqual([]);
    const stamped = (db) =>
      migrations.map((key) =>
        db.prepare("SELECT 1 FROM applied_migrations WHERE key=?").pluck().get(key),
      );
    expect(stamped(raw)).toEqual(migrations.map(() => undefined));
    raw.close();
    const installed = createDatabase(path);
    try {
      expect(stamped(installed)).toEqual(migrations.map(() => 1));
      // Both the table and its tracking trigger work for new local changes.
      installed.exec(`INSERT INTO knowledge_changes(kind,entity_id,revision,at)
        SELECT 'node_changed',id,revision,200 FROM knowledge_nodes WHERE id='garden'`);
      expect(installed.prepare("SELECT page,node_id FROM knowledge_root_changes").all()).toEqual([
        { page: 1, node_id: "garden" },
      ]);
      expect(
        installed
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type='index' AND name='knowledge_answer_routes' AND instr(sql,'node_id,claim_id,source_id,source_revision')>0",
          )
          .get(),
      ).toBeDefined();
      expect(installed.prepare("SELECT * FROM knowledge_cues").all()).toEqual([]);
      expect(installed.prepare("SELECT * FROM knowledge_cue_owners").all()).toEqual([]);
      expect(
        installed
          .prepare(
            "SELECT source_id, claim_id, node_revision, reason, disposition, basis FROM knowledge_routing_hints ORDER BY claim_id",
          )
          .all(),
      ).toEqual([
        {
          source_id: "receipt",
          claim_id: "bolt",
          node_revision: 1,
          reason: "subject_update",
          disposition: null,
          basis: null,
        },
        {
          source_id: "receipt",
          claim_id: "colour",
          node_revision: 2,
          reason: "subject_update",
          disposition: null,
          basis: null,
        },
      ]);
      expect(
        readQualifiedKnowledgeSupport(installed, "garden").verifiedSupport.map((v) => v.ref),
      ).toEqual(["wiki:garden#claim:bolt"]);
      expect(
        installed
          .prepare(
            "SELECT validity,json_extract(metadata_json,'$.nextReviewAt') due FROM knowledge_nodes WHERE id='garden'",
          )
          .get(),
      ).toEqual({ validity: "stale", due: 0 });
      const tickets = prepareKnowledgeCues(installed);
      expect(tickets.map((row) => row.id)).toEqual(["garden"]);
      expect(tickets[0].ticket).not.toBe(9000);
      expect(publishKnowledgeCues(installed, tickets)).toBe(1);
      expect(knowledgeCueLookup(installed)("delivery")).toEqual(["garden"]);
      saveKnowledgeNode(
        installed,
        {
          id: "garden",
          kind: "wiki",
          expectedRevision: 2,
          title: "Walled garden",
          markdown:
            '<claim id="colour" refs="source:letter">Yellow gate.</claim>\n<claim id="bolt" refs="source:letter">The gate has a bolt.</claim>\n<claim id="open" refs="">When is the gate delivery?</claim>',
          inputVersions: { "source:letter": "first" },
          claims: [{ id: "open", modality: "question", epistemicStatus: "unsupported" }],
        },
        200,
      );
      installed
        .prepare(
          "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE id IN ('colour','bolt')",
        )
        .run(CONTEXTUAL_VERIFIER);
      expect(
        readQualifiedKnowledgeSupport(installed, "garden").verifiedSupport.map((v) => v.ref),
      ).toEqual(["wiki:garden#claim:bolt"]);
      // Reverting both statements returns the unanswered latch challenge.
      // The colour challenge was deferred against the *result* of the edit.
      saveKnowledgeNode(installed, { ...first, expectedRevision: 3 }, 300);
      installed
        .prepare(
          "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE id IN ('colour','bolt')",
        )
        .run(CONTEXTUAL_VERIFIER);
      expect(
        readQualifiedKnowledgeSupport(installed, "garden").verifiedSupport.map((v) => v.ref),
      ).toEqual(["wiki:garden#claim:colour"]);
    } finally {
      installed.close();
    }
  });

  it("preserves pending synthesis privacy fences but clears guards and decision receipts", () => {
    const paths = fixture();
    rmSync(paths.sourcePath);
    const source = openFixtureDatabase(paths.sourcePath);
    runSchemaSetup(source);
    source.exec(`
      INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES ('deleted-source', 'old-hash', 1, 100);
      INSERT INTO knowledge_node_tombstones VALUES ('deleted-wiki', 100);
      INSERT INTO knowledge_cascade_jobs VALUES (1, 'privacy', 'source', 'deleted-source', 'old-hash', 100);
      INSERT INTO knowledge_cascade_frontier VALUES (1, 'source', 'deleted-source', '', 0);
      INSERT INTO knowledge_projection_cleanup VALUES ('mirror-document', 'deleted-wiki', 100);
      INSERT INTO knowledge_owner_write_guard VALUES ('loop', 'loop-fixture');
      INSERT INTO knowledge_owner_withdraw_guard VALUES ('annotation-fixture');
      INSERT INTO knowledge_owner_retire_guard VALUES ('loop-fixture');
      INSERT INTO knowledge_outcome_assessments VALUES ('loop-fixture','policy','fingerprint','decision',NULL,'pass',0,100);
      INSERT INTO knowledge_outcome_assessment_sources VALUES ('loop-fixture','fingerprint','source-fixture');
    `);
    const schemaVersion = source.pragma("user_version", { simple: true });
    source.close();
    const retained = [
      "knowledge_source_revisions",
      "knowledge_node_tombstones",
      "knowledge_cascade_jobs",
      "knowledge_cascade_frontier",
      "knowledge_projection_cleanup",
    ];
    const cleared = [
      "knowledge_outcome_assessments",
      "knowledge_outcome_assessment_sources",
      "knowledge_owner_write_guard",
      "knowledge_owner_withdraw_guard",
      "knowledge_owner_retire_guard",
    ];
    createSeededStateArtifact(
      {
        ...spec(paths, [...retained, ...cleared]),
        schemaVersion,
        expected: {
          rowCounts: {
            "omnesis.db": Object.fromEntries([
              ...retained.map((table) => [table, 1]),
              ...cleared.map((table) => [table, 0]),
            ]),
          },
        },
      },
      paths.artifact,
    );
    const output = openFixtureDatabase(join(paths.artifact, "omnesis.db"), { readonly: true });
    for (const table of retained)
      expect(output.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(1);
    for (const table of cleared)
      expect(output.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0);
    expect(output.prepare("SELECT deleted FROM knowledge_source_revisions").pluck().get()).toBe(1);
    output.close();
  });

  it.each(["default policy", "explicit allowlist"])(
    "retains replica replay schema but clears receipt authority with %s",
    (policy) => {
      const root = mkdtempSync(join(tmpdir(), "omnesis-seeded-replica-receipts-"));
      temporaryDirectories.push(root);
      const sourcePath = join(root, "source.db");
      const seedPath = join(root, "seed.json");
      const artifact = join(root, "artifact");
      writeFileSync(seedPath, '{"universe":"fictional-replica-receipts"}\n');
      const source = createDatabase(sourcePath);
      source
        .prepare(
          `INSERT INTO replica_snapshot_observations
        (namespace, source_id, device_id, stream_id, observation_id, observed_at, matured_keys)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "provider-fictional",
          "source-fictional",
          "device-fictional",
          "",
          "observation-fictional",
          200,
          '["retired-item-fictional"]',
        );
      const schema = source
        .prepare(
          `SELECT type, name, sql FROM sqlite_schema
        WHERE tbl_name = 'replica_snapshot_observations' AND type IN ('table', 'index')
        ORDER BY type, name`,
        )
        .all();
      const names = ["applied_migrations", "replica_snapshot_observations"];
      const tables =
        policy === "default policy" ? names.map((name) => seededStateTableSpec(name, [])) : names;
      source.close();

      const manifest = createSeededStateArtifact(
        {
          formatVersion: 1,
          productVersion: "0.8.1",
          schemaVersion: LATEST_SCHEMA_VERSION,
          seed: {
            name: "fictional-replica-receipts",
            inputs: [{ name: "seed.json", path: seedPath }],
          },
          databases: [{ source: sourcePath, target: "omnesis.db", tables }],
        },
        artifact,
      );
      const output = openFixtureDatabase(join(artifact, "omnesis.db"), { readonly: true });
      expect(
        output
          .prepare(
            `SELECT type, name, sql FROM sqlite_schema
        WHERE tbl_name = 'replica_snapshot_observations' AND type IN ('table', 'index')
        ORDER BY type, name`,
          )
          .all(),
      ).toEqual(schema);
      expect(schema.some((entry) => entry.type === "index" && entry.sql !== null)).toBe(true);
      expect(output.prepare("SELECT * FROM replica_snapshot_observations").all()).toEqual([]);
      expect(manifest.databases[0].rowCounts.replica_snapshot_observations).toBe(0);
      // The clone already records this additive migration: it cannot depend
      // on rerunning it to recreate a missing replay table or lookup index.
      expect(
        output
          .prepare("SELECT key FROM applied_migrations WHERE key = ?")
          .pluck()
          .get("2026-12-03-snapshot-membership-coverage"),
      ).toBe("2026-12-03-snapshot-membership-coverage");
      output.close();
    },
  );

  it.each(["default policy", "explicit allowlist"])(
    "retains staged membership schema without cloning inventory authority with %s",
    (policy) => {
      const root = mkdtempSync(join(tmpdir(), "omnesis-seeded-inventories-"));
      temporaryDirectories.push(root);
      const sourcePath = join(root, "source.db");
      const seedPath = join(root, "seed.json");
      const artifact = join(root, "artifact");
      writeFileSync(seedPath, '{"universe":"fictional-inventory"}\n');
      const source = createDatabase(sourcePath);
      source.exec(`INSERT INTO membership_inventory_scopes VALUES('fictional:source','generation','fingerprint','device','stage');
        INSERT INTO membership_inventory_stages(id,source_id,provider_id,device_id,generation,sealed,reconciled,updated_at) VALUES('stage','fictional:source','fictional','device','generation',1,1,1);
        INSERT INTO membership_inventory_items VALUES('stage','private-membership-id');
        INSERT INTO membership_inventory_pages(stage_id,sequence,digest) VALUES('stage',0,'receipt-digest');`);
      const names = [
        "applied_migrations",
        "membership_inventory_scopes",
        "membership_inventory_stages",
        "membership_inventory_items",
        "membership_inventory_pages",
      ];
      const schema = source
        .prepare(
          "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name LIKE 'membership_inventory_%' AND type IN ('table','index') ORDER BY type,name",
        )
        .all();
      source.close();
      const tables =
        policy === "default policy" ? names.map((name) => seededStateTableSpec(name, [])) : names;
      const manifest = createSeededStateArtifact(
        {
          formatVersion: 1,
          productVersion: "0.8.1",
          schemaVersion: LATEST_SCHEMA_VERSION,
          seed: { name: "fictional-inventory", inputs: [{ name: "seed.json", path: seedPath }] },
          databases: [{ source: sourcePath, target: "omnesis.db", tables }],
        },
        artifact,
      );
      const output = openFixtureDatabase(join(artifact, "omnesis.db"), { readonly: true });
      expect(
        output
          .prepare(
            "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name LIKE 'membership_inventory_%' AND type IN ('table','index') ORDER BY type,name",
          )
          .all(),
      ).toEqual(schema);
      expect(schema.some((entry) => entry.type === "index" && entry.sql !== null)).toBe(true);
      for (const name of names.slice(1)) {
        expect(output.prepare(`SELECT count(*) FROM ${name}`).pluck().get()).toBe(0);
        expect(manifest.databases[0].rowCounts[name]).toBe(0);
      }
      expect(
        output
          .prepare("SELECT key FROM applied_migrations WHERE key=?")
          .pluck()
          .get("2026-12-03-staged-membership-inventories"),
      ).toBe("2026-12-03-staged-membership-inventories");
      output.close();
    },
  );

  it("retains operational schemas but resets reconciliation and cleanup work", () => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-seeded-absence-"));
    temporaryDirectories.push(root);
    const sourcePath = join(root, "source.db");
    const seedPath = join(root, "seed.json");
    const artifact = join(root, "artifact");
    writeFileSync(seedPath, '{"universe":"fictional-absence"}\n');
    const source = openFixtureDatabase(sourcePath);
    runSchemaSetup(source);
    source.exec(`
      INSERT INTO documents (
        id, provider_id, source_id, external_id, title, content, content_hash,
        source_created_at, source_updated_at, ingested_at, updated_at
      ) VALUES (
        'doc-absence', 'provider-fictional', 'source-fictional', 'external-fictional',
        'Fictional absence record', 'Synthetic document body', 'hash-fictional',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
      INSERT INTO document_absences (
        document_id, provider_id, source_id, stream_id, external_id,
        generation, first_absent_at, last_absent_at, observations
      ) VALUES ('doc-absence', 'provider-fictional', 'source-fictional', '',
        'external-fictional', 2, 100, 200, 3);
      INSERT INTO document_absence_scopes (
        provider_id, source_id, stream_id, generation, revision
      ) VALUES ('provider-fictional', 'source-fictional', '', 2, 4);
      INSERT INTO document_absence_observations (
        provider_id, source_id, stream_id, observation_id, created_at
      ) VALUES ('provider-fictional', 'source-fictional', '', 'observation-fictional', 200);
      INSERT INTO snapshot_absence_cascade_outbox (
        created_at, document_ids, index_done, cognition_done
      ) VALUES (200, '["doc-absence"]', 0, 0);
      INSERT INTO snapshot_absence_deletions (
        deleted_at, provider_id, source_id, stream_id, external_ids, document_count
      ) VALUES (200, 'provider-fictional', 'source-fictional', '',
        '["external-fictional"]', 1);
      INSERT INTO source_stream_cleanups (
        source_id, device_id, generation, queued_at, attempts, last_error
      ) VALUES ('source-fictional', 'device-fictional', 3, 200, 2, 'synthetic cleanup failure');
      INSERT INTO devices (id, name, kind, paired_at)
      VALUES ('00000000-0000-4000-8000-000000000001', 'collector-fictional', 'collector', 100);
      INSERT INTO device_doctor_runs (
        device_id, run_id, state, requested_at, report_json
      ) VALUES (
        '00000000-0000-4000-8000-000000000001', 'run-fictional', 'complete', 200,
        '{"target":"collector","checks":[]}'
      );
      INSERT INTO sources (
        id, type, account_id, device_id, multi_device_mode, created_at, updated_at
      ) VALUES (
        'source-transition', 'provider-fictional', 'fictional',
        '00000000-0000-4000-8000-000000000001', 'exclusive', 100, 100
      );
      INSERT INTO source_mode_transitions (
        source_id, from_mode, to_mode, owner_device_id, prepared_at, last_error
      ) VALUES (
        'source-transition', 'exclusive', 'partitioned',
        '00000000-0000-4000-8000-000000000001', 200, 'synthetic adoption failure'
      );
      INSERT INTO source_mode_transition_publications (
        source_id, completed_at, last_error
      ) VALUES (
        'source-transition', 300, 'synthetic config publication failure'
      );
      PRAGMA user_version = 148;
    `);
    source.close();

    const absenceTables = [
      "document_absences",
      "document_absence_scopes",
      "document_absence_observations",
      "device_doctor_runs",
      "snapshot_absence_cascade_outbox",
      "snapshot_absence_deletions",
      "source_stream_cleanups",
      "source_mode_transition_publications",
      "source_mode_transitions",
    ];
    createSeededStateArtifact(
      {
        formatVersion: 1,
        productVersion: "0.2.0",
        schemaVersion: 148,
        seed: { name: "fictional-absence", inputs: [{ name: "seed.json", path: seedPath }] },
        databases: [{ source: sourcePath, target: "omnesis.db", tables: absenceTables }],
        expected: {
          rowCounts: {
            "omnesis.db": Object.fromEntries(absenceTables.map((table) => [table, 0])),
          },
        },
      },
      artifact,
    );

    const output = openFixtureDatabase(join(artifact, "omnesis.db"), { readonly: true });
    for (const table of absenceTables) {
      expect(output.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0);
    }
    expect(
      output
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'idx_%absence%' ORDER BY name",
        )
        .pluck()
        .all(),
    ).toEqual(
      [
        "idx_document_absence_observations_source_nonshared_stream",
        "idx_document_absence_observations_source_stream",
        "idx_document_absence_observations_created",
        "idx_document_absence_scopes_source_nonshared_stream",
        "idx_document_absence_scopes_source_stream",
        "idx_document_absences_source_nonshared_stream",
        "idx_document_absences_source_stream",
        "idx_document_absences_scope",
        "idx_snapshot_absence_deletions_source_nonshared_stream",
        "idx_snapshot_absence_deletions_source_stream",
        "idx_snapshot_absence_deletions_at",
      ].sort(),
    );
    expect(
      output
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'idx_source_stream_cleanups_pending'",
        )
        .pluck()
        .get(),
    ).toBe("idx_source_stream_cleanups_pending");
    output.close();
  });

  it("redacts member-local source paths while preserving membership", () => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-seeded-member-config-"));
    temporaryDirectories.push(root);
    const sourcePath = join(root, "source.db");
    const seedPath = join(root, "seed.json");
    const artifact = join(root, "artifact");
    writeFileSync(seedPath, '{"universe":"fictional-member-config"}\n');
    const source = openFixtureDatabase(sourcePath);
    runSchemaSetup(source);
    source.exec(`
      INSERT INTO devices (id, name, kind, paired_at)
      VALUES ('00000000-0000-4000-8000-000000000001', 'collector-fictional', 'collector', 100);
      INSERT INTO sources (
        id, type, account_id, device_id, multi_device_mode, created_at, updated_at
      ) VALUES (
        'claude-code:local', 'claude-code', 'local',
        '00000000-0000-4000-8000-000000000001', 'partitioned', 100, 100
      );
      INSERT INTO source_devices (
        source_id, device_id, added_at, config_override
      ) VALUES (
        'claude-code:local', '00000000-0000-4000-8000-000000000001', 100,
        '{"params":{"sessionsPath":"/tmp/fictional-origin/claude"}}'
      );
      PRAGMA user_version = 142;
    `);
    source.close();

    createSeededStateArtifact(
      {
        formatVersion: 1,
        productVersion: "0.2.0",
        schemaVersion: 142,
        seed: { name: "fictional-member-config", inputs: [{ name: "seed.json", path: seedPath }] },
        databases: [
          {
            source: sourcePath,
            target: "omnesis.db",
            tables: [
              seededStateTableSpec("source_devices", [
                "source_id",
                "device_id",
                "added_at",
                "config_override",
              ]),
            ],
          },
        ],
        expected: { rowCounts: { "omnesis.db": { source_devices: 1 } } },
      },
      artifact,
    );

    const output = openFixtureDatabase(join(artifact, "omnesis.db"), { readonly: true });
    expect(output.prepare("SELECT * FROM source_devices").get()).toEqual({
      source_id: "claude-code:local",
      device_id: "00000000-0000-4000-8000-000000000001",
      added_at: 100,
      config_override: "{}",
    });
    output.close();
    expect(
      readFileSync(join(artifact, "omnesis.db")).includes(
        Buffer.from("/tmp/fictional-origin/claude"),
      ),
    ).toBe(false);
  });

  it("classifies production tables with a default-deny export policy", () => {
    expect(seededStateTableSpec("documents", ["id", "title"])).toBe("documents");
    expect(seededStateTableSpec("chunks", ["id", "content"])).toBe("chunks");
    expect(
      seededStateTableSpec("source_devices", [
        "source_id",
        "device_id",
        "added_at",
        "config_override",
      ]),
    ).toEqual({
      name: "source_devices",
      columns: ["source_id", "device_id", "added_at"],
    });
    for (const table of [
      "document_absences",
      "document_absence_scopes",
      "document_absence_observations",
      "snapshot_absence_cascade_outbox",
      "snapshot_absence_deletions",
      "source_stream_cleanups",
      "source_mode_transition_publications",
      "source_mode_transitions",
    ]) {
      expect(seededStateTableSpec(table, [])).toBe(table);
    }
    expect(seededStateTableSpec("privacy_policy_families", ["id", "name"])).toBe(
      "privacy_policy_families",
    );
    for (const table of ["note_shares", "note_share_items", "note_share_removed"]) {
      expect(seededStateTableSpec(table, ["secret", "original", "item"])).toBeNull();
    }
    expect(seededStateTableSpec("notifications", ["id", "body"])).toBeNull();
    expect(seededStateTableSpec("reauth_reminders", ["reservation_token"])).toBeNull();
    expect(seededStateTableSpec("mobile_permission_health", ["reserved_until"])).toBeNull();
    for (const table of [
      "access_audit_events",
      "access_grant_capabilities",
      "access_grants",
      "access_level_capabilities",
      "access_levels",
      "access_principals",
      "agent_pairing_redemption_receipts",
      "pairing_redemption_receipts",
      "oauth_access_tokens",
      "oauth_authorization_requests",
      "oauth_clients",
      "oauth_execution_bindings",
      "oauth_refresh_tokens",
      "principal_credentials",
      "knowledge_decision_inputs",
      "knowledge_decision_input_subjects",
      "knowledge_decision_privacy",
    ]) {
      expect(seededStateTableSpec(table, ["secret"])).toBeNull();
    }
    for (const table of [
      "chunks_fts",
      "chunks_fts_config",
      "chunks_fts_data",
      "chunks_fts_docsize",
      "chunks_fts_idx",
      "chunks_fts_vocab",
    ]) {
      expect(seededStateTableSpec(table, [])).toBeNull();
    }
    expect(() => seededStateTableSpec("future_unclassified_table", ["secret"])).toThrow(
      /unclassified/u,
    );

    const paths = fixture();
    expect(() =>
      createSeededStateArtifact(
        spec(paths, ["documents", "future_unclassified_table"]),
        paths.artifact,
      ),
    ).toThrow(/unclassified/u);
    expect(existsSync(paths.artifact)).toBe(false);
  });

  it("omits the complete FTS5 table family and retains canonical chunks", () => {
    const paths = fixture();
    const source = openFixtureDatabase(paths.sourcePath);
    source.exec(`
      CREATE TABLE chunks (content TEXT NOT NULL, title TEXT NOT NULL);
      CREATE VIRTUAL TABLE chunks_fts USING fts5(
        content,
        title,
        content='chunks',
        content_rowid='rowid'
      );
      CREATE VIRTUAL TABLE chunks_fts_vocab USING fts5vocab(chunks_fts, 'row');
      INSERT INTO chunks VALUES ('Northstar workshop recipes', 'Workshop notes');
      INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild');
    `);
    const tables = source
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'chunks%' ORDER BY name",
      )
      .pluck()
      .all();
    source.close();

    expect(tables).toEqual([
      "chunks",
      "chunks_fts",
      "chunks_fts_config",
      "chunks_fts_data",
      "chunks_fts_docsize",
      "chunks_fts_idx",
      "chunks_fts_vocab",
    ]);
    const exportTables = tables.map((table) => seededStateTableSpec(table, [])).filter(Boolean);
    expect(exportTables).toEqual(["chunks"]);

    expect(() =>
      createSeededStateArtifact(spec(paths, ["chunks", "chunks_fts"]), paths.artifact),
    ).toThrow(/derived table must be rebuilt/u);
    expect(existsSync(paths.artifact)).toBe(false);

    const artifactSpec = spec(paths, exportTables);
    artifactSpec.expected.rowCounts["omnesis.db"] = { chunks: 1 };
    createSeededStateArtifact(artifactSpec, paths.artifact);
    const output = openFixtureDatabase(join(paths.artifact, "omnesis.db"), { readonly: true });
    expect(output.prepare("SELECT COUNT(*) FROM chunks").pluck().get()).toBe(1);
    expect(
      output.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'chunks_fts%'").pluck().all(),
    ).toEqual([]);
    output.close();
  });

  it("copies only explicitly allowlisted tables and preserves supporting schema", () => {
    const paths = fixture();
    const manifest = createSeededStateArtifact(spec(paths), paths.artifact);
    const output = openFixtureDatabase(join(paths.artifact, "omnesis.db"), { readonly: true });

    expect(manifest.databases[0].rowCounts).toEqual({ documents: 1 });
    expect(output.prepare("SELECT title FROM documents").pluck().get()).toBe(
      "Riverside planning notes",
    );
    expect(
      output.prepare("SELECT name FROM sqlite_schema WHERE type = 'index'").pluck().all(),
    ).toContain("documents_title");
    // A credential table ships its schema but never a row. The artifact records
    // the source's user_version, and a gateway restoring it runs no migrations,
    // so a missing table would stay missing and fail at the first query against
    // it. Emptiness is what protects the bearer material, not absence.
    expect(output.prepare("SELECT name FROM sqlite_schema WHERE name = 'tokens'").get()).toEqual({
      name: "tokens",
    });
    expect(output.prepare("SELECT COUNT(*) FROM tokens").pluck().get()).toBe(0);
    expect(manifest.databases[0].rowCounts.tokens).toBeUndefined();
    expect(output.pragma("user_version", { simple: true })).toBe(17);
    expect(statSync(paths.artifact).isDirectory()).toBe(true);
    if (process.platform !== "win32") expect(statSync(paths.artifact).mode & 0o777).toBe(0o755);
    expect(statSync(join(paths.artifact, SEEDED_STATE_MANIFEST)).mode & 0o222).toBe(0);
    expect(statSync(join(paths.artifact, "omnesis.db")).mode & 0o222).toBe(0);
    output.close();
  });

  it("rejects credential tables and requires safe projections for credential-bearing rows", () => {
    const forbidden = fixture();
    expect(() =>
      createSeededStateArtifact(spec(forbidden, ["documents", "tokens"]), forbidden.artifact),
    ).toThrow(/credential-bearing table/u);

    const unprojected = fixture();
    expect(() =>
      createSeededStateArtifact(spec(unprojected, ["documents", "devices"]), unprojected.artifact),
    ).toThrow(/explicit safe column projection/u);

    const projected = fixture();
    createSeededStateArtifact(
      spec(projected, [
        "documents",
        {
          name: "devices",
          columns: ["id", "name", "kind", "capabilities", "paired_at"],
        },
      ]),
      projected.artifact,
    );
    const output = openFixtureDatabase(join(projected.artifact, "omnesis.db"), { readonly: true });
    const device = output.prepare("SELECT * FROM devices").get();
    expect(output.prepare("SELECT COUNT(*) FROM devices").pluck().get()).toBe(1);
    expect(device.name).toBe("Fictional collector");
    expect(device.apns_device_token).toBeNull();
    expect(device.fcm_registration_token).toBeNull();
    expect(device.relay_credential).toBeNull();
    output.close();
  });

  it("requires an externally pinned manifest and detects database corruption", () => {
    const paths = fixture();
    createSeededStateArtifact(spec(paths), paths.artifact);
    const expectedManifest = manifestSha(paths);

    expect(() => readAndVerifySeededStateArtifact(paths.artifact, "b".repeat(64))).toThrow(
      /authenticity/u,
    );
    chmodSync(join(paths.artifact, "omnesis.db"), 0o644);
    writeFileSync(join(paths.artifact, "omnesis.db"), "corrupt");
    expect(() => readAndVerifySeededStateArtifact(paths.artifact, expectedManifest)).toThrow(
      /corruption/u,
    );
  });

  it("enforces product and forward-schema compatibility before installation", () => {
    const paths = fixture();
    createSeededStateArtifact(spec(paths), paths.artifact);

    expect(() =>
      installSeededStateArtifact(
        paths.artifact,
        paths.state,
        installOptions(paths, { productVersion: "0.3.0" }),
      ),
    ).toThrow(/product version/u);
    expect(() =>
      installSeededStateArtifact(
        paths.artifact,
        paths.state,
        installOptions(paths, { maxSchemaVersion: 16 }),
      ),
    ).toThrow(/newer/u);
  });

  it("installs privately once, is idempotent, and refuses occupied or partial state", () => {
    const paths = fixture();
    createSeededStateArtifact(spec(paths), paths.artifact);
    const options = installOptions(paths);

    expect(installSeededStateArtifact(paths.artifact, paths.state, options).installed).toBe(true);
    expect(installSeededStateArtifact(paths.artifact, paths.state, options).installed).toBe(false);
    expect(readFileSync(join(paths.state, SEEDED_STATE_MARKER), "utf8")).toBe(
      `${options.expectedManifestSha256}\n`,
    );
    if (process.platform === "win32") {
      expect(inspectWindowsPrivatePathSync(paths.state, "directory").private).toBe(true);
      expect(inspectWindowsPrivatePathSync(join(paths.state, "omnesis.db"), "file").private).toBe(
        true,
      );
      expect(
        inspectWindowsPrivatePathSync(join(paths.state, SEEDED_STATE_MARKER), "file").private,
      ).toBe(true);
    } else {
      expect(statSync(paths.state).mode & 0o777).toBe(0o700);
      expect(statSync(join(paths.state, "omnesis.db")).mode & 0o777).toBe(0o600);
    }

    const occupied = join(paths.root, "occupied");
    mkdirSync(occupied);
    writeFileSync(join(occupied, "existing"), "data");
    expect(() => installSeededStateArtifact(paths.artifact, occupied, options)).toThrow(/empty/u);

    const partial = join(paths.root, "partial");
    mkdirSync(partial);
    writeFileSync(join(partial, ".seed-install.lock"), "interrupted");
    expect(() => installSeededStateArtifact(paths.artifact, partial, options)).toThrow(
      /interrupted/u,
    );
  });

  it("rejects reserved targets, wrong schema labels, and wrong semantic counts", () => {
    const reserved = fixture();
    const reservedSpec = spec(reserved);
    reservedSpec.databases[0].target = SEEDED_STATE_MANIFEST;
    expect(() => createSeededStateArtifact(reservedSpec, reserved.artifact)).toThrow(
      /non-reserved/u,
    );

    const schema = fixture();
    const schemaSpec = spec(schema);
    schemaSpec.schemaVersion = 18;
    expect(() => createSeededStateArtifact(schemaSpec, schema.artifact)).toThrow(/schemaVersion/u);

    const count = fixture();
    const countSpec = spec(count);
    countSpec.expected.rowCounts["omnesis.db"].documents = 2;
    expect(() => createSeededStateArtifact(countSpec, count.artifact)).toThrow(/expected 2 rows/u);
  });
});
