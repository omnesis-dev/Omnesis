// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as fs from "node:fs";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { syncIssueSchema } from "@omnesis/core";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId } from "@omnesis/types";
import { heldIssue, pendingIssue } from "./deletions.js";
import { localFilesStateSpec } from "./state.js";
import { DELETION_CONFIRM_MS, DELETIONS_PER_PAGE, HELD_NOTICE_MS } from "./types.js";
import definition from "./index.js";
import type { LocalFilesSyncCursor } from "./types.js";
import type { SourceInstance, SyncResult } from "@omnesis/source-sdk";

vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()) }));

const HOUR = 60 * 60 * 1000;

describe("files deleted from an indexed folder", () => {
  let directory: string;
  let root: string;
  let now: number;
  let cursor: LocalFilesSyncCursor | null;
  let instance: SourceInstance;

  const write = (path: string, content = `Fictional content of ${path}`): string => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    return full;
  };
  const remove = (path: string) => rmSync(join(root, path), { recursive: true });
  const create = (roots = [root], exclude: string[] = []) =>
    definition.create!({
      accountId: "host",
      sourceId: SourceId("local-files:host"),
      providerId: ProviderId("local-files:host"),
      config: { roots, exclude },
      host: fakeSourceHost({ stateDir: join(directory, "state") }),
    });
  /** One page, whose cursor is committed. */
  const page = async (): Promise<SyncResult> => {
    const result = (await instance.sync(cursor)) as SyncResult;
    cursor = localFilesStateSpec.decode(JSON.parse(JSON.stringify(result.cursor)));
    expect(cursor).not.toBeNull();
    return result;
  };
  const idOf = (result: SyncResult, title: string) =>
    result.documents.find((document) => document.title === title)!.externalId;
  const codes = (result: SyncResult) => (result.issues ?? []).map(({ code }) => code);
  const later = (ms: number) => void (now += ms);
  /** Report another device for everything outside `within`, as once a disk is unmounted. */
  const unmount = (within: string) => {
    const original = fs.statSync;
    return vi.spyOn(fs, "statSync").mockImplementation(((path: string, options: never) => {
      const stat = original(path, options) as unknown as fs.Stats;
      if (!String(path).startsWith(within)) return stat;
      return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { dev: 4242 });
    }) as unknown as typeof fs.statSync);
  };

  beforeEach(async () => {
    // Windows keeps its temporary folder under the protected AppData.
    directory = realpathSync(
      mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "local-deletions-")),
    );
    root = join(directory, "Docs");
    mkdirSync(root);
    now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    cursor = null;
    instance = await create();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  test("is reported deleted once a later scan still misses it, and only once", async () => {
    write("stays.txt");
    write("gone.txt");
    const first = await page();
    const gone = idOf(first, "gone.txt");
    remove("gone.txt");

    const noticed = await page();
    expect(noticed.deletedExternalIds).toEqual([]);
    expect(noticed.presentExternalIds).toEqual([idOf(first, "stays.txt")]);
    expect(noticed.issues).toEqual([
      expect.objectContaining({ code: "local-files-pending-deletion", count: 1, severity: "info" }),
    ]);
    expect(noticed.issues![0]!.remediation!.steps[0]).toContain("gone.txt");

    later(DELETION_CONFIRM_MS - 1);
    expect((await page()).deletedExternalIds).toEqual([]);
    later(1);
    const confirmed = await page();
    expect(confirmed.deletedExternalIds).toEqual([gone]);
    expect(confirmed.issues).toEqual([]);
    later(HOUR);
    expect((await page()).deletedExternalIds).toEqual([]);
  });

  test("is reported again when the page that reported it was never committed", async () => {
    write("stays.txt");
    write("gone.txt");
    const gone = idOf(await page(), "gone.txt");
    remove("gone.txt");
    await page();
    later(HOUR);
    const lost = (await instance.sync(cursor)) as SyncResult;
    expect(lost.deletedExternalIds).toEqual([gone]);
    instance = await create();
    expect((await page()).deletedExternalIds).toEqual([gone]);
  });

  test("keeps its identity and is sent again when it returns unchanged", async () => {
    write("stays.txt");
    const path = write("back.txt");
    const id = idOf(await page(), "back.txt");
    const { atime, mtime } = statSync(path);
    renameSync(path, join(directory, "parked"));
    await page();
    later(5 * 60_000);
    renameSync(join(directory, "parked"), path);
    utimesSync(path, atime, mtime);
    const back = await page();
    // Its document may be gone by now, so an unchanged file is still sent.
    expect(back.documents.map(({ externalId }) => externalId)).toEqual([id]);
    expect(back.presentExternalIds).toContain(id);
    expect(back.issues).toEqual([]);
    later(HOUR);
    const settled = await page();
    expect(settled.documents).toEqual([]);
    expect(settled.deletedExternalIds).toEqual([]);
  });

  test("keeps its identity when it turns up elsewhere at a later scan", async () => {
    write("stays.txt");
    write("moved.txt", "Fictional text that identifies this file");
    const id = idOf(await page(), "moved.txt");
    renameSync(join(root, "moved.txt"), join(directory, "parked"));
    await page();
    mkdirSync(join(root, "archive"));
    renameSync(join(directory, "parked"), join(root, "archive", "moved.txt"));
    const found = await page();
    expect(found.documents.map(({ externalId }) => externalId)).toEqual([id]);
    later(HOUR);
    const settled = await page();
    expect(settled.deletedExternalIds).toEqual([]);
    expect(settled.presentExternalIds).toContain(id);
  });

  test("does not lend its identity to a new file given the same inode number", async () => {
    write("stays.txt");
    write("gone.txt");
    const id = idOf(await page(), "gone.txt");
    remove("gone.txt");
    await page();
    const other = write("other.txt", "An unrelated fictional file");
    const inode = statSync(other).ino;
    const missing = Object.values(cursor!.fileMap).find(({ stableId }) => stableId === id)!;
    missing.inode = inode;
    delete missing.fileIdentity;
    const next = await page();
    expect(idOf(next, "other.txt")).not.toBe(id);
    later(HOUR);
    expect((await page()).deletedExternalIds).toEqual([id]);
  });

  test("leaves in bounded pages, with the inventory only on the last", async () => {
    write("stays.txt");
    const count = DELETIONS_PER_PAGE + 3;
    for (let n = 0; n < count; n++) write(`old/${n}.txt`);
    const ids = new Set<string>();
    let result: SyncResult;
    do {
      result = await page();
      for (const { externalId, title } of result.documents)
        if (title !== "stays.txt") ids.add(externalId);
    } while (result.hasMore);
    expect(ids.size).toBe(count);
    remove("old");
    expect((await page()).issues).toEqual([expect.objectContaining({ count })]);
    later(HOUR);
    const one = await page();
    expect(one.hasMore).toBe(true);
    expect(one.deletedExternalIds).toHaveLength(DELETIONS_PER_PAGE);
    expect(one.presentExternalIds).toBeUndefined();
    const two = await page();
    expect(two.hasMore).toBe(false);
    expect(two.deletedExternalIds).toHaveLength(3);
    expect(two.presentExternalIds).toHaveLength(1);
    expect(new Set([...one.deletedExternalIds, ...two.deletedExternalIds])).toEqual(ids);
  });

  test("a folder left completely empty is never reported deleted, and its files come back", async () => {
    write("a.txt");
    write("sub/b.txt");
    const first = await page();
    renameSync(root, join(directory, "disk"));
    mkdirSync(root);
    for (let day = 0; day < 4; day++) {
      const empty = await page();
      expect(empty.deletedExternalIds).toEqual([]);
      expect(empty.presentExternalIds).toEqual([]);
      expect(codes(empty)).toEqual(
        day * 24 * HOUR < HELD_NOTICE_MS ? ["local-files-held-deletion"] : [],
      );
      later(24 * HOUR);
    }
    rmSync(root, { recursive: true });
    renameSync(join(directory, "disk"), root);
    const back = await page();
    expect(back.documents.map(({ externalId }) => externalId).sort()).toEqual(
      [...first.presentExternalIds!].sort(),
    );
    expect(back.issues).toEqual([]);
  });

  test("a disk that comes back one file at a time starts the wait over", async () => {
    write("a.txt");
    write("b.txt");
    const first = await page();
    renameSync(root, join(directory, "disk"));
    mkdirSync(root);
    await page();
    later(3 * HOUR);
    renameSync(join(directory, "disk", "a.txt"), join(root, "a.txt"));
    const partial = await page();
    expect(partial.deletedExternalIds).toEqual([]);
    expect(codes(partial)).toEqual(["local-files-pending-deletion"]);
    later(HOUR);
    expect((await page()).deletedExternalIds).toEqual([idOf(first, "b.txt")]);
  });

  test("a disk unmounted inside the folder is not taken for a deletion", async () => {
    write("stays.txt");
    write("nas/report.txt");
    const first = await page();
    renameSync(join(root, "nas"), join(directory, "disk"));
    mkdirSync(join(root, "nas"));
    const mount = unmount(join(root, "nas"));
    for (let cycle = 0; cycle < 3; cycle++) {
      const away = await page();
      expect(away.deletedExternalIds).toEqual([]);
      expect(away.presentExternalIds).toEqual([idOf(first, "stays.txt")]);
      expect(codes(away)).toEqual(["local-files-held-deletion"]);
      expect(away.issues![0]!.remediation!.steps[0]).toContain("nas");
      later(HOUR);
    }
    mount.mockRestore();
    rmSync(join(root, "nas"), { recursive: true });
    renameSync(join(directory, "disk"), join(root, "nas"));
    expect(idOf(await page(), "report.txt")).toBe(idOf(first, "report.txt"));
  });

  test("emptying a subfolder, or removing it, on the same disk is an ordinary deletion", async () => {
    write("stays.txt");
    write("emptied/a.txt");
    write("removed/deep/b.txt");
    const first = await page();
    remove("emptied/a.txt");
    remove("removed");
    expect(readdirSync(join(root, "emptied"))).toEqual([]);
    await page();
    later(HOUR);
    expect((await page()).deletedExternalIds.sort()).toEqual(
      [idOf(first, "a.txt"), idOf(first, "b.txt")].sort(),
    );
  });

  test("a folder that will not read stops the count without losing the file", async () => {
    write("closed/inner.txt");
    write("gone.txt");
    const first = await page();
    remove("gone.txt");
    await page();
    later(HOUR);
    const original = fs.readdirSync;
    const denial = vi.spyOn(fs, "readdirSync").mockImplementation(((path: string, o: never) => {
      if (String(path) === join(root, "closed"))
        throw Object.assign(new Error("Fictional refusal"), { code: "EACCES" });
      return original(path, o);
    }) as unknown as typeof fs.readdirSync);
    const blind = await page();
    expect(blind.deletedExternalIds).toEqual([]);
    expect(blind.presentExternalIds).toBeUndefined();
    denial.mockRestore();
    expect((await page()).deletedExternalIds).toEqual([idOf(first, "gone.txt")]);
  });

  test("a folder excluded or taken out of the settings is removed the same way", async () => {
    const other = join(directory, "Other");
    mkdirSync(other);
    writeFileSync(join(other, "other.txt"), "Fictional file of another folder");
    write("stays.txt");
    write("private/secret.txt");
    instance = await create([root, other]);
    const first = await page();
    instance = await create([root], ["private/**"]);
    expect((await page()).deletedExternalIds).toEqual([]);
    later(HOUR);
    const removed = await page();
    expect(removed.deletedExternalIds.sort()).toEqual(
      [idOf(first, "other.txt"), idOf(first, "secret.txt")].sort(),
    );
    expect(removed.presentExternalIds).toEqual([idOf(first, "stays.txt")]);
  });

  test("a reread from the start still removes what was missing", async () => {
    write("stays.txt");
    write("gone.txt");
    const first = await page();
    remove("gone.txt");
    await page();
    cursor = null;
    later(HOUR);
    const reread = await page();
    expect(reread.deletedExternalIds).toEqual([idOf(first, "gone.txt")]);
    expect(idOf(reread, "stays.txt")).toBe(idOf(first, "stays.txt"));
  });

  test("a deleted file no longer counts as one that is too large or will not open", async () => {
    write("stays.txt");
    const path = write("closed.txt");
    const original = fs.openSync;
    const denial = vi.spyOn(fs, "openSync").mockImplementation(((
      file: string,
      ...rest: never[]
    ) => {
      if (String(file) === path)
        throw Object.assign(new Error("Fictional refusal"), { code: "EACCES" });
      return Reflect.apply(original, fs, [file, ...rest]);
    }) as typeof fs.openSync);
    expect(codes(await page())).toContain("local-files-unopened-file");
    denial.mockRestore();
    remove("closed.txt");
    expect((await page()).issues).toEqual([]);
  });
});

// A remedy over the wire's limits is dropped whole, leaving a notice with no explanation.
test("both notices fit the wire however long the paths are", () => {
  const long = (file: string) => `/srv/${"a very long folder name/".repeat(40)}${file}`;
  const paths = ["one", "two", "three", "four"].map((name) => long(`${name}/${name}.txt`));
  for (const issue of [pendingIssue(paths), heldIssue(paths), pendingIssue(["/srv/a.txt"])]) {
    expect(syncIssueSchema.parse(issue)).toEqual(issue);
  }
  expect(pendingIssue(paths).remediation!.steps[0]).toMatch(/one\.txt, .*three\.txt and 1 more\.$/);
});
