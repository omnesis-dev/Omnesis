// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test } from "vitest";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  cacheManifest,
  copyCache,
  measurementDirectories,
  phaseSnapshot,
} from "../benchmarks/portal-startup.mjs";

const directories = [];
function directory() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "portal-measurement-controls-")));
  directories.push(path);
  return path;
}
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("config and isolated transform temp retain the original Playwright parent context", () => {
  const root = directory(),
    originalTemporary = join(root, "system-temp");
  mkdirSync(originalTemporary, { mode: 0o700 });
  const first = measurementDirectories(join(root, "runner-temp"), originalTemporary, 1);
  const second = measurementDirectories(join(root, "runner-temp"), originalTemporary, 2);
  for (const layout of [first, second]) {
    expect(dirname(layout.configuration)).toBe(originalTemporary);
    expect(dirname(layout.temporary)).toBe(originalTemporary);
    expect(existsSync(layout.configuration)).toBe(true);
    expect(existsSync(layout.temporary)).toBe(true);
  }
  expect(first.configuration).not.toBe(second.configuration);
  expect(first.temporary).not.toBe(second.temporary);
});

test("each boot starts with the same captured transform bytes without modifying the source", () => {
  const root = directory(),
    source = join(root, "source");
  mkdirSync(source);
  writeFileSync(join(source, "entry"), "compiled fixture");
  const manifest = copyCache(source, join(root, "baseline"));
  expect(copyCache(join(root, "baseline"), join(root, "first"))).toEqual(manifest);
  writeFileSync(join(root, "first", "entry"), "warmed first boot");
  expect(cacheManifest(join(root, "first"))).not.toEqual(manifest);
  expect(copyCache(join(root, "baseline"), join(root, "second"))).toEqual(manifest);
  expect(readFileSync(join(source, "entry"), "utf8")).toBe("compiled fixture");
  expect(readFileSync(join(root, "second", "entry"), "utf8")).toBe("compiled fixture");
});

test("an absent transform cache stays absent until the child creates its own", () => {
  const root = directory(),
    destination = join(root, "copy");
  expect(copyCache(join(root, "absent"), destination)).toEqual({
    files: 0,
    bytes: 0,
    sha256: null,
  });
  expect(existsSync(destination)).toBe(false);
});

test("cache aliases are refused before anything is copied", () => {
  const root = directory(),
    source = join(root, "source"),
    alias = join(root, "alias"),
    destination = join(root, "copy");
  mkdirSync(source);
  writeFileSync(join(source, "entry"), "fixture");
  symlinkSync(source, alias, "junction");
  expect(() => copyCache(alias, destination)).toThrow(/alias/);
  expect(existsSync(destination)).toBe(false);
});

test("linked cache entries are refused without following or copying their targets", () => {
  const root = directory(),
    source = join(root, "source"),
    destination = join(root, "copy");
  mkdirSync(source);
  writeFileSync(join(root, "outside"), "outside fixture");
  linkSync(join(root, "outside"), join(source, "entry"));
  expect(() => copyCache(source, destination)).toThrow(/regular file tree/);
  expect(existsSync(destination)).toBe(false);
});

const ids = [
  "launcher",
  "ownership",
  "tls",
  "runtime",
  "configuration",
  "storage",
  "workers",
  "search",
  "analytics",
  "agent",
  "models",
  "services",
  "portal",
  "repairs",
  "indexer",
];
const snapshot = () => ({
  state: "starting",
  startedAt: 1000,
  steps: ids.map((id) => ({ id, state: "pending" })),
});

test("phase reports retain fixed states and timing while dropping every other response field", () => {
  const value = snapshot();
  value.bootId = "discarded identifier";
  value.body = "discarded fixture value";
  value.steps[0] = {
    id: "launcher",
    state: "succeeded",
    startedAt: 1000,
    finishedAt: 1005,
    label: "discarded label",
  };
  expect(phaseSnapshot(value)).toEqual({
    state: "starting",
    startedAt: 1000,
    steps: [
      { id: "launcher", state: "succeeded", startedAt: 1000, finishedAt: 1005 },
      ...snapshot().steps.slice(1),
    ],
  });
});

test.each(["unknown phase", "duplicate phase", "non-numeric timing"])(
  "invalid phase metadata is refused: %s",
  (kind) => {
    const value = snapshot();
    if (kind === "unknown phase") value.steps[0].id = "unexpected";
    else if (kind === "duplicate phase") value.steps[1].id = value.steps[0].id;
    else value.steps[0].startedAt = "not a timestamp";
    expect(() => phaseSnapshot(value)).toThrow();
  },
);
