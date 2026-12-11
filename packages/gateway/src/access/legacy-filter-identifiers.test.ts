// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setLabFlag } from "../lab/store.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import {
  sourceFilterPreviewBody,
  sourceFilterUncheckedBody,
} from "../http/schemas/source-filters.js";
import { lookupPrincipalAccessToken } from "./store-credentials.js";
import { hashSecret } from "./store-helpers.js";
import {
  createCorpusAuthorization,
  parseCorpusAuthorization,
  serializeCorpusAuthorization,
} from "./corpus-authorization.js";
import { documentAccessGrant } from "./document-inclusion.js";
import { decideDocumentAccess } from "./filter-decision.js";
import { readUncheckedFilterRecords } from "./filter-unchecked.js";
import { settleFilterValues } from "./filter-values.js";
import {
  LEDGER_PROFILE,
  insertDocument,
  openFilterFixture,
  publishProfile,
  type FilterFixture,
} from "./filter-test-utils.js";
import { sourceFilterSchema } from "./scope-policy.js";
import { withScopePolicyMutation } from "./scope-storage-floor.js";
import { readDocumentAccessAudit, readSourceFilterPreview } from "./source-filter-editor.js";
import { createAccessLevel, updateAccessLevel } from "./store-levels.js";
import { createGrantOnLevel } from "./store-level-writes.js";
import { listAccessOverview } from "./store-management.js";
import { getGrantCapabilities, getLevelCapabilities } from "./store-rules.js";
import type { SourceFilter } from "@omnesis/types";

const SOURCE = "ledger:legacy";
const SIBLING = "ledger:sibling";
const NOW = 1_800_000_000_000;
let fixture: FilterFixture;
beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  fixture = openFilterFixture();
  const db = fixture.db;
  setLabFlag(db, "sourceFilters", true);
  const device = createDevice(db, { name: "Fictional collector", kind: "collector" });
  for (const id of [SOURCE, SIBLING]) {
    db.prepare(
      "INSERT INTO sources (id, type, account_id, device_id, created_at, updated_at) VALUES (?, 'ledger', ?, ?, 1, 1)",
    ).run(id, id.split(":")[1], device.id);
    db.prepare(
      "INSERT INTO sync_state (source_id, device_id, source_version, last_synced_at) VALUES (?, '', 5, '2027-01-01T00:00:00.000Z')",
    ).run(id);
    db.prepare(
      `INSERT INTO source_inventories (id, source_id, cursor_row, started_at, first_received_at, observed_at, completed_at, min_source_version, full_read_at)
      VALUES (?, ?, '', '2027-01-01T00:00:00.000Z', 1, 1, 1, 5, 1)`,
    ).run(`inventory-${id}`, id);
    insertDocument(db, {
      id: `document-${id}`,
      sourceId: id,
      version: 5,
      metadata: { people: [{ role: "sender", emails: ["visible@example.org"] }], extra: {} },
    });
  }
  publishProfile(db, "ledger", 5, LEDGER_PROFILE);
});
afterEach(() => {
  fixture.close();
  vi.unstubAllEnvs();
});

function filter(value: string): SourceFilter {
  return {
    sourceId: SOURCE,
    audience: { accessLevel: "new", capability: "direct" },
    rules: [
      {
        action: "hide",
        match: [
          {
            capability: "person",
            label: "Legacy contact",
            identifiers: [{ type: "email", value }],
          },
        ],
      },
    ],
    otherwise: "share",
  };
}

test.each(["%20legacy@example.org", "legacy%0a@example.org"])(
  "retains legacy %j for owner repair and denies only its source",
  (value) => {
    const db = fixture.db;
    const created = createAccessLevel(
      db,
      {
        name: "Fictional helper",
        rules: [
          {
            capability: "direct",
            sources: { mode: "all", sourceIds: [] },
            scopePolicies: [filter("hidden@example.org")],
          },
        ],
        actorTokenId: "owner",
      },
      NOW,
    );
    if (!created.ok) throw new Error(created.error);
    const levelId = created.value.id;
    const legacy = {
      ...filter(value),
      audience: { accessLevel: levelId, capability: "direct" as const },
    };
    // This is the exact persisted form emitted by the older identifier reader.
    withScopePolicyMutation(db, "level", levelId, () =>
      db
        .prepare(
          "UPDATE access_scope_capabilities SET policies = ? WHERE owner_kind = 'level' AND owner_id = ?",
        )
        .run(JSON.stringify([{ ...legacy, minimumProtocol: 1 }]), levelId),
    );
    db.prepare(
      "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES ('fixture-principal', 'Fictional client', 'interactive', ?, ?)",
    ).run(NOW, NOW);
    const grant = createGrantOnLevel(
      db,
      "fixture-principal",
      "Fictional grant",
      levelId,
      null,
      NOW,
    );
    db.prepare(
      `INSERT INTO principal_credentials (id, grant_id, oauth_client_id, kind, status, label, created_at)
      VALUES ('legacy-credential', ?, 'fictional-client', 'interactive', 'active', 'Legacy fixture', ?)`,
    ).run(grant.id, NOW);
    db.prepare(
      `INSERT INTO oauth_access_tokens (id, credential_id, token_hash, audience, scope, grant_revision, created_at, expires_at)
      SELECT 'legacy-token', 'legacy-credential', ?, 'https://example.org/mcp', 'omnesis:access', revision, ?, ?
      FROM access_grants WHERE id = ?`,
    ).run(hashSecret("fictional-legacy-token"), NOW, NOW + 10000, grant.id);
    expect(
      lookupPrincipalAccessToken(db, "fictional-legacy-token", "https://example.org/mcp", NOW + 1)
        ?.capabilities[0]?.scopePolicies,
    ).toEqual([legacy]);
    expect(getLevelCapabilities(db, levelId)[0]?.scopePolicies).toEqual([legacy]);
    expect(
      listAccessOverview(db, NOW).levels.find((level) => level.id === levelId)?.rules[0]
        ?.scopePolicies,
    ).toEqual([legacy]);
    const authorization = () =>
      createCorpusAuthorization(
        {
          principalId: "fixture-principal",
          grantId: grant.id,
          grantRevision: 1,
          credentialId: "fixture-credential",
          accessTokenId: "fixture-token",
        },
        getGrantCapabilities(db, grant.id),
        "direct",
      )!;
    const scope = authorization();
    expect(parseCorpusAuthorization(serializeCorpusAuthorization(scope)).scopePolicies).toEqual([
      legacy,
    ]);
    expect(parseCorpusAuthorization(serializeCorpusAuthorization(scope)).digest).toBe(scope.digest);
    const readable = (sourceId: string) =>
      decideDocumentAccess(db, documentAccessGrant(db, authorization()), `document-${sourceId}`)
        .readable;
    expect(readable(SOURCE)).toBe(false);
    expect(readable(SIBLING)).toBe(true);
    expect(
      readDocumentAccessAudit(db, `document-${SOURCE}`, NOW)?.levels.find(
        (level) => level.id === levelId,
      )?.direct.readable,
    ).toBe(false);
    expect(sourceFilterPreviewBody.safeParse({ policy: legacy }).success).toBe(true);
    expect(sourceFilterUncheckedBody.safeParse({ policy: legacy }).success).toBe(true);
    for (const materialized of [false, true]) {
      if (materialized) settleFilterValues(db);
      const preview = readSourceFilterPreview(db, SOURCE, legacy);
      expect(preview).toMatchObject({
        ok: true,
        value: {
          needsRepair: true,
          visible: 0,
          hidden: 1,
          unmatched: 1,
          items: [
            {
              ref: legacy.rules[0].match[0],
              label: "Legacy contact",
              count: 0,
              unreadableIdentifiers: [value],
            },
          ],
        },
      });
      expect(readUncheckedFilterRecords(db, SOURCE, { policy: legacy })).toMatchObject({
        ok: true,
        value: { items: [{ id: `document-${SOURCE}`, reason: "unknown" }] },
      });
    }
    expect(sourceFilterSchema.safeParse(legacy).success).toBe(false);
    const current = listAccessOverview(db, NOW).levels.find((level) => level.id === levelId)!;
    const rule = {
      capability: "direct" as const,
      sources: { mode: "all" as const, sourceIds: [] },
      filterRevision: current.rules[0]!.filterRevision,
      scopePolicies: [legacy],
    };
    expect(
      updateAccessLevel(
        db,
        { levelId, expectedRevision: current.revision, rules: [rule], actorTokenId: "owner" },
        NOW + 1,
      ),
    ).toEqual({ ok: false, error: "invalid-selection" });
    expect(getLevelCapabilities(db, levelId)[0]?.scopePolicies).toEqual([legacy]);
    const repaired = { ...filter("hidden@example.org"), audience: legacy.audience };
    const saved = updateAccessLevel(
      db,
      {
        levelId,
        expectedRevision: current.revision,
        rules: [{ ...rule, scopePolicies: [repaired] }],
        actorTokenId: "owner",
      },
      NOW + 2,
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error(saved.error);
    expect(readable(SOURCE)).toBe(true);
    expect(readable(SIBLING)).toBe(true);
    const removed = updateAccessLevel(
      db,
      {
        levelId,
        expectedRevision: saved.value.revision,
        rules: [
          { ...rule, filterRevision: saved.value.rules[0]!.filterRevision, scopePolicies: [] },
        ],
        actorTokenId: "owner",
      },
      NOW + 3,
    );
    expect(removed.ok).toBe(true);
    expect(getLevelCapabilities(db, levelId)[0]?.scopePolicies).toEqual([]);
  },
);
