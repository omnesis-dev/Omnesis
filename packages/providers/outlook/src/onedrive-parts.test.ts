// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A OneDrive file whose text is longer than one document carries is written
 * as continuation parts that every inventory and deletion names, and a file
 * too large to read is recorded and reported instead of being left out
 * without a word.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";
import { computeContentHash, resolveAttachmentConfig } from "@omnesis/core";
import { readMultipartRecord as readLargeFiles } from "@omnesis/source-sdk";
import { documentContinuationProblem } from "@omnesis/types";
import { OneDriveSource } from "./onedrive.js";
import { DeltaExpiredError } from "./graph-client.js";
import {
  ONEDRIVE_MAX_CONTENT_SIZE,
  ONEDRIVE_MAX_RECORDED_SKIPS,
  fingerprintDriveItem,
  isOneDriveCursor,
  type DriveDeltaResponse,
  type DriveItem,
  type OneDriveCursor,
} from "./onedrive-types.js";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { DocumentInput } from "@omnesis/types";

const MIB = 1024 * 1024;
const HEADER = "# notes.txt\n**Type:** Text file\n**Folder:** /Documents\n---\n";

interface MockGraph {
  get: ReturnType<typeof vi.fn>;
  getBytes: ReturnType<typeof vi.fn>;
}

function makeGraph(): MockGraph {
  return {
    get: vi.fn(() => Promise.resolve({ value: [] } as DriveDeltaResponse)),
    getBytes: vi.fn(() => Promise.resolve(new TextEncoder().encode("file body"))),
  };
}

function makeFile(id: string, overrides: Partial<DriveItem> = {}): DriveItem {
  return {
    id,
    name: "notes.txt",
    webUrl: `https://onedrive.live.com/?id=${id}&cid=drive1`,
    size: 12,
    eTag: `etag-${id}-v1`,
    createdDateTime: "2024-01-01T00:00:00Z",
    lastModifiedDateTime: "2024-01-02T00:00:00Z",
    file: { mimeType: "text/plain" },
    parentReference: { driveId: "drive1", path: "/drive/root:/Documents" },
    ...overrides,
  };
}

function makePdf(id: string, overrides: Partial<DriveItem> = {}): DriveItem {
  return makeFile(id, { name: "report.pdf", file: { mimeType: "application/pdf" }, ...overrides });
}

function createSource(
  graph: MockGraph,
  opts: { extractAttachment?: AttachmentExtractFn; attachmentMaxSizeBytes?: number } = {},
): OneDriveSource {
  const source = new OneDriveSource(
    async () => "mock-token",
    "onedrive:user@example.com",
    "microsoft:user@example.com",
    undefined,
    {
      attachmentConfig: resolveAttachmentConfig(
        opts.attachmentMaxSizeBytes !== undefined
          ? { attachmentMaxSizeBytes: opts.attachmentMaxSizeBytes }
          : {},
        { defaultEnabled: true },
      ),
      extractAttachment: opts.extractAttachment,
    },
  );
  Object.defineProperty(source, "graph", { value: graph, writable: true, configurable: true });
  return source;
}

/** One delta page that ends the enumeration. */
function lastPage(value: DriveItem[], deltaLink = "delta-1"): DriveDeltaResponse {
  return { value, "@odata.deltaLink": deltaLink };
}

function serveText(graph: MockGraph, text: string): void {
  graph.getBytes.mockResolvedValueOnce(new TextEncoder().encode(text));
}

function bodyOf(doc: DocumentInput): string {
  return doc.content.slice(doc.content.indexOf("\n---\n") + "\n---\n".length);
}

/** A source whose PDF route yields whatever text the test queues next. */
function pdfSource(graph: MockGraph): { source: OneDriveSource; texts: string[] } {
  const texts: string[] = [];
  const extractAttachment: AttachmentExtractFn = async () => ({
    text: texts.shift() ?? "",
    truncated: false,
  });
  graph.getBytes.mockImplementation(() => Promise.resolve(new Uint8Array([1, 2, 3, 4])));
  return { source: createSource(graph, { extractAttachment }), texts };
}

describe("OneDriveSource, a text longer than one document carries", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeGraph();
  });

  test("exactly the document size is one document, byte for byte", async () => {
    const text = "x".repeat(ONEDRIVE_MAX_CONTENT_SIZE);
    graph.get.mockResolvedValueOnce(lastPage([makeFile("f1")]));
    serveText(graph, text);

    const result = await createSource(graph).sync(null);

    expect(result.documents).toHaveLength(1);
    const doc = result.documents[0]!;
    expect(doc.content).toBe(`${HEADER}${text}`);
    expect(doc.externalId).toBe("f1");
    expect(doc.title).toBe("notes.txt");
    expect(doc.continuation).toEqual({ of: "f1", part: 1, parts: 1 });
    expect(doc.extractedContentHash).toBe(computeContentHash(text));
    expect(result.cursor.largeFiles).toBeUndefined();
    expect(result.presentExternalIds).toEqual(["f1"]);
    expect(result.issues).toEqual([]);
  });

  test("one character under the document size is one document", async () => {
    graph.get.mockResolvedValueOnce(lastPage([makeFile("f1")]));
    serveText(graph, "x".repeat(ONEDRIVE_MAX_CONTENT_SIZE - 1));
    const result = await createSource(graph).sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]!.continuation).toEqual({ of: "f1", part: 1, parts: 1 });
  });

  test("one character over, with no line break anywhere, is two documents holding all of it", async () => {
    const text = "x".repeat(ONEDRIVE_MAX_CONTENT_SIZE + 1);
    graph.get.mockResolvedValueOnce(lastPage([makeFile("f1")]));
    serveText(graph, text);

    const result = await createSource(graph).sync(null);

    expect(result.documents.map((d) => d.externalId)).toEqual(["f1", "f1#part-2"]);
    expect(result.documents.map((d) => d.title)).toEqual(["notes.txt", "notes.txt (part 2 of 2)"]);
    expect(result.documents.map(bodyOf).join("")).toBe(text);
    for (const doc of result.documents) {
      expect(bodyOf(doc).length).toBeLessThanOrEqual(ONEDRIVE_MAX_CONTENT_SIZE);
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(doc.metadata.sourceUrl).toBe("https://onedrive.live.com/?id=f1&cid=drive1");
      expect(doc.metadata.extra).toMatchObject({
        mimeType: "text/plain",
        folderPath: "/Documents",
      });
      expect(doc.contentHash).toBe(computeContentHash(doc.content));
    }
    expect(result.documents[0]!.continuation).toEqual({ of: "f1", part: 1, parts: 2 });
    expect(result.documents[1]!.continuation).toEqual({ of: "f1", part: 2, parts: 2 });
    expect(result.documents[1]!.content.startsWith("# notes.txt (part 2 of 2)\n**Type:**")).toBe(
      true,
    );
    // The whole text's hash sits on the first document only.
    expect(result.documents[0]!.extractedContentHash).toBe(computeContentHash(text));
    expect(result.documents[1]!.extractedContentHash).toBeUndefined();
    expect(result.cursor.largeFiles).toEqual({ f1: 2 });
    expect(result.presentExternalIds).toEqual(["f1", "f1#part-2"]);
  });

  test("a cut never lands inside a character outside the basic plane", async () => {
    // Each emoji is two code units; an odd run before them puts a pair across
    // the document size.
    const text = `${"x".repeat(ONEDRIVE_MAX_CONTENT_SIZE - 1)}${"\u{1F600}".repeat(8)}`;
    const { source, texts } = pdfSource(graph);
    texts.push(text);
    graph.get.mockResolvedValueOnce(lastPage([makePdf("f1")]));

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(2);
    expect(result.documents.map(bodyOf).join("")).toBe(text);
    for (const doc of result.documents) {
      const body = bodyOf(doc);
      const first = body.charCodeAt(0);
      const last = body.charCodeAt(body.length - 1);
      expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });

  test("a text of lines is cut at line ends and each part mentions only its own people", async () => {
    const line = "The quarterly figures are attached for review.\n";
    const filler = line.repeat(Math.ceil((ONEDRIVE_MAX_CONTENT_SIZE + MIB) / line.length));
    const text = `first.reader@example.com\n${filler}last.reader@example.org\n`;
    const { source, texts } = pdfSource(graph);
    texts.push(text);
    graph.get.mockResolvedValueOnce(lastPage([makePdf("f1")]));

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(2);
    const [first, second] = result.documents as [DocumentInput, DocumentInput];
    expect(bodyOf(first).endsWith("review.")).toBe(true);
    const mentioned = (doc: DocumentInput): string[] =>
      (doc.metadata.people ?? [])
        .filter((p) => p.role === "mentioned")
        .flatMap((p) => p.emails ?? []);
    expect(mentioned(first)).toEqual(["first.reader@example.com"]);
    expect(mentioned(second)).toEqual(["last.reader@example.org"]);
  });

  test("a file read through the attachment pipeline keeps its extraction facts on every part", async () => {
    const extractAttachment: AttachmentExtractFn = async () => ({
      text: "y".repeat(ONEDRIVE_MAX_CONTENT_SIZE * 2 + 5),
      truncated: true,
      pages: 7,
      extra: { ocr: true },
    });
    graph.getBytes.mockResolvedValueOnce(new Uint8Array([1, 2, 3, 4]));
    graph.get.mockResolvedValueOnce(lastPage([makePdf("f1")]));

    const result = await createSource(graph, { extractAttachment }).sync(null);

    expect(result.documents.map((d) => d.externalId)).toEqual(["f1", "f1#part-2", "f1#part-3"]);
    for (const doc of result.documents) {
      expect(doc.metadata.extra).toMatchObject({ ocr: true, pages: 7, truncated: true });
    }
    expect(result.cursor.largeFiles).toEqual({ f1: 3 });
  });
});

describe("OneDriveSource, the parts of a file over its life", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeGraph();
  });

  const big = (parts: number): string => "z".repeat(ONEDRIVE_MAX_CONTENT_SIZE * (parts - 1) + 10);

  async function bootstrapped(
    source: OneDriveSource,
    texts: string[],
    text: string,
  ): Promise<OneDriveCursor> {
    texts.push(text, "small sibling");
    graph.get.mockResolvedValueOnce(lastPage([makePdf("f1"), makePdf("f2")]));
    const result = await source.sync(null);
    return result.cursor;
  }

  test("a file that grows and then shrinks declares each new count and the record follows", async () => {
    const { source, texts } = pdfSource(graph);
    let cursor = await bootstrapped(source, texts, big(2));
    expect(cursor.largeFiles).toEqual({ f1: 2 });

    texts.push(big(3));
    graph.get.mockResolvedValueOnce(lastPage([makePdf("f1", { eTag: "v2" })], "delta-2"));
    const grown = await source.sync(cursor);
    expect(grown.documents.map((d) => d.continuation?.parts)).toEqual([3, 3, 3]);
    expect(grown.cursor.largeFiles).toEqual({ f1: 3 });
    cursor = grown.cursor;

    texts.push("now short");
    graph.get.mockResolvedValueOnce(lastPage([makePdf("f1", { eTag: "v3" })], "delta-3"));
    const shrunk = await source.sync(cursor);
    // One document declaring part 1 of 1: the gateway removes the stored parts past it.
    expect(shrunk.documents).toHaveLength(1);
    expect(shrunk.documents[0]!.externalId).toBe("f1");
    expect(shrunk.documents[0]!.continuation).toEqual({ of: "f1", part: 1, parts: 1 });
    expect(shrunk.cursor.largeFiles).toBeUndefined();
    expect(shrunk.deletedExternalIds).toEqual([]);
  });

  test("deleting a file names every one of its documents and forgets its count", async () => {
    const { source, texts } = pdfSource(graph);
    const cursor = await bootstrapped(source, texts, big(3));

    graph.get.mockResolvedValueOnce(
      lastPage(
        [
          { id: "f1", deleted: { state: "deleted" } },
          { id: "f2", deleted: {} },
        ],
        "delta-2",
      ),
    );
    const result = await source.sync(cursor);

    expect(result.deletedExternalIds).toEqual(["f1", "f1#part-2", "f1#part-3", "f2"]);
    expect(result.cursor.largeFiles).toBeUndefined();
  });

  test("a quiet day's inventory names the parts of files it did not read again", async () => {
    const { source, texts } = pdfSource(graph);
    const cursor = await bootstrapped(source, texts, big(2));

    graph.get.mockResolvedValueOnce(lastPage([], "delta-2"));
    const quiet = await source.sync({ ...cursor, lastSnapshotListedAt: 0 });

    expect(quiet.documents).toEqual([]);
    expect(quiet.presentExternalIds).toEqual(["f1", "f1#part-2", "f2"]);
    expect(quiet.cursor.largeFiles).toEqual({ f1: 2 });
  });

  test("a re-walk after an expired token keeps unread files' parts in its inventory", async () => {
    const { source, texts } = pdfSource(graph);
    const cursor = await bootstrapped(source, texts, big(2));

    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce(lastPage([makePdf("f1"), makePdf("f2")], "delta-fresh"));
    const result = await source.sync(cursor);

    // Unchanged fingerprints: nothing downloaded, nothing emitted.
    expect(result.documents).toEqual([]);
    expect(result.presentExternalIds).toEqual(["f1", "f1#part-2", "f2"]);
    expect(result.deletedExternalIds).toEqual([]);
    expect(result.cursor.largeFiles).toEqual({ f1: 2 });
  });

  test("a re-walk that no longer finds a file leaves all its documents out of the inventory", async () => {
    const { source, texts } = pdfSource(graph);
    const cursor = await bootstrapped(source, texts, big(2));

    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce(lastPage([makePdf("f2")], "delta-fresh"));
    const result = await source.sync(cursor);

    expect(result.presentExternalIds).toEqual(["f2"]);
    expect(result.cursor.largeFiles).toBeUndefined();
  });

  test("a re-walk told of a deletion on an early page reports every document on its last", async () => {
    const { source, texts } = pdfSource(graph);
    const cursor = await bootstrapped(source, texts, big(2));

    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [{ id: "f1", deleted: { state: "deleted" } }],
      "@odata.nextLink": "walk-2",
    } as DriveDeltaResponse);
    const first = await source.sync(cursor);
    expect(first.deletedExternalIds).toEqual([]);
    // The count survives until the page that reports the deletion.
    expect(first.cursor.largeFiles).toEqual({ f1: 2 });

    graph.get.mockResolvedValueOnce(lastPage([makePdf("f2")], "delta-fresh"));
    const second = await source.sync(first.cursor);
    expect(second.deletedExternalIds).toEqual(["f1", "f1#part-2"]);
    expect(second.presentExternalIds).toEqual(["f2"]);
    expect(second.cursor.largeFiles).toBeUndefined();
  });

  test("a file that turns out to hold no text keeps its count until it is deleted", async () => {
    const { source, texts } = pdfSource(graph);
    const cursor = await bootstrapped(source, texts, big(2));

    const extractNothing: AttachmentExtractFn = async () => ({
      text: "",
      truncated: false,
      noText: true,
    });
    const quietSource = createSource(graph, { extractAttachment: extractNothing });
    graph.get.mockResolvedValueOnce(lastPage([makePdf("f1", { eTag: "v2" })], "delta-2"));
    const result = await quietSource.sync(cursor);

    expect(result.documents).toEqual([]);
    expect(result.cursor.largeFiles).toEqual({ f1: 2 });
  });

  test("a record that does not read cleanly counts each such file as one document", async () => {
    expect(
      readLargeFiles({ a: 2, b: 1, c: -3, d: 2.5, e: "4", f: 0, g: 1001, h: 1000, i: null }),
    ).toEqual({ a: 2, f: 0, h: 1000 });
    expect(readLargeFiles(["x", "y"])).toEqual({});
    expect(readLargeFiles("nope")).toEqual({});
    expect(readLargeFiles(undefined)).toEqual({});

    const cursor: OneDriveCursor = {
      phase: "incremental",
      link: "delta-1",
      seen: { f1: fingerprintDriveItem(makePdf("f1")) },
      memberIds: ["f1"],
      contentCutoff: null,
      inventoryComplete: true,
      largeFiles: { f1: "many" } as unknown as Record<string, number>,
    };
    expect(isOneDriveCursor(cursor)).toBe(true);
    graph.get.mockResolvedValueOnce(lastPage([{ id: "f1", deleted: {} }], "delta-2"));
    const result = await createSource(graph).sync(cursor);
    expect(result.deletedExternalIds).toEqual(["f1"]);
  });

  test("a file id that is also an object property name is one document", async () => {
    graph.get.mockResolvedValueOnce(lastPage([{ id: "constructor", deleted: {} }], "delta-2"));
    const result = await createSource(graph).sync({
      phase: "incremental",
      link: "delta-1",
      seen: {},
      memberIds: ["constructor", "toString"],
      contentCutoff: null,
      inventoryComplete: true,
      lastSnapshotListedAt: 0,
    });
    expect(result.deletedExternalIds).toEqual(["constructor"]);
    expect(result.presentExternalIds).toEqual(["toString"]);
  });
});

describe("OneDriveSource, a file too large to read", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeGraph();
  });

  test("a text file between the document size and the size limit is read whole", async () => {
    const size = ONEDRIVE_MAX_CONTENT_SIZE + 3 * MIB;
    graph.get.mockResolvedValueOnce(lastPage([makeFile("f1", { size })]));
    serveText(graph, "x".repeat(size));

    const result = await createSource(graph).sync(null);

    expect(result.documents).toHaveLength(2);
    expect(result.issues).toEqual([]);
  });

  test("a file listed as larger than the size limit is recorded and reported, not downloaded", async () => {
    graph.get.mockResolvedValueOnce(
      lastPage([makeFile("huge", { size: 27 * MIB }), makePdf("huge-pdf", { size: 27 * MIB })]),
    );
    const result = await createSource(graph, {
      extractAttachment: async () => ({ text: "never", truncated: false }),
    }).sync(null);

    expect(result.documents).toEqual([]);
    expect(graph.getBytes).not.toHaveBeenCalled();
    expect(result.cursor.largeFiles).toEqual({ huge: 0, "huge-pdf": 0 });
    expect(result.issues).toEqual([
      {
        scope: "item",
        kind: "unknown",
        code: "onedrive-oversized-file",
        count: 2,
        message:
          "2 files are too large to read and are not indexed: larger than the 25 MiB this source downloads.",
      },
    ]);
    // Nothing is stored for them, and the inventory names the files only.
    expect(result.presentExternalIds).toEqual(["huge", "huge-pdf"]);
  });

  test("the text route is never bounded below the document size, whatever the size limit", async () => {
    graph.get.mockResolvedValueOnce(lastPage([makeFile("f1", { size: 5 * MIB })]));
    const source = createSource(graph, { attachmentMaxSizeBytes: 1024 });
    await source.sync(null);
    expect(graph.getBytes).toHaveBeenCalledWith(
      "/me/drive/items/f1/content",
      ONEDRIVE_MAX_CONTENT_SIZE,
    );
  });

  test("the report repeats on every later run until the file shrinks, then clears", async () => {
    graph.get.mockResolvedValueOnce(lastPage([makeFile("huge", { size: 27 * MIB })]));
    const source = createSource(graph);
    const first = await source.sync(null);
    expect(first.issues).toHaveLength(1);

    graph.get.mockResolvedValueOnce(lastPage([], "delta-2"));
    const quiet = await source.sync(first.cursor);
    expect(quiet.issues).toEqual([expect.objectContaining({ count: 1 })]);
    expect(quiet.issues![0]!.message).toMatch(/^1 file is too large to read and is not indexed/);

    graph.get.mockResolvedValueOnce(lastPage([makeFile("huge", { size: 9, eTag: "v2" })], "d3"));
    const shrunk = await source.sync(quiet.cursor);
    expect(shrunk.documents.map((d) => d.externalId)).toEqual(["huge"]);
    expect(shrunk.cursor.largeFiles).toBeUndefined();
    expect(shrunk.issues).toEqual([]);
  });

  test("deleting a file too large to read tombstones its id once and clears the report", async () => {
    graph.get.mockResolvedValueOnce(lastPage([makeFile("huge", { size: 27 * MIB })]));
    const source = createSource(graph);
    const first = await source.sync(null);

    graph.get.mockResolvedValueOnce(lastPage([{ id: "huge", deleted: {} }], "delta-2"));
    const result = await source.sync(first.cursor);
    expect(result.deletedExternalIds).toEqual(["huge"]);
    expect(result.cursor.largeFiles).toBeUndefined();
    expect(result.issues).toEqual([]);
  });

  test("a page that is not the run's last carries no report", async () => {
    graph.get.mockResolvedValueOnce({
      value: [makeFile("huge", { size: 27 * MIB })],
      "@odata.nextLink": "page-2",
    } as DriveDeltaResponse);
    const source = createSource(graph);
    const first = await source.sync(null);
    expect(first.hasMore).toBe(true);
    expect(first.issues).toBeUndefined();
    expect(first.cursor.largeFiles).toEqual({ huge: 0 });

    graph.get.mockResolvedValueOnce(lastPage([]));
    const last = await source.sync(first.cursor);
    expect(last.issues).toEqual([expect.objectContaining({ count: 1 })]);
  });

  test("the record of files left out stops growing at its bound and says at least", async () => {
    const largeFiles: Record<string, number> = { parts: 2 };
    for (let i = 0; i < ONEDRIVE_MAX_RECORDED_SKIPS; i += 1) largeFiles[`skipped-${i}`] = 0;
    graph.get.mockResolvedValueOnce(
      lastPage([makeFile("one-more", { size: 27 * MIB })], "delta-2"),
    );
    const result = await createSource(graph).sync({
      phase: "incremental",
      link: "delta-1",
      seen: {},
      memberIds: [],
      contentCutoff: null,
      inventoryComplete: true,
      largeFiles,
    });

    expect(Object.keys(result.cursor.largeFiles ?? {})).toHaveLength(
      ONEDRIVE_MAX_RECORDED_SKIPS + 1,
    );
    expect(result.cursor.largeFiles?.["one-more"]).toBeUndefined();
    expect(result.cursor.largeFiles?.parts).toBe(2);
    expect(result.issues![0]!.count).toBe(ONEDRIVE_MAX_RECORDED_SKIPS);
    expect(result.issues![0]!.message.startsWith("At least 1000 files are too large")).toBe(true);
  });
});
