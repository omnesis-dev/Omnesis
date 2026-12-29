// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A file whose text is longer than one document carries is indexed as
 * continuation parts that every inventory names, and a file past the size
 * this source reads is recorded as skipped and reported.
 */

import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId, documentContinuationProblem } from "@omnesis/types";
import { FILE_PART_CHARS, PAGE_TEXT_BUDGET_CHARS } from "./policy.js";
import { displayLocalFilePath as displayPath } from "./paths.js";
import { localFilesStateSpec } from "./state.js";
import { partsOf } from "./types.js";
import definition from "./index.js";
import type { SourceInstance, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { LocalFilesSyncCursor } from "./types.js";

const sourceId = SourceId("local-files:host");
const providerId = ProviderId("local-files:host");

function bodyOf(doc: DocumentInput): string {
  return doc.content.slice(doc.content.indexOf("\n---\n\n") + "\n---\n\n".length);
}

describe("local-files, a text longer than one document carries", () => {
  let tmpDir: string;
  let root: string;
  let clock = 1_700_000_000;

  beforeEach(() => {
    tmpDir = realpathSync(
      mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "local-files-parts-")),
    );
    root = join(tmpDir, "Docs");
    mkdirSync(root, { recursive: true });
  });

  afterEach(() => rmSync(tmpDir, { recursive: true, force: true }));

  /** Write a file with a modification time later than every earlier write. */
  function write(rel: string, content: string | Uint8Array): void {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    clock += 10;
    utimesSync(full, clock, clock);
  }

  async function createInstance(
    config: Record<string, unknown> = {},
    extractAttachment?: AttachmentExtractFn,
  ): Promise<SourceInstance> {
    return definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root], exclude: [], ...config },
      host: fakeSourceHost({
        stateDir: join(tmpDir, "state"),
        ...(extractAttachment ? { extractAttachment } : {}),
      }),
    });
  }

  function stateAt(result: SyncResult, rel: string) {
    return (result.cursor as LocalFilesSyncCursor).fileMap[join(root, rel)];
  }

  const big = (parts: number, fill = "z"): string =>
    fill.repeat(FILE_PART_CHARS * (parts - 1) + 10);

  test("a file of exactly the document size is one document, byte for byte", async () => {
    const text = "x".repeat(FILE_PART_CHARS);
    write("log.txt", text);
    const result = await (await createInstance()).sync(null);

    expect(result.documents).toHaveLength(1);
    const doc = result.documents[0]!;
    // The location line is the platform's spelling of the path; the text after
    // the rule is the file, whole.
    expect(doc.content).toMatch(/\*\*Location:\*\* .*log\.txt\n\n---\n\n/);
    expect(doc.content.endsWith(`\n\n---\n\n${text}`)).toBe(true);
    expect(doc.continuation).toEqual({ of: doc.externalId, part: 1, parts: 1 });
    expect(stateAt(result, "log.txt")?.parts).toBeUndefined();
    expect(result.presentExternalIds).toEqual([doc.externalId]);
    expect(result.issues).toEqual([]);
  });

  test("a file one byte longer is two documents, both named in the inventory and filed together", async () => {
    const text = "x".repeat(FILE_PART_CHARS + 1);
    write("log.txt", text);
    const result = await (await createInstance()).sync(null);

    expect(result.documents).toHaveLength(2);
    const [first, second] = result.documents as [DocumentInput, DocumentInput];
    expect(first.externalId).toMatch(/^file:/);
    expect(second.externalId).toBe(`${first.externalId}#part-2`);
    expect(result.documents.map(bodyOf).join("")).toBe(text);
    for (const doc of result.documents) {
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(doc.partitionKey).toBe(first.partitionKey);
      expect(doc.partitionKey).toBeDefined();
    }
    expect(second.title).toBe("log.txt (part 2 of 2)");
    expect(stateAt(result, "log.txt")).toMatchObject({ stableId: first.externalId, parts: 2 });
    expect(result.presentExternalIds).toEqual([first.externalId, second.externalId]);
    expect(result.issues).toEqual([]);
  });

  test("a file heavier than the document size in bytes but not in characters is one document", async () => {
    // Two bytes a character: 1.2 MB on disk, 600,000 characters of text.
    const text = "é".repeat(600_000);
    write("accents.txt", text);
    const result = await (await createInstance()).sync(null);
    expect(result.documents).toHaveLength(1);
    expect(bodyOf(result.documents[0]!)).toBe(text);
  });

  test("an unchanged file is not sent again, and its parts stay in every later inventory", async () => {
    write("log.txt", big(3));
    write("note.txt", "A short fictional note about nothing in particular.");
    const instance = await createInstance();
    const first = await instance.sync(null);
    const ids = first.documents
      .filter((d) => d.title.startsWith("log.txt"))
      .map((d) => d.externalId);
    expect(ids).toHaveLength(3);

    const quiet = await instance.sync(first.cursor);
    expect(quiet.documents).toEqual([]);
    expect(new Set(quiet.presentExternalIds)).toEqual(
      new Set([...ids, first.documents.find((d) => d.title === "note.txt")!.externalId]),
    );

    // Touched, same bytes: read again, found unchanged, sent to nobody.
    clock += 10;
    utimesSync(join(root, "log.txt"), clock, clock);
    const touched = await instance.sync(quiet.cursor);
    expect(touched.documents).toEqual([]);
    expect(stateAt(touched, "log.txt")?.parts).toBe(3);
    expect(touched.presentExternalIds).toHaveLength(4);
  });

  test("a file that grows and then shrinks declares each new count and the inventory follows", async () => {
    write("log.txt", big(2));
    const instance = await createInstance();
    const first = await instance.sync(null);
    const id = first.documents[0]!.externalId;

    write("log.txt", big(3));
    const grown = await instance.sync(first.cursor);
    expect(grown.documents.map((d) => d.externalId)).toEqual([id, `${id}#part-2`, `${id}#part-3`]);
    expect(grown.documents.map((d) => d.continuation?.parts)).toEqual([3, 3, 3]);
    expect(grown.presentExternalIds).toEqual([id, `${id}#part-2`, `${id}#part-3`]);

    write("log.txt", "now short");
    const shrunk = await instance.sync(grown.cursor);
    expect(shrunk.documents).toHaveLength(1);
    expect(shrunk.documents[0]!.externalId).toBe(id);
    expect(shrunk.documents[0]!.continuation).toEqual({ of: id, part: 1, parts: 1 });
    expect(stateAt(shrunk, "log.txt")?.parts).toBeUndefined();
    expect(shrunk.presentExternalIds).toEqual([id]);
  });

  test("an edit that keeps the count but changes only a later part sends the file again", async () => {
    write("log.txt", big(2, "a"));
    const instance = await createInstance();
    const first = await instance.sync(null);
    const edited = `${big(2, "a").slice(0, -1)}b`;
    write("log.txt", edited);
    const second = await instance.sync(first.cursor);
    expect(second.documents).toHaveLength(2);
    expect(second.documents[0]!.contentHash).toBe(first.documents[0]!.contentHash);
    expect(second.documents[1]!.contentHash).not.toBe(first.documents[1]!.contentHash);
  });

  test("a deleted file leaves the inventory with every one of its documents", async () => {
    write("log.txt", big(3));
    write("note.txt", "A short fictional note about nothing in particular.");
    const instance = await createInstance();
    const first = await instance.sync(null);
    const kept = first.documents.find((d) => d.title === "note.txt")!.externalId;

    rmSync(join(root, "log.txt"));
    const result = await instance.sync(first.cursor);
    expect(result.presentExternalIds).toEqual([kept]);
    expect(stateAt(result, "log.txt")?.missing).toBeDefined();
  });

  test("a renamed file keeps its ids, parts included", async () => {
    write("log.txt", big(2));
    const instance = await createInstance();
    const first = await instance.sync(null);
    const ids = first.documents.map((d) => d.externalId);

    renameSync(join(root, "log.txt"), join(root, "archive.txt"));
    const moved = await instance.sync(first.cursor);
    expect(moved.documents.map((d) => d.externalId)).toEqual(ids);
    expect(moved.documents.map((d) => d.title)).toEqual([
      "archive.txt",
      "archive.txt (part 2 of 2)",
    ]);
    expect(moved.presentExternalIds).toEqual(ids);
    expect(stateAt(moved, "archive.txt")?.parts).toBe(2);
  });

  test("a long text read through the pipeline is split the same way, extras on every part", async () => {
    write("report.pdf", Buffer.from("%PDF-1.4 fake"));
    const text = big(3, "p");
    const instance = await createInstance({}, async () => ({
      text,
      truncated: false,
      pages: 12,
      extra: { ocr: true },
    }));
    const result = await instance.sync(null);
    expect(result.documents).toHaveLength(3);
    expect(result.documents.map(bodyOf).join("")).toBe(text);
    for (const doc of result.documents) {
      expect(doc.metadata.extra).toMatchObject({
        ocr: true,
        pages: 12,
        mimeType: "application/pdf",
      });
    }
    expect(stateAt(result, "report.pdf")?.parts).toBe(3);
  });

  test("a page ends once it has read its budget of text, and only the last page takes inventory", async () => {
    const files = 6;
    const each = Math.ceil(PAGE_TEXT_BUDGET_CHARS / 4);
    for (let i = 0; i < files; i += 1) write(`f${i}.txt`, String(i).repeat(each));
    const instance = await createInstance();

    const first = await instance.sync(null);
    expect(first.hasMore).toBe(true);
    expect(new Set(first.documents.map((d) => d.title.slice(0, 2)))).toEqual(
      new Set(["f0", "f1", "f2", "f3"]),
    );
    expect(first.presentExternalIds).toBeUndefined();
    expect(first.issues).toBeUndefined();
    expect(first.progress).toMatchObject({ total: files, processed: 4 });

    const second = await instance.sync(first.cursor);
    expect(second.hasMore).toBeFalsy();
    expect(new Set(second.documents.map((d) => d.title.slice(0, 2)))).toEqual(
      new Set(["f4", "f5"]),
    );
    const everyId = [...first.documents, ...second.documents].map((d) => d.externalId);
    expect(new Set(second.presentExternalIds)).toEqual(new Set(everyId));
    expect(everyId.length).toBeGreaterThan(files);
  });
});

describe("local-files, a file too large to read", () => {
  let tmpDir: string;
  let root: string;
  let clock = 1_700_100_000;

  beforeEach(() => {
    tmpDir = realpathSync(
      mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "local-files-large-")),
    );
    root = join(tmpDir, "Docs");
    mkdirSync(root, { recursive: true });
  });

  afterEach(() => rmSync(tmpDir, { recursive: true, force: true }));

  function write(rel: string, content: string): void {
    const full = join(root, rel);
    writeFileSync(full, content);
    clock += 10;
    utimesSync(full, clock, clock);
  }

  async function createInstance(attachmentMaxSizeBytes: number): Promise<SourceInstance> {
    return definition.create!({
      accountId: "host",
      sourceId,
      providerId,
      config: { roots: [root], exclude: [] },
      sourceConfig: { enabled: true, attachmentMaxSizeBytes },
      host: fakeSourceHost({ stateDir: join(tmpDir, "state") }),
    });
  }

  const fileMapOf = (result: SyncResult) => (result.cursor as LocalFilesSyncCursor).fileMap;

  test("a text file is read whole up to the size limit and skipped, with a report, one byte past it", async () => {
    const limit = 2_500_000;
    write("at.txt", "a".repeat(limit));
    write("over.txt", "b".repeat(limit + 1));
    const result = await (await createInstance(limit)).sync(null);

    expect(result.documents.map((d) => d.title)).toEqual([
      "at.txt",
      "at.txt (part 2 of 3)",
      "at.txt (part 3 of 3)",
    ]);
    expect(fileMapOf(result)[join(root, "over.txt")]).toMatchObject({
      skipped: "too-large",
      contentHash: "",
    });
    expect(result.issues).toEqual([
      {
        scope: "item",
        kind: "unknown",
        code: "local-files-oversized-file",
        count: 1,
        message: `1 file is too large to read and is not indexed: larger than the 2.4 MiB this source reads: ${displayPath(join(root, "over.txt"))}.`,
      },
    ]);
    // Nothing is stored for the skipped file; its id is still claimed, as
    // for every tracked file.
    expect(result.presentExternalIds).toHaveLength(4);
  });

  test("a size limit set below one document's worth never lowers the text limit under it", async () => {
    write("at.txt", "a".repeat(1_000_000));
    write("over.txt", "b".repeat(1_000_001));
    const result = await (await createInstance(10)).sync(null);
    expect(result.documents.map((d) => d.title)).toEqual(["at.txt"]);
    expect(fileMapOf(result)[join(root, "over.txt")]?.skipped).toBe("too-large");
    expect(result.issues).toEqual([expect.objectContaining({ count: 1 })]);
  });

  test("the report repeats while the file stays too large and clears when it shrinks", async () => {
    write("over.txt", "b".repeat(1_000_001));
    const instance = await createInstance(10);
    const first = await instance.sync(null);
    expect(first.issues).toHaveLength(1);

    const quiet = await instance.sync(first.cursor);
    expect(quiet.documents).toEqual([]);
    expect(quiet.issues).toEqual([expect.objectContaining({ code: "local-files-oversized-file" })]);

    write("over.txt", "small again");
    const shrunk = await instance.sync(quiet.cursor);
    expect(shrunk.documents.map((d) => d.title)).toEqual(["over.txt"]);
    expect(shrunk.issues).toEqual([]);
  });

  test("a file in parts that grows past the limit keeps its stored documents in the inventory", async () => {
    const limit = 2_500_000;
    write("log.txt", "c".repeat(FILE_PART_CHARS + 10));
    const instance = await createInstance(limit);
    const first = await instance.sync(null);
    const ids = first.documents.map((d) => d.externalId);
    expect(ids).toHaveLength(2);

    write("log.txt", "c".repeat(limit + 1));
    const result = await instance.sync(first.cursor);
    expect(result.documents).toEqual([]);
    expect(fileMapOf(result)[join(root, "log.txt")]).toMatchObject({
      skipped: "too-large",
      stableId: ids[0],
      parts: 2,
    });
    expect(result.presentExternalIds).toEqual(ids);
    expect(result.issues).toHaveLength(1);
  });
});

describe("local-files, the stored count of a file's documents", () => {
  test("anything that is not a count of two or more is one document", () => {
    expect(partsOf({})).toBe(1);
    expect(partsOf({ parts: 2 })).toBe(2);
    expect(partsOf({ parts: 1000 })).toBe(1000);
    for (const parts of [0, 1, -4, 2.5, 1001, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(partsOf({ parts })).toBe(1);
    }
  });

  test("a stored state with a count decodes, and one whose count is not a number does not", () => {
    const state = (parts: unknown) => ({
      version: 1,
      fileMap: {
        "/fictional/Docs/log.txt": {
          mtime: 1,
          contentHash: "h",
          rawHash: "r",
          size: 3,
          inode: 4,
          device: 5,
          stableId: "file:1",
          ...(parts === undefined ? {} : { parts }),
        },
      },
    });
    expect(localFilesStateSpec.decode(state(undefined))).not.toBeNull();
    expect(localFilesStateSpec.decode(state(3))).not.toBeNull();
    expect(localFilesStateSpec.decode(state("3"))).toBeNull();
  });
});
