// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// What the gate does is exercised with a real addon in the gateway's
// `workers/addon-safe-worker.test.ts`; this file keeps every product worker on it.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AddonSafeWorker } from "./addon-safe-worker.js";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

/** Threads that may start as a plain `Worker`, and why. */
const PLAIN_WORKERS = new Map([
  [
    "packages/attachments/src/formats/parser-worker.ts",
    "runs a string (no preload can run in it) that loads no addon",
  ],
  [
    "packages/gateway/src/testing/addon-load-stop-child.ts",
    "starts an unguarded thread to show the abort the gate prevents",
  ],
]);

function productSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) productSources(path, out);
    else if (/\.(?:ts|mts|js|mjs)$/.test(entry.name) && !/\.test\.[mc]?[jt]s$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

describe("AddonSafeWorker", () => {
  it("is how product code starts every worker thread", () => {
    const packages = join(repoRoot, "packages");
    const roots = readdirSync(packages).flatMap((name) =>
      name === "providers"
        ? readdirSync(join(packages, name)).map((provider) => join(packages, name, provider, "src"))
        : [join(packages, name, "src")],
    );
    const plain = roots
      .flatMap((root) => {
        try {
          return productSources(root);
        } catch {
          return [];
        }
      })
      .filter((file) => /\bnew Worker\(/.test(readFileSync(file, "utf8")))
      .map((file) => relative(repoRoot, file).split("\\").join("/"))
      .filter((file) => !PLAIN_WORKERS.has(file));
    expect(plain).toEqual([]);
  });

  it("refuses to run a string", () => {
    expect(
      () =>
        new AddonSafeWorker("0", {
          execArgv: [],
          ...({ eval: true } as Record<string, unknown>),
        }),
    ).toThrow(TypeError);
  });
});
