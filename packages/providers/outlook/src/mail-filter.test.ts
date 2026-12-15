// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What an Outlook message record carries for a filter to match on, and the
 * list the source publishes of the mail folders that exist.
 *
 * Every test drives the real source over a mocked Graph. All addresses and ids
 * are invented.
 */

import { describe, test, expect, vi } from "vitest";
import { collectFilterList, validateDocumentEventProfile } from "@omnesis/source-sdk";
import {
  OUTLOOK_EMAIL_FOLDER_FIELD,
  OUTLOOK_EMAIL_FILTER_REVISION,
  OUTLOOK_EMAIL_OUTPUT_REVISION,
  outlookEmailDocumentEventProfile,
} from "./document-event-profiles.js";
import {
  createMockGraph,
  createOutlookEmailSource,
  makeMailFolder,
  makeOutlookMessage,
} from "./testing/mock-outlook.js";
import outlookProvider from "./index.js";
import type { DocumentInput } from "@omnesis/types";

const signal = new AbortController().signal;

function extra(doc: DocumentInput | undefined): Record<string, unknown> {
  return (doc?.metadata.extra ?? {}) as Record<string, unknown>;
}

/**
 * An invented mailbox: Inbox holding Clients, which holds Northwind; Archive;
 * and the Deleted Items and Junk Email folders the source never reads. The
 * root listing and Inbox's children each come over two pages.
 */
const ROOT = "msgfolderroot-id";
const FOLDERS = {
  inbox: { ...makeMailFolder("f-inbox", { displayName: "Inbox", childFolderCount: 1 }) },
  clients: { ...makeMailFolder("f-clients", { displayName: "Clients", childFolderCount: 1 }) },
  northwind: makeMailFolder("f-northwind", { displayName: "Northwind" }),
  archive: makeMailFolder("f-archive", { displayName: "Archive" }),
  receipts: makeMailFolder("f-receipts", { displayName: "Receipts" }),
  deleted: makeMailFolder("f-deleted", { displayName: "Deleted Items", childFolderCount: 1 }),
  junk: makeMailFolder("f-junk", { displayName: "Junk Email" }),
};
FOLDERS.inbox.parentFolderId = ROOT;
FOLDERS.archive.parentFolderId = ROOT;
FOLDERS.deleted.parentFolderId = ROOT;
FOLDERS.junk.parentFolderId = ROOT;
FOLDERS.clients.parentFolderId = "f-inbox";
FOLDERS.receipts.parentFolderId = "f-inbox";
FOLDERS.northwind.parentFolderId = "f-clients";

/** A Graph serving the mailbox above, with `messages` in each folder's delta. */
function mailbox(messages: Record<string, Array<Record<string, unknown>>> = {}) {
  const graph = createMockGraph();
  graph.get = vi.fn((url: string) => {
    if (url === "/me/mailFolders/deleteditems") return Promise.resolve(FOLDERS.deleted);
    if (url === "/me/mailFolders/junkemail") return Promise.resolve(FOLDERS.junk);
    if (url === "/me/mailFolders?$top=100") {
      return Promise.resolve({
        value: [FOLDERS.inbox, FOLDERS.deleted],
        "@odata.nextLink": "/me/mailFolders/root-page-2",
      });
    }
    if (url === "/me/mailFolders/root-page-2") {
      return Promise.resolve({ value: [FOLDERS.archive, FOLDERS.junk] });
    }
    if (url === "/me/mailFolders/f-inbox/childFolders?$top=100") {
      return Promise.resolve({
        value: [FOLDERS.clients],
        "@odata.nextLink": "/me/mailFolders/f-inbox/children-page-2",
      });
    }
    if (url === "/me/mailFolders/f-inbox/children-page-2") {
      return Promise.resolve({ value: [FOLDERS.receipts] });
    }
    if (url === "/me/mailFolders/f-clients/childFolders?$top=100") {
      return Promise.resolve({ value: [FOLDERS.northwind] });
    }
    const delta = /\/me\/mailFolders\/([^/]+)\/messages\/delta/.exec(url);
    if (delta) {
      return Promise.resolve({
        value: messages[delta[1]!] ?? [],
        "@odata.deltaLink": `https://graph.microsoft.com/v1.0/delta?folder=${delta[1]}`,
      });
    }
    // A saved delta link: nothing changed since.
    if (url.startsWith("https://graph.microsoft.com/v1.0/delta?")) {
      return Promise.resolve({ value: [], "@odata.deltaLink": url });
    }
    return Promise.reject(new Error(`unexpected request ${url}`));
  });
  return graph;
}

async function bootstrap(graph: ReturnType<typeof createMockGraph>): Promise<DocumentInput[]> {
  const source = createOutlookEmailSource(graph);
  const docs: DocumentInput[] = [];
  let cursor = null;
  for (let i = 0; i < 20; i++) {
    const page = await source.sync(cursor);
    docs.push(...page.documents);
    if (!page.hasMore) return docs;
    cursor = page.cursor;
  }
  throw new Error("bootstrap did not finish");
}

describe("outlook-email: the folder of every message record", () => {
  test("a message carries the id of the folder it sits in, and the list names every one", async () => {
    const graph = mailbox({
      "f-inbox": [makeOutlookMessage("m-1", { parentFolderId: "f-inbox" })],
      "f-northwind": [makeOutlookMessage("m-2", { parentFolderId: "f-northwind" })],
      "f-receipts": [makeOutlookMessage("m-3", { parentFolderId: "f-receipts" })],
      "f-archive": [makeOutlookMessage("m-4", { parentFolderId: "f-archive" })],
    });
    const docs = await bootstrap(graph);
    const carried = docs.map((doc) => extra(doc).folderId);

    expect(carried.sort()).toEqual(["f-archive", "f-inbox", "f-northwind", "f-receipts"]);
    const listed = new Set(
      (await createOutlookEmailSource(graph).listFolderItems()).map((item) => item.id),
    );
    expect(carried.filter((id) => !listed.has(id as string))).toEqual([]);
  });

  test("a message moved to another folder comes back as a new record in its new folder", async () => {
    const graph = mailbox({
      "f-inbox": [makeOutlookMessage("m-1", { parentFolderId: "f-inbox" })],
    });
    const source = createOutlookEmailSource(graph);
    let cursor = null;
    for (let i = 0; i < 20; i++) {
      const page = await source.sync(cursor);
      cursor = page.cursor;
      if (!page.hasMore && (cursor as { phase?: string }).phase === "incremental") break;
    }

    // Graph gives a moved message a new id: its old folder reports the old id
    // removed, and its new folder reports the new one.
    const base = graph.get.getMockImplementation()!;
    graph.get = vi.fn((url: string) => {
      if (url.includes("folder=f-inbox")) {
        return Promise.resolve({
          value: [makeOutlookMessage("m-1", { removed: true })],
          "@odata.deltaLink": "https://graph.microsoft.com/v1.0/delta?folder=f-inbox&n=2",
        });
      }
      if (url.includes("folder=f-archive")) {
        return Promise.resolve({
          value: [makeOutlookMessage("m-1-moved", { parentFolderId: "f-archive" })],
          "@odata.deltaLink": "https://graph.microsoft.com/v1.0/delta?folder=f-archive&n=2",
        });
      }
      return base(url);
    });
    const documents: DocumentInput[] = [];
    const deleted: string[] = [];
    for (let i = 0; i < 20; i++) {
      const page = await source.sync(cursor);
      documents.push(...page.documents);
      deleted.push(...(page.deletedExternalIds ?? []));
      cursor = page.cursor;
      if (!page.hasMore) break;
    }

    expect(deleted).toEqual(["m-1"]);
    expect(documents.map((doc) => [doc.externalId, extra(doc).folderId])).toEqual([
      ["m-1-moved", "f-archive"],
    ]);
  });

  test("a message Graph returns without a folder carries none, rather than a guessed one", async () => {
    const bare = makeOutlookMessage("m-bare");
    delete bare.parentFolderId;
    const docs = await bootstrap(mailbox({ "f-inbox": [bare] }));

    expect(docs).toHaveLength(1);
    expect(extra(docs[0])).not.toHaveProperty("folderId");
  });
});

describe("outlook-email: the list of folders", () => {
  test("every folder the sync reads, each under the folder it sits in, over every page", async () => {
    const items = await collectFilterList(
      () => createOutlookEmailSource(mailbox()).listFolderItems(),
      { signal },
    );

    // Top-level folders sit in the hidden root, so they are roots here; Deleted
    // Items and Junk Email are never read, so they are not listed.
    expect(items).toEqual([
      { id: "f-archive", label: "Archive" },
      { id: "f-clients", label: "Clients", parentId: "f-inbox" },
      { id: "f-inbox", label: "Inbox" },
      { id: "f-northwind", label: "Northwind", parentId: "f-clients" },
      { id: "f-receipts", label: "Receipts", parentId: "f-inbox" },
    ]);
  });

  test("a failed page throws instead of publishing part of the tree", async () => {
    const graph = mailbox();
    const base = graph.get.getMockImplementation()!;
    graph.get = vi.fn((url: string) =>
      url === "/me/mailFolders/f-inbox/children-page-2"
        ? Promise.reject(new Error("unavailable"))
        : base(url),
    );

    await expect(createOutlookEmailSource(graph).listFolderItems()).rejects.toThrow("unavailable");
  });

  test("the source attaches the producer under the field its profile declares", async () => {
    const entry = outlookProvider.sources.find((s) => s.id === "outlook-email");
    const instance = await entry!.create(
      {
        sourceId: "outlook-email:maya.reeves@example.com",
        providerId: "microsoft:maya.reeves@example.com",
      } as never,
      { provider: { getAccessToken: async () => "token" } } as never,
    );
    expect(Object.keys(instance.filterLists ?? {})).toEqual([OUTLOOK_EMAIL_FOLDER_FIELD]);
  });
});

describe("outlook-email: the people of a message", () => {
  test("sender and every recipient, Bcc included, are listed by lowercased address", async () => {
    const docs = await bootstrap(
      mailbox({
        "f-inbox": [
          makeOutlookMessage("m-1", {
            parentFolderId: "f-inbox",
            from: { address: "Maya.Reeves@Example.com" },
            toRecipients: [{ address: "jamie@example.org" }],
            ccRecipients: [{ address: "DAVID@example.org" }],
            bccRecipients: [{ address: "sarah@example.net" }],
            body: { contentType: "text", content: "Copying ops@example.io for the record." },
          }),
        ],
      }),
    );

    const people = docs[0]?.metadata.people ?? [];
    expect(people.map((person) => [person.role, person.emails])).toEqual([
      ["sender", ["maya.reeves@example.com"]],
      ["recipient", ["jamie@example.org"]],
      ["recipient", ["david@example.org"]],
      ["recipient", ["sarah@example.net"]],
      ["mentioned", ["ops@example.io"]],
    ]);
  });
});

describe("outlook-email: what the source declares", () => {
  test("folders are a tree field and people are matched per message, both from revision 2", () => {
    const entry = outlookProvider.sources.find((s) => s.id === "outlook-email");
    expect(entry?.contract?.outputRevision).toBe(OUTLOOK_EMAIL_OUTPUT_REVISION);
    expect(OUTLOOK_EMAIL_OUTPUT_REVISION).toBe(3);
    expect(OUTLOOK_EMAIL_FILTER_REVISION).toBe(2);
    expect(entry?.documentEventProfile).toBe(outlookEmailDocumentEventProfile);
    expect(entry?.resyncCost).toBeTruthy();
    expect(() =>
      validateDocumentEventProfile(outlookEmailDocumentEventProfile, "outlook-email", {
        outputRevision: OUTLOOK_EMAIL_OUTPUT_REVISION,
        partitioned: false,
      }),
    ).not.toThrow();
    expect(outlookEmailDocumentEventProfile.metadataFields?.filter((f) => f.filter)).toEqual([
      expect.objectContaining({
        path: OUTLOOK_EMAIL_FOLDER_FIELD,
        type: "string",
        filter: {
          capability: "tree",
          minVersion: 2,
          scope: "global",
          noun: { one: "folder", many: "folders" },
          levels: [{ one: "folder", many: "folders" }],
          picker: "tree",
          inside: { one: "folder", many: "folders" },
        },
      }),
    ]);
    expect(outlookEmailDocumentEventProfile.personFilter).toEqual({
      minVersion: 2,
      roles: ["sender", "recipient"],
      identifiers: ["email", "domain"],
    });
  });
});
