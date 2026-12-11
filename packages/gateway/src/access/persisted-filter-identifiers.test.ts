// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { canonicalFilterIdentifier } from "@omnesis/core";
import { setLabFlag } from "../lab/store.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { refreshFilterCopyDeclarations } from "../indexer/filter-copy.js";
import { filterFieldsFor } from "./filter-fields.js";
import { compileSourceFilter, filterAllowSql, INDEX_FILTER_TABLES } from "./filter-sql.js";
import {
  LEDGER_PROFILE,
  insertDocument,
  openFilterFixture,
  publishProfile,
  syncFilterCopy,
} from "./filter-test-utils.js";
import { createAccessLevel, updateAccessLevel } from "./store-levels.js";
import { getLevelCapabilities, getGrantCapabilities } from "./store-rules.js";
import { createGrantOnLevel } from "./store-level-writes.js";
import { withScopePolicyMutation } from "./scope-storage-floor.js";
import { sourceFilterSchema, parseSourceFilter } from "./scope-policy.js";
import { filterPersonIdentifiers } from "./filter-editor-reads.js";
import { filterPeopleSpec } from "./filter-people.js";
import { countFilterVerdicts } from "./filter-value-sql.js";
import {
  filterValueDeclaration,
  filterValuesReady,
  advanceFilterValuePasses,
  settleFilterValues,
} from "./filter-values.js";
import type { SourceFilter } from "@omnesis/types";

const SOURCE = "ledger:literal-compat";

function policy(value: string, action: "hide" | "share"): SourceFilter {
  return {
    sourceId: SOURCE,
    audience: { accessLevel: "retained-level", capability: "direct" },
    rules: [
      {
        action,
        match: [
          {
            capability: "person",
            label: "Fictional literal mailbox",
            identifiers: [{ type: "email", value }],
          },
        ],
      },
    ],
    otherwise: action === "hide" ? "share" : "hide",
  };
}

test.each(["%20literal@example.org", "literal%0a@example.org"])(
  "preserves persisted literal %j on both sides of hide and share filters",
  (value) => {
    const fixture = openFilterFixture();
    try {
      const { db } = fixture;
      publishProfile(db, "ledger", 5, LEDGER_PROFILE);
      for (const [id, email] of [
        ["literal", value],
        ["other", "other@example.org"],
        ["not-decoded", "literal@example.org"],
      ]) {
        insertDocument(db, {
          id,
          sourceId: SOURCE,
          version: 5,
          metadata: { people: [{ role: "sender", emails: [email] }], extra: {} },
        });
      }
      for (const action of ["hide", "share"] as const) {
        const compiled = compileSourceFilter(policy(value, action), filterFieldsFor(db, "ledger"));
        const allow = filterAllowSql(compiled, { row: "d" });
        const rows = db
          .prepare<unknown[], { id: string }>(
            `SELECT d.id FROM documents d WHERE ${allow.sql} ORDER BY d.id`,
          )
          .all(...allow.params);
        expect(rows.map((row) => row.id)).toEqual(
          action === "hide" ? ["not-decoded", "other"] : ["literal"],
        );
        expect(compiled.unusable).toBeNull();
      }
      expect(canonicalFilterIdentifier("email", value)).toEqual({ type: "email", value });
    } finally {
      fixture.close();
    }
  },
);

test("malformed saved identifiers remain fail closed for either rule action", () => {
  const fixture = openFilterFixture();
  try {
    publishProfile(fixture.db, "ledger", 5, LEDGER_PROFILE);
    for (const action of ["hide", "share"] as const) {
      expect(
        compileSourceFilter(policy("not-a-mailbox", action), filterFieldsFor(fixture.db, "ledger"))
          .unusable,
      ).not.toBeNull();
    }
  } finally {
    fixture.close();
  }
});

test("retained rules survive an ordinary level Save while new literal authoring is refused", () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  const fixture = openFilterFixture();
  try {
    const { db } = fixture;
    setLabFlag(db, "sourceFilters", true);
    const device = createDevice(db, { name: "Fictional collector", kind: "collector" });
    db.prepare(
      "INSERT INTO sources (id, type, account_id, device_id, created_at, updated_at) VALUES (?, 'ledger', 'literal-compat', ?, 1, 1)",
    ).run(SOURCE, device.id);
    publishProfile(db, "ledger", 5, LEDGER_PROFILE);
    const fields = filterFieldsFor(db, "ledger");
    const literal = "%20literal@example.org";
    const proposed = {
      ...policy(literal, "hide"),
      audience: { accessLevel: "new", capability: "direct" as const },
    };
    const directRule = {
      capability: "direct" as const,
      sources: { mode: "all" as const, sourceIds: [] },
    };
    expect(sourceFilterSchema.safeParse(proposed).success).toBe(true);
    expect(() => parseSourceFilter(proposed, fields)).toThrow(/Enter an email/);
    expect(
      createAccessLevel(db, {
        name: "New selection",
        rules: [{ ...directRule, scopePolicies: [proposed] }],
        actorTokenId: "owner",
      }),
    ).toEqual({ ok: false, error: "invalid-selection" });
    const created = createAccessLevel(db, {
      name: "Existing selection",
      rules: [directRule],
      actorTokenId: "owner",
    });
    if (!created.ok) throw new Error(created.error);
    const levelId = created.value.id;
    const retained = {
      ...policy(literal, "hide"),
      audience: { accessLevel: levelId, capability: "direct" as const },
    };
    // The persisted protocol-1 bytes an earlier authoring reader accepted.
    withScopePolicyMutation(db, "level", levelId, () =>
      db
        .prepare(
          "INSERT INTO access_scope_capabilities (owner_kind, owner_id, capability, source_mode, source_ids, filter_revision, policies) VALUES ('level', ?, 'direct', 'all', '[]', 1, ?)",
        )
        .run(levelId, JSON.stringify([{ ...retained, minimumProtocol: 1 }])),
    );
    db.prepare(
      "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES ('literal-client', 'Fictional client', 'interactive', 1, 1)",
    ).run();
    const grant = createGrantOnLevel(
      db,
      "literal-client",
      "Fictional client access",
      levelId,
      null,
      1,
    );
    const held = getLevelCapabilities(db, levelId)[0]!;
    const reordered = {
      otherwise: retained.otherwise,
      rules: retained.rules,
      audience: retained.audience,
      sourceId: retained.sourceId,
    };
    const saved = updateAccessLevel(db, {
      levelId,
      expectedRevision: created.value.revision,
      name: "Renamed selection",
      rules: [
        { ...directRule, filterRevision: held.filterRevision, scopePolicies: [reordered] },
        { capability: "notes", sources: { mode: "all", sourceIds: [] } },
      ],
      actorTokenId: "owner",
    });
    expect(saved.ok).toBe(true);
    expect(
      getLevelCapabilities(db, levelId).find((rule) => rule.capability === "direct")?.scopePolicies,
    ).toEqual([retained]);
    expect(getLevelCapabilities(db, levelId).map((rule) => rule.capability)).toContain("notes");
    expect(
      getGrantCapabilities(db, grant.id).find((rule) => rule.capability === "direct")
        ?.scopePolicies,
    ).toEqual([retained]);
    expect(getGrantCapabilities(db, grant.id).map((rule) => rule.capability)).toContain("notes");
    // Altering that policy is new authoring, not an unchanged-policy round trip.
    if (!saved.ok) throw new Error(saved.error);
    const changed = {
      ...retained,
      rules: [
        {
          ...retained.rules[0],
          match: [
            ...retained.rules[0].match,
            {
              capability: "person" as const,
              label: "Other fictional mailbox",
              identifiers: [{ type: "email" as const, value: "other@example.org" }],
            },
          ],
        },
      ] as SourceFilter["rules"],
    };
    expect(
      updateAccessLevel(db, {
        levelId,
        expectedRevision: saved.value.revision,
        rules: [{ ...directRule, filterRevision: held.filterRevision, scopePolicies: [changed] }],
        actorTokenId: "owner",
      }),
    ).toEqual({ ok: false, error: "invalid-selection" });
    expect(
      getLevelCapabilities(db, levelId).find((rule) => rule.capability === "direct")?.scopePolicies,
    ).toEqual([retained]);
  } finally {
    fixture.close();
    vi.unstubAllEnvs();
  }
});

test("a new picker never offers a partial person after refusing one alias", () => {
  const fixture = openFilterFixture();
  try {
    const { db } = fixture;
    db.prepare(
      "INSERT INTO people (id, canonical_name, source, first_seen, last_seen, created_at, updated_at) VALUES ('literal-person', 'Fictional literal mailbox', 'test', 'now', 'now', 'now', 'now')",
    ).run();
    const add = db.prepare(
      "INSERT INTO person_aliases (id, person_id, alias_type, alias, created_at) VALUES (?, 'literal-person', 'email', ?, 'now')",
    );
    add.run("normal-alias", "other@example.org");
    expect(filterPersonIdentifiers(db, "literal-person", ["email"])).toEqual([
      { type: "email", value: "other@example.org" },
    ]);
    add.run("literal-alias", "%20literal@example.org");
    const aliases = db.prepare("SELECT id, alias FROM person_aliases ORDER BY id").all();
    expect(filterPersonIdentifiers(db, "literal-person", ["email"])).toBeNull();
    expect(db.prepare("SELECT id, alias FROM person_aliases ORDER BY id").all()).toEqual(aliases);
  } finally {
    fixture.close();
  }
});

test.each([1, 2])(
  "reader revision %i rows are fenced until the bounded corpus and search-copy rebuilds",
  (revision) => {
    const fixture = openFilterFixture();
    try {
      const { db, indexDb } = fixture;
      // A people-only profile makes the historical digest independent of field evolution.
      publishProfile(db, "ledger", 5, { ...LEDGER_PROFILE, metadataFields: [] });
      for (const [id, email] of [
        ["literal", "%20literal@example.org"],
        ["other", "other@example.org"],
      ]) {
        insertDocument(db, {
          id,
          sourceId: SOURCE,
          version: 5,
          metadata: { people: [{ role: "sender", emails: [email] }], extra: {} },
        });
      }
      const fields = filterFieldsFor(db, "ledger");
      if (fields.state !== "declared" || fields.person?.state !== "ready")
        throw new Error("Fixture person declaration missing");
      const spec = filterPeopleSpec(fields.person.filter);
      const oldSpec = JSON.stringify(revision === 1 ? spec : { revision: 2, ...spec });
      const oldDigest = createHash("sha256")
        .update(JSON.stringify({ fields: [], person: oldSpec }))
        .digest("hex")
        .slice(0, 32);
      const current = filterValueDeclaration(fields);
      expect(current.digest).not.toBe(oldDigest);
      settleFilterValues(db);
      syncFilterCopy(fixture);
      db.prepare(
        "UPDATE document_filter_value_sources SET declaration = ? WHERE source_id = ?",
      ).run(oldDigest, SOURCE);
      // Model a stale projection with the hidden person's term omitted. It may
      // never authorize a hide-rule read while its header names another reader.
      if (revision === 2) {
        db.prepare(
          "DELETE FROM document_filter_postings WHERE seq = (SELECT rowid FROM documents WHERE id = 'literal')",
        ).run();
        db.prepare(
          "UPDATE document_filter_records SET state = 'U', known = 0, terms = '[]' WHERE seq = (SELECT rowid FROM documents WHERE id = 'literal')",
        ).run();
      }
      indexDb.prepare("UPDATE index_filter_documents SET declaration = ?").run(oldDigest);
      const hidden = compileSourceFilter(policy("%20literal@example.org", "hide"), fields);
      expect(filterValuesReady(db, SOURCE, current)).toBe(false);
      expect(countFilterVerdicts(db, hidden, fields).R).toBe(1);
      const copyAllow = filterAllowSql(hidden, { id: "d.document_id" }, INDEX_FILTER_TABLES);
      const copyVisible = () =>
        indexDb
          .prepare<unknown[], { id: string }>(
            `SELECT d.document_id AS id FROM index_filter_documents d WHERE ${copyAllow.sql} ORDER BY d.document_id`,
          )
          .all(...copyAllow.params)
          .map((row) => row.id);
      expect(copyVisible()).toEqual([]);
      expect(advanceFilterValuePasses(db, 1).queued).toBe(1);
      expect(filterValuesReady(db, SOURCE, current)).toBe(false);
      expect(countFilterVerdicts(db, hidden, fields).R).toBe(1);
      settleFilterValues(db);
      expect(filterValuesReady(db, SOURCE, current)).toBe(true);
      expect(countFilterVerdicts(db, hidden, fields).R).toBe(1);
      for (
        let n = 0;
        n < 4 && refreshFilterCopyDeclarations({ corpusDb: db, indexDb, limit: 1 }) > 0;
        n++
      ) {
        /* bounded fixture pages */
      }
      expect(copyVisible()).toEqual(["other"]);
    } finally {
      fixture.close();
    }
  },
);
