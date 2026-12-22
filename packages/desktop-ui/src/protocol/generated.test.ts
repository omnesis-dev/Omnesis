// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { generateCSharp } from "../../scripts/csharp.js";

const folder = join(
  import.meta.dirname,
  "../../../../desktop/src/Omnesis.Desktop.Shared/Protocol/Generated",
);

it("the native applications compile against this protocol (npm run desktop:protocol)", () => {
  const generated = generateCSharp();
  expect(readdirSync(folder).sort()).toEqual([...generated.keys()].sort());
  for (const [name, content] of generated) {
    expect(readFileSync(join(folder, name), "utf8"), name).toBe(content);
  }
});
