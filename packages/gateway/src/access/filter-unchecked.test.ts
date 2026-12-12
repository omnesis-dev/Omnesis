// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test } from "vitest";
import { settleFilterValues } from "./filter-values.js";
import { readUncheckedFilterRecords } from "./filter-unchecked.js";
import {
  LEDGER_PROFILE,
  hide,
  label,
  insertDocument,
  openFilterFixture,
  publishList,
  publishProfile,
  type FilterFixture,
} from "./filter-test-utils.js";
let fixture: FilterFixture;
const sourceId = "ledger:northstar";

beforeEach(() => {
  fixture = openFilterFixture();
  publishProfile(fixture.db, "ledger", 5, LEDGER_PROFILE);
  publishList(fixture.db, { sourceId, field: "extra.labelIds" }, [{ id: "work", label: "Work" }]);
});
afterEach(() => fixture.close());

test.each([false, true])(
  "lists only records this filter cannot judge with materialized rows %s",
  (materialized) => {
    const add = (id: string, version: number, metadata: Record<string, unknown>) =>
      insertDocument(fixture.db, { id, sourceId, version, metadata });
    add("a-old", 0, { extra: { labelIds: ["work"] } });
    add("b-unknown", 3, {});
    add("c-hidden", 3, { extra: { labelIds: ["work"] } });
    add("d-shared", 3, { extra: { labelIds: [] } });
    const policy = hide(sourceId, [label("work")]);
    if (materialized) settleFilterValues(fixture.db);
    expect(readUncheckedFilterRecords(fixture.db, sourceId, { policy })).toEqual({
      ok: true,
      value: {
        sourceId,
        items: [
          { id: "a-old", title: "a-old", reason: "older" },
          { id: "b-unknown", title: "b-unknown", reason: "unknown" },
        ],
      },
    });
    expect(
      readUncheckedFilterRecords(fixture.db, sourceId, { policy, kind: "unknown" }),
    ).toMatchObject({ value: { items: [{ id: "b-unknown" }] } });
    expect(readUncheckedFilterRecords(fixture.db, "ledger:other", { policy })).toEqual({
      ok: false,
      error: "invalid-filter",
    });
    for (let i = 0; i < 52; i++) add(`page-${String(i).padStart(2, "0")}`, 0, {});
    if (materialized) settleFilterValues(fixture.db);
    const first = readUncheckedFilterRecords(fixture.db, sourceId, { policy, kind: "older" });
    if (!first.ok) throw new Error("expected list");
    expect(first.value.items).toHaveLength(50);
    const last = readUncheckedFilterRecords(fixture.db, sourceId, {
      policy,
      kind: "older",
      after: first.value.nextCursor,
    });
    if (!last.ok) throw new Error("expected list");
    expect(last.value.items).toHaveLength(3);
    expect(last.value.nextCursor).toBeUndefined();
    expect(new Set([...first.value.items, ...last.value.items].map((item) => item.id)).size).toBe(
      53,
    );
  },
);
