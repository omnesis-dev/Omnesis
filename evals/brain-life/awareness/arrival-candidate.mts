// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

// Both experiments launch fresh gateways between arms. Hash the source trees,
// including new and uncommitted helpers, so an edit to retrieval, permissions,
// provider delivery or citation policy cannot silently change the next arm.
export function candidate(root = resolve(import.meta.dirname, "../../../packages")) {
  const hash = createHash("sha256");
  for (const project of [
    "agent",
    "collector",
    "config",
    "core",
    "gateway",
    "gateway-client",
    "source-sdk",
    "types",
  ]) {
    const base = join(root, project, "src");
    for (const file of readdirSync(base, { recursive: true, encoding: "utf8" }).sort()) {
      if (!/\.[cm]?[jt]s$/.test(file) || /\.test\.[cm]?[jt]s$/.test(file)) continue;
      const bytes = readFileSync(join(base, file));
      hash.update(JSON.stringify([project, file, bytes.length])).update(bytes);
    }
  }
  return hash.digest("hex");
}
