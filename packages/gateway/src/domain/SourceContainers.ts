// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceTypeOf } from "@omnesis/types";
import { filterFieldsFor } from "../access/filter-fields.js";
import { listFilterListDigests } from "../data/repositories/SourceFilterListRepository.js";
import type { Db } from "../data/types.js";

/** Source-owned navigation metadata is available independently of access-filter indexing. */
export function sourceContainerListState(db: Db, sourceId: string, streamId: string) {
  const profile = filterFieldsFor(db, sourceTypeOf(sourceId));
  if (profile.state !== "declared") return { fields: [], digests: {} };
  const trees = profile.fields.filter(
    (field) => field.state === "ready" && field.filter.capability === "tree",
  );
  const fields = trees.map((field) => field.path);
  const digests: Record<string, string> = {};
  for (const list of listFilterListDigests(db, sourceId)) {
    const field = trees.find((field) => field.path === list.field);
    if (field?.state !== "ready") continue;
    if (list.deviceId === (field.filter.scope === "device" ? streamId : ""))
      digests[list.field] = list.digest;
  }
  return { fields, digests };
}
