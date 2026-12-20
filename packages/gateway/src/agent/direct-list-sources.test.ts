// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createCorpusAuthorization } from "../access/corpus-authorization.js";
import {
  hide,
  insertDocument,
  person,
  LEDGER_PROFILE,
  publishProfile,
} from "../access/filter-test-utils.js";
import { refreshSourceStatsRow } from "../data/repositories/SourceStatsRepository.js";
import { runSchemaSetup } from "../data/schema.js";
import { directSourceCoverage } from "./direct-list-sources.js";
import type { AccessGrantCapability } from "../access/types.js";
import type { Db } from "../data/types.js";

const DEVICE = "00000000-0000-4000-8000-000000000001";
const LEDGER = "ledger:northstar";
const NOTES = "notes:beta";
const IDENTITY = {
  principalId: "principal-1",
  grantId: "grant-1",
  grantRevision: 1,
  credentialId: "credential-1",
  accessTokenId: "token-1",
};

function direct(extra: Partial<AccessGrantCapability> = {}): AccessGrantCapability {
  return {
    capability: "direct",
    sourceMode: "allowlist",
    sourceIds: [LEDGER, NOTES],
    releaseMode: null,
    policyFamilyId: null,
    policyRevision: null,
    privacyPolicy: null,
    watches: "off" as const,
    agentAppApprovals: { cards: true, terminal: false, show: "answer" as const },
    ...extra,
  };
}

describe("directSourceCoverage", () => {
  let db: Db;

  beforeEach(() => {
    db = new Database(":memory:") as unknown as Db;
    db.pragma("foreign_keys = ON");
    runSchemaSetup(db);
    db.prepare(
      "INSERT INTO devices (id, name, kind, paired_at) VALUES (?, 'Fictional desktop', 'desktop', 1)",
    ).run(DEVICE);
    for (const id of [LEDGER, NOTES]) {
      db.prepare(
        `INSERT INTO sources (id, type, account_id, device_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, 1)`,
      ).run(id, id.split(":")[0], id.split(":")[1], DEVICE);
      for (const n of [1, 2]) {
        insertDocument(db, {
          id: `${id}-${n}`,
          sourceId: id,
          metadata: { documentType: "entry", extra: {} },
          updatedAt: `2027-03-0${n}T09:00:00.000Z`,
        });
      }
      refreshSourceStatsRow(db, id);
    }
  });

  afterEach(() => db.close());

  function listed(capability: AccessGrantCapability) {
    const authorization = createCorpusAuthorization(IDENTITY, [capability], "direct");
    if (!authorization) throw new Error("expected a Direct authorization");
    return Object.fromEntries(
      directSourceCoverage(db, undefined, authorization).map((source) => [source.sourceId, source]),
    );
  }

  it("counts a whole source the connection reads", () => {
    expect(listed(direct())[LEDGER]).toMatchObject({ documentCount: 2 });
  });

  it("counts the intersection of multiple policies on the same source", () => {
    publishProfile(db, "ledger", 3, LEDGER_PROFILE);
    for (const [number, email] of [
      [1, "maya@example.org"],
      [2, "jamie@example.org"],
    ] as const)
      db.prepare("UPDATE documents SET metadata = ? WHERE id = ?").run(
        JSON.stringify({
          documentType: "entry",
          people: [{ role: "sender", emails: [email] }],
          extra: {},
        }),
        `${LEDGER}-${number}`,
      );
    const maya = hide(LEDGER, [person("Maya", ["email", "maya@example.org"])]);
    const jamie = hide(LEDGER, [person("Jamie", ["email", "jamie@example.org"])]);
    expect(
      listed(direct({ filterRevision: 1, scopePolicies: [maya] }))[LEDGER]?.documentCount,
    ).toBe(1);
    expect(
      listed(direct({ filterRevision: 1, scopePolicies: [jamie] }))[LEDGER]?.documentCount,
    ).toBe(1);
    expect(
      listed(direct({ filterRevision: 1, scopePolicies: [maya, jamie] }))[LEDGER],
    ).toMatchObject({
      documentCount: 0,
      earliestSourceDate: null,
      latestSourceDate: null,
    });
  });

  it("counts only readable items and withholds dates for a filtered account", () => {
    publishProfile(db, "ledger", 3, LEDGER_PROFILE);
    db.prepare("UPDATE documents SET metadata = ? WHERE id = ?").run(
      JSON.stringify({
        documentType: "entry",
        people: [{ role: "sender", emails: ["maya@example.org"], name: "Maya" }],
        extra: {},
      }),
      `${LEDGER}-1`,
    );
    db.prepare("UPDATE documents SET metadata = ? WHERE id = ?").run(
      JSON.stringify({
        documentType: "entry",
        people: [{ role: "sender", emails: ["jamie@example.org"], name: "Jamie" }],
        extra: {},
      }),
      `${LEDGER}-2`,
    );
    const sources = listed(
      direct({
        filterRevision: 1,
        scopePolicies: [hide(LEDGER, [person("Maya", ["email", "maya@example.org"])])],
      }),
    );
    expect(sources[LEDGER]).toMatchObject({
      documentCount: 1,
      earliestSourceDate: null,
      latestSourceDate: null,
    });
    expect(sources[NOTES]).toMatchObject({ documentCount: 2 });
  });
});
