// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { buildBackground } from "./background.mjs";
import { context } from "./shared.mjs";

// Whole serialized fixture snapshots protect values, source/file ordering and
// cross-source copies at the reference date and calendar boundary cases.
it.each([
  ["2026-10-03", "abe2a7caf2d897dbdd4c78431a66140172e1e9c4ed98983c34ca5dbeb91b0a6f"],
  ["2026-12-31", "d8efed0b196d03d56b57469175fcbcd84719a4751f4f0a4fe155dd68f7759706"],
  ["2027-03-28", "6ef078cb4862c8720e6336ce95f373de3c6c2ffaef95b476b5d3c9a3cb111b9b"],
  ["2028-02-29", "52a6fc4925bbc5774d7be7e59296fe78d871013a59396874c9007a343c1de46a"],
])("preserves complete background fixture serialization at %s", (asOf, expected) => {
  const serialized = JSON.stringify(buildBackground(context(asOf)));
  expect(createHash("sha256").update(serialized).digest("hex")).toBe(expected);
});
