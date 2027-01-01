// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as fs from "node:fs";
import {
  chmodSync,
  linkSync,
  renameSync,
  statSync,
  utimesSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { homedir, tmpdir } from "node:os";
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { hostConfigIssues, nodePathProbe, type SourceInstance } from "@omnesis/source-sdk";
import { fakePictures, fakeSourceHost } from "@omnesis/source-sdk/testing";
import { SourceId, ProviderId } from "@omnesis/types";
import definition from "./index.js";
import type { LocalFilesSyncCursor } from "./types.js";

vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()) }));

/** A portable permission failure; Windows chmod does not deny directory enumeration. */
function denyDirectoryReads(path: string) {
  const denied = fs.realpathSync.native(path);
  const original = fs.readdirSync;
  return vi.spyOn(fs, "readdirSync").mockImplementation(((...args) => {
    if (relative(denied, fs.realpathSync.native(String(args[0]))) === "") {
      throw Object.assign(new Error("Fictional directory access denied"), { code: "EACCES" });
    }
    return Reflect.apply(original, fs, args);
  }) as typeof fs.readdirSync);
}

/** Refuse to open one file, on every platform, until the spy is restored. */
function denyFileOpen(path: string) {
  const original = fs.openSync;
  return vi.spyOn(fs, "openSync").mockImplementation(((...args) => {
    if (relative(path, String(args[0])) === "") {
      throw Object.assign(new Error("Fictional file access denied"), { code: "EACCES" });
    }
    return Reflect.apply(original, fs, args);
  }) as typeof fs.openSync);
}

const sourceId = SourceId("local-files:host");
const providerId = ProviderId("local-files:host");

function write(root: string, rel: string, content: string | Uint8Array): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

async function createInstance(root: string): Promise<SourceInstance> {
  return definition.create!({
    accountId: "host",
    sourceId,
    providerId,
    config: { roots: [root], exclude: [] },
  });
}

describe("local-files sync", () => {
  let tmpDir: string;
  let root: string;

  beforeEach(() => {
    // The scanner keys its file map by real path, so resolve the temp root
    // once: on macOS the temp directory is reached through a symlink.
    // Windows temp lives under protected AppData; use an owned temporary home child.
    tmpDir = realpathSync(
      mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "local-files-test-")),
    );
    root = join(tmpDir, "Docs");
    mkdirSync(root, { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test.skipIf((process.getuid?.() ?? 0) === 0)(
    "a known unreadable file retains its identity while sibling omissions reconcile",
    async () => {
      write(root, "held.txt", "A fictional retained file");
      write(root, "deleted.txt", "A fictional deleted file");
      const instance = await createInstance(root);
      const first = await instance.sync(null);
      const held = first.documents.find((doc) => doc.title === "held.txt")!.externalId;
      write(root, "held.txt", "An edited fictional file that temporarily cannot be read");
      chmodSync(join(root, "held.txt"), 0o000);
      rmSync(join(root, "deleted.txt"));
      try {
        let cursor = first.cursor;
        for (let cycle = 0; cycle < 3; cycle++) {
          const result = await instance.sync(cursor);
          expect(result.presentExternalIds).toEqual([held]);
          expect(result.documents).toEqual([]);
          cursor = result.cursor;
        }
      } finally {
        chmodSync(join(root, "held.txt"), 0o644);
      }
    },
  );

  test("a protected configuration directory is refused as a root, including a symlink alias", async () => {
    const configRoot = join(tmpDir, ".config");
    mkdirSync(configRoot);
    writeFileSync(join(configRoot, "settings.json"), '{"fictional":"private"}');
    const alias = join(tmpDir, "ordinary-name");
    symlinkSync(configRoot, alias, "junction");
    await expect(createInstance(configRoot)).rejects.toThrow(/protected/);
    await expect(createInstance(alias)).rejects.toThrow(/protected/);
  });

  test("document folder names follow their platform's configuration policy", async () => {
    for (const folder of ["Windows", "AppData", "ProgramData"])
      write(root, `${folder}/note.txt`, `Fictional note in ${folder}`);
    const source = await createInstance(root);
    const page = await source.sync(null);
    const expected = process.platform === "win32" ? 0 : 3;
    expect(page.documents).toHaveLength(expected);
    expect(page.presentExternalIds).toHaveLength(expected);
    expect(page.issues).toEqual([]);
  });

  test("a fresh instance rereads original identities after a cursor reset and device renumbering", async () => {
    write(root, "retained.txt", "Fictional retained content");
    const stateDir = join(tmpDir, "state");
    mkdirSync(stateDir);
    const create = () =>
      definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: fakeSourceHost({ stateDir }),
      });
    let device = 77;
    for (const method of ["statSync", "lstatSync", "fstatSync"] as const) {
      const originalStat = fs[method];
      vi.spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
        const stat = Reflect.apply(originalStat, fs, args);
        return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
          dev: typeof stat.dev === "bigint" ? BigInt(device) : device,
        });
      }) as typeof originalStat);
    }
    const original = await (await create()).sync(null);
    const cursor = original.cursor as LocalFilesSyncCursor;
    // Installed identities must survive, including those minted by an older build.
    const retained = Object.values(cursor.fileMap)[0]!;
    retained.stableId = `ino:77:${retained.inode}`;
    retained.device = 77;
    await (await create()).sync(cursor);
    device = 88;
    const reread = await (await create()).sync(null);
    expect(reread.documents).toHaveLength(1);
    expect(reread.documents[0]!.externalId).toBe(retained.stableId);
    expect(reread.documents[0]!.content).toBe(original.documents[0]!.content);
    expect(reread.presentExternalIds).toEqual([retained.stableId]);
    const unchanged = await (await create()).sync(reread.cursor);
    expect(unchanged.documents).toEqual([]);
  });

  test("an uncommitted page retries the same identities after a collector restart", async () => {
    write(root, "retained.txt", "Fictional retained file");
    const create = () =>
      definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: fakeSourceHost({ stateDir: join(tmpDir, "state") }),
      });
    const committed = await (await create()).sync(null);
    write(root, "added.txt", "Fictional newly added file");
    const lost = await (await create()).sync(committed.cursor);
    expect(lost.documents).toHaveLength(1);
    const retry = await (await create()).sync(committed.cursor);
    expect(retry.documents).toEqual(lost.documents);
  });

  test("a paged reread keeps identities across another reboot and cursor reset", async () => {
    for (let i = 0; i < 123; i++) write(root, `note-${i}.txt`, `Fictional note ${i}`);
    const create = () =>
      definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: fakeSourceHost({ stateDir: join(tmpDir, "state") }),
      });
    const read = async () => {
      let cursor: LocalFilesSyncCursor | null = null;
      const documents = [];
      for (let page = 0; page < 10; page++) {
        const result = await (await create()).sync(cursor);
        documents.push(...result.documents);
        if (!result.hasMore) return documents;
        cursor = result.cursor;
      }
      throw new Error("File reread did not finish");
    };
    const first = await read();
    expect(first).toHaveLength(123);
    const again = await read();
    expect(again).toHaveLength(123);
    expect(again.map((doc) => [doc.title, doc.externalId])).toEqual(
      first.map((doc) => [doc.title, doc.externalId]),
    );
  });

  test("an unavailable extractor on reread retains an existing binary document's identity", async () => {
    write(root, "report.pdf", "Fictional PDF bytes");
    const create = (extract: boolean) =>
      definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: fakeSourceHost({
          stateDir: join(tmpDir, "state"),
          extractAttachment: async () =>
            extract ? { text: "Fictional full OCR text", truncated: false } : null,
        }),
      });
    const first = await (await create(true)).sync(null);
    expect(first.documents).toHaveLength(1);
    const reread = await (await create(false)).sync(null);
    expect(reread.documents).toEqual([]);
    expect(reread.presentExternalIds).toEqual([first.documents[0]!.externalId]);
  });

  test("a superseded read cannot replace a newer collector instance's identity journal", async () => {
    write(root, "report.pdf", "Fictional PDF bytes");
    let resume!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const create = (slow: boolean) =>
      definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: fakeSourceHost({
          stateDir: join(tmpDir, "state"),
          extractAttachment: async () => {
            if (slow) {
              started();
              await new Promise<void>((resolve) => {
                resume = resolve;
              });
            }
            return { text: "Fictional full OCR text", truncated: false };
          },
        }),
      });
    const stale = (await create(true)).sync(null);
    const refusal = expect(stale).rejects.toThrow("superseded");
    await ready;
    const current = await (await create(false)).sync(null);
    resume();
    await refusal;
    const reread = await (await create(false)).sync(null);
    expect(reread.documents[0]!.externalId).toBe(current.documents[0]!.externalId);
  });

  test("a moved binary keeps its record when extraction is unavailable on reread", async () => {
    write(root, "report.pdf", "Fictional PDF bytes");
    const create = (extract: boolean) =>
      definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: fakeSourceHost({
          stateDir: join(tmpDir, "state"),
          extractAttachment: async () =>
            extract ? { text: "Fictional full OCR text", truncated: false } : null,
        }),
      });
    const first = await (await create(true)).sync(null);
    renameSync(join(root, "report.pdf"), join(root, "renamed.pdf"));
    const reread = await (await create(false)).sync(null);
    expect(reread.documents).toEqual([]);
    expect(reread.presentExternalIds).toEqual([first.documents[0]!.externalId]);
  });

  test("initialization retains a legacy cursor independently of a later reset", async () => {
    write(root, "retained.txt", "Fictional retained content");
    const installed = await (await createInstance(root)).sync(null);
    const cursor = installed.cursor as LocalFilesSyncCursor;
    const entry = Object.values(cursor.fileMap)[0]!;
    entry.device = 77;
    entry.stableId = `ino:77:${entry.inode}`;
    // Construction, not a sync, must retain the installed identity map.
    const instance = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root], exclude: [] },
      host: {
        ...fakeSourceHost({ stateDir: join(tmpDir, "state") }),
        readSyncState: () => Promise.resolve({ e: 1, v: 1, s: sourceId, state: cursor }),
      },
    });
    const reread = await instance.sync(null);
    expect(reread.documents).toHaveLength(1);
    expect(reread.documents[0]!.externalId).toBe(entry.stableId);
  });

  test("a non-null empty legacy checkpoint cannot be mistaken for a fresh installation", async () => {
    write(root, "retained.txt", "Fictional retained content");
    await expect(
      definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: {
          ...fakeSourceHost({ stateDir: join(tmpDir, "state") }),
          readSyncState: async () => ({}),
        },
      }),
    ).rejects.toThrow("Saved file identities could not be restored");
  });

  test("a fresh empty folder commits a versioned identity map and initializes again", async () => {
    const stateDir = join(tmpDir, "state");
    const create = (saved: LocalFilesSyncCursor | null) =>
      definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: { ...fakeSourceHost({ stateDir }), readSyncState: async () => saved },
      });
    const first = await (await create(null)).sync(null);
    expect(first.documents).toEqual([]);
    expect(first.hasMore).toBe(false);
    expect(first.cursor).toMatchObject({ version: 1, fileMap: {} });
    const restarted = await create(first.cursor as LocalFilesSyncCursor);
    const second = await restarted.sync(null);
    expect(second.documents).toEqual([]);
    expect(second.cursor).toMatchObject({ version: 1, fileMap: {} });
  });

  test("indexes text files and skips the deny-list", async () => {
    write(root, "Insurance/quote.txt", "Harbor quote number 42, valid 30 days.");
    write(root, "notes.md", "# heading\nsome personal notes");
    write(root, "node_modules/lib/bundle.js", "console.log(1)");
    write(root, ".env", "SECRET=topsecretvalue");
    write(root, "shot.png", "fakepngbytes");
    write(root, "archive.zip", "fakezipbytes");
    write(root, ".DS_Store", "junk");
    const instance = await createInstance(root);
    const result = await instance.sync(null);
    const titles = result.documents.map((d) => d.title).sort();
    expect(titles).toEqual(["notes.md", "quote.txt"]);
    for (const doc of result.documents) {
      expect(doc.metadata.documentType).toBe("file");
      expect(doc.metadata.sourceUrl).toBeUndefined();
      expect(doc.extractedContentHash).toBeDefined();
    }
    expect(result.hasMore).toBe(false);
    expect(result.deletedExternalIds ?? []).toHaveLength(0);
  });

  test("editing a file after an atomic save retains its inherited stable identity", async () => {
    // Both versions carry one modification time, as two saves inside one
    // filesystem timestamp tick do; the save is told apart by its new file.
    const tick = new Date("2026-03-01T09:00:00Z");
    write(root, "plan.txt", "Fictional initial plan");
    utimesSync(join(root, "plan.txt"), tick, tick);
    const source = await createInstance(root);
    const first = await source.sync(null);
    const id = first.documents[0]!.externalId;
    write(root, "replacement.txt", "Fictional replacement plan");
    utimesSync(join(root, "replacement.txt"), tick, tick);
    renameSync(join(root, "replacement.txt"), join(root, "plan.txt"));
    const second = await source.sync(first.cursor);
    expect(second.documents[0]!.content).toContain("Fictional replacement plan");
    expect(second.documents[0]!.externalId).toBe(id);
    write(root, "plan.txt", "Fictional plan edited after replacement");
    const future = new Date(Date.now() + 10_000);
    utimesSync(join(root, "plan.txt"), future, future);
    const third = await source.sync(second.cursor);
    expect(third.documents[0]!.externalId).toBe(id);
    expect(third.presentExternalIds).toEqual([id]);
  });

  test("a change inside one timestamp tick is read when the file's size or identity moved", async () => {
    const tick = new Date("2026-03-01T09:00:00Z");
    write(root, "draft.txt", "Fictional draft, version one");
    utimesSync(join(root, "draft.txt"), tick, tick);
    const source = await createInstance(root);
    const first = await source.sync(null);
    const id = first.documents[0]!.externalId;

    // Saved over atomically with the same length and modification time.
    write(root, "draft.tmp.txt", "Fictional draft, version two");
    utimesSync(join(root, "draft.tmp.txt"), tick, tick);
    renameSync(join(root, "draft.tmp.txt"), join(root, "draft.txt"));
    const second = await source.sync(first.cursor);
    expect(second.documents.map((doc) => doc.externalId)).toEqual([id]);
    expect(second.documents[0]!.content).toContain("version two");

    // Rewritten in place to a new length, modification time unchanged.
    write(root, "draft.txt", "Fictional draft, version three and longer");
    utimesSync(join(root, "draft.txt"), tick, tick);
    const third = await source.sync(second.cursor);
    expect(third.documents.map((doc) => doc.externalId)).toEqual([id]);
    expect(third.documents[0]!.content).toContain("version three");

    // Nothing moved: nothing is read again.
    const fourth = await source.sync(third.cursor);
    expect(fourth.documents).toEqual([]);
    expect(fourth.presentExternalIds).toEqual([id]);
  });

  test("a stored brace glob keeps excluding files after configuration parsing", async () => {
    write(root, "private.txt", "Fictional private note");
    write(root, "private.md", "Fictional private markdown");
    write(root, "public.txt", "Fictional public note");
    const parsed = definition.config!.parse({ roots: root, exclude: "private.{txt,md}" });
    if (!parsed.ok) throw new Error("expected valid stored configuration");
    expect(parsed.value.exclude).toEqual(["private.{txt,md}"]);
    const source = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: parsed.value,
    });
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]?.content).toContain("Fictional public note");
  });

  test("an extglob group in an exclude pattern is literal, so a hostile one cannot stall the walk", async () => {
    // Against this name, `+(*a)` compiled as an extglob backtracks for tens of seconds.
    write(root, `${"a".repeat(25)}!.txt`, "Fictional note with a long name");
    write(root, "a.md", "Fictional note that an extglob group would match");
    const source = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root], exclude: ["+(*a)", "+(a|b).md"] },
    });
    const result = await source.sync(null);
    expect(result.documents.map((doc) => doc.content).sort()).toEqual([
      expect.stringContaining("Fictional note that an extglob group would match"),
      expect.stringContaining("Fictional note with a long name"),
    ]);
  });

  test("indexes documents in git repos and linked worktrees while preserving exclusions", async () => {
    write(root, "keep.txt", "ordinary document that stays indexed here");
    write(root, "repo/.git/HEAD", "ref: refs/heads/main");
    write(root, "repo/.git/internal.md", "git metadata must never be indexed");
    write(root, "repo/README.md", "# working tree readme");
    write(root, "repo/notes.txt", "working tree notes");
    write(root, "repo/.env", "FICTIONAL_SECRET=excluded");
    write(root, "repo/node_modules/dependency/README.md", "dependency documentation");
    write(root, "repo/build/output.txt", "generated build output");
    write(root, "repo/src/main.ts", "export const example = true;");
    // A linked worktree or submodule carries a .git file, not a directory.
    write(root, "wt/.git", "gitdir: /elsewhere/main/.git/worktrees/wt");
    write(root, "wt/code.md", "worktree notes");
    write(root, "vault/.obsidian/app.json", "{}");
    write(root, "vault/.git/HEAD", "ref: refs/heads/main");
    write(root, "vault/daily.md", "vault note that belongs to the obsidian source");
    const instance = await createInstance(root);
    const result = await instance.sync(null);
    expect(result.documents.map((d) => d.title).sort()).toEqual([
      "README.md",
      "code.md",
      "keep.txt",
      "notes.txt",
    ]);
    expect(result.hasMore).toBe(false);
    const unchanged = await instance.sync(result.cursor as LocalFilesSyncCursor);
    expect(unchanged.documents).toHaveLength(0);
    expect(unchanged.presentExternalIds?.sort()).toEqual(
      result.documents.map((d) => d.externalId).sort(),
    );
  });

  test("adding git metadata keeps indexed documents and their identities in the snapshot", async () => {
    write(root, "proj/a.txt", "first project file with indexable text");
    write(root, "proj/b.md", "# second project file with indexable text");
    write(root, "keep.txt", "a file outside the folder that becomes a repo");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    expect(first.documents).toHaveLength(3);

    write(root, "proj/.git/HEAD", "ref: refs/heads/main");
    write(root, "proj/.git/internal.md", "git metadata must never be indexed");
    const second = await instance.sync(first.cursor as LocalFilesSyncCursor);
    expect(second.documents).toHaveLength(0);
    expect(second.deletedExternalIds ?? []).toHaveLength(0);
    expect(second.presentExternalIds?.sort()).toEqual(
      first.documents.map((doc) => doc.externalId).sort(),
    );
    write(root, "proj/new.md", "new document inside the repository");
    const third = await instance.sync(second.cursor as LocalFilesSyncCursor);
    expect(third.documents.map((doc) => doc.title)).toEqual(["new.md"]);
    expect(third.presentExternalIds).toHaveLength(4);
  });

  test("discovers repository documents from an installed cursor without rebuilding", async () => {
    write(root, "keep.txt", "ordinary document indexed before repository discovery");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    // A cursor from before repository traversal contains only the sibling.
    write(root, "repo/.git/HEAD", "ref: refs/heads/main");
    write(root, "repo/README.md", "# newly eligible repository documentation");
    const second = await instance.sync(first.cursor);
    expect(second.documents.map((doc) => doc.title)).toEqual(["README.md"]);
    expect(second.presentExternalIds).toContain(first.documents[0]!.externalId);
    const third = await instance.sync(second.cursor);
    expect(third.documents).toHaveLength(0);
    expect(third.presentExternalIds?.sort()).toEqual(second.presentExternalIds?.sort());
  });

  test("git metadata cannot be indexed through file or directory aliases", async () => {
    write(root, "repo/.git/config", "fictional git metadata that must not be read");
    write(root, "repo/.git/objects/internal.md", "fictional internal metadata");
    write(root, "repo/README.md", "# eligible repository documentation");
    symlinkSync(join(root, "repo/.git/config"), join(root, "repo/config.txt"));
    symlinkSync(join(root, "repo/.git"), join(root, "repo/metadata"), "dir");
    const instance = await createInstance(root);
    const result = await instance.sync(null);
    expect(result.documents.map((doc) => doc.title)).toEqual(["README.md"]);
  });

  test("git metadata is refused as a root directly or through an alias", async () => {
    write(root, "repo/.git/objects/internal.md", "fictional internal metadata");
    const alias = join(root, "metadata");
    symlinkSync(join(root, "repo/.git"), alias, "dir");
    for (const metadataRoot of [join(root, "repo/.git"), join(root, "repo/.git/objects"), alias]) {
      expect(
        hostConfigIssues(definition.config!, { roots: [metadataRoot] }, nodePathProbe),
      ).toEqual([expect.objectContaining({ message: expect.stringContaining("protected") })]);
      await expect(createInstance(metadataRoot)).rejects.toThrow(/protected/);
    }
  });

  test("progress reports a running total across pages", async () => {
    for (let i = 0; i < 120; i++) {
      write(root, `f${i}.txt`, `paged file number ${i} with enough text to index`);
    }
    const instance = await createInstance(root);
    let cursor: LocalFilesSyncCursor | null = null;
    const seen: number[] = [];
    for (;;) {
      const result = await instance.sync(cursor);
      cursor = result.cursor as LocalFilesSyncCursor;
      seen.push(result.progress?.processed ?? -1);
      if (!result.hasMore) {
        // Only the first page (null cursor) reports "bootstrap"; later
        // pages report "incremental" while the totals stay cycle-pinned.
        expect(result.progress).toMatchObject({
          phase: "incremental",
          total: 120,
          processed: 120,
        });
        expect(cursor.cycleProcessed).toBeUndefined();
        expect(cursor.cycleQueueTotal).toBeUndefined();
        break;
      }
      expect(cursor.cycleQueueTotal).toBe(120);
    }
    expect(seen).toEqual([50, 100, 120]);
  });

  test("progress counts files worked through, so a cycle with skips still reaches its total", async () => {
    for (let i = 0; i < 60; i++) {
      write(root, `ok${i}.txt`, `indexable file number ${i} with enough text`);
    }
    // No extractor wired: every pdf records a terminal skip, draining the
    // queue without emitting.
    for (let i = 0; i < 60; i++) {
      write(root, `skip${i}.pdf`, Buffer.from("%PDF-1.4 fake"));
    }
    const instance = await createInstance(root);
    let cursor: LocalFilesSyncCursor | null = null;
    let total = 0;
    const seen: number[] = [];
    for (;;) {
      const result = await instance.sync(cursor);
      total += result.documents.length;
      cursor = result.cursor as LocalFilesSyncCursor;
      seen.push(result.progress?.processed ?? -1);
      if (!result.hasMore) {
        expect(result.progress).toMatchObject({ total: 120, processed: 120 });
        break;
      }
    }
    expect(total).toBe(60);
    expect(seen).toEqual([50, 100, 120]);

    // An unchanged tree queues nothing, so a re-check reports no total.
    const again = await instance.sync(cursor);
    expect(again.documents).toEqual([]);
    expect(again.progress).toBeUndefined();
  });

  test.each(["directory", "file"])("accepts a git repository root with a .git %s", async (kind) => {
    const repo = join(root, "proj");
    write(root, "proj/README.md", "# selected repository documentation");
    if (kind === "directory") {
      write(root, "proj/.git/internal.md", "git metadata must never be indexed");
    } else {
      write(root, "proj/.git", "gitdir: /elsewhere/main/.git/worktrees/proj");
    }
    expect(
      hostConfigIssues(definition.config!, { roots: [repo], exclude: [] }, nodePathProbe),
    ).toEqual([]);
    const instance = await createInstance(repo);
    const result = await instance.sync(null);
    expect(result.documents.map((doc) => doc.title)).toEqual(["README.md"]);
  });

  test("binary files extract through the injected pipeline", async () => {
    write(root, "quote.pdf", Buffer.from("%PDF-1.4 fake"));
    const instance = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root], exclude: [] },
      host: fakeSourceHost({
        stateDir: join(root, "..", "state"),
        extractAttachment: async () => ({ text: "Extracted PDF body text.", truncated: false }),
      }),
    });
    const result = await instance.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]!.content).toContain("Extracted PDF body text.");
    expect(result.documents[0]!.metadata.extra).toMatchObject({ mimeType: "application/pdf" });
  });

  test("a PDF that became a document is handed over for the preview of its first page", async () => {
    const pdf = Buffer.from("%PDF-1.4 fictional report");
    write(root, "report.pdf", pdf);
    write(root, "blank.pdf", Buffer.from("%PDF-1.4 fictional blank"));
    write(root, "note.txt", "Plain text has no page to show");
    const pictures = fakePictures();
    const instance = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root], exclude: [] },
      host: fakeSourceHost({
        stateDir: join(root, "..", "state"),
        pictures,
        extractAttachment: async (data) =>
          Buffer.from(data).includes("report")
            ? { text: "Fictional report body.", truncated: false }
            : null,
      }),
    });
    const { documents } = await instance.sync(null);
    const report = documents.find((doc) => doc.title === "report.pdf")!;
    expect(pictures.considered).toEqual([
      {
        externalId: report.externalId,
        data: expect.anything(),
        mimeType: "application/pdf",
        read: "text",
      },
    ]);
    expect(Buffer.from(pictures.considered[0]!.data).equals(pdf)).toBe(true);
  });

  test("binary files are recorded skipped when no extractor is wired", async () => {
    write(root, "quote.pdf", Buffer.from("%PDF-1.4 fake"));
    write(root, "note.txt", "plain text still indexed");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    expect(first.documents.map((d) => d.title)).toEqual(["note.txt"]);
    const cursor = first.cursor as LocalFilesSyncCursor;
    expect(cursor.fileMap[join(root, "quote.pdf")]?.skipped).toBe("unextractable");
    // The skip leaves the queue: the next cycle attempts nothing new.
    const second = await instance.sync(cursor);
    expect(second.documents).toHaveLength(0);
    expect(second.hasMore).toBe(false);
  });

  test("terminal extraction failures drain instead of pinning the queue", async () => {
    write(root, "blank.pdf", Buffer.from("%PDF-1.4 fake"));
    write(root, "ok.txt", "indexable text in the same cycle here");
    const instance = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root], exclude: [] },
      host: fakeSourceHost({
        stateDir: join(root, "..", "state"),
        extractAttachment: async () => null,
      }),
    });
    const first = await instance.sync(null);
    expect(first.documents.map((d) => d.title)).toEqual(["ok.txt"]);
    const cursor = first.cursor as LocalFilesSyncCursor;
    expect(cursor.fileMap[join(root, "blank.pdf")]?.skipped).toBe("unextractable");
    const second = await instance.sync(cursor);
    expect(second.hasMore).toBe(false);
    expect(second.deletedExternalIds ?? []).toHaveLength(0);
  });

  test("a file that failed extraction is attempted once per content, not once per cycle", async () => {
    write(root, "corrupt.pdf", Buffer.from("%PDF-1.4 fictional corrupt body"));
    const attempts: string[] = [];
    const instance = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root], exclude: [] },
      host: fakeSourceHost({
        stateDir: join(root, "..", "state"),
        extractAttachment: async (data) => {
          attempts.push(Buffer.from(data).toString("latin1"));
          return null;
        },
      }),
    });
    let cursor = (await instance.sync(null)).cursor as LocalFilesSyncCursor;
    expect(cursor.fileMap[join(root, "corrupt.pdf")]?.skipped).toBe("unextractable");
    for (let cycle = 0; cycle < 3; cycle++) {
      const result = await instance.sync(cursor);
      expect(result.documents).toEqual([]);
      cursor = result.cursor as LocalFilesSyncCursor;
    }
    expect(attempts).toHaveLength(1);

    // New content is a new attempt — once.
    write(root, "corrupt.pdf", Buffer.from("%PDF-1.4 fictional corrupt body, rewritten"));
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(root, "corrupt.pdf"), later, later);
    cursor = (await instance.sync(cursor)).cursor as LocalFilesSyncCursor;
    await instance.sync(cursor);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toContain("rewritten");
  });

  test("paged cycles terminate across many files", async () => {
    for (let i = 0; i < 120; i++) {
      write(root, `f${i}.txt`, `paged file number ${i} with enough text to index`);
    }
    const instance = await createInstance(root);
    let cursor: LocalFilesSyncCursor | null = null;
    let total = 0;
    let pages = 0;
    for (;;) {
      const result = await instance.sync(cursor);
      total += result.documents.length;
      pages += 1;
      cursor = result.cursor as LocalFilesSyncCursor;
      if (!result.hasMore) break;
      expect(pages).toBeLessThan(10);
    }
    expect(total).toBe(120);
  });

  test("rename keeps the stable externalId and emits no deletion", async () => {
    write(root, "a.txt", "move me please, same bytes stay");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    expect(first.documents).toHaveLength(1);
    const stableId = first.documents[0]!.externalId;
    const cursor = first.cursor as LocalFilesSyncCursor;

    write(root, "sub/b.txt", "move me please, same bytes stay");
    rmSync(join(root, "a.txt"));
    const second = await instance.sync(cursor);
    expect(second.documents).toHaveLength(1);
    expect(second.documents[0]!.externalId).toBe(stableId);
    expect(second.deletedExternalIds ?? []).toHaveLength(0);
  });

  test("a file saved by renaming a temporary copy over it keeps its identity", async () => {
    // Most editors save this way, so the path keeps its name but gains a new
    // inode. Minting a fresh id for it duplicated the document on every save
    // and left the old one to linger until its absence was confirmed.
    write(root, "budget.txt", "Quarterly budget draft for the harbour tier");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    const stableId = first.documents[0]!.externalId;
    // NTFS file IDs can exceed Number.MAX_SAFE_INTEGER, just as the provider's exact identities do.
    const before = statSync(join(root, "budget.txt"), { bigint: true }).ino;

    write(root, ".budget.txt.swp", "Quarterly budget, revised after review");
    utimesSync(join(root, ".budget.txt.swp"), new Date(), new Date(Date.now() + 5_000));
    renameSync(join(root, ".budget.txt.swp"), join(root, "budget.txt"));
    expect(statSync(join(root, "budget.txt"), { bigint: true }).ino).not.toBe(before);

    const second = await instance.sync(first.cursor as LocalFilesSyncCursor);
    expect(second.documents.map((doc) => doc.externalId)).toEqual([stableId]);
    expect(second.documents[0]!.content).toContain("revised after review");
    expect(second.presentExternalIds).toEqual([stableId]);
  });

  test("a new file at a moved file's old path does not take its identity", async () => {
    write(root, "plan.txt", "The original plan, moved into the archive");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    const stableId = first.documents[0]!.externalId;

    mkdirSync(join(root, "archive"));
    renameSync(join(root, "plan.txt"), join(root, "archive", "plan.txt"));
    write(root, "plan.txt", "A brand new plan written in its place");
    utimesSync(join(root, "plan.txt"), new Date(), new Date(Date.now() + 5_000));

    const second = await instance.sync(first.cursor as LocalFilesSyncCursor);
    const byTitle = new Map(second.documents.map((doc) => [doc.content, doc.externalId]));
    const moved = [...byTitle].find(([content]) => content.includes("original plan"));
    const fresh = [...byTitle].find(([content]) => content.includes("brand new plan"));
    expect(moved?.[1]).toBe(stableId);
    expect(fresh?.[1]).not.toBe(stableId);
  });

  test("a complete scan leaves a deleted file out of the snapshot it publishes", async () => {
    write(root, "gone.txt", "here today, gone tomorrow, certainly");
    write(root, "stays.txt", "this one is still here on the second pass");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    const goneId = first.documents.find((d) => d.title === "gone.txt")!.externalId;
    const staysId = first.documents.find((d) => d.title === "stays.txt")!.externalId;
    const cursor = first.cursor as LocalFilesSyncCursor;

    rmSync(join(root, "gone.txt"));
    const second = await instance.sync(cursor);
    expect(second.documents).toHaveLength(0);
    // Not yet a deletion: one scan can catch a file while it is being moved.
    expect(second.presentExternalIds).toEqual([staysId]);
    expect(second.presentExternalIds).not.toContain(goneId);
    expect(second.deletedExternalIds ?? []).toHaveLength(0);
  });

  test("a folder that would not read in full vouches for nothing, and forgets nothing", async () => {
    write(root, "keep.txt", "this file is deleted while a scan is blind");
    write(root, "blocked/inner.txt", "unreadable directory makes the scan incomplete");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    expect(first.documents).toHaveLength(2);
    const cursor = first.cursor as LocalFilesSyncCursor;

    rmSync(join(root, "keep.txt"));
    const denial = denyDirectoryReads(join(root, "blocked"));
    let blindCursor: LocalFilesSyncCursor;
    try {
      const second = await instance.sync(cursor);
      expect(second.permissionDenied).toBeUndefined();
      expect(second.presentExternalIds).toBeUndefined();
      expect(second.presentClaims).toBeUndefined();
      expect(second.membershipCoverage).toBeUndefined();
      blindCursor = second.cursor as LocalFilesSyncCursor;
      expect(Object.keys(blindCursor.fileMap)).toContain(join(root, "keep.txt"));
    } finally {
      denial.mockRestore();
    }
    // Sight restored: the file that went missing while the source was blind
    // is left out of the snapshot it can finally publish.
    const third = await instance.sync(blindCursor!);
    expect(third.presentExternalIds).toHaveLength(1);
    expect(
      (third.cursor as LocalFilesSyncCursor).fileMap[join(root, "keep.txt")]?.missing,
    ).toBeDefined();
  });

  test("a folder that will not open leaves the rest of its parent read, and is named", async () => {
    write(root, "aa-closed/inner.txt", "a note inside the folder that stays closed");
    write(root, "zz-open/after.txt", "a note the walk reaches after the closed folder");
    const instance = await createInstance(root);
    const denial = denyDirectoryReads(join(root, "aa-closed"));
    try {
      const page = await instance.sync(null);
      expect(page.permissionDenied).toBeUndefined();
      expect(page.documents.map((doc) => doc.title)).toEqual(["after.txt"]);
      expect(page.presentExternalIds).toBeUndefined();
      expect(page.issues?.map((issue) => issue.message).join()).toContain("aa-closed");
    } finally {
      denial.mockRestore();
    }
  });

  test("a folder that is gone is named, keeps what it held, and is read again once back", async () => {
    write(root, "kept.txt", "a note in a folder on a disk that gets unplugged");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    renameSync(root, `${root}-away`);
    const away = await instance.sync(first.cursor);
    expect(away.presentExternalIds).toBeUndefined();
    expect(away.deletedExternalIds ?? []).toEqual([]);
    expect(away.issues).toHaveLength(1);
    expect(away.issues![0]).toMatchObject({
      code: "snapshot-withheld",
      message: expect.stringMatching(/^This folder is no longer on this computer: /u),
    });
    renameSync(`${root}-away`, root);
    const back = await instance.sync(away.cursor);
    expect(back.presentExternalIds).toEqual(first.presentExternalIds);
    expect(back.issues).toEqual([]);
  });

  test("a file that will not open is named, costs only itself, and is read once it opens", async () => {
    write(root, "closed.txt", "a note that will not open at first");
    write(root, "open.txt", "a note that opens from the start");
    const instance = await createInstance(root);
    const denial = denyFileOpen(join(root, "closed.txt"));
    let cursor;
    try {
      for (const expected of [["open.txt"], []]) {
        const page = await instance.sync(cursor ?? null);
        expect(page.permissionDenied).toBeUndefined();
        expect(page.documents.map((doc) => doc.title)).toEqual(expected);
        const issue = page.issues?.find(({ code }) => code === "local-files-unopened-file");
        expect(issue).toMatchObject({ count: 1, kind: "permission", scope: "item" });
        expect(issue!.message).toContain("closed.txt");
        cursor = page.cursor;
      }
    } finally {
      denial.mockRestore();
    }
    const read = await instance.sync(cursor!);
    expect(read.documents.map((doc) => doc.title)).toEqual(["closed.txt"]);
    expect(read.issues).toEqual([]);
  });

  test("files that will not open are tried once in a cycle of several pages", async () => {
    for (let i = 0; i < 120; i++) write(root, `note-${i}.txt`, `Fictional note number ${i}`);
    const instance = await createInstance(root);
    const opens = vi.spyOn(fs, "openSync").mockImplementation(() => {
      throw Object.assign(new Error("Fictional file access denied"), { code: "EACCES" });
    });
    try {
      let cursor = null;
      for (let cycle = 1; cycle <= 2; cycle++) {
        let pages = 0;
        for (let more = true; more && pages < 10; pages++) {
          const page = await instance.sync(cursor);
          cursor = page.cursor;
          more = page.hasMore;
        }
        expect(pages).toBe(3);
        const tried = opens.mock.calls.filter(([path]) => String(path).includes("note-"));
        expect(tried).toHaveLength(120 * cycle);
      }
    } finally {
      opens.mockRestore();
    }
  });

  test("one blind folder does not stop a healthy sibling vouching for itself", async () => {
    // The whole point of claiming folder by folder: an unmounted drive holding
    // one folder should not stop the source noticing a deletion in another.
    const healthy = join(tmpDir, "healthy");
    mkdirSync(healthy, { recursive: true });
    write(root, "blocked/inner.txt", "the folder this lives in goes dark");
    write(healthy, "gone.txt", "deleted while the sibling folder is dark");
    write(healthy, "stays.txt", "still here while the sibling folder is dark");
    const instance = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root, healthy], exclude: [] },
    });
    const first = await instance.sync(null);
    expect(first.documents).toHaveLength(3);
    const staysId = first.documents.find((d) => d.title === "stays.txt")!.externalId;
    const cursor = first.cursor as LocalFilesSyncCursor;

    rmSync(join(healthy, "gone.txt"));
    const denial = denyDirectoryReads(join(root, "blocked"));
    try {
      const second = await instance.sync(cursor);
      // No whole-source snapshot — one folder is unreadable — but the folder
      // that read cleanly still says exactly what it holds.
      expect(second.presentExternalIds).toBeUndefined();
      expect(second.presentClaims).toEqual([
        { partition: healthy, ids: [staysId], membershipCoverage: "all-history" },
      ]);
      expect(second.membershipCoverage).toBeUndefined();
      expect(second.issues).toEqual([
        expect.objectContaining({ code: "snapshot-withheld" }),
        expect.objectContaining({ code: "local-files-pending-deletion" }),
      ]);
      // And the dark folder's own files are still tracked, so nothing under
      // it is proposed for deletion.
      expect(Object.keys((second.cursor as LocalFilesSyncCursor).fileMap)).toContain(
        join(root, "blocked/inner.txt"),
      );
    } finally {
      denial.mockRestore();
    }
  });

  describe("a folder named in a spelling the disk does not use", () => {
    // Every file this source sees has been through `realpathSync`, and what
    // the operator typed has not. When the two drift apart nothing can be
    // attributed to a folder — and the failure is silent, so these pin it.
    const spellings: Array<[string, (root: string) => string]> = [
      ["with a trailing slash", (r) => `${r}/`],
      ["with a redundant segment", (r) => join(r, ".")],
      [
        "through a symlink to it",
        (r) => {
          const link = `${r}-link`;
          symlinkSync(r, link);
          return link;
        },
      ],
    ];

    for (const [label, spell] of spellings) {
      test(`${label} still attributes its files and vouches for them`, async () => {
        write(root, "note.txt", "a file in a folder spelled another way");
        const instance = await createInstance(spell(root));
        const page = await instance.sync(null);

        expect(page.documents).toHaveLength(1);
        expect(page.documents[0]!.partitionKey).toBeDefined();
        // The dangerous failure is not a wrong id but an empty snapshot: it
        // reads as "this source holds nothing", and everything stored for it
        // is then swept.
        expect(page.presentExternalIds).toEqual([page.documents[0]!.externalId]);
      });
    }
  });

  test("a folder taken out of the settings leaves the inventory and keeps reconciling on later cycles", async () => {
    // The steady-state tick: nothing changed, so the page carries no
    // documents and no stray-document check can fire. If attribution silently
    // produced nothing, an unguarded snapshot would be `[]` — an instruction
    // to delete the whole corpus.
    write(root, "note.txt", "indexed once, then never touched again");
    const instance = await createInstance(root);
    const first = await instance.sync(null);
    expect(first.documents).toHaveLength(1);

    // A folder that is no longer configured: its tracked file is under no
    // folder this cycle can name.
    const elsewhere = join(tmpDir, "Elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    write(elsewhere, "other.txt", "a file in the only folder still configured");
    const narrowed = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [elsewhere], exclude: [] },
    });
    const second = await narrowed.sync(first.cursor as LocalFilesSyncCursor);

    const surviving = second.documents[0]!.externalId;
    expect(second.presentExternalIds).toEqual([surviving]);
    expect(
      (second.cursor as LocalFilesSyncCursor).fileMap[join(root, "note.txt")]?.missing,
    ).toBeDefined();
    let cursor = second.cursor;
    for (let cycle = 0; cycle < 3; cycle++) {
      const page = await narrowed.sync(cursor as LocalFilesSyncCursor);
      expect(page.presentExternalIds).toEqual([surviving]);
      cursor = page.cursor;
    }
  });

  test("long roots use bounded stable partitions and legacy unchanged files are re-stamped", async () => {
    const deep = join(root, ...Array.from({ length: 4 }, (_, n) => `${n}-${"nested".repeat(12)}`));
    mkdirSync(deep, { recursive: true });
    write(deep, "note.txt", "A fictional note in a deep folder");
    const source = await createInstance(deep);
    const first = await source.sync(null);
    const partition = first.documents[0]!.partitionKey!;
    expect(deep.length).toBeGreaterThan(256);
    expect(partition.length).toBeLessThanOrEqual(256);
    const legacy = JSON.parse(JSON.stringify(first.cursor)) as LocalFilesSyncCursor;
    for (const entry of Object.values(legacy.fileMap)) delete entry.partitionKey;
    const restamped = await source.sync(legacy);
    expect(restamped.documents).toHaveLength(1);
    expect(restamped.documents[0]).toMatchObject({
      externalId: first.documents[0]!.externalId,
      partitionKey: partition,
    });
    expect((await source.sync(restamped.cursor)).documents).toEqual([]);
  });

  test("a configured missing mount keeps its cursor until it returns", async () => {
    write(root, "note.txt", "A note before the mount disappears");
    const first = await (await createInstance(root)).sync(null);
    const moved = join(tmpDir, "unmounted");
    const { renameSync } = await import("node:fs");
    renameSync(root, moved);
    const source = await createInstance(root);
    for (let cycle = 0; cycle < 3; cycle++) {
      const page = await source.sync(first.cursor);
      expect(page.presentExternalIds).toBeUndefined();
      expect((page.cursor as LocalFilesSyncCursor).fileMap).toEqual(
        (first.cursor as LocalFilesSyncCursor).fileMap,
      );
    }
    renameSync(moved, root);
    expect((await source.sync(first.cursor)).presentExternalIds).toEqual(first.presentExternalIds);
  });

  describe("a file that is present but was not read this cycle", () => {
    // Each of these used to leave the file out of the scan, which under a
    // snapshot is indistinguishable from the file having been deleted.
    test("an evicted iCloud file keeps the document it already has", async () => {
      write(root, "report.pdf", "%PDF-1.4 a report that gets evicted later");
      const instance = await definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        config: { roots: [root], exclude: [] },
        host: fakeSourceHost({
          stateDir: join(root, "..", "state"),
          extractAttachment: async () => ({ text: "The report body text.", truncated: false }),
        }),
      });
      const first = await instance.sync(null);
      const reportId = first.documents[0]!.externalId;

      // macOS evicts by hiding the file and re-suffixing it.
      rmSync(join(root, "report.pdf"));
      write(root, ".report.pdf.icloud", "placeholder");
      const second = await instance.sync(first.cursor as LocalFilesSyncCursor);

      expect(second.presentExternalIds).toContain(reportId);
      expect(Object.keys((second.cursor as LocalFilesSyncCursor).fileMap)).toContain(
        join(root, "report.pdf"),
      );
    });

    test("a second hard link appearing does not evict the document", async () => {
      write(root, "note.txt", "one file that later gains a second name");
      const instance = await createInstance(root);
      const first = await instance.sync(null);
      const noteId = first.documents[0]!.externalId;

      linkSync(join(root, "note.txt"), join(root, "note-backup.txt"));
      const second = await instance.sync(first.cursor as LocalFilesSyncCursor);

      expect(second.presentExternalIds).toContain(noteId);
    });

    test("a file whose mtime falls outside the ingestion window is not gone", async () => {
      write(root, "old.txt", "restored from a backup with its old timestamp");
      const cutoff = new Date("2020-01-01T00:00:00Z").toISOString();
      const instance = await definition.create!({
        accountId: "host",
        sourceId,
        providerId,
        dataCutoff: cutoff,
        config: { roots: [root], exclude: [] },
      });
      const first = await instance.sync(null);
      const oldId = first.documents[0]!.externalId;

      // A restore that preserves the original timestamp puts the file behind
      // the window that governs what is worth reading.
      utimesSync(join(root, "old.txt"), new Date("2019-06-01"), new Date("2019-06-01"));
      const second = await instance.sync(first.cursor as LocalFilesSyncCursor);

      expect(second.documents).toHaveLength(0);
      expect(second.presentExternalIds).toContain(oldId);
      expect(second.membershipCoverage).toBe("all-history");
    });
  });

  test("a file under two configured folders belongs to the innermost one", async () => {
    // Both folders contain it, and only one may claim it: a document vouched
    // for twice is vouched for by whichever claim is evaluated last, which is
    // not a decision either folder made.
    const inner = join(root, "Projects");
    mkdirSync(join(inner, "deep"), { recursive: true });
    write(inner, "deep/spec.txt", "a file only reachable below the nested folder");
    write(root, "top.txt", "a file directly in the outer folder");
    const instance = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root, inner], exclude: [] },
    });
    const page = await instance.sync(null);

    const specId = page.documents.find((d) => d.title === "spec.txt")!.externalId;
    // The nested folder is the longest match, so the file belongs to it.
    expect(page.documents.find((d) => d.title === "spec.txt")!.partitionKey).toBe(inner);
    expect(page.presentExternalIds).toContain(specId);
  });

  test("every document names the folder it came from, so a claim can reach it", async () => {
    const other = join(tmpDir, "other");
    mkdirSync(other, { recursive: true });
    write(root, "here.txt", "a file in the first configured folder");
    write(other, "there.txt", "a file in the second configured folder");
    const instance = await definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root, other], exclude: [] },
    });
    const page = await instance.sync(null);
    expect(page.documents.find((d) => d.title === "here.txt")!.partitionKey).toBe(root);
    expect(page.documents.find((d) => d.title === "there.txt")!.partitionKey).toBe(other);
  });

  test("symlinks escaping the root and hardlinks are refused", async () => {
    const outside = join(tmpDir, "outside.txt");
    writeFileSync(outside, "Outside text that must never be indexed here");
    symlinkSync(outside, join(root, "linked.txt"));
    linkSync(outside, join(root, "hard.txt"));
    write(root, "ok.txt", "inside text that is indexed normally here");
    const instance = await createInstance(root);
    const result = await instance.sync(null);
    expect(result.documents.map((d) => d.title)).toEqual(["ok.txt"]);
  });

  test("symlink aliases inside the root emit one document", async () => {
    write(root, "real.txt", "same bytes reachable twice in one page here");
    symlinkSync(join(root, "real.txt"), join(root, "alias.txt"));
    const instance = await createInstance(root);
    const result = await instance.sync(null);
    expect(result.documents).toHaveLength(1);
    const ids = result.documents.map((d) => d.externalId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("watch declarations cover the roots and allow-listed extensions", async () => {
    const instance = await createInstance(root);
    expect(instance.watchPaths).toEqual([root]);
    expect(instance.watchDirectoryPaths).toEqual([root]);
    expect(instance.watchFileExtensions).toContain(".pdf");
    expect(instance.watchFileExtensions).toContain(".txt");
    expect(instance.watchFileExtensions).not.toContain(".png");
  });

  test("descriptor carries the generally available partitioned contract", () => {
    expect(definition.id).toBe("local-files");
    expect(definition.experimental).toBeFalsy();
    expect(definition.multiDevice).toEqual({ mode: "partitioned" });
    expect(definition.singleInstance).toBe(true);
    expect(definition.supportedPlatforms).toEqual(["darwin", "linux", "win32"]);
    expect(definition.defaultSourcePrior).toBe(-0.15);
  });

  test("icon is a self-contained Lucide folders glyph", () => {
    expect(definition.icon?.sfSymbol).toBe("folder");
    const uri = definition.icon?.imageDataUri ?? "";
    expect(uri.startsWith("data:image/svg+xml;base64,")).toBe(true);
    const svg = Buffer.from(uri.split(",")[1]!, "base64").toString("utf-8");
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain("<path");
  });
});
