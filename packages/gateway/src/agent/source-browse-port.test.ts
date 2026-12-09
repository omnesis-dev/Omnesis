// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
function authorization() {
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
        policyFamilyId: "family",
        policyRevision: "revision",
        privacyPolicy: null,
        filterRevision: 1,
        scopePolicies: [
          {
            ...shareOnly(sourceId, [folder("event")]),
            audience: { accessLevel: "level", capability: "answer" },
          },
        ],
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
  expect(await port.browse(input({ containerId: "event", after: second.nextAfter }))).toMatchObject(
    { documents: [], membershipIncomplete: false },
  );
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
