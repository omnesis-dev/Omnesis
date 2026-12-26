// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAttachmentDocuments, buildMediaAttachmentDocument } from "@omnesis/core";
import { continuationExternalId, type DocumentInput } from "@omnesis/types";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { documentContentState } from "./document-content-state.js";
import { upsertDocuments } from "./repositories/DocumentRepository.js";
import type { Db } from "./types.js";

const FILE = { mimeType: "application/pdf", sizeBytes: 4_096 };

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
});

function message(extra: Partial<DocumentInput> = {}): DocumentInput {
  return {
    providerId: "synth-mail" as DocumentInput["providerId"],
    sourceId: "synth-mail:inbox" as DocumentInput["sourceId"],
    externalId: "message-1",
    title: "Quarterly plan",
    content: "The whole message.",
    contentHash: "full-message",
    metadata: { documentType: "email" },
    sourceCreatedAt: "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
    ...extra,
  };
}

const extracted = (text: string, incomplete = false) =>
  buildAttachmentDocuments(
    message(),
    "plan.pdf",
    { text, truncated: false, ...(incomplete ? { extra: { ocrIncomplete: true as const } } : {}) },
    FILE,
  );
const described = () =>
  buildMediaAttachmentDocument(message(), "plan.pdf", { ...FILE, description: "A file." });

function contents(): Record<string, string> {
  const rows = db
    .prepare<[], { external_id: string; content: string }>(
      "SELECT external_id, content FROM documents ORDER BY external_id",
    )
    .all();
  return Object.fromEntries(rows.map((row) => [row.external_id, row.content]));
}

describe("a weaker reading of an unchanged item", () => {
  it("leaves an extracted text where a description arrives", () => {
    const [full] = extracted("Budget for the third quarter, 4200.");
    upsertDocuments(db, [message(), full!]);
    const outcome = upsertDocuments(db, [described()]);
    expect(contents()[full!.externalId]).toBe(full!.content);
    expect(outcome.acceptedDocumentCount).toBe(1);
  });

  it("leaves every part of a long text where a partial one takes fewer", () => {
    const full = extracted("A line of the plan with 42 words.\n".repeat(40_000));
    expect(full.length).toBeGreaterThan(1);
    upsertDocuments(db, full);
    const before = contents();
    upsertDocuments(db, extracted("Only the cover page, 2026.", true));
    expect(contents()).toEqual(before);
  });

  it("adds no part of a partial text to a stored whole", () => {
    const [full] = extracted("Budget for the third quarter, 4200.");
    upsertDocuments(db, [full!]);
    upsertDocuments(db, extracted("A line of the plan with 42 words.\n".repeat(40_000), true));
    expect(Object.keys(contents())).toEqual([full!.externalId]);
  });

  it("leaves a body where only the headers of its message arrive, whatever their date", () => {
    upsertDocuments(db, [message()]);
    upsertDocuments(db, [
      message({
        content: "Headers.",
        contentHash: "headers",
        metadata: { documentType: "email", contentState: "pending" },
        sourceUpdatedAt: "2026-04-01T08:00:00.000Z",
      }),
    ]);
    expect(contents()["message-1"]).toBe("The whole message.");
  });

  it("leaves an attachment's text where its message changed since, as its id names the file", () => {
    const [full] = extracted("Budget for the third quarter, 4200.");
    upsertDocuments(db, [full!]);
    upsertDocuments(db, [{ ...described(), sourceUpdatedAt: "2026-04-01T08:00:00.000Z" }]);
    expect(contents()[full!.externalId]).toBe(full!.content);
  });

  it("still moves the item to the partition it was read in", () => {
    const [full] = extracted("Budget for the third quarter, 4200.");
    upsertDocuments(db, [{ ...full!, partitionKey: "inbox" }]);
    upsertDocuments(db, [{ ...described(), partitionKey: "archive" }]);
    expect(db.prepare("SELECT partition_key AS key FROM documents").get()).toEqual({
      key: "archive",
    });
  });

  it("still says where the item sits now, what it is called and which version read it", () => {
    const file = (text: string, folder: string, title: string, partial: boolean): DocumentInput[] =>
      extracted(text, partial).map((part) => ({
        ...part,
        title: part.title.replace("plan.pdf", title),
        metadata: {
          ...part.metadata,
          documentType: "file",
          sourceUrl: `https://files.example.com/${folder}`,
          extra: { ...part.metadata.extra, folderIds: folder === "" ? [] : [folder] },
        },
      }));
    const at = (version: number) => ({ sourceVersions: { "synth-mail:inbox": version } });
    const full = file(
      "A line of the plan with 42 words.\n".repeat(40_000),
      "team",
      "plan.pdf",
      false,
    );
    upsertDocuments(db, full, at(1));
    const before = contents();
    db.prepare("UPDATE documents SET updated_at = '2026-03-02T09:00:00.000Z'").run();

    upsertDocuments(db, file("Only the cover page, 2026.", "", "old plan.pdf", true), at(2));

    expect(contents()).toEqual(before);
    const rows = db
      .prepare<[], { title: string; metadata: string; version: number; updated: string }>(
        `SELECT title, metadata, source_version AS version, updated_at AS updated
           FROM documents ORDER BY external_id`,
      )
      .all();
    expect(rows.map((row) => row.title)).toEqual(
      full.map((part) => part.title.replace("plan.pdf", "old plan.pdf")),
    );
    for (const row of rows) {
      const metadata = JSON.parse(row.metadata) as DocumentInput["metadata"];
      expect(metadata.extra?.folderIds).toEqual([]);
      expect(metadata.extra).not.toHaveProperty("ocrIncomplete");
      expect(metadata).not.toHaveProperty("contentState");
      expect(metadata.sourceUrl).toBe("https://files.example.com/");
      expect(row.version).toBe(2);
      expect(row.updated > "2026-03-02T09:00:00.000Z").toBe(true);
    }
    // Read again with nothing new to say, the documents stay as they are.
    db.prepare("UPDATE documents SET updated_at = '2026-03-02T09:00:00.000Z'").run();
    upsertDocuments(db, file("Only the cover page, 2026.", "", "old plan.pdf", true), at(2));
    expect(db.prepare("SELECT DISTINCT updated_at AS at FROM documents").all()).toEqual([
      { at: "2026-03-02T09:00:00.000Z" },
    ]);
  });

  it("moves only the partition where the hosts of a replica settle whose details stay", () => {
    const [full] = extracted("Budget for the third quarter, 4200.");
    upsertDocuments(db, [full!]);
    upsertDocuments(
      db,
      [{ ...described(), title: "another host's name", partitionKey: "archive" }],
      {
        replicaVersionPolicies: { "synth-mail:inbox": "source-updated-at" },
      },
    );
    expect(db.prepare("SELECT title, partition_key AS key FROM documents").get()).toEqual({
      title: "plan.pdf",
      key: "archive",
    });
  });

  it("is judged alike when neither side says how much it holds", () => {
    const older = described();
    delete older.metadata.contentState;
    const [full] = extracted("Budget for the third quarter, 4200.");
    upsertDocuments(db, [full!]);
    upsertDocuments(db, [older]);
    expect(contents()[full!.externalId]).toBe(full!.content);
  });
});

describe("a reading that is written", () => {
  it("is the first one, however weak", () => {
    upsertDocuments(db, [described()]);
    expect(Object.values(contents())).toEqual(["A file."]);
  });

  it("is a stronger one, over each weaker state in turn", () => {
    upsertDocuments(db, [described()]);
    upsertDocuments(db, extracted("Cover page 2026.", true));
    expect(Object.values(contents())).toEqual(["Cover page 2026."]);
    upsertDocuments(db, extracted("Cover page 2026 and the rest."));
    expect(Object.values(contents())).toEqual(["Cover page 2026 and the rest."]);
  });

  it("is a partial one of a newer version of a file", () => {
    const file = (content: string, at: string, partial: boolean): DocumentInput =>
      message({
        externalId: "file-1",
        content,
        contentHash: content,
        extractedContentHash: content,
        metadata: {
          documentType: "file",
          ...(partial ? { contentState: "partial" as const } : {}),
        },
        sourceUpdatedAt: at,
      });
    upsertDocuments(db, [file("first", "2026-03-02T08:00:00.000Z", false)]);
    upsertDocuments(db, [file("same version", "2026-03-02T08:00:00.000Z", true)]);
    expect(contents()["file-1"]).toBe("first");
    upsertDocuments(db, [file("newer version", "2026-03-05T08:00:00.000Z", true)]);
    expect(contents()["file-1"]).toBe("newer version");
  });
});

describe("documentContentState", () => {
  it("does not take a later part, or a short text, for a description", () => {
    const parts = extracted(`${"A line of the plan with 42 words.\n".repeat(20_000)}end`);
    expect(parts[1]!.externalId).toBe(continuationExternalId(parts[0]!.externalId, 2));
    upsertDocuments(db, parts);
    expect(Object.keys(contents())).toHaveLength(parts.length);
    expect(
      documentContentState({ documentType: "attachment", lowSignal: true }, "hash-of-a-logo"),
    ).toBe("full");
    expect(documentContentState({ documentType: "photo", lowSignal: true }, null)).toBe("full");
  });
});
