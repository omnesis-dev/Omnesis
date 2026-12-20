// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { FILTER_LIST_LIMITS } from "@omnesis/types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerFilterSqlFunctions } from "../access/filter-people.js";
import { createCorpusAuthorization } from "../access/corpus-authorization.js";
import {
  LEDGER_PROFILE,
  folder,
  insertDocument,
  openFilterFixture,
  publishList,
  publishProfile,
  shareOnly,
  type FilterFixture,
} from "../access/filter-test-utils.js";
import { directReadPort } from "../scheduler/read-port.js";
import {
  SOURCE_BROWSE_READS,
  SOURCE_BROWSE_METADATA_BYTES,
  SOURCE_BROWSE_MEMBERSHIPS,
  SOURCE_BROWSE_SCAN_ROWS,
} from "./source-browse-reads.js";
import { createGatewaySourceBrowsePort } from "./source-browse-port.js";
import type { SourceBrowseInput } from "@omnesis/agent";

let fixture: FilterFixture;
const sourceId = "ledger:atlas";
const fields = { sourceId, field: "extra.folderIds", deviceId: "" };
const input = (overrides: Partial<SourceBrowseInput> = {}): SourceBrowseInput => ({
  ...fields,
  includeDescendants: true,
  limit: 50,
  ...overrides,
});
const folders = [
  { id: "root", label: "Project archive" },
  { id: "event", label: "Launch event", parentId: "root" },
  { id: "plans", label: "Plans", parentId: "event" },
  { id: "private", label: "Unshared canary folder", parentId: "root" },
];
beforeEach(() => {
  fixture = openFilterFixture();
  const { db } = fixture;
  db.exec(
    "INSERT INTO devices (id,name,kind,paired_at) VALUES ('00000000-0000-4000-8000-000000000001','Synthetic collector','00000000-0000-4000-8000-000000000001',1)",
  );
  for (const account of ["atlas", "excluded"])
    db.prepare(
      "INSERT INTO sources (id,type,account_id,device_id,created_at,updated_at) VALUES (?,'ledger',?,'00000000-0000-4000-8000-000000000001',1,1)",
    ).run(`ledger:${account}`, account);
  publishProfile(db, "ledger", 5, LEDGER_PROFILE);
  publishList(db, fields, folders);
  publishList(db, { ...fields, sourceId: "ledger:excluded" }, [
    { id: "other", label: "Excluded account canary" },
  ]);
  for (const [id, membership] of [
    ["invitation", "event"],
    ["schedule", "plans"],
    ["confidential", "private"],
  ])
    insertDocument(db, {
      id: id!,
      sourceId,
      version: 3,
      title: `Fictional ${id}`,
      metadata: { documentType: "entry", extra: { folderIds: [membership], labelIds: [] } },
    });
});
afterEach(() => fixture.close());

it.each(["no-profile", "legacy-profile", "no-tree-declaration"] as const)(
  "keeps stored documents usable without container publication from an older collector: %s",
  async (legacy) => {
    fixture.close();
    fixture = openFilterFixture({ filterIndexing: false });
    const { db } = fixture;
    db.exec(
      "INSERT INTO devices (id,name,kind,paired_at) VALUES ('00000000-0000-4000-8000-000000000001','Synthetic collector','collector',1)",
    );
    db.prepare(
      "INSERT INTO sources (id,type,account_id,device_id,created_at,updated_at) VALUES (?,'ledger','atlas','00000000-0000-4000-8000-000000000001',1,1)",
    ).run(sourceId);
    if (legacy !== "no-profile")
      publishProfile(db, "ledger", legacy === "legacy-profile" ? 0 : 5, {
        documentTypes: ["entry"],
        personRoles: [],
        metadataFields: [],
      });
    const storeLegacyDocument = (id: string) =>
      insertDocument(db, {
        id,
        sourceId,
        version: 1,
        title: `Fictional ${id}`,
        metadata: { documentType: "entry" },
      });
    storeLegacyDocument("before-browse");
    const port = createGatewaySourceBrowsePort(db);
    expect(await port.browse(input({ sourceId: undefined }))).toEqual({ sources: [] });
    expect(await port.browse(input({ containerId: "unpublished-folder" }))).toEqual({
      status: "unavailable",
      reason: "Choose one published source, field and device from browse_source discovery.",
      sources: [],
    });
    // An unavailable navigation extension must neither consume nor block ordinary documents.
    storeLegacyDocument("after-browse");
    expect(
      db.prepare("SELECT id FROM documents WHERE source_id = ? ORDER BY id").all(sourceId),
    ).toEqual([{ id: "after-browse" }, { id: "before-browse" }]);
  },
);

function authorization(filtered = true) {
  return createCorpusAuthorization(
    {
      principalId: "principal",
      grantId: "grant",
      grantRevision: 1,
      credentialId: "credential",
      accessTokenId: "token",
    },
    [
      {
        capability: "answer",
        sourceMode: "allowlist",
        sourceIds: [sourceId],
        releaseMode: "reviewed",
        watches: "off",
        agentAppApprovals: { cards: true, terminal: false, show: "answer" as const },
        policyFamilyId: "family",
        policyRevision: "revision",
        privacyPolicy: null,
        filterRevision: filtered ? 1 : 0,
        scopePolicies: filtered
          ? [
              {
                ...shareOnly(sourceId, [folder("event")]),
                audience: { accessLevel: "level", capability: "answer" },
              },
            ]
          : [],
      },
    ],
    "answer",
  )!;
}
it("finds folders without folder documents, and lists direct and nested members with pagination", async () => {
  const port = createGatewaySourceBrowsePort(fixture.db);
  expect(await port.browse(input({ sourceId: undefined }))).toMatchObject({
    sources: expect.arrayContaining([expect.objectContaining(fields)]),
  });
  expect(await port.browse(input({ query: "launch" }))).toMatchObject({
    containers: [{ id: "event", label: "Launch event", parentId: "root" }],
  });
  const first = (await port.browse(input({ containerId: "event", limit: 1 }))) as {
    documents: { documentId: string }[];
    nextAfter: string;
  };
  expect(first.documents.map((row) => row.documentId)).toEqual(["invitation"]);
  const second = (await port.browse(
    input({ containerId: "event", limit: 1, after: first.nextAfter }),
  )) as { documents: { documentId: string }[]; nextAfter: string };
  expect(second.documents.map((row) => row.documentId)).toEqual(["schedule"]);
  expect(second.nextAfter).toBeUndefined();
  expect(
    await port.browse(input({ containerId: "event", includeDescendants: false })),
  ).toMatchObject({ documents: [expect.objectContaining({ documentId: "invitation" })] });
});
it("reveals only permitted container names and records their permitted document witnesses", async () => {
  const recordDocuments = vi.fn();
  const port = createGatewaySourceBrowsePort(fixture.db, authorization(), {
    recordDocuments,
    markComplete() {},
  });
  const discovery = await port.browse(input({ sourceId: undefined }));
  expect(JSON.stringify(discovery)).not.toContain("ledger:excluded");
  const listing = await port.browse(input());
  expect(JSON.stringify(listing)).toContain("Launch event");
  expect(JSON.stringify(listing)).not.toContain("Unshared canary");
  expect(JSON.stringify(listing)).not.toContain('"id":"private"');
  expect(recordDocuments.mock.calls.flat(2)).not.toContain("confidential");
  const visible = await port.browse(input({ containerId: "root" }));
  expect(JSON.stringify(visible)).toContain("invitation");
  expect(JSON.stringify(visible)).toContain("schedule");
  expect(JSON.stringify(visible)).not.toContain("confidential");
  expect(JSON.stringify(await port.browse(input({ containerId: "private" })))).not.toContain(
    "Unshared canary",
  );
});
it("refuses a cursor from an old list generation rather than mixing folder trees", async () => {
  const port = createGatewaySourceBrowsePort(fixture.db);
  const page = (await port.browse(input({ containerId: "event", limit: 1 }))) as {
    nextAfter: string;
  };
  publishList(
    fixture.db,
    fields,
    folders.map((entry) => ({ ...entry, label: `Updated ${entry.label}` })),
  );
  expect(await port.browse(input({ containerId: "event", after: page.nextAfter }))).toMatchObject({
    status: "unavailable",
  });
});
it("reports unknown membership on records from before the declared source version", async () => {
  insertDocument(fixture.db, {
    id: "old-record",
    sourceId,
    version: 0,
    metadata: { documentType: "entry", extra: { folderIds: ["event"] } },
  });
  const result = await createGatewaySourceBrowsePort(fixture.db).browse(
    input({ containerId: "event" }),
  );
  expect(result).toMatchObject({ membershipIncomplete: true });
  expect(JSON.stringify(result)).not.toContain("old-record");
});

it("does not name a guessed private folder and treats absent and hidden containers alike", async () => {
  const port = createGatewaySourceBrowsePort(fixture.db, authorization());
  expect(await port.browse(input({ containerId: "private" }))).toEqual(
    await port.browse(input({ containerId: "not-a-real-container" })),
  );
});

it("does not reinterpret malformed membership as the declared field type", async () => {
  insertDocument(fixture.db, {
    id: "invalid-record",
    sourceId,
    version: 3,
    metadata: { documentType: "entry", extra: { folderIds: "event" } },
  });
  const result = await createGatewaySourceBrowsePort(fixture.db).browse(
    input({ containerId: "event" }),
  );
  expect(result).toMatchObject({ membershipIncomplete: true });
  expect(JSON.stringify(result)).not.toContain("invalid-record");
});

it("rejects a tree replacement while yielding between document batches", async () => {
  for (let index = 0; index < 210; index++)
    insertDocument(fixture.db, {
      id: `other-${index}`,
      sourceId,
      version: 3,
      metadata: { documentType: "entry", extra: { folderIds: ["private"] } },
    });
  const changed = new Promise<void>((resolve) =>
    setImmediate(() => {
      publishList(
        fixture.db,
        fields,
        folders.map((entry) => ({ ...entry, label: `Changed ${entry.label}` })),
      );
      resolve();
    }),
  );
  const result = await createGatewaySourceBrowsePort(fixture.db).browse(
    input({ containerId: "event" }),
  );
  await changed;
  expect(result).toMatchObject({ status: "unavailable" });
  expect(JSON.stringify(result)).not.toContain("invitation");
});

it("matches non-ASCII container names without relying on SQLite ASCII case folding", async () => {
  publishList(fixture.db, fields, [{ id: "summer", label: "ÉTÉ" }]);
  expect(
    await createGatewaySourceBrowsePort(fixture.db).browse(input({ query: "été" })),
  ).toMatchObject({ containers: [{ id: "summer", label: "ÉTÉ" }] });
});

it("does not leak hidden folder identifiers through pagination cursors", async () => {
  publishList(fixture.db, fields, [
    ...folders,
    { id: "zz-hidden-secret", label: "Hidden final folder" },
  ]);
  const port = createGatewaySourceBrowsePort(fixture.db, authorization());
  let after: string | undefined;
  const labels: string[] = [];
  do {
    const result = (await port.browse(input({ limit: 1, after }))) as {
      containers: { label: string }[];
      nextAfter?: string;
    };
    labels.push(...result.containers.map((entry) => entry.label));
    after = result.nextAfter;
    if (after) {
      const decoded = Buffer.from(after, "base64url").toString("utf8");
      expect(decoded).not.toContain("zz-hidden-secret");
      expect(decoded).not.toContain('"private"');
    }
  } while (after);
  expect(labels.sort()).toEqual(["Launch event", "Plans", "Project archive"]);
});

it("uses the injected read worker for membership and restricted name scans", async () => {
  const failure = new Error("invented read-worker sentinel");
  const sourceBrowseDocumentPage = vi.fn().mockRejectedValue(failure);
  for (const grant of [undefined, authorization()]) {
    const port = createGatewaySourceBrowsePort(fixture.db, grant, undefined, {
      ...directReadPort(SOURCE_BROWSE_READS, fixture.db),
      sourceBrowseDocumentPage,
    });
    await expect(port.browse(input({ containerId: grant ? undefined : "event" }))).rejects.toBe(
      failure,
    );
  }
  expect(sourceBrowseDocumentPage).toHaveBeenCalledTimes(2);
  expect(sourceBrowseDocumentPage.mock.calls[1]![0]).toMatchObject({
    names: { limit: 50, after: "" },
    authorization: expect.any(String),
  });
});

it("bounds reader messages and reports oversized or missing details without returning raw metadata", async () => {
  for (const [id, extra] of [
    ["oversized", { folderIds: ["event"], padding: "x".repeat(SOURCE_BROWSE_METADATA_BYTES) }],
    [
      "too-many-memberships",
      { folderIds: Array.from({ length: SOURCE_BROWSE_MEMBERSHIPS + 1 }, () => "event") },
    ],
    ["missing", {}],
  ] as const)
    insertDocument(fixture.db, {
      id,
      sourceId,
      version: 3,
      metadata: { documentType: "entry", extra },
    });
  insertDocument(fixture.db, {
    id: "long-title",
    sourceId,
    version: 3,
    title: "t".repeat(10_000),
    metadata: { documentType: "entry", extra: { folderIds: ["event"] } },
  });
  const reads = directReadPort(SOURCE_BROWSE_READS, fixture.db);
  const sourceBrowseDocumentPage = vi.fn(reads.sourceBrowseDocumentPage);
  const result = await createGatewaySourceBrowsePort(fixture.db, undefined, undefined, {
    ...directReadPort(SOURCE_BROWSE_READS, fixture.db),
    sourceBrowseDocumentPage,
  }).browse(input({ containerId: "event" }));
  expect(result).toMatchObject({
    membershipIncomplete: true,
    documents: expect.arrayContaining([
      expect.objectContaining({ documentId: "long-title", title: "t".repeat(512) }),
    ]),
  });
  const output = JSON.stringify(result);
  for (const id of ["oversized", "too-many-memberships", "missing"])
    expect(output).not.toContain(id);
  for (const call of sourceBrowseDocumentPage.mock.results) {
    if (call.type !== "return") throw new Error("The read worker did not return its page");
    const page = await call.value;
    expect(page.documents.length).toBeLessThanOrEqual(SOURCE_BROWSE_SCAN_ROWS);
    expect(JSON.stringify(page)).not.toContain("padding");
    expect(JSON.stringify(page).length).toBeLessThan(20_000);
  }
});

it("paginates a large invented restricted tree with bounded visible cursors and exact witnesses", async () => {
  const extra = Array.from({ length: 80 }, (_, index) => ({
    id: `folder-${String(index).padStart(3, "0")}`,
    label: `Invented folder ${index}`,
    parentId: "event",
  }));
  publishList(fixture.db, fields, [...folders, ...extra]);
  fixture.db.transaction(() => {
    for (const entry of extra)
      insertDocument(fixture.db, {
        id: `document-${entry.id}`,
        sourceId,
        version: 3,
        metadata: { documentType: "entry", extra: { folderIds: [entry.id] } },
      });
  })();
  const reads = directReadPort(SOURCE_BROWSE_READS, fixture.db);
  const sourceBrowseDocumentPage = vi.fn(reads.sourceBrowseDocumentPage);
  const recordDocuments = vi.fn();
  const port = createGatewaySourceBrowsePort(
    fixture.db,
    authorization(),
    { recordDocuments, markComplete() {} },
    { ...directReadPort(SOURCE_BROWSE_READS, fixture.db), sourceBrowseDocumentPage },
  );
  let after: string | undefined;
  const ids: string[] = [];
  do {
    const page = (await port.browse(input({ limit: 7, after }))) as {
      containers: Array<{ id: string }>;
      nextAfter?: string;
    };
    expect(page.containers.length).toBeLessThanOrEqual(7);
    ids.push(...page.containers.map((entry) => entry.id));
    after = page.nextAfter;
    if (after) {
      expect(after.length).toBeLessThan(1024);
      expect(Buffer.from(after, "base64url").toString()).not.toContain("private");
    }
  } while (after);
  expect(ids).toEqual(["root", "event", "plans", ...extra.map((entry) => entry.id)].sort());
  expect(new Set(ids).size).toBe(ids.length);
  expect(sourceBrowseDocumentPage.mock.calls.length).toBeGreaterThan(12);
  for (const call of sourceBrowseDocumentPage.mock.results) {
    if (call.type !== "return") throw new Error("The read worker did not return its page");
    const page = await call.value;
    expect(page.documents.length).toBeLessThanOrEqual(SOURCE_BROWSE_SCAN_ROWS);
    expect(page.candidates.length).toBeLessThanOrEqual(8);
  }
  expect(recordDocuments.mock.calls.flat(2)).not.toContain("confidential");
});

it("keeps hidden and absent containers indistinguishable even when another record is oversized", async () => {
  insertDocument(fixture.db, {
    id: "oversized-details",
    sourceId,
    version: 3,
    metadata: {
      documentType: "entry",
      extra: { folderIds: ["private"], padding: "x".repeat(SOURCE_BROWSE_METADATA_BYTES) },
    },
  });
  const port = createGatewaySourceBrowsePort(fixture.db, authorization());
  expect(await port.browse(input({ containerId: "private" }))).toEqual(
    await port.browse(input({ containerId: "absent" })),
  );
});

it("keeps reply and cursor growth bounded at the supported container identifier and query limits", async () => {
  const query = "é".repeat(200);
  const entries = ["a", "b"].map((suffix) => ({
    id: "z".repeat(FILTER_LIST_LIMITS.idLength - 1) + suffix,
    label: query + suffix,
    parentId: "event",
  }));
  publishList(fixture.db, fields, [...folders, ...entries]);
  for (const [index, entry] of entries.entries())
    insertDocument(fixture.db, {
      id: `invented-long-member-${index}`,
      sourceId,
      version: 3,
      metadata: { documentType: "entry", extra: { folderIds: [entry.id] } },
    });
  const port = createGatewaySourceBrowsePort(fixture.db, authorization());
  const first = (await port.browse(input({ query, limit: 1 }))) as {
    containers: Array<{ id: string }>;
    nextAfter: string;
  };
  expect(first.containers.map((entry) => entry.id)).toEqual([entries[0]!.id]);
  expect(first.nextAfter.length).toBeLessThan(32_768);
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(20_000);
  const second = (await port.browse(input({ query, limit: 1, after: first.nextAfter }))) as {
    containers: Array<{ id: string }>;
    nextAfter?: string;
  };
  expect(second.containers.map((entry) => entry.id)).toEqual([entries[1]!.id]);
  expect(second.nextAfter).toBeUndefined();
});

it("reveals no distinction between absent, hidden and over-limit trees with unrelated oversized details", async () => {
  publishList(fixture.db, fields, [
    ...folders,
    { id: "hidden-empty", label: "Unshared empty canary" },
    ...Array.from({ length: 10_001 }, (_, index) => ({
      id: `private-child-${index}`,
      label: `Unshared child ${index}`,
      parentId: "private",
    })),
  ]);
  insertDocument(fixture.db, {
    id: "unrelated-oversized",
    sourceId,
    version: 3,
    metadata: {
      documentType: "entry",
      extra: { folderIds: ["event"], padding: "x".repeat(SOURCE_BROWSE_METADATA_BYTES) },
    },
  });
  const port = createGatewaySourceBrowsePort(fixture.db, authorization());
  const absent = await port.browse(input({ containerId: "absent" }));
  expect(absent).toEqual({ status: "unavailable", reason: "That container is unavailable." });
  expect(await port.browse(input({ containerId: "private" }))).toEqual(absent);
  expect(await port.browse(input({ containerId: "hidden-empty" }))).toEqual(absent);
  expect(
    await createGatewaySourceBrowsePort(fixture.db).browse(input({ containerId: "private" })),
  ).toMatchObject({ status: "unavailable", reason: expect.stringContaining("too large") });
});

it("ends a restricted document listing on its last readable page and records no lookahead witness", async () => {
  for (let index = 0; index < 40; index++)
    insertDocument(fixture.db, {
      id: `unshared-tail-${index}`,
      sourceId,
      version: 3,
      metadata: { documentType: "entry", extra: { folderIds: ["private"] } },
    });
  const recordDocuments = vi.fn();
  const port = createGatewaySourceBrowsePort(fixture.db, authorization(), {
    recordDocuments,
    markComplete() {},
  });
  const first = (await port.browse(input({ containerId: "event", limit: 1 }))) as {
    documents: Array<{ documentId: string }>;
    nextAfter: string;
  };
  expect(first.documents.map((entry) => entry.documentId)).toEqual(["invitation"]);
  expect(first.nextAfter).toBeTypeOf("string");
  expect(recordDocuments.mock.calls.flat(2)).toEqual(["invitation"]);
  const last = (await port.browse(
    input({ containerId: "event", limit: 1, after: first.nextAfter }),
  )) as { documents: Array<{ documentId: string }>; nextAfter?: string; status?: string };
  expect(last.status).toBeUndefined();
  expect(last.documents.map((entry) => entry.documentId)).toEqual(["schedule"]);
  expect(last.nextAfter).toBeUndefined();
  expect(recordDocuments.mock.calls.flat(2)).toEqual(["invitation", "schedule"]);
});

it("does not reveal an oversized unreadable record through a successful restricted listing's completeness flag", async () => {
  const port = createGatewaySourceBrowsePort(fixture.db, authorization());
  const namesBefore = await port.browse(input());
  const membersBefore = await port.browse(input({ containerId: "event" }));
  insertDocument(fixture.db, {
    id: "unreadable-oversized-canary",
    sourceId,
    version: 3,
    metadata: {
      documentType: "entry",
      extra: { folderIds: ["private"], padding: "x".repeat(SOURCE_BROWSE_METADATA_BYTES) },
    },
  });
  expect(await port.browse(input())).toEqual(namesBefore);
  expect(await port.browse(input({ containerId: "event" }))).toEqual(membersBefore);
});

it("reports an oversized readable gap when a source-only grant can prove visibility without metadata", async () => {
  const port = createGatewaySourceBrowsePort(fixture.db, authorization(false));
  expect(await port.browse(input())).toMatchObject({ membershipIncomplete: false });
  insertDocument(fixture.db, {
    id: "readable-oversized",
    sourceId,
    version: 3,
    metadata: {
      documentType: "entry",
      extra: { folderIds: ["event"], padding: "x".repeat(SOURCE_BROWSE_METADATA_BYTES) },
    },
  });
  expect(await port.browse(input())).toMatchObject({ membershipIncomplete: true });
});

it("supports maximum published Unicode names and identifiers without imposing a smaller byte limit", async () => {
  const parent = "父".repeat(FILTER_LIST_LIMITS.idLength);
  const child = "子".repeat(FILTER_LIST_LIMITS.idLength);
  const label = "界".repeat(FILTER_LIST_LIMITS.labelLength);
  publishList(fixture.db, fields, [
    ...folders,
    { id: parent, label, parentId: "event" },
    { id: child, label, parentId: parent },
  ]);
  insertDocument(fixture.db, {
    id: "legal-wide-document",
    sourceId,
    version: 3,
    metadata: { documentType: "entry", extra: { folderIds: [child] } },
  });
  const port = createGatewaySourceBrowsePort(fixture.db, authorization());
  const names = (await port.browse(input({ query: "界" }))) as {
    containers: Array<{ id: string }>;
    membershipIncomplete: boolean;
  };
  expect(names.membershipIncomplete).toBe(false);
  expect(names.containers.map((entry) => entry.id).sort()).toEqual([parent, child].sort());
  expect(await port.browse(input({ containerId: child }))).toMatchObject({
    documents: [{ documentId: "legal-wide-document" }],
    membershipIncomplete: false,
  });
});

it("checks membership and readability in one snapshot when a collector concurrently moves a private record", async () => {
  const directory = mkdtempSync(join(tmpdir(), "omnesis-browse-snapshot-"));
  const path = join(directory, "corpus.db");
  const marker = "INVENTED_PRIVATE_SNAPSHOT_CANARY";
  // The canary is the first scanned row, independent of the cooperative time slice.
  fixture.db.prepare("DELETE FROM documents WHERE source_id = ?").run(sourceId);
  insertDocument(fixture.db, {
    id: "concurrent-record",
    sourceId,
    version: 3,
    title: `${marker} title`,
    metadata: {
      documentType: "entry",
      extra: { folderIds: ["private"], labelIds: [], padding: marker },
    },
  });
  await fixture.db.backup(path);
  const writer = new Database(path);
  writer.pragma("journal_mode = WAL");
  registerFilterSqlFunctions(writer);
  const reader = new Database(path, { readonly: true });
  registerFilterSqlFunctions(reader);
  let moved = false;
  // A second WAL connection commits after the selected old metadata is read,
  // before the separate grant lookup. No clock or probabilistic race is needed.
  reader.function("length", { deterministic: true }, (value: unknown) => {
    if (!moved && Buffer.isBuffer(value) && value.includes(Buffer.from(marker))) {
      moved = true;
      writer
        .prepare("UPDATE documents SET title = ?, metadata = ? WHERE id = ?")
        .run(
          "Invented shared checklist",
          JSON.stringify({ documentType: "entry", extra: { folderIds: ["event"], labelIds: [] } }),
          "concurrent-record",
        );
    }
    return value === null
      ? null
      : Buffer.isBuffer(value)
        ? value.length
        : [...String(value)].length;
  });
  try {
    const port = createGatewaySourceBrowsePort(reader, authorization());
    const privateResult = await port.browse(input({ containerId: "private" }));
    expect(reader.inTransaction).toBe(false);
    expect(moved).toBe(true);
    expect(privateResult).toEqual({
      status: "unavailable",
      reason: "That container is unavailable.",
    });
    const publicResult = await port.browse(input({ containerId: "event" }));
    expect(reader.inTransaction).toBe(false);
    expect(JSON.stringify(publicResult)).toContain("Invented shared checklist");
    expect(JSON.stringify(publicResult)).not.toContain(marker);
  } finally {
    reader.close();
    writer.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("projects container metadata without exposing provider roster completeness", async () => {
  const port = createGatewaySourceBrowsePort(fixture.db, authorization());
  const namesBefore = await port.browse(input());
  const documentsBefore = await port.browse(input({ containerId: "event" }));
  publishList(
    fixture.db,
    fields,
    folders.map((item) => ({ ...item, membersIncomplete: true })),
  );
  const namesAfter = await port.browse(input());
  const documentsAfter = await port.browse(input({ containerId: "event" }));
  expect(namesAfter).toEqual(namesBefore);
  expect(documentsAfter).toEqual(documentsBefore);
  expect(JSON.stringify(namesAfter)).not.toContain('"membersIncomplete"');
  expect(JSON.stringify(documentsAfter)).not.toContain('"membersIncomplete"');
  expect(namesAfter).toMatchObject({ membershipIncomplete: false });
  expect(documentsAfter).toMatchObject({ membershipIncomplete: false });
});
