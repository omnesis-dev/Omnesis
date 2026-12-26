// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect, beforeEach, vi } from "vitest";
import { fakePictures } from "@omnesis/source-sdk/testing";
import { SourceId, ProviderId, SyncError } from "@omnesis/types";
import { resolveAttachmentConfig } from "@omnesis/core";
import { OneDriveSource } from "./onedrive.js";
import { GraphClient, DeltaExpiredError, AuthError } from "./graph-client.js";
import {
  ONEDRIVE_MAX_CONTENT_SIZE,
  fingerprintDriveItem,
  type DriveDeltaResponse,
  type DriveItem,
  type OneDriveCursor,
} from "./onedrive-types.js";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { SourcePictures, SyncCursor } from "@omnesis/source-sdk";

// ── Test helpers ──────────────────────────────────────────────────────

/** The most bytes a text file is read to under the default attachment settings. */
const TEXT_BYTE_CEILING = Math.max(
  ONEDRIVE_MAX_CONTENT_SIZE,
  resolveAttachmentConfig({}, { defaultEnabled: true }).maxSizeBytes,
);

interface MockGraph {
  get: ReturnType<typeof vi.fn>;
  getBytes: ReturnType<typeof vi.fn>;
}

function makeMockGraph(): MockGraph {
  return {
    get: vi.fn(() => Promise.resolve({ value: [] } as DriveDeltaResponse)),
    getBytes: vi.fn(() => Promise.resolve(new TextEncoder().encode("file body"))),
  };
}

function makeFile(id: string, overrides: Partial<DriveItem> = {}): DriveItem {
  return {
    id,
    name: overrides.name ?? `${id}.txt`,
    webUrl: overrides.webUrl ?? `https://onedrive.live.com/?id=${id}&cid=drive1`,
    size: overrides.size ?? 12,
    eTag: overrides.eTag ?? `etag-${id}-v1`,
    createdDateTime: overrides.createdDateTime ?? "2024-01-01T00:00:00Z",
    lastModifiedDateTime: overrides.lastModifiedDateTime ?? "2024-01-02T00:00:00Z",
    file: overrides.file ?? { mimeType: "text/plain" },
    parentReference: overrides.parentReference ?? {
      driveId: "drive1",
      path: "/drive/root:/Documents",
    },
    ...overrides,
  };
}

function makeFolder(id: string): DriveItem {
  return { id, name: `folder-${id}`, folder: { childCount: 0 } };
}

function makeDeleted(id: string): DriveItem {
  return { id, deleted: { state: "deleted" } };
}

function createSource(
  graph: MockGraph,
  opts: {
    dataCutoff?: string;
    extractAttachment?: AttachmentExtractFn;
    pictures?: SourcePictures;
    /** Override the default allow-list (e.g. drop images to assert a skip). */
    attachmentTypes?: string[];
    attachmentMaxSizeBytes?: number;
  } = {},
): OneDriveSource {
  const source = new OneDriveSource(
    async () => "mock-token",
    "onedrive:user@example.com",
    "microsoft:user@example.com",
    opts.dataCutoff,
    {
      attachmentConfig: resolveAttachmentConfig(
        {
          ...(opts.attachmentTypes ? { attachmentTypes: opts.attachmentTypes } : {}),
          ...(opts.attachmentMaxSizeBytes !== undefined
            ? { attachmentMaxSizeBytes: opts.attachmentMaxSizeBytes }
            : {}),
        },
        { defaultEnabled: true },
      ),
      extractAttachment: opts.extractAttachment,
      pictures: opts.pictures,
    },
  );
  Object.defineProperty(source, "graph", { value: graph, writable: true, configurable: true });
  return source;
}

function certifiedCursor(cursor: OneDriveCursor): OneDriveCursor {
  return { ...cursor, memberIds: Object.keys(cursor.seen ?? {}), contentCutoff: null };
}

// ── ID & display ──────────────────────────────────────────────────────

describe("OneDriveSource — error handling", () => {
  test("an auth failure escapes as a connection-scoped SyncError", async () => {
    // Mail and Calendar read through the same account token, so a dead
    // credential surfacing here is not a fact about this one file.
    const graph = makeMockGraph();
    graph.get.mockRejectedValueOnce(new AuthError("token revoked"));

    const source = createSource(graph);
    const error = await source.sync(null).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SyncError);
    expect((error as SyncError).kind).toBe("auth");
    expect((error as SyncError).scope).toBe("connection");
    expect((error as SyncError).cause).toBeInstanceOf(AuthError);
  });

  test.each(["text/plain", "application/pdf"])(
    "a content download interrupted midstream (%s) fails the page and retries its original cursor",
    async (mimeType) => {
      const failure = new Error("download connection interrupted");
      const graph = makeMockGraph();
      const page = {
        value: [makeFile("interrupted", { name: "report", file: { mimeType } })],
        "@odata.deltaLink": "delta-next",
      };
      graph.get.mockResolvedValue(page);
      const client = new GraphClient(async () => "test-token");
      graph.getBytes.mockImplementation(client.getBytes.bind(client));
      let reads = 0;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (reads++ === 0) controller.enqueue(new Uint8Array([1, 2]));
            else controller.error(failure);
          },
        },
        { highWaterMark: 0 },
      );
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response(stream))
        .mockResolvedValueOnce(new Response("valid file text"));
      vi.stubGlobal("fetch", fetch);
      const extractAttachment = vi.fn(async () => ({ text: "File text", truncated: false }));
      const source = createSource(graph, { extractAttachment });
      const cursor: OneDriveCursor = { phase: "incremental", link: "delta-original", seen: {} };
      const before = structuredClone(cursor);
      try {
        await expect(source.sync(certifiedCursor(cursor))).rejects.toMatchObject({
          kind: "transient",
          cause: failure,
        });
        expect(cursor).toEqual(before);
        expect(extractAttachment).not.toHaveBeenCalled();
        const recovered = await source.sync(certifiedCursor(cursor));
        expect(recovered.documents.map((document) => document.externalId)).toEqual(["interrupted"]);
        expect(graph.get.mock.calls.map(([url]) => url)).toEqual([
          "delta-original",
          "delta-original",
        ]);
        expect(recovered.cursor.link).toBe("delta-next");
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  test.each(["text/plain", "application/pdf"])(
    "an auth failure from a content download (%s) escapes with connection scope",
    async (mimeType) => {
      const graph = makeMockGraph();
      graph.get.mockResolvedValue({
        value: [makeFile("refused", { name: "report", file: { mimeType } })],
        "@odata.deltaLink": "delta-next",
      });
      const client = new GraphClient(async () => "expired-token");
      graph.getBytes.mockImplementation(client.getBytes.bind(client));
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 401 })),
      );
      const source = createSource(graph, {
        extractAttachment: async () => ({ text: "File text", truncated: false }),
      });
      try {
        const error = await source.sync(null).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(SyncError);
        expect(error).toMatchObject({ kind: "auth", scope: "connection" });
        expect((error as SyncError).cause).toBeInstanceOf(AuthError);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  test.each([
    "network",
    "abort",
    "internal error",
    "unavailable",
    "redirect network",
    "redirect internal error",
    "redirect unavailable",
  ])("a content request failure (%s) leaves its page retryable", async (failure) => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValue({
      value: [makeFile("retryable", { size: 1 })],
      "@odata.deltaLink": "delta-next",
    });
    const client = new GraphClient(async () => "test-token");
    graph.getBytes.mockImplementation(client.getBytes.bind(client));
    const fetch = vi.fn(async (url: string) => {
      if (failure.startsWith("redirect") && url.startsWith("https://graph.microsoft.com/")) {
        return new Response(null, {
          status: 302,
          headers: { Location: "https://download.example.com/content" },
        });
      }
      if (failure.endsWith("network")) throw new TypeError("fetch failed");
      if (failure === "abort") throw new DOMException("download aborted", "AbortError");
      return new Response(null, {
        status: failure.endsWith("internal error") ? 500 : 503,
        headers: { "Retry-After": "0" },
      });
    });
    vi.stubGlobal("fetch", fetch);
    const source = createSource(graph);
    const cursor: OneDriveCursor = { phase: "incremental", link: "delta-original", seen: {} };
    const before = structuredClone(cursor);
    try {
      await expect(source.sync(certifiedCursor(cursor))).rejects.toMatchObject({
        kind: "transient",
      });
      expect(cursor).toEqual(before);
      fetch.mockResolvedValue(new Response("valid text"));
      const recovered = await source.sync(certifiedCursor(cursor));
      expect(recovered.documents.map((document) => document.externalId)).toEqual(["retryable"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a permanently absent content response remains an item skip", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValue({
      value: [makeFile("absent")],
      "@odata.deltaLink": "delta-next",
    });
    const client = new GraphClient(async () => "test-token");
    graph.getBytes.mockImplementation(client.getBytes.bind(client));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    try {
      const result = await createSource(graph).sync(null);
      expect(result.documents).toEqual([]);
      expect(result.cursor.link).toBe("delta-next");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("OneDriveSource — identity", () => {
  test("sets id and providerId from constructor args", () => {
    const source = createSource(makeMockGraph());
    expect(source.id).toBe(SourceId("onedrive:user@example.com"));
    expect(source.providerId).toBe(ProviderId("microsoft:user@example.com"));
  });
});

// ── Bootstrap ─────────────────────────────────────────────────────────

describe("OneDriveSource — bootstrap", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeMockGraph();
  });

  test("walks /me/drive/root/delta, normalizes files, skips folders", async () => {
    graph.get.mockResolvedValueOnce({
      value: [makeFile("file-1"), makeFolder("folder-1"), makeFile("file-2")],
      "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/drive/root/delta?token=delta-1",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(null);

    // First call hits the root delta endpoint.
    expect(graph.get).toHaveBeenCalledWith(expect.stringContaining("/me/drive/root/delta"));
    expect(result.documents).toHaveLength(2);
    expect(result.documents.map((d) => d.externalId).sort()).toEqual(["file-1", "file-2"]);
    // Folder produced no document.
    expect(result.documents.find((d) => d.externalId === "folder-1")).toBeUndefined();
    // deltaLink → incremental phase, no more pages.
    expect(result.hasMore).toBe(false);
    const cursor = result.cursor as OneDriveCursor;
    expect(cursor.phase).toBe("incremental");
    expect(cursor.link).toContain("token=delta-1");
  });

  test("normalizes per-file metadata: webUrl, mime, size, folder path, content", async () => {
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("file-1", {
          name: "report.txt",
          webUrl: "https://onedrive.live.com/?id=file-1&cid=drive1",
          size: 9,
          parentReference: { driveId: "drive1", path: "/drive/root:/Documents/Reports" },
        }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);
    graph.getBytes.mockResolvedValueOnce(new TextEncoder().encode("hello you"));

    const source = createSource(graph);
    const result = await source.sync(null);

    const doc = result.documents[0];
    expect(doc.title).toBe("report.txt");
    expect(doc.metadata?.sourceUrl).toBe("https://onedrive.live.com/?id=file-1&cid=drive1");
    expect(doc.metadata?.documentType).toBe("file");
    expect(doc.metadata?.extra?.mimeType).toBe("text/plain");
    expect(doc.metadata?.extra?.fileSize).toBe(9);
    expect(doc.metadata?.extra?.folderPath).toBe("/Documents/Reports");
    expect(doc.content).toContain("hello you");
    expect(doc.content).toContain("# report.txt");
  });

  test("extracts owner (createdBy) + author (lastModifiedBy) + mentioned, like Drive", async () => {
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("file-1", {
          createdBy: { user: { displayName: "Maya Reeves", email: "Maya@Example.com" } },
          lastModifiedBy: { user: { displayName: "Jamie Lopez", email: "jamie@example.org" } },
        }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);
    graph.getBytes.mockResolvedValueOnce(
      new TextEncoder().encode("ping david@example.io about it"),
    );

    const source = createSource(graph);
    const result = await source.sync(null);
    const people = result.documents[0].metadata?.people ?? [];
    const byRole = (r: string) => people.filter((p) => p.role === r).flatMap((p) => p.emails ?? []);

    expect(byRole("owner")).toEqual(["maya@example.com"]); // createdBy, lowercased
    expect(byRole("author")).toEqual(["jamie@example.org"]); // lastModifiedBy
    expect(byRole("mentioned")).toContain("david@example.io"); // content
  });

  test("owner falls back to displayName when the identity has no email (consumer OneDrive)", async () => {
    graph.get.mockResolvedValueOnce({
      value: [makeFile("file-1", { createdBy: { user: { displayName: "Sarah Mendez" } } })],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);
    graph.getBytes.mockResolvedValueOnce(new TextEncoder().encode("no emails here"));

    const source = createSource(graph);
    const result = await source.sync(null);
    const owner = (result.documents[0].metadata?.people ?? []).find((p) => p.role === "owner");
    expect(owner?.name).toBe("Sarah Mendez");
    expect(owner?.emails).toBeUndefined();
  });

  test("paginates via @odata.nextLink across calls, then flips to incremental", async () => {
    graph.get
      .mockResolvedValueOnce({
        value: [makeFile("file-1")],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/drive/root/delta?$skiptoken=p2",
      } as DriveDeltaResponse)
      .mockResolvedValueOnce({
        value: [makeFile("file-2")],
        "@odata.deltaLink": "delta-final",
      } as DriveDeltaResponse);

    const source = createSource(graph);

    const page1 = await source.sync(null);
    expect(page1.hasMore).toBe(true);
    const c1 = page1.cursor as OneDriveCursor;
    expect(c1.phase).toBe("bootstrap");
    expect(c1.link).toContain("$skiptoken=p2");

    const page2 = await source.sync(c1);
    expect(graph.get).toHaveBeenLastCalledWith(expect.stringContaining("$skiptoken=p2"));
    expect(page2.hasMore).toBe(false);
    const c2 = page2.cursor as OneDriveCursor;
    expect(c2.phase).toBe("incremental");
    expect(c2.link).toBe("delta-final");
    // seen carries fingerprints for both files across the two pages.
    expect(Object.keys(c2.seen ?? {}).sort()).toEqual(["file-1", "file-2"]);
  });

  test("applies dataCutoff, dropping files older than the cutoff", async () => {
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("old", { createdDateTime: "2020-01-01T00:00:00Z" }),
        makeFile("new", { createdDateTime: "2025-01-01T00:00:00Z" }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);

    const source = createSource(graph, { dataCutoff: "2023-01-01T00:00:00Z" });
    const result = await source.sync(null);
    expect(result.documents.map((d) => d.externalId)).toEqual(["new"]);
  });
});

// ── Incremental ───────────────────────────────────────────────────────

describe("OneDriveSource — fresh quiet inventories", () => {
  const day = 24 * 60 * 60_000;
  const start = Date.UTC(2026, 0, 1);

  test("a completed recovery is confirmed by fresh quiet deltas without downloading the drive again", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const graph = makeMockGraph();
    const kept = makeFile("kept");
    graph.get
      .mockResolvedValueOnce({
        value: [kept, makeFile("gone")],
        "@odata.deltaLink": "delta-initial",
      })
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce({ value: [kept], "@odata.deltaLink": "delta-recovered" });
    try {
      const source = createSource(graph);
      let result = await source.sync(null);
      result = await source.sync(result.cursor);
      expect(result.presentExternalIds).toEqual(["kept"]);
      expect(graph.getBytes).toHaveBeenCalledTimes(2);
      for (let elapsed = 1; elapsed <= 2; elapsed++) {
        clock.mockReturnValue(start + elapsed * day);
        graph.get.mockResolvedValueOnce({ value: [], "@odata.deltaLink": "delta-live" });
        result = await source.sync(result.cursor);
        expect(result.documents).toEqual([]);
        expect(result.presentExternalIds).toEqual(["kept"]);
      }
      expect(graph.getBytes).toHaveBeenCalledTimes(2);
      graph.get.mockResolvedValueOnce({
        value: [makeFile("fresh")],
        "@odata.deltaLink": "delta-new",
      });
      result = await source.sync(result.cursor);
      clock.mockReturnValue(start + 3 * day);
      graph.get.mockResolvedValueOnce({
        value: [makeDeleted("kept")],
        "@odata.deltaLink": "delta-final",
      });
      result = await source.sync(result.cursor);
      expect(result.presentExternalIds).toEqual(["fresh"]);
    } finally {
      clock.mockRestore();
    }
  });

  test("a released legacy ledger certifies raw membership without downloading unchanged content", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const graph = makeMockGraph();
    graph.get
      .mockResolvedValueOnce({ value: [makeFile("kept")], "@odata.nextLink": "delta-continuation" })
      .mockResolvedValueOnce({ value: [], "@odata.deltaLink": "delta-complete" });
    try {
      const source = createSource(graph);
      const legacy: OneDriveCursor = {
        phase: "incremental",
        link: "delta-legacy",
        seen: { kept: fingerprintDriveItem(makeFile("kept")) },
      };
      const partial = await source.sync(legacy);
      expect(partial.presentExternalIds).toBeUndefined();
      expect(partial.cursor.lastSnapshotListedAt).toBeUndefined();
      const complete = await source.sync(partial.cursor);
      expect(complete.presentExternalIds).toEqual(["kept"]);
      expect(complete.cursor.inventoryComplete).toBe(true);
      expect(complete.cursor.lastSnapshotListedAt).toBe(start);
      expect(graph.get.mock.calls.map(([url]) => url)).toEqual([
        expect.stringContaining("/me/drive/root/delta"),
        "delta-continuation",
      ]);
      expect(graph.getBytes).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  test("a legacy cursor without an inventory certifies a bounded metadata walk before asserting absence", async () => {
    const graph = makeMockGraph();
    graph.get
      .mockResolvedValueOnce({ value: [makeFile("kept")], "@odata.nextLink": "walk-next" })
      .mockResolvedValueOnce({ value: [], "@odata.deltaLink": "delta-complete" });
    const source = createSource(graph);
    const partial = await source.sync({ phase: "incremental", link: "legacy-unknown" });
    expect(graph.get.mock.calls[0]![0]).toContain("/me/drive/root/delta");
    expect(partial.presentExternalIds).toBeUndefined();
    expect(partial.cursor.inventoryComplete).toBe(false);
    expect(partial.cursor.link).toBe("legacy-unknown");
    const complete = await source.sync(partial.cursor);
    expect(complete.presentExternalIds).toEqual(["kept"]);
    expect(complete.cursor.inventoryComplete).toBe(true);
    expect(complete.cursor.link).toBe("delta-complete");
  });

  test("missing checkpoint tokens and failed reads cannot confirm a quiet inventory", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValueOnce({ value: [] }).mockRejectedValueOnce(new Error("read failed"));
    const source = createSource(graph);
    const cursor: OneDriveCursor = {
      phase: "incremental",
      link: "delta-old",
      seen: { kept: "fingerprint" },
      inventoryComplete: true,
      memberIds: ["kept"],
      contentCutoff: null,
      lastSnapshotListedAt: 0,
    };
    const invalid = await source.sync(certifiedCursor(cursor));
    expect(invalid.presentExternalIds).toBeUndefined();
    expect(invalid.cursor.lastSnapshotListedAt).toBe(0);
    await expect(source.sync(invalid.cursor)).rejects.toThrow("read failed");
  });

  test("a lost token rebuilds membership without keeping stale ids or redownloading unchanged content", async () => {
    const graph = makeMockGraph();
    const kept = makeFile("kept");
    graph.get.mockResolvedValueOnce({ value: [kept], "@odata.deltaLink": "delta-restored" });
    const result = await createSource(graph).sync({
      phase: "incremental",
      seen: { kept: fingerprintDriveItem(kept), gone: "old fingerprint" },
    });
    expect(result.presentExternalIds).toEqual(["kept"]);
    expect(result.cursor.inventoryComplete).toBe(true);
    expect(graph.getBytes).not.toHaveBeenCalled();
  });

  test("a fresh delta confirms inventory after the collector clock moves backwards", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const graph = makeMockGraph();
    graph.get.mockResolvedValueOnce({ value: [], "@odata.deltaLink": "delta-next" });
    try {
      const result = await createSource(graph).sync({
        phase: "incremental",
        link: "delta-old",
        seen: { kept: "fingerprint" },
        inventoryComplete: true,
        memberIds: ["kept"],
        contentCutoff: null,
        lastSnapshotListedAt: start + day,
      });
      expect(result.presentExternalIds).toEqual(["kept"]);
      expect(result.cursor.lastSnapshotListedAt).toBe(start);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("OneDriveSource — incremental", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeMockGraph();
  });

  test("follows the persisted deltaLink and applies changes idempotently", async () => {
    graph.get.mockResolvedValueOnce({
      value: [makeFile("file-1", { eTag: "etag-file-1-v2" })],
      "@odata.deltaLink": "delta-2",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const cursor: OneDriveCursor = {
      phase: "incremental",
      link: "delta-1",
      seen: { "file-1": "12|2024-01-02T00:00:00Z|etag-file-1-v1" },
    };
    const result = await source.sync(certifiedCursor(cursor));

    expect(graph.get).toHaveBeenCalledWith("delta-1");
    expect(result.documents.map((d) => d.externalId)).toEqual(["file-1"]);
    const next = result.cursor as OneDriveCursor;
    expect(next.phase).toBe("incremental");
    expect(next.link).toBe("delta-2");
    // fingerprint updated to the new eTag.
    expect(next.seen?.["file-1"]).toContain("etag-file-1-v2");
  });

  test("a deleted file is removed (deleted facet → deletedExternalIds)", async () => {
    graph.get.mockResolvedValueOnce({
      value: [makeDeleted("file-gone")],
      "@odata.deltaLink": "delta-2",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const cursor: OneDriveCursor = {
      phase: "incremental",
      link: "delta-1",
      seen: { "file-gone": "12|2024-01-02T00:00:00Z|etag-file-gone-v1" },
    };
    const result = await source.sync(certifiedCursor(cursor));

    expect(result.documents).toHaveLength(0);
    expect(result.deletedExternalIds).toEqual(["file-gone"]);
    // dropped from the seen map.
    expect((result.cursor as OneDriveCursor).seen?.["file-gone"]).toBeUndefined();
  });

  test("a re-sync with no changes neither duplicates nor drops files", async () => {
    graph.get.mockResolvedValueOnce({
      value: [],
      "@odata.deltaLink": "delta-3",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const cursor: OneDriveCursor = {
      phase: "incremental",
      link: "delta-2",
      seen: { "file-1": "12|2024-01-02T00:00:00Z|etag-file-1-v1" },
    };
    const result = await source.sync(certifiedCursor(cursor));

    expect(result.documents).toHaveLength(0);
    expect(result.deletedExternalIds).toHaveLength(0);
    // seen preserved unchanged.
    expect((result.cursor as OneDriveCursor).seen).toEqual(cursor.seen);
  });
});

// ── Bounded re-walk on 410 ────────────────────────────────────────────

describe("OneDriveSource — expired delta token (410) → bounded re-walk", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeMockGraph();
  });

  test("re-enumerates metadata but re-extracts content only for changed items", async () => {
    // First call (the persisted deltaLink) throws 410. Then a fresh
    // /me/drive/root/delta enumerates all three current files.
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [
        // unchanged — fingerprint matches `seen`
        makeFile("unchanged", { eTag: "etag-unchanged-v1" }),
        // changed — new eTag
        makeFile("changed", { eTag: "etag-changed-v2" }),
        // brand new — absent from `seen`
        makeFile("fresh", { eTag: "etag-fresh-v1" }),
      ],
      "@odata.deltaLink": "delta-after-rewalk",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const cursor: OneDriveCursor = {
      phase: "incremental",
      link: "expired-delta-link",
      seen: {
        unchanged: "12|2024-01-02T00:00:00Z|etag-unchanged-v1",
        changed: "12|2024-01-02T00:00:00Z|etag-changed-v1",
        // "deleted-since" was in seen but is absent from the fresh enumeration
        "deleted-since": "12|2024-01-02T00:00:00Z|etag-deleted-v1",
      },
    };
    const result = await source.sync(certifiedCursor(cursor));

    // Bounded: only the changed + fresh items had content downloaded.
    expect(graph.getBytes).toHaveBeenCalledTimes(2);
    // Only changed + fresh produced documents — NOT the unchanged file.
    expect(result.documents.map((d) => d.externalId).sort()).toEqual(["changed", "fresh"]);
    // The cursor stays incremental and carries the fresh deltaLink — NOT a
    // from-zero bootstrap.
    const next = result.cursor as OneDriveCursor;
    expect(next.phase).toBe("incremental");
    expect(next.link).toBe("delta-after-rewalk");
    // seen rebuilt from the fresh enumeration: present files only.
    expect(Object.keys(next.seen ?? {}).sort()).toEqual(["changed", "fresh", "unchanged"]);
    expect(next.seen?.["deleted-since"]).toBeUndefined();
    // Dropping it from `seen` is not enough — the gateway still holds its
    // document. The complete snapshot is what lets the gateway reconcile it
    // away, and it must not claim the file is still present.
    expect(result.presentExternalIds?.sort()).toEqual(["changed", "fresh", "unchanged"]);
  });

  test("a file deleted DURING the outage is reconciled away by the snapshot", async () => {
    // The real recovery shape: the tombstone was published against the token
    // that expired, so the fresh from-zero enumeration carries no `deleted`
    // facet at all — only two live files where `seen` remembers three. The
    // missing file is signalled by its absence from `presentExternalIds`.
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [
        makeFile("kept-a", { eTag: "etag-kept-a-v1" }),
        makeFile("kept-b", { eTag: "etag-kept-b-v1" }),
      ],
      "@odata.deltaLink": "delta-after-rewalk",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({
        phase: "incremental",
        link: "expired-delta-link",
        seen: {
          "kept-a": "12|2024-01-02T00:00:00Z|etag-kept-a-v1",
          "kept-b": "12|2024-01-02T00:00:00Z|etag-kept-b-v1",
          "gone-during-outage": "12|2024-01-02T00:00:00Z|etag-gone-v1",
        },
      }),
    );

    expect(result.presentExternalIds?.sort()).toEqual(["kept-a", "kept-b"]);
    // The snapshot is only honored on a complete enumeration, so the walk must
    // declare itself finished.
    expect(result.hasMore).toBeFalsy();
    // Both survivors are unchanged, so nothing is re-downloaded or re-emitted.
    expect(graph.getBytes).not.toHaveBeenCalled();
    expect(result.documents).toHaveLength(0);
  });

  test("a file the walk still sees stays in the snapshot, even when it changed", async () => {
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [makeFile("edited", { eTag: "etag-edited-v2" })],
      "@odata.deltaLink": "delta-after-rewalk",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({
        phase: "incremental",
        link: "expired",
        seen: { edited: "12|2024-01-02T00:00:00Z|etag-edited-v1" },
      }),
    );

    expect(result.presentExternalIds).toEqual(["edited"]);
    expect(result.documents.map((d) => d.externalId)).toEqual(["edited"]);
  });

  test("a file the walk skips is still claimed present, so it is never reconciled away", async () => {
    // An archive is enumerated but never normalized into a document. It must
    // still appear in the snapshot: a walk that omitted every unprocessable
    // file would delete the operator's whole PDF library on the first expiry.
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [
        makeFile("archive", { name: "backup.zip", file: { mimeType: "application/zip" } }),
        makeFile("huge", { size: 999_999_999 }),
        makeFile("normal", { eTag: "etag-normal-v1" }),
      ],
      "@odata.deltaLink": "delta-after",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({
        phase: "incremental",
        link: "expired",
        seen: {
          archive: "12|2024-01-02T00:00:00Z|etag-archive-v1",
          huge: "12|2024-01-02T00:00:00Z|etag-huge-v1",
          normal: "12|2024-01-02T00:00:00Z|etag-normal-v1",
        },
      }),
    );

    expect(result.presentExternalIds?.sort()).toEqual(["archive", "huge", "normal"]);
    expect(result.documents).toHaveLength(0);
  });

  test("a drive emptied of everything it held reconciles to zero", async () => {
    // An empty walk where the drive was known to hold files could be Graph
    // answering oddly — and it is still published. Refusing would not delay the
    // deletion, it would cancel it: a withheld snapshot is an absent signal,
    // not a late one, so the gateway marks nothing, no deadline runs, and files
    // the operator deleted stay indexed with no way back.
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [],
      "@odata.deltaLink": "delta-after",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({
        phase: "incremental",
        link: "expired",
        seen: {
          "file-a": "12|2024-01-02T00:00:00Z|etag-a",
          "file-b": "12|2024-01-02T00:00:00Z|etag-b",
        },
      }),
    );

    expect(result.presentExternalIds).toEqual([]);
  });

  test("an empty enumeration reconciles when nothing was known to begin with", async () => {
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [],
      "@odata.deltaLink": "delta-after",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: {} }),
    );

    expect(result.presentExternalIds).toEqual([]);
  });

  test("a walk interrupted mid-pagination keeps its progress and publishes no snapshot", async () => {
    // A partial walk that published its snapshot would reconcile away every
    // file it had not yet reached, so the snapshot waits for the last page —
    // but the pages already done must not be thrown away either, or a drive
    // large enough to fail once can never finish recovering.
    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce({
        value: [makeFile("page1-file", { eTag: "etag-p1-v2" })],
        "@odata.nextLink": "rewalk-page-2",
      } as DriveDeltaResponse)
      .mockRejectedValueOnce(new Error("Graph API error 500"));

    const source = createSource(graph);
    const first = await source.sync(
      certifiedCursor({
        phase: "incremental",
        link: "expired",
        seen: { "page1-file": "12|2024-01-02T00:00:00Z|etag-p1-v1", "page2-file": "x" },
      }),
    );

    expect(first.hasMore).toBe(true);
    expect(first.presentExternalIds).toBeUndefined();
    const walk = (first.cursor as OneDriveCursor).rewalk;
    expect(walk?.link).toBe("rewalk-page-2");
    expect(Object.keys(walk?.seen ?? {})).toEqual(["page1-file"]);
    // The map the walk compares against is untouched until it finishes, or a
    // resumed walk would think every file it already read was unchanged.
    expect((first.cursor as OneDriveCursor).seen?.["page1-file"]).toBe(
      "12|2024-01-02T00:00:00Z|etag-p1-v1",
    );

    await expect(source.sync(first.cursor)).rejects.toThrow("Graph API error 500");
  });

  test("an incremental cursor with no deltaLink re-enumerates one page at a time", async () => {
    // Losing a continuation token keeps the old fingerprints while a bounded
    // metadata walk establishes membership again, one page per call.
    graph.get.mockResolvedValueOnce({
      value: [makeFile("still-here", { eTag: "etag-still-here-v1" })],
      "@odata.nextLink": "page-2",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({
        phase: "incremental",
        seen: { "still-here": "12|2024-01-02T00:00:00Z|etag-still-here-v1" },
      }),
    );

    expect(graph.get).toHaveBeenCalledTimes(1);
    expect(result.hasMore).toBe(true);
    expect((result.cursor as OneDriveCursor).rewalk?.link).toBe("page-2");
    expect(graph.getBytes).not.toHaveBeenCalled();
    // A partial page must never claim to be a snapshot.
    expect(result.presentExternalIds).toBeUndefined();
  });

  test("a `deleted` facet in the fresh walk is honored as an explicit tombstone", async () => {
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [makeFile("kept", { eTag: "etag-kept-v1" }), makeDeleted("gone")],
      "@odata.deltaLink": "delta-after",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const cursor: OneDriveCursor = {
      phase: "incremental",
      link: "expired",
      seen: { kept: "12|2024-01-02T00:00:00Z|etag-kept-v1" },
    };
    const result = await source.sync(certifiedCursor(cursor));

    expect(result.deletedExternalIds).toEqual(["gone"]);
    // kept is unchanged → no content download, no document re-emitted.
    expect(graph.getBytes).not.toHaveBeenCalled();
    expect(result.documents).toHaveLength(0);
  });

  test("re-walk paginates the fresh enumeration a page per call, snapshotting only at the end", async () => {
    // One page per sync() call, like every other path. Draining the whole
    // enumeration in one call would make a delta expiry on a large drive a
    // single multi-minute sync that reports no progress.
    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce({
        value: [makeFile("page1-file", { eTag: "etag-p1-v2" })],
        "@odata.nextLink": "rewalk-page-2",
      } as DriveDeltaResponse)
      .mockResolvedValueOnce({
        value: [makeFile("page2-file", { eTag: "etag-p2-v2" })],
        "@odata.deltaLink": "delta-after",
      } as DriveDeltaResponse);

    const source = createSource(graph);
    const first = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: {} }),
    );
    expect(first.documents.map((d) => d.externalId)).toEqual(["page1-file"]);
    expect(first.hasMore).toBe(true);
    // Half the drive named as the whole of it would delete the other half.
    expect(first.presentExternalIds).toBeUndefined();
    expect(first.progress?.processed).toBe(1);

    const second = await source.sync(first.cursor);
    expect(second.documents.map((d) => d.externalId)).toEqual(["page2-file"]);
    expect(second.hasMore).toBe(false);
    // Only now is the set complete enough to reconcile against.
    expect(second.presentExternalIds?.sort()).toEqual(["page1-file", "page2-file"]);
    const cursor = second.cursor as OneDriveCursor;
    expect(cursor.link).toBe("delta-after");
    expect(cursor.rewalk).toBeUndefined();
    // The walk's map replaces the one it compared against, so the next tick
    // measures changes from where the recovery actually landed.
    expect(Object.keys(cursor.seen ?? {}).sort()).toEqual(["page1-file", "page2-file"]);
  });

  test("a deletion seen early in the walk survives to the page that reports it", async () => {
    // Graph announces the deletion on whichever page it falls on, but the
    // walk cannot report it until it is willing to publish the snapshot —
    // holding it on the cursor is what keeps it from being lost.
    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce({
        value: [{ id: "gone", deleted: { state: "deleted" } } as DriveItem],
        "@odata.nextLink": "rewalk-page-2",
      } as DriveDeltaResponse)
      .mockResolvedValueOnce({
        value: [makeFile("survivor")],
        "@odata.deltaLink": "delta-after",
      } as DriveDeltaResponse);

    const source = createSource(graph);
    const first = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: {} }),
    );
    expect(first.deletedExternalIds).toEqual([]);

    const second = await source.sync(first.cursor);
    expect(second.deletedExternalIds).toEqual(["gone"]);
    expect(second.presentExternalIds).toEqual(["survivor"]);
  });
});

// ── Attachment extraction & error handling ────────────────────────────

describe("OneDriveSource — content extraction", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeMockGraph();
  });

  test("routes binary files through the shared attachment extractor", async () => {
    const extractAttachment = vi.fn(async () =>
      Promise.resolve({ text: "PDF text", truncated: false }),
    );
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("doc-1", {
          name: "spec.pdf",
          file: { mimeType: "application/pdf" },
          size: 2048,
        }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);
    graph.getBytes.mockResolvedValueOnce(new Uint8Array([1, 2, 3, 4]));

    const source = createSource(graph, { extractAttachment });
    const result = await source.sync(null);

    expect(extractAttachment).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "application/pdf",
      expect.objectContaining({ maxTextLength: expect.any(Number) }),
    );
    expect(result.documents[0].content).toContain("PDF text");
  });

  test.each(["transport cap", "forged metadata"])(
    "skips an actually oversized binary file (%s) and continues with a valid sibling",
    async (failure) => {
      const extractAttachment = vi.fn(async (_bytes: Uint8Array) => ({
        text: "File text",
        truncated: false,
      }));
      graph.get.mockResolvedValueOnce({
        value: [
          makeFile("oversized", {
            name: "large.pdf",
            file: { mimeType: "application/pdf" },
            size: 1,
          }),
          makeFile("exact", { name: "valid.pdf", file: { mimeType: "application/pdf" }, size: 1 }),
        ],
        "@odata.deltaLink": "delta-bounded",
      } as DriveDeltaResponse);
      graph.getBytes
        .mockResolvedValueOnce(failure === "transport cap" ? null : new Uint8Array(5))
        .mockResolvedValueOnce(new Uint8Array(4));
      const source = createSource(graph, { extractAttachment, attachmentMaxSizeBytes: 4 });
      const result = await source.sync(null);
      expect(result.documents.map((document) => document.externalId)).toEqual(["exact"]);
      expect(extractAttachment).toHaveBeenCalledTimes(1);
      expect(extractAttachment.mock.calls[0]![0]).toHaveLength(4);
      expect(graph.getBytes).toHaveBeenCalledWith("/me/drive/items/oversized/content", 4);
      expect(graph.getBytes).toHaveBeenCalledWith("/me/drive/items/exact/content", 4);
    },
  );

  test("bounds actual text-file bytes when Graph reports a smaller size", async () => {
    graph.get.mockResolvedValueOnce({
      value: [makeFile("oversized-text", { size: 1 })],
      "@odata.deltaLink": "delta-bounded",
    } as DriveDeltaResponse);
    // The transport stops reading at the ceiling and answers null.
    graph.getBytes.mockResolvedValueOnce(null);
    const source = createSource(graph);
    const result = await source.sync(null);
    expect(result.documents).toEqual([]);
    expect(graph.getBytes).toHaveBeenCalledWith(
      "/me/drive/items/oversized-text/content",
      TEXT_BYTE_CEILING,
    );
    expect(result.cursor.largeFiles).toEqual({ "oversized-text": 0 });
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "onedrive-oversized-file", count: 1 }),
    ]);
  });

  test("a transient extraction failure throws (does not silently drop the file)", async () => {
    const extractAttachment = vi.fn(async () => {
      throw new SyncError("transient", "attachment processor unavailable");
    });
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("doc-1", {
          name: "scan.pdf",
          file: { mimeType: "application/pdf" },
          size: 2048,
        }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);
    graph.getBytes.mockResolvedValueOnce(new Uint8Array([1, 2, 3, 4]));

    const source = createSource(graph, { extractAttachment });
    await expect(source.sync(null)).rejects.toThrow(/processor unavailable/i);
  });

  test("processes an allow-listed image (OCR opt-in via the default allow-set)", async () => {
    const extractAttachment = vi.fn(async () =>
      Promise.resolve({ text: "OCR text", truncated: false }),
    );
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("img-1", { name: "photo.png", file: { mimeType: "image/png" }, size: 4096 }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);
    graph.getBytes.mockResolvedValueOnce(new Uint8Array([9, 9, 9]));

    // Images are in the default attachment allow-set, so the skip-prefix gate is
    // overridden and the image routes through the extractor.
    const source = createSource(graph, { extractAttachment });
    const result = await source.sync(null);
    expect(result.documents.map((d) => d.externalId)).toEqual(["img-1"]);
    expect(result.documents[0].content).toContain("OCR text");
  });

  test("does not index an image when OCR successfully finds no text", async () => {
    const extractAttachment = vi.fn(async () => ({
      text: "",
      truncated: false,
      noText: true as const,
    }));
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("img-empty", { name: "blank.png", file: { mimeType: "image/png" }, size: 4096 }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);
    graph.getBytes.mockResolvedValueOnce(new Uint8Array([9, 9, 9]));

    const result = await createSource(graph, { extractAttachment }).sync(null);

    expect(result.documents).toHaveLength(0);
    expect(extractAttachment).toHaveBeenCalledOnce();
  });

  test("a picture without text is indexed by name when the host keeps small copies", async () => {
    const page = {
      value: [
        makeFile("img-plan", {
          name: "garden plan.png",
          file: { mimeType: "image/png" },
          size: 90_000,
        }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse;
    for (const read of [{ noText: true as const }, { noExtractor: true as const }, null]) {
      const extractAttachment = () =>
        Promise.resolve(read && { text: "", truncated: false, ...read });
      const pictures = fakePictures();
      graph.get.mockResolvedValueOnce(page);
      graph.getBytes.mockResolvedValue(new Uint8Array([9, 9, 9]));
      const result = await createSource(graph, { extractAttachment, pictures }).sync(null);
      expect(result.documents.map((d) => d.externalId)).toEqual(["img-plan"]);
      expect(result.documents[0]!.content).toContain("garden plan.png");
      expect(result.documents[0]!.metadata.lowSignal).toBe(true);
      expect(result.documents[0]!.metadata.contentState).toBe("description");
      expect(pictures.considered).toEqual([
        expect.objectContaining({
          externalId: "img-plan",
          read: read && "noText" in read ? "no-text" : "failed",
        }),
      ]);

      graph.get.mockResolvedValueOnce(page);
      const turnedDown = await createSource(graph, {
        extractAttachment,
        pictures: fakePictures(() => false),
      }).sync(null);
      expect(turnedDown.documents).toEqual([]);
    }
  });

  test("skips an image when the allow-list excludes it", async () => {
    const extractAttachment = vi.fn();
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("img-1", { name: "photo.png", file: { mimeType: "image/png" }, size: 4096 }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);

    // Restrict the allow-list to PDF only — the image is now hard-skipped.
    const source = createSource(graph, { extractAttachment, attachmentTypes: ["application/pdf"] });
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(0);
    expect(graph.getBytes).not.toHaveBeenCalled();
    expect(extractAttachment).not.toHaveBeenCalled();
  });

  test("skips an archive file (never processable)", async () => {
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("zip-1", {
          name: "backup.zip",
          file: { mimeType: "application/zip" },
          size: 1024,
        }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);

    const source = createSource(graph, { extractAttachment: vi.fn() });
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(0);
    expect(graph.getBytes).not.toHaveBeenCalled();
  });
});

// ── The retention cutoff, and how a file's type reads ─────────────────

describe("OneDriveSource — the data cutoff", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeMockGraph();
  });

  test("a file created before the cutoff is never downloaded", async () => {
    // The document would be dropped either way. Deciding it from the delta
    // page's own `createdDateTime` is the difference between reading a file's
    // metadata and downloading it, OCR-ing it, and discarding the result — on
    // a drive whose whole history predates the cutoff, that is all of it.
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("old", { createdDateTime: "2019-05-01T00:00:00Z" }),
        makeFile("recent", { createdDateTime: "2026-05-01T00:00:00Z" }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);

    const source = createSource(graph, { dataCutoff: "2025-01-01T00:00:00Z" });
    const result = await source.sync(null);

    expect(result.documents.map((d) => d.externalId)).toEqual(["recent"]);
    // The proof it was skipped rather than fetched-then-filtered.
    expect(graph.getBytes).not.toHaveBeenCalledWith(
      expect.stringContaining("old"),
      expect.any(Number),
    );
    expect(graph.getBytes).toHaveBeenCalledWith(
      expect.stringContaining("recent"),
      TEXT_BYTE_CEILING,
    );
  });

  test("files outside the import cutoff remain present without downloading content", async () => {
    // Import limits do not remove documents already indexed from the drive.
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [
        makeFile("old", { createdDateTime: "2019-05-01T00:00:00Z" }),
        makeFile("recent", { createdDateTime: "2026-05-01T00:00:00Z" }),
      ],
      "@odata.deltaLink": "delta-after",
    } as DriveDeltaResponse);

    const source = createSource(graph, { dataCutoff: "2025-01-01T00:00:00Z" });
    const result = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: {} }),
    );

    expect(result.presentExternalIds).toEqual(["old", "recent"]);
    expect((result.cursor as OneDriveCursor).seen?.old).toBeUndefined();
  });

  test("narrowing a rolling import cutoff uses fresh deltas and retains raw membership", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValueOnce({
      value: [makeFile("old")],
      "@odata.deltaLink": "delta-start",
    });
    const initial = await createSource(graph).sync(null);
    graph.get.mockResolvedValueOnce({
      value: [makeFile("old")],
      "@odata.deltaLink": "delta-narrow",
    });
    graph.getBytes.mockClear();
    const narrowed = await createSource(graph, { dataCutoff: "2025-01-01" }).sync(initial.cursor);
    expect(graph.get).toHaveBeenLastCalledWith("delta-start");
    expect(narrowed.cursor.memberIds).toEqual(["old"]);
    expect(narrowed.cursor.seen).toEqual(initial.cursor.seen);
    expect(graph.getBytes).not.toHaveBeenCalled();
    graph.get.mockResolvedValueOnce({ value: [], "@odata.deltaLink": "delta-next" });
    await createSource(graph, { dataCutoff: "2025-02-01" }).sync(narrowed.cursor);
    expect(graph.get).toHaveBeenLastCalledWith("delta-narrow");
  });

  test("a daily quiet snapshot retains older files under a narrowed import cutoff", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValueOnce({
      value: [makeFile("old")],
      "@odata.deltaLink": "delta-start",
    });
    const initial = await createSource(graph).sync(null);
    graph.get.mockResolvedValueOnce({ value: [], "@odata.deltaLink": "delta-next" });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 24 * 60 * 60_000);
    try {
      const daily = await createSource(graph, { dataCutoff: "2025-01-01" }).sync(initial.cursor);
      expect(daily.presentExternalIds).toEqual(["old"]);
      expect(daily.documents).toEqual([]);
      expect(graph.get).toHaveBeenLastCalledWith("delta-start");
    } finally {
      clock.mockRestore();
    }
  });

  test("a partial legacy bootstrap cannot certify only its remaining pages", async () => {
    const graph = makeMockGraph();
    const old = makeFile("old");
    graph.get.mockResolvedValueOnce({ value: [old], "@odata.deltaLink": "delta-whole" });
    const result = await createSource(graph).sync({
      phase: "bootstrap",
      link: "legacy-tail",
      seen: { old: fingerprintDriveItem(old) },
    });
    expect(graph.get).toHaveBeenLastCalledWith(expect.stringContaining("/me/drive/root/delta"));
    expect(result.presentExternalIds).toEqual(["old"]);
    expect(graph.getBytes).not.toHaveBeenCalled();
  });

  test("a legacy in-flight filtered walk restarts raw enumeration and reuses extracted fingerprints", async () => {
    const graph = makeMockGraph();
    const imported = makeFile("imported", { createdDateTime: "2026-01-01" });
    graph.get.mockResolvedValueOnce({
      value: [makeFile("old"), imported],
      "@odata.deltaLink": "delta-whole",
    });
    const result = await createSource(graph, { dataCutoff: "2025-01-01" }).sync({
      phase: "incremental",
      link: "expired",
      seen: {},
      rewalk: { seen: { imported: fingerprintDriveItem(imported) }, link: "legacy-tail", total: 1 },
    });
    expect(graph.get).toHaveBeenLastCalledWith(expect.stringContaining("/me/drive/root/delta"));
    expect(result.presentExternalIds).toEqual(["old", "imported"]);
    expect(result.documents).toEqual([]);
    expect(graph.getBytes).not.toHaveBeenCalled();
  });

  test("widening imports previously excluded content through a bounded metadata walk", async () => {
    const graph = makeMockGraph();
    const files = [makeFile("old"), makeFile("recent", { createdDateTime: "2026-01-01" })];
    graph.get.mockResolvedValueOnce({ value: files, "@odata.deltaLink": "delta-narrow" });
    const initial = await createSource(graph, { dataCutoff: "2025-01-01" }).sync(null);
    expect(initial.presentExternalIds).toEqual(["old", "recent"]);
    expect(initial.cursor.seen?.old).toBeUndefined();
    graph.getBytes.mockClear();
    graph.get.mockResolvedValueOnce({ value: files, "@odata.deltaLink": "delta-wide" });
    const widened = await createSource(graph).sync(initial.cursor);
    expect(graph.get).toHaveBeenLastCalledWith(expect.stringContaining("/me/drive/root/delta"));
    expect(widened.documents.map((document) => document.externalId)).toEqual(["old"]);
    expect(graph.getBytes).toHaveBeenCalledTimes(1);
    expect(widened.presentExternalIds).toEqual(["old", "recent"]);
    expect(widened.cursor.contentCutoff).toBeNull();
  });

  test("same or narrowing cutoff resumes an interrupted raw membership walk", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValueOnce({ value: [makeFile("old")], "@odata.nextLink": "walk-second" });
    const first = await createSource(graph, { dataCutoff: "2025-01-01" }).sync({
      phase: "incremental",
      link: "legacy",
      seen: {},
    });
    expect(first.presentExternalIds).toBeUndefined();
    graph.get.mockResolvedValueOnce({ value: [], "@odata.nextLink": "walk-third" });
    const second = await createSource(graph, { dataCutoff: "2025-01-01" }).sync(first.cursor);
    expect(graph.get).toHaveBeenLastCalledWith("walk-second");
    graph.get.mockResolvedValueOnce({
      value: [makeFile("recent", { createdDateTime: "2026-01-01" })],
      "@odata.deltaLink": "delta-final",
    });
    const final = await createSource(graph, { dataCutoff: "2025-02-01" }).sync(second.cursor);
    expect(graph.get).toHaveBeenLastCalledWith("walk-third");
    expect(final.presentExternalIds).toEqual(["old", "recent"]);
    expect(final.cursor.contentCutoff).toBe(Date.parse("2025-02-01"));
  });

  test("widening midway restarts only metadata enumeration and imports skipped earlier files", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValueOnce({ value: [makeFile("old")], "@odata.nextLink": "walk-second" });
    const first = await createSource(graph, { dataCutoff: "2025-01-01" }).sync({
      phase: "incremental",
      link: "legacy",
      seen: {},
    });
    graph.get.mockResolvedValueOnce({ value: [makeFile("old")], "@odata.deltaLink": "delta-wide" });
    const final = await createSource(graph).sync(first.cursor);
    expect(graph.get).toHaveBeenLastCalledWith(expect.stringContaining("/me/drive/root/delta"));
    expect(final.documents.map((document) => document.externalId)).toEqual(["old"]);
    expect(final.presentExternalIds).toEqual(["old"]);
  });

  test("a file whose creation time is missing or unreadable is kept", async () => {
    // An unreadable date is not evidence of age, and dropping on it would
    // silently lose files rather than bound them.
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("undated", { createdDateTime: undefined }),
        makeFile("garbled", { createdDateTime: "not a date" }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);

    const source = createSource(graph, { dataCutoff: "2025-01-01T00:00:00Z" });
    const result = await source.sync(null);
    expect(result.documents.map((d) => d.externalId).sort()).toEqual(["garbled", "undated"]);
  });
});

describe("OneDriveSource — how a file's type reads", () => {
  test("the body names the kind of file, not its MIME type", async () => {
    // The raw type dilutes BM25, reads as machine output in a search snippet,
    // and makes "Word documents" as a natural-language filter miss this source
    // while matching the one beside it.
    const graph = makeMockGraph();
    graph.get.mockResolvedValueOnce({
      value: [
        makeFile("report", {
          name: "Q3 report.docx",
          file: {
            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
        }),
      ],
      "@odata.deltaLink": "delta-1",
    } as DriveDeltaResponse);

    const source = createSource(graph, {
      extractAttachment: async () => Promise.resolve({ text: "Revenue up.", truncated: false }),
    });
    const result = await source.sync(null);

    expect(result.documents[0]!.content).toContain("**Type:** Word document");
    expect(result.documents[0]!.content).not.toContain("openxmlformats");
  });
});

// ── When a recovery itself goes wrong ─────────────────────────────────

describe("OneDriveSource — a re-walk that cannot finish", () => {
  let graph: MockGraph;
  beforeEach(() => {
    graph = makeMockGraph();
  });

  test("an enumeration invalidated mid-walk restarts from the root instead of wedging", async () => {
    // Graph can disown an in-flight enumeration, which makes the walk's saved
    // nextLink permanently dead. Because that pointer is persisted, retrying it
    // would fail identically on every tick — the source would never sync again.
    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce({
        value: [makeFile("page1-file")],
        "@odata.nextLink": "rewalk-page-2",
      } as DriveDeltaResponse)
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce({
        value: [makeFile("page1-file"), makeFile("page2-file")],
        "@odata.deltaLink": "delta-after",
      } as DriveDeltaResponse);

    const source = createSource(graph);
    const first = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: {} }),
    );
    expect((first.cursor as OneDriveCursor).rewalk?.link).toBe("rewalk-page-2");

    const restarted = await source.sync(first.cursor);
    expect(restarted.hasMore).toBe(true);
    // The dead pointer is dropped, and what it had collected goes with it: a
    // set half-gathered from an enumeration Graph has disowned is not a set
    // anything may be reconciled against.
    const walk = (restarted.cursor as OneDriveCursor).rewalk;
    expect(walk?.link).toBeUndefined();
    expect(walk?.seen).toEqual({});
    expect(restarted.presentExternalIds).toBeUndefined();

    // And the restarted walk reaches the root, not the dead link.
    const finished = await source.sync(restarted.cursor);
    expect(graph.get).toHaveBeenLastCalledWith(expect.stringContaining("/me/drive/root/delta"));
    expect(finished.presentExternalIds?.sort()).toEqual(["page1-file", "page2-file"]);
  });

  test("a paginated walk accumulates every page into one enumeration", async () => {
    // The shape that actually occurs on a large drive: several pages. The
    // snapshot must name every file across all of them, not just the last
    // page's — publishing only the tail would reconcile away everything the
    // earlier pages found.
    const prior: Record<string, string> = {};
    for (let i = 0; i < 6; i++) prior[`file-${i}`] = `12|2024-01-02T00:00:00Z|etag-file-${i}-v1`;

    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce({
        value: [makeFile("file-0"), makeFile("file-1")],
        "@odata.nextLink": "rewalk-page-2",
      } as DriveDeltaResponse)
      .mockResolvedValueOnce({
        value: [makeFile("file-2"), makeFile("file-3")],
        "@odata.nextLink": "rewalk-page-3",
      } as DriveDeltaResponse)
      .mockResolvedValueOnce({
        value: [makeFile("file-4"), makeFile("file-5")],
        "@odata.deltaLink": "delta-after",
      } as DriveDeltaResponse);

    const source = createSource(graph);
    let cursor: OneDriveCursor = { phase: "incremental", link: "expired", seen: prior };
    const totals: Array<number | undefined> = [];
    let last;
    for (let i = 0; i < 4; i++) {
      last = await source.sync(certifiedCursor(cursor));
      cursor = last.cursor as OneDriveCursor;
      totals.push(cursor.rewalk?.total);
      if (!last.hasMore) break;
    }

    // Each page adds to the running count rather than replacing it.
    expect(totals).toEqual([2, 4, undefined]);
    expect(last!.presentExternalIds?.sort()).toEqual([
      "file-0",
      "file-1",
      "file-2",
      "file-3",
      "file-4",
      "file-5",
    ]);
  });

  test("a drive that keeps losing the enumeration gives up instead of looping", async () => {
    // The restart returns hasMore, and the collector drains hasMore without
    // pausing — so a remote that disowns every enumeration would spin inside
    // one sync cycle, re-reading page one each time. Failing hands the
    // collector its backoff instead.
    // The drive answers its root fine and disowns every continuation, so each
    // attempt gets exactly one page further before being thrown away.
    graph.get.mockImplementation((url: string) => {
      if (url.includes("/me/drive/root/delta")) {
        return Promise.resolve({
          value: [makeFile("page1-file")],
          "@odata.nextLink": "rewalk-page-2",
        } as DriveDeltaResponse);
      }
      return Promise.reject(new DeltaExpiredError());
    });

    const source = createSource(graph);
    let cursor: OneDriveCursor = { phase: "incremental", link: "expired", seen: {} };
    let threw = false;
    for (let i = 0; i < 12; i++) {
      try {
        cursor = (await source.sync(certifiedCursor(cursor))).cursor as OneDriveCursor;
      } catch (error) {
        expect(error).toBeInstanceOf(DeltaExpiredError);
        threw = true;
        break;
      }
    }
    expect(threw, "the walk should give up rather than restart forever").toBe(true);
  });

  test("a walk that came back far smaller than the drive was known to be still reconciles", async () => {
    // Two files where twenty were known. A throttled page and a genuine mass
    // deletion look identical from here, and the source has no way to tell
    // them apart — it does not know how many documents the gateway holds. That
    // judgement belongs to the gateway, which marks the absences with a
    // deadline and corroborates across reads instead of vetoing. What this walk
    // owes is an honest completeness answer, which a finished walk gives.
    const prior: Record<string, string> = {};
    for (let i = 0; i < 20; i++) prior[`file-${i}`] = `12|2024-01-02T00:00:00Z|etag-file-${i}-v1`;

    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [makeFile("file-0"), makeFile("file-1")],
      "@odata.deltaLink": "delta-after",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: prior }),
    );

    expect(result.presentExternalIds?.sort()).toEqual(["file-0", "file-1"]);
    expect(Object.keys((result.cursor as OneDriveCursor).seen ?? {}).sort()).toEqual([
      "file-0",
      "file-1",
    ]);
  });

  test("a drive that genuinely shrank a little still reconciles", async () => {
    // Nothing may stand between the operator and an ordinary cleanup.
    const prior: Record<string, string> = {};
    for (let i = 0; i < 4; i++) prior[`file-${i}`] = `12|2024-01-02T00:00:00Z|etag-file-${i}-v1`;

    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [makeFile("file-0"), makeFile("file-1"), makeFile("file-2")],
      "@odata.deltaLink": "delta-after",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: prior }),
    );

    expect(result.presentExternalIds?.sort()).toEqual(["file-0", "file-1", "file-2"]);
  });

  test("a first-ever walk with nothing known reconciles whatever it finds", async () => {
    // An empty drive is a legitimate answer, and the walk covered it.
    graph.get.mockRejectedValueOnce(new DeltaExpiredError()).mockResolvedValueOnce({
      value: [],
      "@odata.deltaLink": "delta-after",
    } as DriveDeltaResponse);

    const source = createSource(graph);
    const result = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: {} }),
    );
    expect(result.presentExternalIds).toEqual([]);
  });
});

describe("OneDrive full-history inventory authority", () => {
  test("a partial re-walk cannot certify membership, and a completed raw inventory can", async () => {
    const graph = makeMockGraph();
    graph.get
      .mockRejectedValueOnce(new DeltaExpiredError())
      .mockResolvedValueOnce({
        value: [makeFile("older")],
        "@odata.nextLink": "next-metadata-page",
      })
      .mockResolvedValueOnce({ value: [], "@odata.deltaLink": "complete-metadata-cut" });
    const source = createSource(graph, { dataCutoff: "2026-01-01T00:00:00Z" });
    const first = await source.sync(
      certifiedCursor({ phase: "incremental", link: "expired", seen: {} }),
    );
    expect(first.hasMore).toBe(true);
    expect(first.presentExternalIds).toBeUndefined();
    expect(first.membershipCoverage).toBeUndefined();
    const final = await source.sync(first.cursor);
    expect(final.documents).toEqual([]);
    expect(graph.getBytes).not.toHaveBeenCalled();
    expect(final.presentExternalIds).toEqual(["older"]);
    expect(final.membershipCoverage).toBe("all-history");
  });
  test("an enumeration without a final delta link cannot certify an empty drive", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValueOnce({ value: [] });
    const final = await createSource(graph).sync(null);
    expect(final.presentExternalIds).toBeUndefined();
    expect(final.membershipCoverage).toBeUndefined();
  });
});

describe("OneDriveSource — a resync limited to pictures or PDFs", () => {
  const signal = new AbortController().signal;
  const picture = (id: string) =>
    makeFile(id, { name: `${id}.png`, file: { mimeType: "image/png" }, size: 50_000 });
  const pdf = (id: string) =>
    makeFile(id, { name: `${id}.pdf`, file: { mimeType: "application/pdf" }, size: 50_000 });
  const downloads = (graph: MockGraph) =>
    graph.getBytes.mock.calls.map(([path]) => /items\/([\w-]+)\//u.exec(path as string)?.[1]);

  test("downloads pictures alone and copies them without reading their text", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValue({
      value: [picture("p1"), pdf("d1"), makeFile("t1"), makeFolder("f1"), makeDeleted("x1")],
      "@odata.deltaLink": "delta-of-the-pass",
    });
    const noText = async () => ({ text: "", truncated: false, noText: true as const });
    const ordinary = await createSource(graph, {
      extractAttachment: noText,
      pictures: fakePictures(),
    }).sync(null);
    graph.getBytes.mockClear();

    const extractAttachment = vi.fn();
    const pictures = fakePictures();
    const source = createSource(graph, { extractAttachment, pictures });
    const page = await source.syncContent(null, { content: "pictures", signal });
    expect(downloads(graph)).toEqual(["p1"]);
    expect(extractAttachment).not.toHaveBeenCalled();
    expect(pictures.considered.map((p) => [p.externalId, p.read])).toEqual([["p1", "failed"]]);
    expect(page.documents).toEqual(ordinary.documents.filter((d) => d.externalId === "p1"));
    // Nothing of the walk is left behind, its delta link least of all.
    expect(page).toMatchObject({ hasMore: false, seen: 1, failed: 0, cursor: {} });
    expect(Object.keys(page)).not.toContain("deletedExternalIds");
  });

  test("reads PDFs alone; one that cannot be fetched is counted", async () => {
    const graph = makeMockGraph();
    graph.get.mockResolvedValue({
      value: [picture("p1"), pdf("d1"), pdf("d2")],
      "@odata.deltaLink": "delta",
    });
    graph.getBytes.mockImplementation((path: string) =>
      path.includes("d2")
        ? Promise.reject(new Error("Graph API error 404: itemNotFound"))
        : Promise.resolve(new Uint8Array([1, 2, 3])),
    );
    const extractAttachment = async () => ({ text: "Invented lease", truncated: false });
    const source = createSource(graph, { extractAttachment, pictures: fakePictures() });
    const page = await source.syncContent(null, { content: "pdfs", signal });
    expect(downloads(graph)).toEqual(["d1", "d2"]);
    expect(page.documents.map((d) => d.externalId)).toEqual(["d1"]);
    expect(page).toMatchObject({ hasMore: false, seen: 2, failed: 1 });
  });

  test("a new process goes on from the saved position", async () => {
    const graph = makeMockGraph();
    graph.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === "page-2"
          ? { value: [picture("p2")], "@odata.deltaLink": "delta" }
          : { value: [picture("p1")], "@odata.nextLink": "page-2" },
      ),
    );
    const make = () =>
      createSource(graph, { extractAttachment: vi.fn(), pictures: fakePictures() });
    const first = await make().syncContent(null, { content: "pictures", signal });
    expect(first).toMatchObject({ hasMore: true, seen: 1 });
    const second = await make().syncContent(JSON.parse(JSON.stringify(first.cursor)), {
      content: "pictures",
      signal,
    });
    expect(second).toMatchObject({ hasMore: false, seen: 1 });
    expect(downloads(graph)).toEqual(["p1", "p2"]);
  });

  test("a walk Graph disowns starts over, and gives up when that goes on", async () => {
    const graph = makeMockGraph();
    graph.get.mockImplementation((url: string) =>
      url === "page-2"
        ? Promise.reject(new DeltaExpiredError())
        : Promise.resolve({ value: [], "@odata.nextLink": "page-2" }),
    );
    const source = createSource(graph, { extractAttachment: vi.fn(), pictures: fakePictures() });
    let cursor: SyncCursor | null = null;
    const walk = async () => {
      for (let calls = 0; calls < 20; calls++) {
        const page = await source.syncContent(cursor, { content: "pictures", signal });
        cursor = JSON.parse(JSON.stringify(page.cursor));
        if (!page.hasMore) return;
      }
    };
    await expect(walk()).rejects.toBeInstanceOf(DeltaExpiredError);
    expect(graph.get.mock.calls.filter(([url]) => url !== "page-2")).toHaveLength(3);
  });

  test("with copies switched off, the drive is not walked", async () => {
    const graph = makeMockGraph();
    const page = await createSource(graph, { extractAttachment: vi.fn() }).syncContent(null, {
      content: "pictures",
      signal,
    });
    expect(page).toMatchObject({ documents: [], hasMore: false, seen: 0 });
    expect(graph.get).not.toHaveBeenCalled();
  });
});
