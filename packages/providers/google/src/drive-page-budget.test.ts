// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A listing page is sent to the gateway as one request. Files whose text
 * takes several documents each can come to more than one request carries,
 * so the page is committed in several, resuming within it, and the walk
 * moves past it only once every file on it is written.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";
import { extractPhonesFromText } from "@omnesis/core";
import { DRIVE_MAX_CONTENT_SIZE } from "./constants.js";
import { createDriveSource, createMockDrive, makeDriveFile } from "./testing/mock-google.js";
import type { SyncCursor, SyncResult } from "@omnesis/source-sdk";
import type { GoogleDriveSource } from "./drive.js";

const MIB = 1024 * 1024;

function textFile(id: string, modifiedTime = "2025-01-02T00:00:00Z"): Record<string, unknown> {
  return makeDriveFile({ id, mimeType: "text/plain", name: `${id}.txt`, modifiedTime });
}

/** Serve each file's text by id; `fail` makes the named file's next read throw once. */
function serveTexts(drive: ReturnType<typeof createMockDrive>, texts: Record<string, string>) {
  const fail = new Set<string>();
  drive.files.get = vi.fn(({ fileId }: { fileId: string }) => {
    if (fail.delete(fileId)) return Promise.reject(new Error(`ECONNRESET reading ${fileId}`));
    return Promise.resolve({ data: texts[fileId] ?? "" });
  });
  return { failNextReadOf: (fileId: string) => fail.add(fileId) };
}

/** A listing whose page for `token` holds `files`, and which continues to `next`. */
function serveListing(
  drive: ReturnType<typeof createMockDrive>,
  pages: Record<string, { files: Array<Record<string, unknown>>; next?: string }>,
): void {
  drive.files.list = vi.fn(({ pageToken }: { pageToken?: string }) => {
    const page = pages[pageToken ?? "first"];
    if (!page) throw new Error(`no page for token ${pageToken}`);
    return Promise.resolve({ data: { files: page.files, nextPageToken: page.next } });
  });
}

function cursorOf(result: SyncResult): Record<string, unknown> {
  return result.cursor as Record<string, unknown>;
}

function bodyBytes(result: SyncResult): number {
  return Buffer.byteLength(JSON.stringify(result.documents), "utf8");
}

describe("GoogleDriveSource, a listing page larger than one request", () => {
  let drive: ReturnType<typeof createMockDrive>;

  beforeEach(() => {
    drive = createMockDrive();
  });

  test("several multi-part files are committed across sub-pages, resuming after a failure with none lost or repeated", async () => {
    // Each file is two documents of about 10 MiB; a 25 MiB budget holds two.
    const ids = ["file-a", "file-b", "file-c", "file-d", "file-e"];
    const texts = Object.fromEntries(
      ids.map((id) => [id, `${"x".repeat(DRIVE_MAX_CONTENT_SIZE)}tail of ${id}`]),
    );
    const reads = serveTexts(drive, texts);
    serveListing(drive, {
      first: { files: ids.map((id) => textFile(id)), next: "page-2" },
      "page-2": { files: [textFile("file-f", "2025-01-03T00:00:00Z")] },
    });
    texts["file-f"] = "a short one";
    const source = createDriveSource(drive, { pageDocumentBytes: 25 * MIB });

    const committed: string[] = [];
    let cursor: SyncCursor | null = null;

    const first = await source.sync(cursor);
    expect(first.documents.map((d) => d.externalId)).toEqual([
      "file-a",
      "file-a#part-2",
      "file-b",
      "file-b#part-2",
    ]);
    expect(bodyBytes(first)).toBeLessThanOrEqual(25 * MIB);
    expect(first.hasMore).toBe(true);
    expect(cursorOf(first)).toMatchObject({
      phase: "bootstrap",
      pageDone: ["file-a", "file-b"],
      largeFiles: { "file-a": 2, "file-b": 2 },
    });
    expect(cursorOf(first).pageToken).toBeUndefined();
    committed.push(...first.documents.map((d) => d.externalId));
    cursor = first.cursor;

    // The next call fails reading a file; nothing commits and the cursor
    // that was saved is the one the next call starts from.
    reads.failNextReadOf("file-c");
    await expect(source.sync(cursor)).rejects.toThrow();

    const second = await source.sync(cursor);
    expect(second.documents.map((d) => d.externalId)).toEqual([
      "file-c",
      "file-c#part-2",
      "file-d",
      "file-d#part-2",
    ]);
    expect(cursorOf(second).pageDone).toEqual(["file-a", "file-b", "file-c", "file-d"]);
    committed.push(...second.documents.map((d) => d.externalId));
    cursor = second.cursor;

    const third = await source.sync(cursor);
    expect(third.documents.map((d) => d.externalId)).toEqual(["file-e", "file-e#part-2"]);
    // The page is done: the walk moves to the next page.
    expect(cursorOf(third)).toMatchObject({ phase: "bootstrap", pageToken: "page-2" });
    expect(cursorOf(third).pageDone).toBeUndefined();
    committed.push(...third.documents.map((d) => d.externalId));
    cursor = third.cursor;

    const last = await source.sync(cursor);
    expect(last.hasMore).toBe(false);
    expect(cursorOf(last).phase).toBe("incremental");
    committed.push(...last.documents.map((d) => d.externalId));

    expect(committed).toEqual([...ids.flatMap((id) => [id, `${id}#part-2`]), "file-f"]);
    // Every resumed call listed the same first page, under the walk's
    // original changes token.
    const listCalls = (drive.files.list as ReturnType<typeof vi.fn>).mock.calls;
    expect(listCalls.slice(0, 4).every(([args]) => args.pageToken === undefined)).toBe(true);
    expect(listCalls[4]![0].pageToken).toBe("page-2");
    expect(drive.changes.getStartPageToken).toHaveBeenCalledTimes(1);
    expect(cursorOf(last).largeFiles).toEqual(Object.fromEntries(ids.map((id) => [id, 2])));
  });

  test("the budget counts JSON escaping: a text of quotes, backslashes and control characters fills it sooner", async () => {
    // 300,000 characters that escape to about a million.
    const awkward = `"\\\u0001`.repeat(100_000);
    const ids = ["f1", "f2", "f3", "f4", "f5"];
    serveTexts(drive, Object.fromEntries(ids.map((id) => [id, awkward])));
    serveListing(drive, { first: { files: ids.map((id) => textFile(id)) } });
    const budget = 2_200_000;
    const source = createDriveSource(drive, { pageDocumentBytes: budget });

    const first = await source.sync(null);
    // Counted by raw length, seven files would fit; escaped, two do.
    expect(first.documents.map((d) => d.externalId)).toEqual(["f1", "f2"]);
    expect(bodyBytes(first)).toBeLessThanOrEqual(budget);
    expect(JSON.stringify(first.documents).length).toBeGreaterThan(awkward.length * 2 * 3);

    const seen = [...first.documents.map((d) => d.externalId)];
    let cursor = first.cursor;
    for (let call = 0; call < ids.length; call += 1) {
      const page = await source.sync(cursor);
      expect(bodyBytes(page)).toBeLessThanOrEqual(budget);
      seen.push(...page.documents.map((d) => d.externalId));
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    expect(seen).toEqual(ids);
    expect(cursorOf({ cursor } as SyncResult).phase).toBe("incremental");
  });

  test("a changes page is committed in sub-pages too, applying each removal once", async () => {
    const awkward = `"\\\u0001`.repeat(100_000);
    serveTexts(drive, { u1: awkward, u2: awkward, u3: awkward });
    const changes = [
      { fileId: "gone", removed: true },
      { fileId: "u1", file: textFile("u1") },
      { fileId: "u2", file: textFile("u2") },
      { fileId: "u3", file: textFile("u3") },
    ];
    drive.changes.list = vi.fn(() =>
      Promise.resolve({ data: { changes, newStartPageToken: "token-2" } }),
    );
    const source = createDriveSource(drive, { pageDocumentBytes: 1_500_000 });

    const start = { phase: "incremental", startPageToken: "token-1", largeFiles: { gone: 2 } };
    const first = await source.sync(start);
    expect(first.deletedExternalIds).toEqual(["gone", "gone#part-2"]);
    expect(first.documents.map((d) => d.externalId)).toEqual(["u1"]);
    expect(first.hasMore).toBe(true);
    expect(cursorOf(first)).toMatchObject({ startPageToken: "token-1", pageDone: ["gone", "u1"] });

    const second = await source.sync(first.cursor);
    expect(second.deletedExternalIds).toEqual([]);
    expect(second.documents.map((d) => d.externalId)).toEqual(["u2"]);

    const third = await source.sync(second.cursor);
    expect(third.documents.map((d) => d.externalId)).toEqual(["u3"]);
    expect(third.hasMore).toBe(false);
    expect(cursorOf(third)).toMatchObject({ startPageToken: "token-2" });
    expect(cursorOf(third).pageDone).toBeUndefined();
    for (const [args] of (drive.changes.list as ReturnType<typeof vi.fn>).mock.calls) {
      expect(args.pageToken).toBe("token-1");
    }
  });

  test("a refused token while resuming lists afresh and reads that page whole", async () => {
    serveTexts(drive, { f1: "one", f2: "two" });
    drive.files.list = vi.fn(({ pageToken }: { pageToken?: string }) => {
      if (pageToken) {
        const error = Object.assign(new Error("Invalid Value"), {
          code: 400,
          errors: [{ reason: "invalid", location: "pageToken" }],
        });
        return Promise.reject(error);
      }
      return Promise.resolve({ data: { files: [textFile("f1"), textFile("f2")] } });
    });
    const source = createDriveSource(drive);
    const result = await source.sync({
      phase: "bootstrap",
      pageToken: "stale",
      listQuery: "trashed=false",
      startPageToken: "token-1",
      pageDone: ["f1"],
    });
    // The page listed afresh is another page: nothing on it was written.
    expect(result.documents.map((d) => d.externalId)).toEqual(["f1", "f2"]);
    expect(cursorOf(result).pageDone).toBeUndefined();
  });
});

describe("phone extraction on number-dense text", () => {
  test("a 1 MiB body of digits is scanned, with its cost recorded on the test", async ({
    annotate,
  }) => {
    // Every part of a split file is scanned for phone numbers. Text dense
    // with digits is the costly case; the scan time is recorded as a test
    // annotation so it stays visible in reports without a wall-clock bound
    // that a loaded runner would break.
    let body = "";
    let n = 0;
    while (body.length < MIB) {
      body += `Row ${n} total 4815${n % 10}62342 ref +44 7700 000${String(n % 1000).padStart(3, "0")}; `;
      n += 1;
    }
    const started = performance.now();
    const phones = extractPhonesFromText(body);
    const elapsed = performance.now() - started;
    expect(phones.length).toBeGreaterThan(0);
    await annotate(`phone scan of ${body.length} characters took ${Math.round(elapsed)} ms`);
  });
});
