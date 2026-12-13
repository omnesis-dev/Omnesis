// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Every source's output revision and the filterable fields it declares, held
 * against `output-revisions.json`.
 *
 * A filter treats a record older than a field's `minVersion` as one that does
 * not carry the field, and offers the owner a resync for it. That works only
 * if a source raises its `outputRevision` in the change that starts writing a
 * field: a field declared at the revision the stored records already have
 * reads them as written by a build that knew it, so they are hidden as unknown
 * and no resync is ever offered. Nothing at runtime can tell, so this test
 * does. Changing a source's filters needs a higher revision; the revision never
 * goes down; and the ledger is updated by hand in the same change.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mergeContractDeclarations, type DocumentEventProfile } from "@omnesis/source-sdk";
import { allDefinitions } from "./source-descriptors.js";

interface Entry {
  revision: number;
  /** Each filterable path, and `people` for the person filter, with its `minVersion`. */
  filters: Record<string, number>;
}

function filtersOf(profile: DocumentEventProfile | undefined): Record<string, number> {
  const filters: Record<string, number> = {};
  for (const field of profile?.metadataFields ?? []) {
    if (field.filter) filters[field.path] = field.filter.minVersion;
  }
  if (profile?.personFilter) filters.people = profile.personFilter.minVersion;
  return filters;
}

function current(): Record<string, Entry> {
  const entries: Array<[string, Entry]> = allDefinitions.flatMap((definition) =>
    "sources" in definition
      ? definition.sources.map((source): [string, Entry] => [
          source.id,
          {
            revision:
              mergeContractDeclarations(definition.contract, source.contract)?.outputRevision ?? 0,
            filters: filtersOf(source.documentEventProfile),
          },
        ])
      : [
          [
            definition.id,
            {
              revision: definition.contract?.outputRevision ?? 0,
              filters: filtersOf(definition.documentEventProfile),
            },
          ],
        ],
  );
  return Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)));
}

const ledger = JSON.parse(
  readFileSync(new URL("./output-revisions.json", import.meta.url), "utf8"),
) as Record<string, Entry>;

describe("source output revisions", () => {
  it("rise whenever a source's filterable fields change, and never go down", () => {
    const problems: string[] = [];
    for (const [id, now] of Object.entries(current())) {
      const before = ledger[id];
      if (!before) continue;
      if (now.revision < before.revision) {
        problems.push(`${id}: outputRevision went down from ${before.revision} to ${now.revision}`);
      } else if (
        JSON.stringify(now.filters) !== JSON.stringify(before.filters) &&
        now.revision === before.revision
      ) {
        problems.push(
          `${id}: its filterable fields changed at outputRevision ${now.revision}; raise it, and give each new field that minVersion`,
        );
      }
    }
    expect(problems).toEqual([]);
  });

  it("are recorded in output-revisions.json", () => {
    // After raising a revision or changing a source's filters, update the
    // ledger by hand to what this test prints.
    expect(current()).toEqual(ledger);
  });
});
