// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { allDefinitions } from "./source-descriptors.js";
import { collectDocumentEventProfiles } from "./source-manager.js";
import { SOURCE_CONTAINER_CASES } from "./e2e/source-container-cases.js";
import type { SourceOrProviderDefinition } from "@omnesis/source-sdk";

const trees = collectDocumentEventProfiles(allDefinitions).flatMap((entry) =>
  (entry.profile.metadataFields ?? []).flatMap((field) =>
    field.filter?.capability === "tree"
      ? [{ sourceType: entry.sourceType, field: field.path, scope: field.filter.scope }]
      : [],
  ),
);
const key = (entry: { sourceType: string; field: string; scope: string }) =>
  `${entry.sourceType}:${entry.field}:${entry.scope}`;

describe("source-container synthetic coverage inventory", () => {
  test("every real registry tree field has an enrolled real-browse E2E case", () => {
    expect(SOURCE_CONTAINER_CASES.map(key).sort()).toEqual(trees.map(key).sort());
    const universe = JSON.parse(
      readFileSync(
        new URL("../../../evals/universes/source-containers/universe.json", import.meta.url),
        "utf8",
      ),
    ) as { sources: Array<{ descriptorId: string }> };
    expect(universe.sources.map((entry) => entry.descriptorId).sort()).toEqual(
      SOURCE_CONTAINER_CASES.map((entry) => entry.sourceType).sort(),
    );
  });

  test("each synthetic counterpart retains its real tree field and scope", async () => {
    const collector = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { devDependencies: Record<string, string> };
    for (const entry of SOURCE_CONTAINER_CASES) {
      expect(collector.devDependencies[entry.syntheticPackage], entry.sourceType).toBe("*");
      const definition = (await import(entry.syntheticPackage))
        .default as SourceOrProviderDefinition;
      const profiles = collectDocumentEventProfiles([definition]);
      const profile = profiles.find((item) => item.sourceType === entry.sourceType)!;
      const field = profile.profile.metadataFields!.find((item) => item.path === entry.field)!;
      expect(field.filter, entry.sourceType).toMatchObject({
        capability: "tree",
        scope: entry.scope,
      });
      expect(profile.outputRevision, entry.sourceType).toBeGreaterThanOrEqual(
        field.filter!.minVersion,
      );
    }
  });
});
