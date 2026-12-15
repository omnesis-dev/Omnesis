// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A delta page is sent to the gateway as one request. Files whose text takes
 * several documents each can come to more than one request carries, so the
 * page is committed in several, resuming within it, and the inventory is
 * published only once the last page is wholly written.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";
import { resolveAttachmentConfig } from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import { OneDriveSource } from "./onedrive.js";
import { DeltaExpiredError } from "./graph-client.js";
import { ONEDRIVE_MAX_CONTENT_SIZE } from "./onedrive-types.js";
import type { DriveDeltaResponse, DriveItem, OneDriveCursor } from "./onedrive-types.js";
import type { SyncResult } from "@omnesis/source-sdk";

const MIB = 1024 * 1024;

interface MockGraph {
  get: ReturnType<typeof vi.fn>;
  getBytes: ReturnType<typeof vi.fn>;
}

function makeFile(id: string, eTag = `etag-${id}-v1`): DriveItem {
  return {
    id,
    name: `${id}.txt`,
    webUrl: `https://onedrive.example.com/?id=${id}`,
    size: 12,
    eTag,
    createdDateTime: "2024-01-01T00:00:00Z",
    lastModifiedDateTime: "2024-01-02T00:00:00Z",
    file: { mimeType: "text/plain" },
    parentReference: { driveId: "drive1", path: "/drive/root:/Documents" },
  };
}

/** A transport serving each file's text by id; `failNextReadOf` makes one read throw once. */
function makeGraph(texts: Record<string, string>) {
  const fail = new Set<string>();
  const graph: MockGraph = {
    get: vi.fn(),
    getBytes: vi.fn((path: string) => {
      const id = /items\/([^/]+)\/content/.exec(path)?.[1] ?? "";
      if (fail.delete(id)) {
        return Promise.reject(new SyncError("transient", `connection reset reading ${id}`));
      }
      return Promise.resolve(new TextEncoder().encode(texts[id] ?? ""));
    }),
  };
  return { graph, failNextReadOf: (id: string) => fail.add(id) };
}

function createSource(graph: MockGraph, pageDocumentBytes: number): OneDriveSource {
  const source = new OneDriveSource(
    async () => "mock-token",
    "onedrive:user@example.com",
    "microsoft:user@example.com",
    undefined,
    {
      attachmentConfig: resolveAttachmentConfig({}, { defaultEnabled: true }),
      pageDocumentBytes,
    },
  );
  Object.defineProperty(source, "graph", { value: graph, writable: true, configurable: true });
  return source;
}

function ids(result: SyncResult<OneDriveCursor>): string[] {
  return result.documents.map((d) => d.externalId);
}

function bodyBytes(result: SyncResult<OneDriveCursor>): number {
  return Buffer.byteLength(JSON.stringify(result.documents), "utf8");
}

describe("OneDriveSource, a delta page larger than one request", () => {
  const fileIds = ["a", "b", "c", "d", "e"];
  let texts: Record<string, string>;

  beforeEach(() => {
    texts = Object.fromEntries(
      fileIds.map((id) => [id, `${"x".repeat(ONEDRIVE_MAX_CONTENT_SIZE)}tail of ${id}`]),
    );
  });

  test("a bootstrap page of multi-part files commits in sub-pages, resuming after a failure with none lost or repeated", async () => {
    const { graph, failNextReadOf } = makeGraph(texts);
    const page: DriveDeltaResponse = {
      value: fileIds.map((id) => makeFile(id)),
      "@odata.deltaLink": "delta-1",
    };
    graph.get.mockImplementation(() => Promise.resolve(page));
    const source = createSource(graph, 25 * MIB);

    const first = await source.sync(null);
    expect(ids(first)).toEqual(["a", "a#part-2", "b", "b#part-2"]);
    expect(bodyBytes(first)).toBeLessThanOrEqual(25 * MIB);
    expect(first.hasMore).toBe(true);
    // Nothing is certified until the page is wholly written.
    expect(first.presentExternalIds).toBeUndefined();
    expect(first.cursor).toMatchObject({
      phase: "bootstrap",
      inventoryComplete: false,
      pageDone: { ids: ["a", "b"] },
      largeFiles: { a: 2, b: 2 },
    });
    expect(first.cursor.link).toBeUndefined();
    // Files not yet read carry no fingerprint, so a recovery reads them.
    expect(Object.keys(first.cursor.seen ?? {})).toEqual(["a", "b"]);

    failNextReadOf("c");
    await expect(source.sync(first.cursor)).rejects.toThrow();

    const second = await source.sync(first.cursor);
    expect(ids(second)).toEqual(["c", "c#part-2", "d", "d#part-2"]);

    const third = await source.sync(second.cursor);
    expect(ids(third)).toEqual(["e", "e#part-2"]);
    expect(third.hasMore).toBe(false);
    expect(third.cursor).toMatchObject({ phase: "incremental", link: "delta-1" });
    expect(third.cursor.pageDone).toBeUndefined();
    expect(third.presentExternalIds).toEqual(fileIds.flatMap((id) => [id, `${id}#part-2`]));
    for (const [path] of graph.get.mock.calls) expect(path).toContain("/me/drive/root/delta");
  });

  test("an incremental page resumes at its own link and moves on only when done", async () => {
    const { graph } = makeGraph(texts);
    graph.get.mockImplementation(() =>
      Promise.resolve({
        value: [{ id: "gone", deleted: {} }, ...fileIds.slice(0, 3).map((id) => makeFile(id))],
        "@odata.deltaLink": "delta-2",
      }),
    );
    const source = createSource(graph, 15 * MIB);
    const start: OneDriveCursor = {
      phase: "incremental",
      link: "delta-1",
      seen: {},
      memberIds: ["gone"],
      largeFiles: { gone: 2 },
      contentCutoff: null,
      inventoryComplete: true,
      lastSnapshotListedAt: Date.now(),
    };

    const committed: string[] = [];
    let cursor = start;
    for (let call = 0; call < 5; call += 1) {
      const page = await source.sync(cursor);
      committed.push(...ids(page));
      if (call === 0) expect(page.deletedExternalIds).toEqual(["gone", "gone#part-2"]);
      cursor = page.cursor;
      if (!page.hasMore) break;
      expect(cursor.link).toBe("delta-1");
    }
    expect(committed).toEqual(["a", "a#part-2", "b", "b#part-2", "c", "c#part-2"]);
    expect(cursor.link).toBe("delta-2");
    expect(cursor.pageDone).toBeUndefined();
    for (const [path] of graph.get.mock.calls) expect(path).toBe("delta-1");
  });

  test("a re-walk page commits in sub-pages and reads each changed file once", async () => {
    const { graph } = makeGraph(texts);
    const stored: OneDriveCursor = {
      phase: "incremental",
      link: "delta-old",
      seen: Object.fromEntries(fileIds.map((id) => [id, "stale"])),
      memberIds: [...fileIds],
      contentCutoff: null,
      inventoryComplete: true,
      lastSnapshotListedAt: Date.now(),
    };
    const fresh: DriveDeltaResponse = {
      value: fileIds.map((id) => makeFile(id, `etag-${id}-v2`)),
      "@odata.deltaLink": "delta-fresh",
    };
    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockImplementation(() => Promise.resolve(fresh));
    const source = createSource(graph, 25 * MIB);

    const committed: string[] = [];
    let cursor = stored;
    let last: SyncResult<OneDriveCursor> | undefined;
    for (let call = 0; call < 6; call += 1) {
      last = await source.sync(cursor);
      committed.push(...ids(last));
      cursor = last.cursor;
      if (!last.hasMore) break;
      expect(last.presentExternalIds).toBeUndefined();
      expect(cursor.rewalk?.link).toBeUndefined();
    }
    expect(committed).toEqual(fileIds.flatMap((id) => [id, `${id}#part-2`]));
    expect(last?.presentExternalIds).toEqual(fileIds.flatMap((id) => [id, `${id}#part-2`]));
    expect(cursor.rewalk).toBeUndefined();
    expect(cursor.link).toBe("delta-fresh");
  });
});
