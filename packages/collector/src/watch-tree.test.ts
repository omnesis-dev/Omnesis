// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchTree } from "./watch-tree.js";
import type { TreeWatcher } from "./watch-tree.js";

// Elsewhere the operating system watches the tree, and tells of changes from before the watcher too.
describe.runIf(process.platform === "linux")("watchTree", () => {
  let root: string;
  let watcher: TreeWatcher | undefined;
  let changed: string[];
  let errors: unknown[];

  const start = (): void => {
    watcher = watchTree(root, {
      onChange: (path) => changed.push(path),
      onError: (error) => errors.push(error),
    });
  };
  const told = (path: string): Promise<void> =>
    vi.waitFor(() => expect(changed).toContain(path), { timeout: 5_000 });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "watch-tree-"));
    mkdirSync(join(root, "sub", "deep"), { recursive: true });
    changed = [];
    errors = [];
  });

  afterEach(() => {
    watcher?.close();
    watcher = undefined;
    for (const folder of [root, join(root, "sub"), join(root, "closed")]) {
      try {
        chmodSync(folder, 0o755);
      } catch {
        // Not every test has each folder.
      }
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("tells of a change at any depth", async () => {
    start();
    writeFileSync(join(root, "sub", "deep", "note.md"), "one");
    await told("sub/deep/note.md");
  });

  it("follows a new folder, and tells what it already held", async () => {
    start();
    mkdirSync(join(root, "new", "inner"), { recursive: true });
    writeFileSync(join(root, "new", "inner", "first.md"), "one");
    await told("new/inner/first.md");
    changed.length = 0;
    appendFileSync(join(root, "new", "inner", "first.md"), "two");
    await told("new/inner/first.md");
  });

  it("keeps watching the rest when a folder in the tree can no longer be read", async () => {
    start();
    chmodSync(join(root, "sub"), 0);
    await told("sub");
    writeFileSync(join(root, "note.md"), "one");
    await told("note.md");
    chmodSync(join(root, "sub"), 0o755);
    writeFileSync(join(root, "sub", "deep", "again.md"), "one");
    await told("sub/deep/again.md");
  });

  // The superuser can read every folder.
  it.skipIf(process.getuid?.() === 0)(
    "reports a new folder that it cannot read, and follows it once it can",
    async () => {
      start();
      mkdirSync(join(root, "closed"), { mode: 0 });
      await vi.waitFor(() => expect(errors).toMatchObject([{ code: "EACCES" }]));
      changed.length = 0;
      chmodSync(join(root, "closed"), 0o755);
      await told("closed");
      writeFileSync(join(root, "closed", "note.md"), "one");
      await told("closed/note.md");
    },
  );

  it("survives losing access to the folder itself", async () => {
    start();
    chmodSync(root, 0);
    await vi.waitFor(() => expect(changed).not.toEqual([]));
    chmodSync(root, 0o755);
    writeFileSync(join(root, "sub", "note.md"), "one");
    await told("sub/note.md");
  });

  it("follows a folder that replaced a watched one", async () => {
    start();
    rmSync(join(root, "sub"), { recursive: true });
    await told("sub");
    changed.length = 0;
    mkdirSync(join(root, "other"));
    renameSync(join(root, "other"), join(root, "sub"));
    await told("sub");
    writeFileSync(join(root, "sub", "note.md"), "one");
    await told("sub/note.md");
    expect(errors).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("refuses a folder that cannot be watched", () => {
    chmodSync(root, 0);
    expect(start).toThrow(expect.objectContaining({ code: "EACCES" }));
  });

  it("is quiet once closed", async () => {
    const seen: string[] = [];
    const closed = watchTree(root, { onChange: (path) => seen.push(path), onError: () => {} });
    closed.close();
    start();
    writeFileSync(join(root, "sub", "note.md"), "one");
    await told("sub/note.md");
    expect(seen).toEqual([]);
  });
});
