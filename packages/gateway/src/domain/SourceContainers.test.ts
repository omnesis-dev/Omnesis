// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  LEDGER_PROFILE,
  openFilterFixture,
  publishList,
  publishProfile,
} from "../access/filter-test-utils.js";
import { sourceContainerListState } from "./SourceContainers.js";

it("offers provider-declared tree fields on a fresh database while access-filter indexing remains inactive", () => {
  const fixture = openFilterFixture({ filterIndexing: false });
  try {
    publishProfile(fixture.db, "ledger", 5, LEDGER_PROFILE);
    const before = sourceContainerListState(fixture.db, "ledger:atlas", "device-one");
    expect(before).toEqual({ fields: ["extra.folderIds", "extra.directory"], digests: {} });
    publishList(fixture.db, { sourceId: "ledger:atlas", field: "extra.folderIds" }, [
      { id: "event", label: "Launch event" },
    ]);
    const after = sourceContainerListState(fixture.db, "ledger:atlas", "device-one");
    expect(after.digests).toEqual({ "extra.folderIds": expect.any(String) });
    expect(
      fixture.db.prepare("SELECT active FROM source_filter_indexing WHERE id = 1").get(),
    ).not.toMatchObject({ active: 1 });
    expect(
      fixture.db.prepare("SELECT COUNT(*) AS count FROM document_filter_records").get(),
    ).toEqual({ count: 0 });
  } finally {
    fixture.close();
  }
});
