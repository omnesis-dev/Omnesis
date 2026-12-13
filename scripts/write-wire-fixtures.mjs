// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Write the wire-fixture corpus to `wire-fixtures/`.
 *
 * The files are checked in because Swift and Kotlin read them at test time and
 * neither can run TypeScript to generate them. `wire-fixtures.test.ts` fails
 * when they drift, so the generator is how you make it pass rather than
 * something to remember to run.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { SYNC_STATUS_PAGE, WIRE_FIXTURES, renderWireFixture } = await import(
  join(root, "packages/core/src/wire-fixtures.ts")
);

// Native runners can receive just one module. Only copy the pages used by macOS.
const DESTINATIONS = [
  ["wire-fixtures", WIRE_FIXTURES],
  ["android/core-transport/src/test/resources/wire-fixtures", WIRE_FIXTURES],
  ["ios/Tests/OmnesisTests/wire-fixtures", WIRE_FIXTURES],
  ["macos/Tests/OmnesisDesktopTests/wire-fixtures", [SYNC_STATUS_PAGE]],
];

for (const [path, fixtures] of DESTINATIONS) {
  const dir = join(root, path);
  mkdirSync(dir, { recursive: true });
  for (const fixture of fixtures) {
    writeFileSync(join(dir, `${fixture.name}.json`), renderWireFixture(fixture));
  }
  process.stdout.write(`wrote ${fixtures.length} wire fixtures to ${path}\n`);
}
