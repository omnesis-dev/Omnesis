// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test } from "vitest";
import { smallAllowedDocumentIds } from "./small-allowed-documents.js";
import { settleFilterValues } from "./filter-values.js";
import {
  LEDGER_PROFILE,
  hide,
  shareOnly,
  label,
  insertDocument,
  openFilterFixture,
  publishList,
  publishProfile,
  type FilterFixture,
} from "./filter-test-utils.js";
import type { DocumentAccessGrant } from "./filter-decision.js";
let fixture: FilterFixture;
const sourceId = "ledger:northstar";
const other = "ledger:workshop";
const internal = "notes:internal";
const grant = (
  filters: DocumentAccessGrant["filters"],
  permittedSourceIds: DocumentAccessGrant["permittedSourceIds"] = new Set([sourceId]),
): DocumentAccessGrant => ({ capabilityGranted: true, permittedSourceIds, filters });

beforeEach(() => {
  fixture = openFilterFixture();
  publishProfile(fixture.db, "ledger", 5, LEDGER_PROFILE);
  publishList(fixture.db, { sourceId, field: "extra.labelIds" }, [
    { id: "work", label: "Work" },
    { id: "private", label: "Private" },
  ]);
});
afterEach(() => fixture.close());
function add(id: string, labels: string[], source = sourceId, version = 3) {
  insertDocument(fixture.db, {
    id,
    sourceId: source,
    version,
    metadata: { documentType: "entry", extra: { labelIds: labels } },
  });
}

test("resolves tiny allowlists inside a large source for both filter modes without reading metadata", () => {
  for (let index = 0; index < 1200; index++) add(`hidden-${index}`, ["private"]);
  add("allowed-a", ["work"]);
  add("allowed-b", ["work"]);
  add("older", ["work"], sourceId, 0);
  const only = grant([shareOnly(sourceId, [label("work")])]);
  expect(smallAllowedDocumentIds(fixture.db, only, undefined, 5)).toBeNull();
  settleFilterValues(fixture.db);
  // A stale parser would throw if this path evaluated any record metadata.
  fixture.db.function("json_valid", () => {
    throw new Error("metadata was scanned");
  });
  for (const filter of [shareOnly(sourceId, [label("work")]), hide(sourceId, [label("private")])]) {
    const result = smallAllowedDocumentIds(fixture.db, grant([filter]), undefined, 5);
    expect(result?.sort()).toEqual(["allowed-a", "allowed-b"]);
    expect(smallAllowedDocumentIds(fixture.db, grant([filter]), undefined, 1)).toBeNull();
  }
});

test("intersects same-source policies and includes every permitted unfiltered source", () => {
  add("work-only", ["work"]);
  add("private-only", ["private"]);
  add("both", ["work", "private"]);
  add("whole-source", [], other);
  add("internal-note", [], internal);
  settleFilterValues(fixture.db);
  const filters = [shareOnly(sourceId, [label("work")]), hide(sourceId, [label("private")])];
  const all = { ...grant(filters, null), internalSourceIds: [internal] };
  expect(smallAllowedDocumentIds(fixture.db, all, undefined, 2)?.sort()).toEqual([
    "whole-source",
    "work-only",
  ]);
  expect(smallAllowedDocumentIds(fixture.db, all, undefined, 1)).toBeNull();
  expect(smallAllowedDocumentIds(fixture.db, all, [sourceId], 1)).toEqual(["work-only"]);
  expect(smallAllowedDocumentIds(fixture.db, grant(filters), [other], 5)).toEqual([]);
  expect(
    smallAllowedDocumentIds(fixture.db, { ...all, capabilityGranted: false }, undefined, 1),
  ).toEqual([]);
  fixture.db.prepare("UPDATE documents SET source_version = 4 WHERE id = 'work-only'").run();
  expect(smallAllowedDocumentIds(fixture.db, all, undefined, 5)).toBeNull();
});

test("whole sources use exact maintained counts and never return a truncated prefix", () => {
  add("a", []);
  add("b", []);
  expect(smallAllowedDocumentIds(fixture.db, grant([]), undefined, 1)).toBeNull();
  expect(smallAllowedDocumentIds(fixture.db, grant([]), undefined, 2)?.sort()).toEqual(["a", "b"]);
  expect(smallAllowedDocumentIds(fixture.db, grant([]), [], 2)).toEqual([]);
});
