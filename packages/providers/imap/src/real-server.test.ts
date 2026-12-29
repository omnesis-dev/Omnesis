// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The source against a real IMAP server, over TLS: what a stand-in cannot
 * show is how a server describes a message's parts and serves them. Off
 * unless a disposable server is named:
 *
 *   docker run -d --rm --name imap-test --memory 512m \
 *     -e USER_PASSWORD=invented -p 127.0.0.1:17793:31993 dovecot/dovecot
 *   OMNESIS_TEST_IMAP_PORT=17793 npm run test:unit:vitest -- \
 *     packages/providers/imap/src/real-server.test.ts
 *
 * Every run uses an account of its own, on a server that lets anyone in.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { resolveAttachmentConfig, type AttachmentExtractFn } from "@omnesis/core";
import { fakePictures, oddMails } from "@omnesis/source-sdk/testing";
import { createImapClient } from "./client.js";
import { ImapEmailSource, type ImapEmailCursor } from "./source.js";
import type { SourcePictures, SyncCursor } from "@omnesis/source-sdk";
import type { DocumentInput, ResyncContent } from "@omnesis/types";
import type { ImapFlow, ImapFlowOptions } from "imapflow";

const PORT = Number(process.env.OMNESIS_TEST_IMAP_PORT);

vi.mock("imapflow", async (original) => {
  const actual = await original<typeof import("imapflow")>();
  return {
    ...actual,
    // The product speaks to port 993 and checks certificates; the disposable
    // server has a high port and a certificate it signed itself.
    ImapFlow: class extends actual.ImapFlow {
      constructor(options: ImapFlowOptions) {
        super({
          ...options,
          port: Number(process.env.OMNESIS_TEST_IMAP_PORT),
          tls: { ...options.tls, rejectUnauthorized: false },
        });
      }
    },
  };
});

const FOLDERS = [
  "Été à la mer",
  "日本 📷",
  "a & b",
  'with "quotes"',
  "50% off * maybe",
  "Work/2026/März",
  "  spaces  ",
];

describe.skipIf(!PORT)("IMAP against a real server", { timeout: 120_000 }, () => {
  const user = `maya-${randomUUID()}@example.com`;
  const login = { host: "127.0.0.1", username: user, password: "invented" };
  const mails = oddMails({ huge: true });
  const signal = new AbortController().signal;
  let mailbox: ImapFlow;
  let cursor: ImapEmailCursor;
  /** What the account's documents are, as a gateway that deletes nothing would hold them. */
  const stored = new Map<string, DocumentInput>();

  const extract: AttachmentExtractFn = (data, mimeType) =>
    Promise.resolve(
      mimeType === "application/pdf"
        ? { text: `PDF ${Buffer.from(data).subarray(16, 40).toString()}`, truncated: false }
        : { text: "", truncated: false, noText: true },
    );
  const sourceOf = (pictures?: SourcePictures, extractAttachment = extract) =>
    new ImapEmailSource("imap:test", "imap", () => createImapClient(login), undefined, {
      attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
      extractAttachment,
      pictures,
    });

  async function syncAll(source: ImapEmailSource, from: ImapEmailCursor | null) {
    const documents: DocumentInput[] = [];
    let at = from;
    for (let page = 0; page < 200; page++) {
      const result = await source.sync(at);
      documents.push(...result.documents);
      at = JSON.parse(JSON.stringify(result.cursor)) as ImapEmailCursor;
      if (!result.hasMore) {
        await source.dispose();
        return { documents, cursor: at, present: result.presentExternalIds! };
      }
    }
    throw new Error("the sync never ended");
  }

  /** Every page by a source that remembers nothing, as after a restart. */
  async function pass(
    content: ResyncContent,
    pictures: SourcePictures = fakePictures(),
    afterPage: (page: number) => Promise<void> = async () => {},
  ) {
    const documents: DocumentInput[] = [];
    let at: SyncCursor | null = null;
    let seen = 0;
    let failed = 0;
    for (let number = 1; number < 200; number++) {
      const source = sourceOf(pictures);
      const page = await source.syncContent(at, { content, signal });
      await source.dispose();
      documents.push(...page.documents);
      seen += page.seen;
      failed += page.failed ?? 0;
      at = JSON.parse(JSON.stringify(page.cursor)) as SyncCursor;
      if (!page.hasMore) return { documents, seen, failed };
      await afterPage(number);
    }
    throw new Error("the pass never ended");
  }

  const ids = (documents: Iterable<DocumentInput>) => [...documents].map((doc) => doc.externalId);
  const keys = (files: { bytes: Uint8Array }[]) =>
    files.map(({ bytes }) => Buffer.from(bytes).toString("base64")).sort();

  beforeAll(async () => {
    const { ImapFlow: Client } = await import("imapflow");
    mailbox = new Client({
      host: login.host,
      port: PORT,
      secure: true,
      auth: { user, pass: login.password },
      logger: false,
    });
    await mailbox.connect();
    for (const folder of FOLDERS) await mailbox.mailboxCreate(folder);
    for (const mail of mails) await mailbox.append("INBOX", mail.raw);
    // Many ordinary messages, so the walk takes several pages of each folder.
    const [, inline] = mails;
    for (let n = 0; n < 240; n++) {
      const raw = n % 4 === 0 ? inline!.raw : mails[0]!.raw;
      await mailbox.append(n < 130 ? "INBOX" : FOLDERS[n % FOLDERS.length]!, raw);
    }
  }, 120_000);

  afterAll(async () => {
    await mailbox?.logout();
  });

  test("an ordinary sync reads every folder and every file as it was sent", async () => {
    const pictures = fakePictures();
    const first = await syncAll(sourceOf(pictures), null);
    cursor = first.cursor;
    for (const doc of first.documents) stored.set(doc.externalId, doc);
    expect(stored.size).toBe(first.documents.length);
    expect(first.present).toEqual(expect.arrayContaining([...stored.keys()]));
    expect(new Set(first.documents.flatMap((doc) => doc.metadata.tags ?? []))).toEqual(
      new Set(["INBOX", ...FOLDERS]),
    );

    // Of two files with one name and one size, the source keeps the first.
    const expected = mails.flatMap((mail) =>
      mail.name === "Two files with one name" ? mail.pictures.slice(0, 1) : mail.pictures,
    );
    const read = new Set(keys(pictures.considered.map(({ data }) => ({ bytes: data }))));
    for (const file of expected) {
      expect(read.has(keys([file])[0]!), file.filename).toBe(true);
    }
    expect(read.size).toBe(expected.length);
    const titles = new Set(first.documents.map((doc) => doc.title));
    for (const file of expected) expect(titles).toContain(file.filename);
    expect(titles).toContain("inside.pdf");
  });

  test("reading the pictures or the PDFs again names the same documents and marks nothing read", async () => {
    const pictures = fakePictures();
    const again = await pass("pictures", pictures);
    const children = [...stored.values()].filter((doc) =>
      String(doc.metadata.extra?.mimeType).startsWith("image/"),
    );
    expect(ids(again.documents).sort()).toEqual(ids(children).sort());
    for (const doc of again.documents) expect(doc).toEqual(stored.get(doc.externalId));
    // The one over the size limit was looked at and not read.
    expect(again).toMatchObject({ seen: children.length + 1, failed: 1 });

    const pdfs = await pass("pdfs");
    expect(ids(pdfs.documents).sort()).toEqual(
      ids([...stored.values()].filter((doc) => /^(inside|contract)\.pdf$/.test(doc.title))).sort(),
    );
    await mailbox.mailboxOpen("INBOX");
    expect(await mailbox.search({ seen: true }, { uid: true })).toEqual([]);
  });

  test("messages moved and deleted while the pictures are read add nothing twice", async () => {
    await mailbox.mailboxOpen("INBOX");
    const all = (await mailbox.search({ all: true }, { uid: true })) as number[];
    const again = await pass("pictures", fakePictures(), async (page) => {
      if (page !== 1) return;
      await mailbox.messageDelete(all.slice(0, 10), { uid: true });
      await mailbox.messageMove(all.slice(10, 20), FOLDERS[2]!, { uid: true });
    });
    expect(new Set(ids(again.documents)).size).toBe(again.documents.length);

    // The next ordinary sync, from the cursor the pass never saw, names every
    // document that still has a message, and each of the pass's among them.
    const next = await syncAll(sourceOf(fakePictures()), cursor);
    cursor = next.cursor;
    const present = new Set(next.present);
    const inserted = new Set(ids(next.documents));
    const gone = ids(again.documents).filter((id) => !present.has(id));
    const base = `${Buffer.from("INBOX").toString("base64url")}:`;
    expect(gone.every((id) => id.startsWith(base))).toBe(true);
    for (const id of ids(again.documents)) {
      expect(stored.has(id) || inserted.has(id)).toBe(true);
    }
    for (const doc of next.documents) stored.set(doc.externalId, doc);
  });

  test("a folder made again under the same name keeps no number of the old one", async () => {
    const folder = FOLDERS[0]!;
    const [, inline] = mails;
    await mailbox.mailboxClose();
    await mailbox.mailboxDelete(folder);
    // stability-ok: the server numbers a new folder by the second, so the next one must come later
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await mailbox.mailboxCreate(folder);
    await mailbox.append(folder, inline!.raw);

    const before = new Set(stored.keys());
    const next = await syncAll(sourceOf(fakePictures()), cursor);
    const fresh = next.documents.filter((doc) => doc.metadata.tags?.includes(folder));
    expect(fresh).toHaveLength(1);
    expect(before.has(fresh[0]!.externalId)).toBe(false);
    const again = await pass("pictures");
    for (const id of ids(again.documents)) expect(next.present).toContain(id);
  });
});
