// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  WINDOWS_WORKER_CONFIG,
  WINDOWS_WORKER_SOURCE_HASH,
} from "./native/windows-worker-source.js";
import {
  PACKAGED_WORKER,
  PACKAGED_WORKER_MANIFEST,
  packagedWorkerIn,
} from "./windows-packaged-worker.js";

let folder: string;
const program = Buffer.from("invented program");
const manifest = {
  format: 1,
  sourceHash: WINDOWS_WORKER_SOURCE_HASH,
  binaryHash: createHash("sha256").update(program).digest("hex"),
};
const describeWorker = (value: unknown) =>
  writeFileSync(join(folder, PACKAGED_WORKER_MANIFEST), JSON.stringify(value));

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "omnesis-packaged-worker-"));
  writeFileSync(join(folder, PACKAGED_WORKER), program);
  writeFileSync(join(folder, `${PACKAGED_WORKER}.config`), WINDOWS_WORKER_CONFIG);
  describeWorker(manifest);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("finds the worker built from this code", () => {
  expect(packagedWorkerIn(folder)).toBe(join(folder, PACKAGED_WORKER));
});

it.each([
  ["another format", { ...manifest, format: 2 }],
  ["other source code", { ...manifest, sourceHash: "b".repeat(64) }],
  ["another program", { ...manifest, binaryHash: "b".repeat(64) }],
  ["no hashes", { format: 1 }],
  ["no object", null],
])("leaves out a worker whose manifest names %s", (_name, value) => {
  describeWorker(value);
  expect(packagedWorkerIn(folder)).toBeUndefined();
});

it.each([PACKAGED_WORKER, PACKAGED_WORKER_MANIFEST, `${PACKAGED_WORKER}.config`])(
  "leaves out an incomplete installation without %s",
  (name) => {
    rmSync(join(folder, name));
    expect(packagedWorkerIn(folder)).toBeUndefined();
  },
);

it("leaves out a worker with another configuration", () => {
  writeFileSync(join(folder, `${PACKAGED_WORKER}.config`), "<configuration/>");
  expect(packagedWorkerIn(folder)).toBeUndefined();
});
