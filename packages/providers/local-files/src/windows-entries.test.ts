// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as fs from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import definition from "./index.js";
import type { WindowsDirectoryFlags } from "@omnesis/core";
import type { LocalFilesSyncCursor } from "./types.js";

vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()) }));
const listing = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@omnesis/core", async (original) => ({
  ...(await original<typeof import("@omnesis/core")>()),
  readWindowsDirectoryFlags: listing.read,
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

/** What the fake Windows answers: marked paths, and folders it cannot list. */
const hidden = new Set<string>();
const onlineOnly = new Set<string>();
const unlisted = new Set<string>();

let base: string;
let root: string;

beforeEach(() => {
  base = fs.realpathSync(
    fs.mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "local-entries-")),
  );
  root = join(base, "Docs");
  fs.mkdirSync(root);
  Object.defineProperty(process, "platform", { value: "win32" });
  listing.read.mockImplementation((folders: readonly string[]) =>
    Promise.resolve(
      new Map<string, WindowsDirectoryFlags | null>(
        folders.map((folder) => {
          if (unlisted.has(folder)) return [folder, null];
          const names = fs.readdirSync(folder);
          return [
            folder,
            {
              hidden: new Set(names.filter((name) => hidden.has(join(folder, name)))),
              onlineOnly: new Set(names.filter((name) => onlineOnly.has(join(folder, name)))),
            },
          ];
        }),
      ),
    ),
  );
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.restoreAllMocks();
  for (const set of [hidden, onlineOnly, unlisted]) set.clear();
  fs.rmSync(base, { recursive: true, force: true });
});

function write(rel: string, text = `Fictional text of ${rel}`): string {
  const path = join(root, rel);
  fs.mkdirSync(join(path, ".."), { recursive: true });
  fs.writeFileSync(path, text);
  return path;
}
const create = (roots = [root]) =>
  definition.create!({
    accountId: "host",
    sourceId: SourceId("local-files:host"),
    providerId: ProviderId("local-files:host"),
    config: { roots, exclude: [] },
  });
const titles = (page: { documents: readonly { title: string }[] }) =>
  page.documents.map((doc) => doc.title).sort();

describe("what Windows marks on a file or folder", () => {
  test("the source is offered on Windows", () => {
    expect(definition.supportedPlatforms).toContain("win32");
  });

  test("a hidden file and everything under a hidden folder are left out", async () => {
    write("plan.txt");
    hidden.add(write("notes.txt"));
    write("Cache/deep/entry.txt");
    hidden.add(join(root, "Cache"));
    const instance = await create();
    const page = await instance.sync(null);
    expect(titles(page)).toEqual(["plan.txt"]);
    const folders = await instance.filterLists!["extra.folder"]!({
      signal: new AbortController().signal,
    });
    expect(JSON.stringify(folders).toLowerCase()).not.toContain("cache");
  });

  test("a hidden folder the owner chose is read", async () => {
    write("plan.txt");
    write("Private/inner.txt");
    hidden.add(join(root, "Private"));
    const page = await (await create([root, join(root, "Private")])).sync(null);
    expect(titles(page)).toEqual(["inner.txt", "plan.txt"]);
  });

  test("a file hidden after it was indexed is removed", async () => {
    write("plan.txt");
    const path = write("notes.txt");
    const instance = await create();
    const first = await instance.sync(null);
    hidden.add(path);
    const next = await instance.sync(first.cursor);
    expect(next.presentExternalIds).toHaveLength(1);
    expect((next.cursor as LocalFilesSyncCursor).fileMap[path]?.missing).toBeDefined();
  });

  test("a file that is only in the cloud is never opened, and appears once downloaded", async () => {
    write("plan.txt");
    const path = write("report.txt");
    onlineOnly.add(path);
    const open = vi.spyOn(fs, "openSync");
    const instance = await create();
    const first = await instance.sync(null);
    expect(titles(first)).toEqual(["plan.txt"]);
    expect(open.mock.calls.map(([opened]) => opened)).not.toContain(path);
    onlineOnly.clear();
    expect(titles(await instance.sync(first.cursor))).toEqual(["report.txt"]);
  });

  test("freeing up space on an indexed file keeps its document", async () => {
    const path = write("report.txt");
    write("plan.txt");
    const instance = await create();
    const first = await instance.sync(null);
    onlineOnly.add(path);
    fs.utimesSync(path, new Date(), new Date(Date.now() + 60_000));
    const next = await instance.sync(first.cursor);
    expect(next.documents).toEqual([]);
    expect(next.presentExternalIds).toHaveLength(2);
  });

  test("files of a folder Windows would not describe are kept and not opened", async () => {
    const path = write("Shared/report.txt");
    const instance = await create();
    const first = await instance.sync(null);
    unlisted.add(join(root, "Shared"));
    fs.writeFileSync(path, "Fictional newer text");
    const next = await instance.sync(first.cursor);
    expect(next.documents).toEqual([]);
    expect(next.presentExternalIds).toHaveLength(1);
  });

  test("a failed description fails the sync instead of opening files blindly", async () => {
    write("plan.txt");
    listing.read.mockRejectedValue(new Error("Invented worker failure"));
    const open = vi.spyOn(fs, "openSync");
    await expect((await create()).sync(null)).rejects.toThrow("Invented worker failure");
    expect(open).not.toHaveBeenCalled();
  });

  test("a junction to a folder inside the same root is walked only where it really is", async () => {
    write("Music/list.txt");
    const alias = join(root, "Documents", "My Music");
    fs.mkdirSync(join(root, "Documents"));
    fs.symlinkSync(join(root, "Music"), alias, "junction");
    const read = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation(((...args: Parameters<typeof read>) => {
      if (String(args[0]) === alias)
        throw Object.assign(new Error("Invented refusal"), { code: "EPERM" });
      return Reflect.apply(read, fs, args);
    }) as typeof fs.readdirSync);
    const page = await (await create()).sync(null);
    expect(titles(page)).toEqual(["list.txt"]);
    expect(page.presentExternalIds).toHaveLength(1);
    expect(page.issues ?? []).toEqual([]);
  });

  test("two spellings of one folder are one root", async () => {
    write("plan.txt");
    const canonical = fs.realpathSync(root);
    vi.spyOn(fs.realpathSync, "native").mockReturnValue(canonical as never);
    const instance = await create([root, join(base, "docs")]);
    expect(instance.watchPaths).toEqual([canonical]);
  });
});

test.runIf(platform.value === "win32")("reads the real Hidden attribute", async () => {
  const { readWindowsDirectoryFlags } =
    await vi.importActual<typeof import("@omnesis/core")>("@omnesis/core");
  listing.read.mockImplementation(readWindowsDirectoryFlags);
  write("plan.txt");
  execFileSync("attrib.exe", ["+H", write("notes.txt")]);
  expect(titles(await (await create()).sync(null))).toEqual(["plan.txt"]);
});
