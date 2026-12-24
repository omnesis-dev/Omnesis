// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateCSharp } from "./csharp.js";

const folder = join(
  import.meta.dirname,
  "../../../desktop/src/Omnesis.Desktop.Shared/Protocol/Generated",
);
mkdirSync(folder, { recursive: true });
for (const [name, content] of generateCSharp()) writeFileSync(join(folder, name), content);
