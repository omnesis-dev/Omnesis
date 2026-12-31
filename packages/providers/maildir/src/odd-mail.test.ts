// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A Maildir tree holding mail as real programs write it, and break it: what
 * the ordinary sync reads, and that a resync limited to pictures or PDFs
 * names the very same documents while messages move and disappear.
 */

import { mkdtempSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { resolveAttachmentConfig, type AttachmentExtractFn } from "@omnesis/core";
import { fakePictures, oddMails } from "@omnesis/source-sdk/testing";
import { MaildirSource, type MaildirCursor } from "./source.js";
import { createMailbox, deliverMessage } from "./testing/maildir-writer.js";
import type { SourcePictures, SyncCursor } from "@omnesis/source-sdk";
import type { DocumentInput, ResyncContent } from "@omnesis/types";

const FOLDERS =
  process.platform === "win32"
    ? ["Inbox", "Work"]
    : ["Inbox", "Été à la mer", "日本 📷", ".Sent.Vieux courrier", "a & b; $(c)", "100% *", "-x"];
const signal = new AbortController().signal;
/** Syncing this many messages several times over takes 17 to 27 seconds on a hosted Windows runner. */
const MANY_FILES_TIMEOUT_MS = 120_000;

let scratch: string;
const sources: MaildirSource[] = [];
beforeEach(() => (scratch = mkdtempSync(join(tmpdir(), "omnesis-odd-mail-"))));
afterEach(async () => {
  await Promise.all(sources.splice(0).map((source) => source.dispose()));
  rmSync(scratch, { recursive: true, force: true });
});

const extract: AttachmentExtractFn = (_data, mimeType) =>
  Promise.resolve(
    mimeType === "application/pdf"
      ? { text: "Invented contract", truncated: false }
      : { text: "", truncated: false, noText: true },
  );

function open(pictures?: SourcePictures): MaildirSource {
  const source = new MaildirSource({
    sourceId: "maildir:test",
    providerId: "maildir",
    root: join(scratch, "Mail"),
    exclude: [],
    indexPath: join(scratch, "index.sqlite"),
    attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
    extractAttachment: extract,
    pictures,
  });
  sources.push(source);
  return source;
}

async function syncAll(source: MaildirSource, from: MaildirCursor | null) {
  const documents: DocumentInput[] = [];
  let cursor = from;
  for (let page = 0; page < 100; page++) {
    const result = await source.sync(cursor);
    documents.push(...result.documents);
    cursor = result.cursor;
    if (!result.hasMore) return { documents, cursor, present: result.presentExternalIds! };
  }
  throw new Error("the sync never ended");
}

async function pass(source: MaildirSource, content: ResyncContent, afterPage?: () => void) {
  const documents: DocumentInput[] = [];
  let cursor: SyncCursor | null = null;
  for (let n = 0; n < 100; n++) {
    const page = await source.syncContent(cursor, { content, signal });
    documents.push(...page.documents);
    page.committed?.();
    cursor = page.cursor;
    if (!page.hasMore) return documents;
    if (n === 0) afterPage?.();
  }
  throw new Error("the pass never ended");
}

const ids = (documents: Iterable<DocumentInput>) => [...documents].map((d) => d.externalId).sort();
const imagesOf = (documents: Iterable<DocumentInput>) =>
  [...documents].filter((d) => String(d.metadata.extra?.mimeType).startsWith("image/"));

test(
  "odd mail is read whole, and read again to the same documents while it moves",
  async () => {
    const mails = oddMails();
    const paths: string[] = [];
    let n = 0;
    for (const mail of mails) {
      const folder = join(scratch, "Mail", FOLDERS[n % FOLDERS.length]!);
      paths.push(
        deliverMessage(folder, `${n++}.odd.host`, mail.raw.toString("utf8"), { flags: "S" }),
      );
    }
    for (let extra = 0; extra < 60; extra++) {
      const mail = mails[1]!.raw.toString("utf8").replace(/<odd-\d+@/, `<more-${extra}@`);
      const folder = join(scratch, "Mail", FOLDERS[extra % FOLDERS.length]!);
      paths.push(deliverMessage(folder, `${n++}.odd.host`, mail, { flags: "S" }));
    }

    const pictures = fakePictures();
    const source = open(pictures);
    const first = await syncAll(source, null);
    const emails = first.documents.filter((d) => d.metadata.documentType === "email");
    expect(emails).toHaveLength(paths.length);
    expect(new Set(ids(first.documents)).size).toBe(first.documents.length);
    expect(first.present).toEqual(expect.arrayContaining(ids(first.documents)));

    const read = new Set(pictures.considered.map((p) => Buffer.from(p.data).toString("base64")));
    const titles = new Set(first.documents.map((d) => d.title));
    for (const mail of mails) {
      // A message attached whole is one attachment, and its files are part of it.
      if (mail.name === "Forwarded message") {
        expect(emails.find((d) => d.title === mail.name)?.metadata.extra?.attachments).toEqual([
          expect.objectContaining({ filename: "fwd.eml" }),
        ]);
        continue;
      }
      for (const file of [...mail.pictures, ...mail.pdfs]) {
        expect(titles, mail.name).toContain(file.filename);
      }
      // Of two files with one name and one size, the source keeps the first.
      const kept =
        mail.name === "Two files with one name" ? mail.pictures.slice(0, 1) : mail.pictures;
      for (const file of kept) {
        expect(read.has(file.bytes.toString("base64")), mail.name).toBe(true);
      }
    }

    // Between two pages one message moves and another is deleted.
    const [gone, moved] = [paths.at(-1)!, paths.at(-2)!];
    const again = await pass(open(fakePictures()), "pictures", () => {
      unlinkSync(gone);
      const archive = createMailbox(join(scratch, "Mail", "Archive"));
      renameSync(moved, join(archive, "cur", basename(moved)));
    });
    expect(new Set(ids(again)).size).toBe(again.length);
    const known = new Map(imagesOf(first.documents).map((d) => [d.externalId, d]));
    for (const doc of again) expect(known.has(doc.externalId), doc.title).toBe(true);
    expect(again.length).toBeGreaterThanOrEqual(known.size - 2);
    expect(await pass(open(), "pdfs")).toEqual(
      first.documents.filter((d) => d.title === "contract.pdf"),
    );

    const next = await syncAll(open(fakePictures()), first.cursor);
    const present = new Set(next.present);
    const missing = ids(again).filter((id) => !present.has(id));
    expect(missing.length).toBeLessThanOrEqual(1);
    expect(first.documents.filter((d) => !present.has(d.externalId))).toHaveLength(2);
  },
  MANY_FILES_TIMEOUT_MS,
);
