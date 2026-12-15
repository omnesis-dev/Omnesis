// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A Drive file whose text is longer than one document carries is written as
 * continuation parts, and a file too large to read is recorded and reported
 * instead of being left out without a word.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";
import { computeContentHash } from "@omnesis/core";
import { documentContinuationProblem } from "@omnesis/types";
import { DRIVE_MAX_CONTENT_SIZE, DRIVE_MAX_RECORDED_SKIPS } from "./constants.js";
import {
  createDriveSource,
  createMockDrive,
  makeDriveFile,
  mockDriveFilesList,
} from "./testing/mock-google.js";
import type { DocumentInput } from "@omnesis/types";
import type { GoogleDriveSource } from "./drive.js";

const MIB = 1024 * 1024;
const HEADER = "# notes.txt\n**Type:** Text file\n**Owner:** Alice\n---\n";

function textFile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return makeDriveFile({ mimeType: "text/plain", name: "notes.txt", ...overrides });
}

/** Serve `text` as the content of every text file. */
function serveText(drive: ReturnType<typeof createMockDrive>, text: string): void {
  drive.files.get = vi.fn(() => Promise.resolve({ data: text }));
}

/** One incremental page reporting `changes`. */
function serveChanges(
  drive: ReturnType<typeof createMockDrive>,
  changes: Array<Record<string, unknown>>,
): void {
  drive.changes.list = vi.fn(() =>
    Promise.resolve({ data: { changes, newStartPageToken: "token-next" } }),
  );
}

function bodyOf(doc: DocumentInput): string {
  const end = doc.content.indexOf("\n---\n");
  return doc.content.slice(end + "\n---\n".length);
}

describe("GoogleDriveSource, a text longer than one document carries", () => {
  let drive: ReturnType<typeof createMockDrive>;
  let source: GoogleDriveSource;

  beforeEach(() => {
    drive = createMockDrive();
    source = createDriveSource(drive);
  });

  test("exactly the document size is one document, byte for byte", async () => {
    const text = "x".repeat(DRIVE_MAX_CONTENT_SIZE);
    mockDriveFilesList(drive, [textFile()]);
    serveText(drive, text);

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(1);
    const [doc] = result.documents;
    expect(doc.content).toBe(`${HEADER}${text}`);
    expect(doc.externalId).toBe("file-1");
    expect(doc.title).toBe("notes.txt");
    expect(doc.continuation).toEqual({ of: "file-1", part: 1, parts: 1 });
    expect(doc.extractedContentHash).toBe(computeContentHash(text));
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toBeUndefined();
  });

  test("one character under the document size is one document", async () => {
    mockDriveFilesList(drive, [textFile()]);
    serveText(drive, "x".repeat(DRIVE_MAX_CONTENT_SIZE - 1));
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].continuation).toEqual({ of: "file-1", part: 1, parts: 1 });
  });

  test("an empty text keeps the heading with no trailing line break", async () => {
    mockDriveFilesList(drive, [textFile()]);
    serveText(drive, "");
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].content).toBe(HEADER.slice(0, -1));
  });

  test("one character over continues in a second document, and the cursor records it", async () => {
    const text = "x".repeat(DRIVE_MAX_CONTENT_SIZE + 1);
    mockDriveFilesList(drive, [textFile()]);
    serveText(drive, text);

    const result = await source.sync(null);

    expect(result.documents.map((doc) => doc.externalId)).toEqual(["file-1", "file-1#part-2"]);
    expect(result.documents.map((doc) => doc.title)).toEqual([
      "notes.txt",
      "notes.txt (part 2 of 2)",
    ]);
    expect(result.documents[0].content).toBe(`${HEADER}${"x".repeat(DRIVE_MAX_CONTENT_SIZE)}`);
    expect(result.documents[1].content).toBe(
      "# notes.txt (part 2 of 2)\n**Type:** Text file\n**Owner:** Alice\n---\nx",
    );
    result.documents.forEach((doc, index) => {
      expect(doc.continuation).toEqual({ of: "file-1", part: index + 1, parts: 2 });
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(doc.contentHash).toBe(computeContentHash(doc.content));
    });
    expect(result.documents[0].extractedContentHash).toBe(computeContentHash(text));
    expect(result.documents[1].extractedContentHash).toBeUndefined();
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-1": 2 });
  });

  test("a 24 MiB text of paragraphs is cut at paragraph breaks and loses no words", async () => {
    // No digits: every part is also scanned for phone numbers, which costs
    // seconds a megabyte on number-dense text and is not what this checks.
    const paragraph = `${"Minutes of the budget review, item fourteen. ".repeat(50)}\n\n`;
    const text = paragraph.repeat(Math.ceil((24 * MIB) / paragraph.length));
    mockDriveFilesList(drive, [textFile({ size: String(text.length) })]);
    serveText(drive, text);

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(3);
    for (const doc of result.documents) {
      expect(bodyOf(doc).length).toBeLessThanOrEqual(DRIVE_MAX_CONTENT_SIZE);
      expect(bodyOf(doc).startsWith("Minutes of the budget review")).toBe(true);
    }
    for (const doc of result.documents.slice(0, -1)) {
      expect(bodyOf(doc).endsWith("item fourteen.")).toBe(true);
    }
    expect(result.documents.map(bodyOf).join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
  });

  test("a text with no break and astral characters at the cut stays whole characters", async () => {
    // Two units a character and an odd offset: the size falls inside a pair.
    const text = `a${"\u{1F600}".repeat(DRIVE_MAX_CONTENT_SIZE / 2 + 10)}`;
    mockDriveFilesList(drive, [textFile()]);
    serveText(drive, text);

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(2);
    expect(bodyOf(result.documents[0]).length).toBe(DRIVE_MAX_CONTENT_SIZE - 1);
    for (const doc of result.documents) expect(doc.content.isWellFormed()).toBe(true);
    expect(result.documents.map(bodyOf).join("")).toBe(text);
  });

  test("every part carries the file's facts, and its own mentions only", async () => {
    const filler = "word ".repeat(900_000);
    const text = `${filler}write to early@example.com\n\n${filler}${filler}\n\ncall late@example.org`;
    mockDriveFilesList(drive, [
      textFile({
        name: "plan for sam@example.net.txt",
        parents: ["folder-9"],
        permissions: [
          { type: "user", role: "owner", emailAddress: "alice@example.com", displayName: "Alice" },
        ],
      }),
    ]);
    serveText(drive, text);

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(2);
    const mentions = (doc: DocumentInput): string[] =>
      (doc.metadata.people ?? [])
        .filter((person) => person.role === "mentioned")
        .flatMap((person) => person.emails ?? []);
    expect(mentions(result.documents[0])).toEqual(["early@example.com"]);
    // The address in the file's name is in every heading and is no mention.
    expect(mentions(result.documents[1])).toEqual(["late@example.org"]);
    for (const doc of result.documents) {
      expect(doc.metadata.documentType).toBe("file");
      expect(doc.metadata.sourceUrl).toBe("https://docs.google.com/document/d/file-1");
      expect(doc.metadata.extra).toMatchObject({
        fileId: "file-1",
        folderIds: ["folder-9"],
        mimeType: "text/plain",
        shared: false,
      });
      expect(doc.metadata.people?.[0]).toEqual({
        role: "owner",
        name: "Alice",
        emails: ["alice@example.com"],
      });
      expect(doc.sourceCreatedAt).toBe("2025-01-01T00:00:00Z");
      expect(doc.sourceUpdatedAt).toBe("2025-01-02T00:00:00Z");
    }
  });

  test("a file read through the extractor is split the same way and keeps its markers", async () => {
    const text = "0123456789abcdef".repeat((25 * MIB) / 16);
    mockDriveFilesList(drive, [
      makeDriveFile({ mimeType: "application/pdf", name: "scan.pdf", size: "2048" }),
    ]);
    drive.files.get = vi.fn(() => Promise.resolve({ data: new Uint8Array(2048) }));
    const extract = vi.fn(async () => ({
      text,
      truncated: true,
      pages: 900,
      extra: { ocr: true },
    }));
    const pdfSource = createDriveSource(drive, {
      attachmentConfig: {
        enabled: true,
        maxSizeBytes: 26_214_400,
        maxTextLength: 25 * MIB,
        allowedTypes: ["application/pdf"],
      },
      extractAttachment: extract,
    });

    const result = await pdfSource.sync(null);

    expect(extract).toHaveBeenCalledWith(expect.anything(), "application/pdf", {
      maxTextLength: 25 * MIB,
    });
    expect(result.documents).toHaveLength(3);
    expect(result.documents.map(bodyOf).join("")).toBe(text);
    for (const doc of result.documents) {
      expect(doc.metadata.extra).toMatchObject({ ocr: true, pages: 900, truncated: true });
    }
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-1": 3 });
  });

  test("the part count follows the file as it grows and shrinks", async () => {
    const cursor = { phase: "incremental", startPageToken: "token-1" };
    const change = { fileId: "file-1", file: textFile() };

    serveChanges(drive, [change]);
    serveText(drive, "x".repeat(DRIVE_MAX_CONTENT_SIZE + 1));
    const grown = await source.sync(cursor);
    expect(grown.documents).toHaveLength(2);
    expect((grown.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-1": 2 });

    serveChanges(drive, [change]);
    serveText(drive, "x".repeat(DRIVE_MAX_CONTENT_SIZE * 2 + 1));
    const larger = await source.sync(grown.cursor);
    expect(larger.documents).toHaveLength(3);
    expect(larger.documents[2].continuation).toEqual({ of: "file-1", part: 3, parts: 3 });
    expect((larger.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-1": 3 });

    // Back to one document: it declares part 1 of 1, which is what tells the
    // gateway to remove the parts it holds, and nothing is left in the cursor.
    serveChanges(drive, [change]);
    serveText(drive, "short again");
    const shrunk = await source.sync(larger.cursor);
    expect(shrunk.documents).toHaveLength(1);
    expect(shrunk.documents[0].continuation).toEqual({ of: "file-1", part: 1, parts: 1 });
    expect(shrunk.documents[0].externalId).toBe("file-1");
    expect((shrunk.cursor as { largeFiles?: unknown }).largeFiles).toBeUndefined();
  });

  test("deleting a file written as several documents names every one of them", async () => {
    serveChanges(drive, [
      { fileId: "file-1", removed: true },
      { fileId: "file-2", file: { id: "file-2", trashed: true } },
      { fileId: "file-3", removed: true },
    ]);
    const result = await source.sync({
      phase: "incremental",
      startPageToken: "token-1",
      largeFiles: { "file-1": 3, "file-2": 2, "file-4": 2 },
    });
    expect(result.deletedExternalIds).toEqual([
      "file-1",
      "file-1#part-2",
      "file-1#part-3",
      "file-2",
      "file-2#part-2",
      "file-3",
    ]);
    // The files still there keep their record; the deleted ones leave it.
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-4": 2 });
  });

  test("a stored record that does not read cleanly is ignored, entry by entry", async () => {
    serveChanges(drive, [
      { fileId: "file-1", removed: true },
      { fileId: "file-2", removed: true },
      { fileId: "constructor", removed: true },
    ]);
    const result = await source.sync({
      phase: "incremental",
      startPageToken: "token-1",
      largeFiles: { "file-1": 1.5, "file-2": 5_000_000, "file-3": "many", "file-4": 2 },
    });
    expect(result.deletedExternalIds).toEqual(["file-1", "file-2", "constructor"]);
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-4": 2 });
  });

  test("a file that stops being readable keeps the count of the documents still stored", async () => {
    serveChanges(drive, [{ fileId: "file-1", file: textFile({ mimeType: "video/mp4" }) }]);
    const result = await source.sync({
      phase: "incremental",
      startPageToken: "token-1",
      largeFiles: { "file-1": 2 },
    });
    expect(result.documents).toEqual([]);
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-1": 2 });
  });

  test("the record travels from page to page of a bootstrap walk", async () => {
    mockDriveFilesList(drive, [textFile()], { nextPageToken: "page-2" });
    serveText(drive, "x".repeat(DRIVE_MAX_CONTENT_SIZE + 1));
    const first = await source.sync(null);
    expect(first.hasMore).toBe(true);

    mockDriveFilesList(drive, [textFile({ id: "file-2" })]);
    serveText(drive, "short");
    const second = await source.sync(first.cursor);
    expect((second.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-1": 2 });
  });
});

describe("GoogleDriveSource, a file too large to read", () => {
  let drive: ReturnType<typeof createMockDrive>;
  let source: GoogleDriveSource;

  beforeEach(() => {
    drive = createMockDrive();
    source = createDriveSource(drive);
  });

  const tooLarge = (count: number, atLeast = false) => [
    {
      scope: "item",
      kind: "unknown",
      code: "drive-oversized-file",
      count,
      message: `${atLeast ? "At least " : ""}${count} file${count === 1 ? " is" : "s are"} too large to read and ${count === 1 ? "is" : "are"} not indexed: larger than the 25 MiB this source downloads, or than Drive exports.`,
    },
  ];

  test("a text file between the old 10 MiB limit and the ceiling is read, in parts", async () => {
    const text = "line of a log\n".repeat((11 * MIB) / 14);
    mockDriveFilesList(drive, [textFile({ size: String(11 * MIB) })]);
    serveText(drive, text);
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(2);
    expect(result.issues).toEqual([]);
  });

  test.each([
    ["at the ceiling", 25 * MIB, false],
    ["one byte past it", 25 * MIB + 1, true],
  ])("a text file %s", async (_name, size, skipped) => {
    mockDriveFilesList(drive, [textFile({ size: String(size) })]);
    serveText(drive, "content");
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(skipped ? 0 : 1);
    expect(drive.files.get).toHaveBeenCalledTimes(skipped ? 0 : 1);
    expect(result.issues).toEqual(skipped ? tooLarge(1) : []);
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual(
      skipped ? { "file-1": 0 } : undefined,
    );
  });

  test("an operator's lower attachment limit never lowers the text ceiling under 10 MiB", async () => {
    const small = createDriveSource(drive, {
      attachmentConfig: {
        enabled: true,
        maxSizeBytes: 1024,
        maxTextLength: 1000,
        allowedTypes: ["application/pdf"],
      },
    });
    mockDriveFilesList(drive, [
      textFile({ id: "inside", size: String(10 * MIB) }),
      textFile({ id: "outside", size: String(10 * MIB + 1) }),
      makeDriveFile({ id: "pdf", mimeType: "application/pdf", name: "a.pdf", size: "1025" }),
    ]);
    serveText(drive, "content");
    const result = await small.sync(null);
    expect(result.documents.map((doc) => doc.externalId)).toEqual(["inside"]);
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ outside: 0, pdf: 0 });
    expect(result.issues?.[0]?.count).toBe(2);
  });

  test("a download that turns out larger than its metadata said is recorded too", async () => {
    mockDriveFilesList(drive, [
      makeDriveFile({ mimeType: "application/pdf", name: "scan.pdf", size: "16" }),
    ]);
    drive.files.get = vi.fn(() => Promise.resolve({ data: new Uint8Array(64) }));
    const extract = vi.fn(async () => ({ text: "never read", truncated: false }));
    const bounded = createDriveSource(drive, {
      attachmentConfig: {
        enabled: true,
        maxSizeBytes: 32,
        maxTextLength: 100,
        allowedTypes: ["application/pdf"],
      },
      extractAttachment: extract,
    });
    const result = await bounded.sync(null);
    expect(extract).not.toHaveBeenCalled();
    expect(result.documents).toEqual([]);
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "file-1": 0 });
  });

  test.each([
    ["on the error", (reason: string) => ({ code: 403, errors: [{ reason }] })],
    [
      "in the response body",
      (reason: string) => ({
        response: { status: 403, data: { error: { errors: [{ reason }] } } },
      }),
    ],
  ])("an export Drive refuses for its size, named %s, is recorded", async (_name, failure) => {
    mockDriveFilesList(drive, [makeDriveFile()]);
    drive.files.export = vi.fn(() =>
      Promise.reject(Object.assign(new Error("too large"), failure("exportSizeLimitExceeded"))),
    );
    const result = await source.sync(null);
    expect(result.documents).toEqual([]);
    expect(result.issues).toEqual(tooLarge(1));
  });

  test("another refused export is not mistaken for a size limit", async () => {
    mockDriveFilesList(drive, [makeDriveFile()]);
    drive.files.export = vi.fn(() =>
      Promise.reject(
        Object.assign(new Error("no export"), {
          code: 403,
          errors: [{ reason: "cannotExportFile" }],
        }),
      ),
    );
    const result = await source.sync(null);
    expect(result.documents).toEqual([]);
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toBeUndefined();
    expect(result.issues).toEqual([]);
  });

  test("the issue is reported by the page that ends a run, once per file", async () => {
    mockDriveFilesList(drive, [textFile({ id: "big-1", size: String(30 * MIB) })], {
      nextPageToken: "page-2",
    });
    const first = await source.sync(null);
    expect(first.hasMore).toBe(true);
    expect(first.issues).toBeUndefined();

    // The same file listed again, and another.
    mockDriveFilesList(drive, [
      textFile({ id: "big-1", size: String(30 * MIB) }),
      textFile({ id: "big-2", size: String(40 * MIB) }),
    ]);
    const second = await source.sync(first.cursor);
    expect(second.hasMore).toBe(false);
    expect(second.issues).toEqual(tooLarge(2));
  });

  test("the issue clears when the file shrinks, and when it is deleted", async () => {
    const start = {
      phase: "incremental",
      startPageToken: "token-1",
      largeFiles: { "big-1": 0, "big-2": 0 },
    };
    serveChanges(drive, [{ fileId: "big-1", file: textFile({ id: "big-1", size: "7" }) }]);
    serveText(drive, "content");
    const shrunk = await source.sync(start);
    expect(shrunk.documents.map((doc) => doc.externalId)).toEqual(["big-1"]);
    expect(shrunk.issues).toEqual(tooLarge(1));

    serveChanges(drive, [{ fileId: "big-2", removed: true }]);
    const deleted = await source.sync(shrunk.cursor);
    // Nothing of it was ever stored, so one id and no parts.
    expect(deleted.deletedExternalIds).toEqual(["big-2"]);
    expect(deleted.issues).toEqual([]);
    expect((deleted.cursor as { largeFiles?: unknown }).largeFiles).toBeUndefined();
  });

  test("a quiet incremental run repeats what the cursor still records", async () => {
    serveChanges(drive, []);
    const result = await source.sync({
      phase: "incremental",
      startPageToken: "token-1",
      largeFiles: { "big-1": 0, "file-9": 4 },
    });
    expect(result.issues).toEqual(tooLarge(1));
    expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({
      "big-1": 0,
      "file-9": 4,
    });
  });

  test("the cursor names a bounded number of skipped files and says the count is a floor", async () => {
    const files = Array.from({ length: DRIVE_MAX_RECORDED_SKIPS + 5 }, (_, index) =>
      textFile({ id: `big-${index}`, size: String(30 * MIB) }),
    );
    mockDriveFilesList(drive, files);
    const result = await source.sync(null);
    const recorded = (result.cursor as { largeFiles: Record<string, number> }).largeFiles;
    expect(Object.keys(recorded)).toHaveLength(DRIVE_MAX_RECORDED_SKIPS);
    expect(result.issues).toEqual(tooLarge(DRIVE_MAX_RECORDED_SKIPS, true));
  });

  describe("with the membership inventory", () => {
    const context = { supported: true, generation: "initial-scope" } as const;
    const start = {
      phase: "incremental",
      startPageToken: "token-1",
      largeFiles: { "big-1": 0 },
    };

    test("a page that assessed no issues says nothing, so it replaces no earlier report", async () => {
      serveChanges(drive, []);
      const result = await source.sync(start, { membershipInventory: context });
      expect(result.inventoryPage).toBeDefined();
      expect(result.issues).toBeUndefined();
      expect((result.cursor as { largeFiles?: unknown }).largeFiles).toEqual({ "big-1": 0 });
    });

    test("a page that reports its issues carries the skipped files with them", async () => {
      serveChanges(drive, []);
      drive.changes.getStartPageToken = vi.fn(() => Promise.reject(new Error("unreachable")));
      const result = await source.sync(start, { membershipInventory: context });
      expect(result.issues?.map((issue) => issue.code)).toEqual([
        "snapshot-withheld",
        "drive-oversized-file",
      ]);
    });
  });
});
