// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** One historical runtime per process; the parent keeps synthetic secrets off disk. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { seedAuxiliaryState, verifyAuxiliaryState } from "./auxiliary-state.mjs";
import {
  assertPreservedRows,
  databaseRows,
  databaseColumns,
  legacyWriteShapeRisks,
  ordinaryTables,
  readTable,
} from "./state-snapshot.mjs";

const RESOURCE = "https://gateway.example.org/mcp";
const FORGOTTEN_EXTERNAL_ID = "upgrade-forgotten-sentinel";
const PRESERVED = [
  "devices",
  "tokens",
  "sources",
  "source_devices",
  "source_wipe_epoch",
  "sync_state",
  "documents",
  "removed_documents",
  "people",
  "person_aliases",
  "person_alias_assertions",
  "document_people",
  "note_entries",
  "access_principals",
  "access_levels",
  "access_level_capabilities",
  "access_grants",
  "access_grant_capabilities",
  "principal_credentials",
  "oauth_clients",
  "oauth_access_tokens",
  "oauth_refresh_tokens",
];

async function modules(checkout) {
  const load = (path) => import(pathToFileURL(join(checkout, "packages/gateway/src", path)).href);
  const [db, devices, sources, docs, people, tokens, access, flow, notes, migrations] =
    await Promise.all([
      load("db.ts"),
      load("data/repositories/DeviceRepository.ts"),
      load("data/repositories/SourceRepository.ts"),
      load("data/repositories/DocumentRepository.ts"),
      load("domain/PeopleResolutionService.ts"),
      load("data/repositories/TokenRepository.ts"),
      load("access/store.ts"),
      load("access/test-utils.ts"),
      load("sources/omnesis-notes/storage.ts"),
      load("data/migrations.ts"),
    ]);
  return {
    ...db,
    ...devices,
    ...sources,
    ...docs,
    ...people,
    ...tokens,
    ...access,
    ...flow,
    ...notes,
    migrations,
  };
}

function integrity(db) {
  assert.equal(
    db.pragma("integrity_check", { simple: true }),
    "ok",
    "SQLite integrity check failed",
  );
  assert.deepEqual(db.pragma("foreign_key_check"), [], "SQLite foreign-key check failed");
}

function document(sourceId, content = "An invented archive entry to preserve across upgrades.") {
  return {
    providerId: "maildir",
    sourceId,
    externalId: "upgrade-sentinel",
    title: "Upgrade sentinel",
    content,
    contentHash: content,
    metadata: {},
    sourceCreatedAt: "2030-01-02T09:00:00.000Z",
    sourceUpdatedAt: "2030-01-02T09:00:00.000Z",
  };
}

function accessShape(info) {
  assert.ok(info, "Existing OAuth access token no longer authenticates");
  return {
    principalId: info.principalId,
    grantId: info.grantId,
    credentialId: info.credentialId,
    capabilities: info.capabilities.map(({ capability, sourceMode, sourceIds }) => ({
      capability,
      sourceMode,
      sourceIds,
    })),
  };
}

async function seed(checkout, output, { encrypted = false } = {}) {
  const m = await modules(checkout);
  const encryptionKey = encrypted ? randomBytes(32) : undefined;
  const auxiliary = await seedAuxiliaryState(checkout, output, encryptionKey?.toString("hex"));
  const db = m.createDatabase(join(output, "gateway.db"), { encryptionKey });
  try {
    const at = Date.UTC(2030, 0, 2, 9);
    const collector = m.createDevice(db, { name: "Upgrade fixture collector", kind: "collector" });
    const sibling = m.createDevice(db, { name: "Upgrade fixture sibling", kind: "collector" });
    const deviceToken = m.createToken(db, collector.id, ["read", "write"], "Upgrade fixture token");
    const source = m.createSource(db, {
      type: "maildir",
      accountId: "upgrade-fixture",
      deviceId: collector.id,
      multiDeviceMode: "replicated",
    });
    assert.equal(m.addSourceMember(db, source.id, sibling.id), true);
    m.createSource(db, { type: "maildir", accountId: "hidden-fixture", deviceId: collector.id });
    const epochs = {};
    for (const member of ["", collector.id, sibling.id]) {
      epochs[member] = m.beginSyncAttempt(db, source.id, member);
      assert.equal(
        m.setSyncState(
          db,
          source.id,
          { upgradeSentinel: true, page: 3 },
          undefined,
          undefined,
          false,
          epochs[member],
          member,
        ),
        true,
      );
    }
    m.upsertDocuments(db, m.prepareDocumentsForWrite([document(source.id)]));
    const forgotten = {
      ...document(source.id, "An invented archive item the owner chose to forget."),
      externalId: FORGOTTEN_EXTERNAL_ID,
      title: "Forgotten upgrade sentinel",
    };
    m.upsertDocuments(db, m.prepareDocumentsForWrite([forgotten]));
    assert.equal(
      m.deleteDocumentForUser(db, forgotten.providerId, source.id, forgotten.externalId).length,
      1,
      "Released code did not delete the privacy fixture",
    );
    m.upsertDocuments(db, m.prepareDocumentsForWrite([forgotten]));
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS n FROM documents WHERE external_id = ?")
        .get(FORGOTTEN_EXTERNAL_ID).n,
      0,
      "Released code did not suppress the owner's permanent deletion",
    );
    const docId = db
      .prepare("SELECT id FROM documents WHERE source_id = ? AND external_id = ?")
      .get(source.id, "upgrade-sentinel").id;
    m.resolveDocumentPeople(
      db,
      docId,
      [{ name: "Morgan Linden", emails: ["morgan.linden@example.org"], role: "sender" }],
      source.id,
      "2030-01-02T09:00:00.000Z",
    );
    assert.ok(
      db.prepare("SELECT 1 FROM document_people WHERE document_id = ?").get(docId),
      "Person fixture was not resolved by released code",
    );
    m.insertNoteEntry(db, {
      id: "upgrade-note-sentinel",
      day: "2030-01-02",
      capturedAt: "2030-01-02T09:00:00.000Z",
      updatedAt: "2030-01-02T09:00:00.000Z",
      capturedTimeZoneId: "UTC",
      capturedUtcOffsetSeconds: 0,
      receivedAt: "2030-01-02T09:00:00.000Z",
      text: "Inspect the sample archive.",
      surface: "portal",
      deviceId: null,
      latitude: null,
      longitude: null,
      placeName: null,
    });
    const level = m.createAccessLevel(
      db,
      {
        name: "Upgrade fixture restricted access",
        rules: [{ capability: "direct", sources: { mode: "allowlist", sourceIds: [source.id] } }],
        actorTokenId: "upgrade-fixture-operator",
      },
      at,
    );
    assert.equal(level.ok, true, `Access level creation failed: ${level.error}`);
    const connect = (name) =>
      m.authorizeInteractiveAccess(db, {
        selection: {
          kind: "new-connection",
          name,
          level: { kind: "existing", levelId: level.value.id, expectedLevelRevision: 1 },
        },
        resource: RESOURCE,
        scope: "omnesis:access offline_access",
        now: at + 100,
      });
    const active = connect("Upgrade fixture active agent");
    const revoked = connect("Upgrade fixture revoked agent");
    assert.equal(
      m.revokeAccessGrant(db, revoked.grantId, "upgrade-fixture-operator", at + 200),
      true,
    );
    const authority = accessShape(
      m.lookupPrincipalAccessToken(db, active.tokens.accessToken, RESOURCE, at + 300),
    );
    assert.equal(
      m.lookupPrincipalAccessToken(db, revoked.tokens.accessToken, RESOURCE, at + 300),
      null,
    );
    const before = Object.fromEntries(
      PRESERVED.map((table) => {
        const rows = readTable(db, table);
        assert.ok(rows.length > 0, `Historical seed left ${table} empty`);
        return [table, rows];
      }),
    );
    integrity(db);
    return {
      auxiliary,
      schema: db.pragma("user_version", { simple: true }),
      columns: databaseColumns(db),
      before,
      authority,
      at,
      collectorId: collector.id,
      sourceId: source.id,
      docId,
      epochs,
      private: {
        deviceToken: deviceToken.token,
        active,
        revoked,
        databaseKey: encryptionKey?.toString("hex"),
      },
    };
  } finally {
    db.close();
  }
}

async function upgrade(checkout, output, state) {
  const auxiliaryChecks = await verifyAuxiliaryState(
    checkout,
    output,
    state.auxiliary,
    state.private.databaseKey,
  );
  const m = await modules(checkout);
  const { schemaObjects } = await import(
    pathToFileURL(join(checkout, "packages/gateway/src/testing/schema-shape.ts")).href
  );
  const path = join(output, "gateway.db");
  const options = {
    encryptionKey: state.private.databaseKey
      ? Buffer.from(state.private.databaseKey, "hex")
      : undefined,
  };
  let db = m.createDatabase(path, options);
  let snapshot;
  let schema;
  let keys;
  let downgradeShapeRisks;
  try {
    integrity(db);
    downgradeShapeRisks = legacyWriteShapeRisks(state.columns, databaseColumns(db));
    const after = Object.fromEntries(
      PRESERVED.map((table) => [table, readTable(db, table, Object.keys(state.before[table][0]))]),
    );
    assertPreservedRows(state.before, after, {
      cursorVersion: m.migrations.CURSOR_COMPAT_SCHEMA_VERSION,
    });
    assert.deepEqual(
      m.lookupToken(db, state.private.deviceToken)?.deviceId,
      state.collectorId,
      "Existing collector credential stopped working",
    );
    assert.deepEqual(
      accessShape(
        m.lookupPrincipalAccessToken(
          db,
          state.private.active.tokens.accessToken,
          RESOURCE,
          state.at + 300,
        ),
      ),
      state.authority,
      "Existing OAuth authority changed",
    );
    assert.equal(
      m.lookupPrincipalAccessToken(
        db,
        state.private.revoked.tokens.accessToken,
        RESOURCE,
        state.at + 300,
      ),
      null,
      "Revoked OAuth grant became active",
    );
    const fresh = m.createDatabase(join(output, "fresh-candidate.db"), options);
    try {
      assert.deepEqual(
        schemaObjects(db),
        schemaObjects(fresh),
        "Upgraded schema differs from a fresh candidate database",
      );
    } finally {
      fresh.close();
    }
    schema = db.pragma("user_version", { simple: true });
    keys = ordinaryTables(db).includes("applied_migrations")
      ? db
          .prepare("SELECT key FROM applied_migrations ORDER BY rowid")
          .all()
          .map((row) => row.key)
      : [];
    assert.equal(schema, m.migrations.LATEST_SCHEMA_VERSION, "Schema did not reach candidate head");
    if (m.migrations.KEYED_MIGRATIONS)
      assert.deepEqual(
        keys,
        m.migrations.KEYED_MIGRATIONS.map((step) => step.key),
      );
    snapshot = { rows: databaseRows(db), shape: schemaObjects(db) };
  } finally {
    db.close();
  }
  db = m.createDatabase(path, options);
  try {
    integrity(db);
    assert.deepEqual(
      { rows: databaseRows(db), shape: schemaObjects(db) },
      snapshot,
      "Second candidate open was not idempotent",
    );
    m.upsertDocuments(
      db,
      m.prepareDocumentsForWrite([
        document(state.sourceId, "The same invented archive entry after an incremental update."),
        {
          ...document(state.sourceId, "A changed version of the deliberately forgotten item."),
          externalId: FORGOTTEN_EXTERNAL_ID,
        },
      ]),
    );
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS n FROM documents WHERE external_id = ?")
        .get(FORGOTTEN_EXTERNAL_ID).n,
      0,
      "Upgrade ingestion resurrected a user-forgotten document",
    );
    assert.equal(
      db
        .prepare("SELECT id FROM documents WHERE source_id = ? AND external_id = ?")
        .get(state.sourceId, "upgrade-sentinel").id,
      state.docId,
      "Incremental update replaced document identity",
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM documents").get().n,
      1,
      "Incremental update duplicated a document",
    );
    assert.equal(
      m.setSyncState(
        db,
        state.sourceId,
        { upgradeSentinel: true, page: 4 },
        undefined,
        undefined,
        true,
        state.epochs[state.collectorId],
        state.collectorId,
      ),
      true,
      "Previous collector epoch was invalidated by migration",
    );
    const refreshed = m.refreshPrincipalAccessToken(
      db,
      {
        clientId: state.private.active.clientId,
        refreshToken: state.private.active.tokens.refreshToken,
        resource: RESOURCE,
      },
      state.at + 400,
    );
    assert.equal(refreshed.ok, true, `Historical refresh credential refused: ${refreshed.error}`);
    assert.deepEqual(
      accessShape(
        m.lookupPrincipalAccessToken(db, refreshed.value.accessToken, RESOURCE, state.at + 401),
      ),
      state.authority,
      "Refreshed token changed existing authority",
    );
    integrity(db);
    return {
      schema,
      keys,
      checks: [
        ...auxiliaryChecks,
        "historical-row-preservation",
        "permanent-document-deletion",
        "collector-credential",
        "oauth-existing-authority",
        "revoked-grant-remains-revoked",
        "fresh-schema-equivalence",
        "sqlite-integrity",
        "restart-idempotence",
        "incremental-document-identity",
        "previous-collector-cursor-epoch",
        "oauth-refresh-authority",
      ],
      downgrade: {
        supported: false,
        structuralRisks: downgradeShapeRisks,
        reason:
          "Forward-only migrations; old runtimes cannot enforce newly introduced authority semantics. Restore a coherent pre-upgrade backup or fix forward.",
      },
    };
  } finally {
    db.close();
  }
}

const [phase, checkout, output] = process.argv.slice(2);
try {
  const rawInput = readFileSync(0, "utf8");
  const input = rawInput ? JSON.parse(rawInput) : {};
  const result =
    phase === "seed"
      ? await seed(checkout, output, input)
      : phase === "upgrade"
        ? await upgrade(checkout, output, input)
        : null;
  assert.ok(result, "Unknown state probe phase");
  writeFileSync(3, JSON.stringify(result));
} catch (error) {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
}
