// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  chmodSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resolveAttachmentConfig } from "@omnesis/core";
import { expectUnchangedUpstreamIsNoOp, fakePictures } from "@omnesis/source-sdk/testing";
import { MaildirSource } from "./source.js";
import {
  createMailbox,
  deliverMessage,
  maildirFileName,
  setThunderbirdStatus,
  storeThunderbirdMessage,
} from "./testing/maildir-writer.js";
import { deniedFixturePaths } from "./testing/permission-fixture.js";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { MaildirCursor, MaildirLimits } from "./source.js";
import type { FixtureMessage } from "./testing/maildir-writer.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  const { withFixturePermissions } = await import("./testing/permission-fixture.js");
  // Read denial does not hide an entry's metadata: chmod(000) still allows
  // lstat of that file. Enumeration and content reads carry the denial.
  return {
    ...actual,
    readdirSync: withFixturePermissions(actual.readdirSync),
    openSync: withFixturePermissions(actual.openSync),
  };
});

vi.mock("@omnesis/core", async (original) => {
  const actual = await original<typeof import("@omnesis/core")>();
  const { withFixturePermissions } = await import("./testing/permission-fixture.js");
  return {
    ...actual,
    readWindowsRegularFilePrefix: withFixturePermissions(actual.readWindowsRegularFilePrefix),
  };
});

function setFixtureMode(path: string, mode: number): void {
  if (process.platform !== "win32") chmodSync(path, mode);
  else if (mode === 0) deniedFixturePaths.add(path);
  else deniedFixturePaths.delete(path);
}

const isRoot = process.getuid?.() === 0;
const SELF = { name: "Maya Reeves", address: "maya.reeves@example.com" };
const JAMIE = { name: "Jamie Lopez", address: "jamie.lopez@example.org" };
const DAVID = { name: "David Lin", address: "david.lin@example.io" };

const ownedSources = new Set<MaildirSource>();

function ownSource(options: ConstructorParameters<typeof MaildirSource>[0]): MaildirSource {
  const source = new MaildirSource(options);
  ownedSources.add(source);
  return source;
}

let scratch: string;
let root: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "omnesis-maildir-source-"));
  root = join(scratch, "Mail");
});
afterEach(async () => {
  const disposed = await Promise.allSettled(
    [...ownedSources].map((source) => Promise.resolve().then(() => source.dispose())),
  );
  ownedSources.clear();
  const failures: unknown[] = disposed.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  deniedFixturePaths.clear();
  try {
    rmSync(scratch, { recursive: true, force: true });
  } catch (error) {
    failures.push(error);
  }
  if (failures.length) throw new AggregateError(failures, "Maildir fixture cleanup failed");
});

function message(overrides: Partial<FixtureMessage> & { messageId?: string } = {}): FixtureMessage {
  return {
    messageId: "welcome@example.org",
    from: JAMIE,
    to: [SELF],
    subject: "Welcome to the team",
    date: "2026-03-02T09:30:00Z",
    text: "Glad to have you. Sarah Mendez (sarah.mendez@example.net) runs onboarding.",
    ...overrides,
  };
}

const folder = (...segments: string[]) => createMailbox(join(root, ...segments));

interface CycleResult {
  /** What the final page said was not read. */
  gaps: string[];
  emitted: DocumentInput[];
  present: string[] | undefined;
  pages: number;
  issues: SyncIssue[];
  progress: Array<{ processed: number; total?: number }>;
}

/**
 * The gateway, as far as this source can tell: it commits each page's
 * documents and cursor, and a final page's snapshot removes what it omits.
 */
class FakeGateway {
  cursor: MaildirCursor | null = null;
  docs = new Map<string, DocumentInput>();

  async cycle(source: MaildirSource, maxPages = 200): Promise<CycleResult> {
    const emitted: DocumentInput[] = [];
    const progress: CycleResult["progress"] = [];
    let pages = 0;
    for (;;) {
      const page = await source.sync(this.cursor);
      pages += 1;
      if (page.progress) {
        progress.push({ processed: page.progress.processed, total: page.progress.total });
      }
      for (const doc of page.documents) this.docs.set(doc.externalId, doc);
      emitted.push(...page.documents);
      this.cursor = page.cursor;
      if (!page.hasMore) {
        if (page.presentExternalIds) {
          const present = new Set(page.presentExternalIds);
          for (const id of [...this.docs.keys()]) if (!present.has(id)) this.docs.delete(id);
        } else {
          expect(page.presentExternalIds).toBeUndefined();
        }
        return {
          emitted,
          present: page.presentExternalIds,
          pages,
          issues: page.issues ?? [],
          gaps: page.frontier?.gaps ?? [],
          progress,
        };
      }
      expect(page.presentExternalIds, "a snapshot only on the final page").toBeUndefined();
      if (pages >= maxPages) throw new Error("cycle did not settle");
    }
  }

  byTitle(title: string): DocumentInput {
    const doc = [...this.docs.values()].find((d) => d.title === title);
    if (!doc) throw new Error(`no document titled ${title}`);
    return doc;
  }
}

function makeSource(
  opts: {
    limits?: Partial<MaildirLimits>;
    dataCutoff?: string;
    extractAttachment?: AttachmentExtractFn;
    pictures?: SourcePictures;
    attachmentsEnabled?: boolean;
    exclude?: string[];
    indexPath?: string;
  } = {},
): MaildirSource {
  return ownSource({
    sourceId: "maildir:fixture",
    providerId: "maildir:fixture",
    root,
    exclude: opts.exclude ?? [],
    indexPath: opts.indexPath ?? join(scratch, "index.sqlite"),
    dataCutoff: opts.dataCutoff,
    attachmentConfig: resolveAttachmentConfig(
      opts.attachmentsEnabled === false ? { extractAttachments: false } : undefined,
      { defaultEnabled: true },
    ),
    extractAttachment: opts.extractAttachment,
    pictures: opts.pictures,
    limits: opts.limits,
  });
}

const fakeExtract: AttachmentExtractFn = (data) =>
  Promise.resolve({ text: new TextDecoder().decode(data), truncated: false });

describe("bootstrap", () => {
  test("emits one document per message with its people, folder and thread", async () => {
    const inbox = folder("INBOX");
    const sent = folder("Sent");
    deliverMessage(inbox, "1700000001.a.host", message(), { subdir: "new" });
    deliverMessage(
      sent,
      "1700000002.b.host",
      message({
        messageId: "reply@example.com",
        from: SELF,
        to: [JAMIE],
        cc: [DAVID],
        subject: "Re: Welcome to the team",
        date: "2026-03-02T10:00:00Z",
        text: "Thanks! Looping in David.",
        inReplyTo: "welcome@example.org",
        references: ["welcome@example.org"],
      }),
      { flags: "S" },
    );
    const gateway = new FakeGateway();
    const result = await gateway.cycle(makeSource());

    expect(result.emitted).toHaveLength(2);
    const welcome = gateway.byTitle("Welcome to the team");
    expect(welcome.content).toContain("**From:** Jamie Lopez <jamie.lopez@example.org>");
    expect(welcome.content).toContain("Glad to have you.");
    expect(welcome.sourceCreatedAt).toBe("2026-03-02T09:30:00.000Z");
    expect(welcome.metadata.documentType).toBe("email");
    expect(welcome.metadata.tags).toEqual(["INBOX"]);
    expect(welcome.metadata.relevanceScore).toBe(0.5);
    expect(welcome.metadata.people).toEqual([
      { role: "sender", name: "Jamie Lopez", emails: ["jamie.lopez@example.org"] },
      { role: "recipient", name: "Maya Reeves", emails: ["maya.reeves@example.com"] },
      { role: "mentioned", emails: ["sarah.mendez@example.net"] },
    ]);

    const reply = gateway.byTitle("Re: Welcome to the team");
    expect(reply.metadata.tags).toEqual(["SENT"]);
    expect(reply.metadata.relevanceScore).toBe(0.9);
    expect(reply.metadata.extra?.threadId).toBe(welcome.metadata.extra?.threadId);
    expect(reply.metadata.extra?.inReplyTo).toBe("welcome@example.org");
    expect(reply.metadata.people?.map((p) => p.role)).toEqual(["sender", "recipient", "recipient"]);

    expect(result.present?.sort()).toEqual([welcome.externalId, reply.externalId].sort());
    expect(result.issues).toEqual([]);
  });

  test("pages through scanning and emission, and snapshots only at the end", async () => {
    const inbox = folder("INBOX");
    for (let i = 0; i < 7; i++) {
      deliverMessage(
        inbox,
        `17000000${10 + i}.m${i}.host`,
        message({
          messageId: `m${i}@example.org`,
          subject: `Message ${i}`,
          date: `2026-03-0${i + 1}T08:00:00Z`,
        }),
      );
    }
    const gateway = new FakeGateway();
    const source = makeSource({ limits: { scanPageSize: 3, emitPageSize: 2 } });
    const result = await gateway.cycle(source);
    // Three scan pages, then four emission pages.
    expect(result.pages).toBe(7);
    expect(result.emitted.map((d) => d.title)).toEqual(
      [0, 1, 2, 3, 4, 5, 6].map((i) => `Message ${i}`),
    );
    expect(result.present).toHaveLength(7);
  });

  test("emission pages report the cycle's position, and scan pages report none", async () => {
    const inbox = folder("INBOX");
    for (let i = 0; i < 5; i++) {
      deliverMessage(
        inbox,
        `17000000${10 + i}.m${i}.host`,
        message({ messageId: `m${i}@example.org`, subject: `Message ${i}` }),
      );
    }
    const gateway = new FakeGateway();
    const source = makeSource({ limits: { scanPageSize: 3, emitPageSize: 2 } });
    const bootstrap = await gateway.cycle(source);
    expect(bootstrap.progress).toEqual([
      { processed: 0, total: undefined },
      { processed: 0, total: undefined },
      { processed: 2, total: 5 },
      { processed: 4, total: 5 },
      { processed: 5, total: 5 },
    ]);

    // An incremental cycle that walks a re-marked message still advances.
    const next = await gateway.cycle(source);
    expect(next.emitted).toEqual([]);
    expect(next.progress.every((p) => p.total === undefined || p.processed === p.total)).toBe(true);
  });

  test("a message without a Date header takes its delivery time from the file name", async () => {
    deliverMessage(
      folder("INBOX"),
      "1767225600.a.host",
      "From: <jamie.lopez@example.org>\r\nSubject: Undated\r\n\r\nbody",
    );
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    expect(gateway.byTitle("Undated").sourceCreatedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  test("Gmail's folders take the words Gmail uses, and All Mail tags nothing", async () => {
    const gmail = (name: string) => folder("[Gmail]", name);
    const welcome = message();
    deliverMessage(folder("INBOX"), "1.a.host", welcome, { flags: "S" });
    deliverMessage(gmail("All Mail"), "2.a.host", welcome, { flags: "S" });
    deliverMessage(gmail("Important"), "3.a.host", welcome, { flags: "S" });
    deliverMessage(gmail("Starred"), "4.a.host", welcome, { flags: "FS" });
    deliverMessage(folder("Work"), "5.a.host", welcome, { flags: "FS" });
    const sent = message({
      messageId: "sent@example.org",
      subject: "Sent note",
      from: SELF,
      to: [JAMIE],
    });
    deliverMessage(gmail("Messages envoyés"), "6.b.host", sent, { flags: "S" });
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    const doc = gateway.byTitle("Welcome to the team");
    expect(doc.metadata.tags).toEqual(["IMPORTANT", "INBOX", "STARRED", "Work"]);
    // Starred and important, as Gmail scores them.
    expect(doc.metadata.relevanceScore).toBe(0.8);
    expect(gateway.byTitle("Sent note").metadata.tags).toEqual(["SENT"]);
  });

  test("a plain-text stand-in gives way to the HTML, and markup in the text part is converted", async () => {
    const inbox = folder("INBOX");
    const article = "<p>" + "Quarterly product news with the full story. ".repeat(20) + "</p>";
    deliverMessage(
      inbox,
      "1.a.host",
      message({ subject: "Stand-in", text: "View this email in your browser.", html: article }),
    );
    deliverMessage(
      inbox,
      "2.b.host",
      message({
        messageId: "markup@example.org",
        subject: "Markup",
        text: "<html><body><div><p>Hello <b>there</b></p><br><span>from the team</span></div></body></html>",
      }),
    );
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    expect(gateway.byTitle("Stand-in").content).toContain("Quarterly product news");
    const markup = gateway.byTitle("Markup").content;
    expect(markup).toContain("Hello **there**");
    expect(markup).not.toContain("<div>");
  });

  test("entities a mailer left in the text are decoded and blank runs collapsed", async () => {
    deliverMessage(
      folder("INBOX"),
      "1.a.host",
      message({ text: "Tickets&nbsp;42 &#8217;n&#8217; pie &amp; tea\n\n\n\n\n\nBring a mug" }),
    );
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    const content = gateway.byTitle("Welcome to the team").content;
    expect(content).toContain("Tickets\u00a042 ’n’ pie & tea\n\nBring a mug");
  });

  test("a text part with a wrong charset gives way to a clean HTML part", async () => {
    const raw = [
      "From: <jamie.lopez@example.org>",
      "Subject: Charset",
      "Message-ID: <cs@example.org>",
      'Content-Type: multipart/alternative; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("Caf\xe9 cr\xe8me", "latin1").toString("base64"),
      "--b",
      "Content-Type: text/html; charset=iso-8859-1",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("<p>Caf\xe9 cr\xe8me</p>", "latin1").toString("base64"),
      "--b--",
      "",
    ].join("\r\n");
    deliverMessage(folder("INBOX"), "1.a.host", raw);
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    expect(gateway.byTitle("Charset").content).toContain("Café crème");
  });

  test("the header block and the body are separate paragraphs", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", message());
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    // A line directly above "---" would render as a heading.
    expect(gateway.byTitle("Welcome to the team").content).toMatch(
      /\*\*Date:\*\* [^\n]+\n\n---\n\n/,
    );
  });

  test("HTML-only mail is converted to Markdown", async () => {
    deliverMessage(
      folder("INBOX"),
      "1.a.host",
      message({ text: "", html: "<p>Hello <strong>there</strong></p>" }),
    );
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    expect(gateway.byTitle("Welcome to the team").content).toContain("Hello **there**");
  });

  test("bulk and automated mail is marked and ranked down", async () => {
    deliverMessage(
      folder("INBOX"),
      "1.a.host",
      message({
        from: { address: "no-reply@example.net" },
        headers: { "List-Unsubscribe": "<https://example.net/unsubscribe>" },
      }),
    );
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    const doc = gateway.byTitle("Welcome to the team");
    expect(doc.metadata.bulkMail).toBe(true);
    expect(doc.metadata.automatedSender).toBe(true);
    expect(doc.metadata.relevanceScore).toBe(0.25);
  });
});

describe("a sync that runs long", () => {
  test("ends without a snapshot and the next sync finishes the cycle", async () => {
    const inbox = folder("INBOX");
    for (let i = 1; i <= 5; i++) {
      deliverMessage(
        inbox,
        `${i}.a.host`,
        message({ messageId: `m${i}@example.org`, subject: `Message ${i}` }),
      );
    }
    let clock = 0;
    const source = ownSource({
      sourceId: "maildir:fixture",
      providerId: "maildir:fixture",
      root,
      exclude: [],
      indexPath: join(scratch, "index.sqlite"),
      attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
      limits: { emitPageSize: 1 },
      // The clock moves on every time the source reads it, so a sync of more
      // than a page or two runs past its budget.
      now: () => (clock += 6 * 60 * 1000),
    });
    const gateway = new FakeGateway();
    const emitted: string[] = [];
    let paused = 0;
    let final: string[] | undefined;
    for (let sync = 0; sync < 20 && final === undefined; sync++) {
      const result = await gateway.cycle(source);
      emitted.push(...result.emitted.map((d) => d.externalId));
      expect(result.gaps).toHaveLength(result.present === undefined ? 1 : 0);
      if (result.present === undefined) paused += 1;
      else final = result.present;
    }
    expect(paused).toBeGreaterThan(0);
    expect(final).toHaveLength(5);
    expect(emitted).toHaveLength(5);
    expect(new Set(emitted).size).toBe(5);
    expect(gateway.docs.size).toBe(5);
  });
});

describe("incremental cycles", () => {
  test("an unchanged tree emits nothing and still names everything", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", message());
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    const again = await gateway.cycle(source);
    expect(again.emitted).toEqual([]);
    expect(again.present).toHaveLength(1);
  });

  test("a new message is the only one emitted", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", message());
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    deliverMessage(
      inbox,
      "2.b.host",
      message({ messageId: "second@example.org", subject: "Second" }),
    );
    const next = await gateway.cycle(source);
    expect(next.emitted.map((d) => d.title)).toEqual(["Second"]);
    expect(gateway.docs.size).toBe(2);
  });

  test("being read, or moving from new to cur, is not a change", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", message(), { subdir: "new" });
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    renameSync(
      join(inbox, "new", "1.a.host"),
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
    );
    expect((await gateway.cycle(source)).emitted).toEqual([]);
  });

  test("starring and answering a message re-emit it with the new marks", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", message(), { flags: "S" });
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "FRS")),
    );
    const next = await gateway.cycle(source);
    expect(next.emitted).toHaveLength(1);
    const doc = gateway.byTitle("Welcome to the team");
    expect(doc.metadata.extra?.flagged).toBe(true);
    expect(doc.metadata.extra?.answered).toBe(true);
    expect(doc.metadata.relevanceScore).toBe(0.65);
  });

  test("a restarted source reuses its index and emits nothing new", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", message());
    const gateway = new FakeGateway();
    const first = makeSource();
    await gateway.cycle(first);
    await first.dispose();
    const again = await gateway.cycle(makeSource());
    expect(again.emitted).toEqual([]);
    expect(again.present).toHaveLength(1);
  });
});

describe("copies in several folders", () => {
  test("are one document tagged with every folder, gone only with the last copy", async () => {
    const inbox = folder("INBOX");
    const all = folder("[Gmail]", "All Mail");
    const work = folder("Work");
    deliverMessage(inbox, "1.a.host", message(), { flags: "S" });
    deliverMessage(all, "2.a.host", message(), { flags: "S" });
    const gateway = new FakeGateway();
    const source = makeSource();
    const first = await gateway.cycle(source);
    expect(first.emitted).toHaveLength(1);
    const id = first.emitted[0]!.externalId;
    // All Mail holds every message of a Gmail mirror, so it tags nothing.
    expect(gateway.docs.get(id)!.metadata.tags).toEqual(["INBOX"]);

    // A label added in Gmail arrives as a copy in another folder.
    deliverMessage(work, "3.a.host", message(), { flags: "S" });
    const labelled = await gateway.cycle(source);
    expect(labelled.emitted.map((d) => d.externalId)).toEqual([id]);
    expect(gateway.docs.get(id)!.metadata.tags).toEqual(["INBOX", "Work"]);

    // Archiving removes the inbox copy; the message stays.
    rmSync(join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")));
    rmSync(join(work, "cur", maildirFileName("3.a.host", "cur", "S")));
    const archived = await gateway.cycle(source);
    expect(archived.present).toEqual([id]);
    expect(gateway.docs.get(id)!.metadata.tags).toEqual([]);

    // Deleting the last copy removes it.
    rmSync(join(all, "cur", maildirFileName("2.a.host", "cur", "S")));
    const deleted = await gateway.cycle(source);
    expect(deleted.present).toEqual([]);
    expect(gateway.docs.size).toBe(0);
  });

  test("messages without a Message-ID stay apart, one per file", async () => {
    const raw =
      "From: <jamie.lopez@example.org>\r\nSubject: No id\r\nDate: Mon, 2 Mar 2026 09:30:00 +0000\r\n\r\nbody";
    deliverMessage(folder("INBOX"), "1.a.host", raw);
    deliverMessage(folder("Archive"), "1.a.host", raw);
    const gateway = new FakeGateway();
    const result = await gateway.cycle(makeSource());
    expect(result.emitted).toHaveLength(2);
    expect(new Set(result.emitted.map((d) => d.externalId)).size).toBe(2);
  });

  test("a message moved to trash is deleted", async () => {
    const inbox = folder("INBOX");
    const trash = folder("Trash");
    deliverMessage(inbox, "1.a.host", message(), { flags: "S" });
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(trash, "cur", maildirFileName("1.a.host", "cur", "S")),
    );
    await gateway.cycle(source);
    expect(gateway.docs.size).toBe(0);
  });

  test("a message marked for deletion is deleted before it is expunged", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", message(), { flags: "S" });
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "ST")),
    );
    await gateway.cycle(source);
    expect(gateway.docs.size).toBe(0);
  });
});

describe("a Thunderbird profile's mail folder", () => {
  const READ = 0x0001;
  const REPLIED = 0x0002;
  const STARRED = 0x0004;
  const IMAP_DELETED = 0x0020_0000;
  const later = (seconds: number) => new Date(Date.UTC(2026, 3, 1, 12, 0, seconds));

  test("indexes each folder once, with its flags read from inside the file", async () => {
    storeThunderbirdMessage(join(root, "Inbox"), "1767225600.M1P1Q1.host", message(), {
      status: READ | STARRED,
    });
    storeThunderbirdMessage(
      join(root, "[Gmail].sbd", "All Mail"),
      "1767225600.M1P1Q2.host",
      message(),
      { status: READ | STARRED },
    );
    storeThunderbirdMessage(
      join(root, "Sent"),
      "1767225700.M1P1Q3.host",
      message({
        messageId: "reply@example.com",
        from: SELF,
        to: [JAMIE],
        subject: "Re: Welcome to the team",
        date: "2026-03-02T10:00:00Z",
        text: "Thanks!",
      }),
      { status: READ | REPLIED },
    );
    writeFileSync(join(root, "[Gmail].msf"), "");
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    expect(gateway.docs.size).toBe(2);
    const welcome = gateway.byTitle("Welcome to the team");
    expect(welcome.metadata.tags).toEqual(["INBOX", "STARRED"]);
    expect(welcome.metadata.extra?.flagged).toBe(true);
    const reply = gateway.byTitle("Re: Welcome to the team");
    expect(reply.metadata.tags).toEqual(["SENT"]);
    expect(reply.metadata.extra?.answered).toBe(true);
  });

  test("a flag Thunderbird rewrites in place re-emits that message alone", async () => {
    const inbox = join(root, "Inbox");
    const path = storeThunderbirdMessage(inbox, "1.eml-a", message(), { status: READ });
    storeThunderbirdMessage(
      inbox,
      "2.eml-b",
      message({ messageId: "second@example.org", subject: "Second" }),
      { status: READ },
    );
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    expect((await gateway.cycle(source)).emitted).toEqual([]);

    setThunderbirdStatus(path, { status: READ | STARRED }, later(1));
    const starred = await gateway.cycle(source);
    expect(starred.emitted.map((d) => d.title)).toEqual(["Welcome to the team"]);
    expect(gateway.byTitle("Welcome to the team").metadata.extra?.flagged).toBe(true);
    expect(gateway.byTitle("Welcome to the team").metadata.tags).toContain("STARRED");

    setThunderbirdStatus(path, { status: READ }, later(2));
    expect((await gateway.cycle(source)).emitted).toHaveLength(1);
    expect(gateway.byTitle("Welcome to the team").metadata.extra?.flagged).toBeUndefined();
    expect(gateway.byTitle("Welcome to the team").metadata.tags).toEqual(["INBOX"]);
    expect(gateway.docs.size).toBe(2);
  });

  test("a message marked deleted, or removed, is deleted", async () => {
    const inbox = join(root, "Inbox");
    const marked = storeThunderbirdMessage(inbox, "1.a", message(), { status: READ });
    const removed = storeThunderbirdMessage(
      inbox,
      "2.b",
      message({ messageId: "second@example.org", subject: "Second" }),
    );
    storeThunderbirdMessage(
      inbox,
      "3.c",
      message({ messageId: "third@example.org", subject: "Third" }),
    );
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    expect(gateway.docs.size).toBe(3);

    setThunderbirdStatus(marked, { status: READ, status2: IMAP_DELETED }, later(1));
    unlinkSync(removed);
    await gateway.cycle(source);
    expect([...gateway.docs.values()].map((d) => d.title)).toEqual(["Third"]);
  });

  test("a rewrite that leaves the size and modification time alone is still seen", async () => {
    const path = storeThunderbirdMessage(join(root, "Inbox"), "1.a", message(), { status: READ });
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    const { mtime } = statSync(path);
    // A filesystem that keeps whole seconds: the rewrite lands in the same one.
    setThunderbirdStatus(path, { status: READ | STARRED }, mtime);
    expect((await gateway.cycle(source)).emitted).toHaveLength(1);
    expect(gateway.byTitle("Welcome to the team").metadata.extra?.flagged).toBe(true);
  });

  for (const denial of ["POSIX mode", "read boundary"] as const) {
    test.skipIf(denial === "POSIX mode" && (isRoot || process.platform === "win32"))(
      `a changed file that will not open keeps its message until it reads again (${denial})`,
      async () => {
        const path = storeThunderbirdMessage(join(root, "Inbox"), "1.a", message(), {
          status: READ,
        });
        const gateway = new FakeGateway();
        const source = makeSource();
        await gateway.cycle(source);
        setThunderbirdStatus(path, { status: READ | STARRED }, later(1));
        if (denial === "read boundary") deniedFixturePaths.add(path);
        else setFixtureMode(path, 0o000);
        try {
          const blocked = await gateway.cycle(source);
          expect(blocked.present).toContain(gateway.byTitle("Welcome to the team").externalId);
          expect(blocked.issues).toEqual([]);
          expect(blocked.emitted).toEqual([]);
          expect(gateway.byTitle("Welcome to the team").metadata.extra?.flagged).toBeUndefined();
          expect(gateway.docs.size).toBe(1);
        } finally {
          if (denial === "read boundary") deniedFixturePaths.delete(path);
          else setFixtureMode(path, 0o644);
        }
        await gateway.cycle(source);
        expect(gateway.byTitle("Welcome to the team").metadata.extra?.flagged).toBe(true);
      },
    );
  }

  test("a Maildir copied without its new directory keeps the flags in its file names", async () => {
    const copy = join(root, "Backup");
    storeThunderbirdMessage(copy, "0", "Subject: placeholder\r\n\r\nx");
    rmSync(join(copy, "cur", "0.eml"));
    deliverMessage(copy, "1.a.host", message(), { flags: "FS" });
    rmSync(join(copy, "new"), { recursive: true, force: true });
    deliverMessage(
      copy,
      "2.b.host",
      message({ messageId: "second@example.org", subject: "Second" }),
      { flags: "ST" },
    );
    rmSync(join(copy, "new"), { recursive: true, force: true });
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource());
    expect([...gateway.docs.values()].map((d) => d.title)).toEqual(["Welcome to the team"]);
    expect(gateway.byTitle("Welcome to the team").metadata.extra?.flagged).toBe(true);
  });

  test("a restarted source reads nothing again", async () => {
    storeThunderbirdMessage(join(root, "Inbox"), "1.a", message(), { status: READ });
    const gateway = new FakeGateway();
    const first = makeSource();
    await gateway.cycle(first);
    await first.dispose();
    const again = await gateway.cycle(makeSource());
    expect(again.emitted).toEqual([]);
    expect(again.present).toHaveLength(1);
  });
});

describe("files that are not mail", () => {
  test("do not stop the cycle or poison the cursor", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", message());
    deliverMessage(
      inbox,
      "2.junk.host",
      Buffer.from([0, 1, 2, 255, 254, 0, 10, 13]).toString("latin1"),
    );
    const gateway = new FakeGateway();
    const source = makeSource();
    const first = await gateway.cycle(source);
    expect(first.emitted.map((d) => d.title)).toContain("Welcome to the team");
    expect(first.present).toHaveLength(first.emitted.length);
    const again = await gateway.cycle(source);
    expect(again.emitted).toEqual([]);
  });
});

describe("the gateway's cursor is the commit point", () => {
  test("a page the gateway never committed is emitted again", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", message());
    deliverMessage(
      inbox,
      "2.b.host",
      message({ messageId: "second@example.org", subject: "Second", date: "2026-03-03T09:00:00Z" }),
    );
    const source = makeSource({ limits: { emitPageSize: 1 } });
    const scan = await source.sync(null);
    expect(scan.documents).toEqual([]);
    const committed = scan.cursor;
    // This page's result is lost: the gateway keeps the previous cursor.
    const lost = await source.sync(committed);
    expect(lost.documents.map((d) => d.title)).toEqual(["Welcome to the team"]);
    const retried = await source.sync(committed);
    expect(retried.documents.map((d) => d.title)).toEqual(["Welcome to the team"]);
    const last = await source.sync(retried.cursor);
    expect(last.documents.map((d) => d.title)).toEqual(["Second"]);
    expect(last.hasMore).toBe(false);
    expect(last.presentExternalIds).toHaveLength(2);
  });

  test.skipIf(isRoot)(
    "a re-emission the gateway never committed leaves the committed one in force",
    async () => {
      const inbox = folder("INBOX");
      deliverMessage(inbox, "1.a.host", message(), { flags: "S" });
      const gateway = new FakeGateway();
      const source = makeSource();
      await gateway.cycle(source);
      const committed = gateway.cursor;
      // Starred: the next page re-emits it, and that page is lost.
      const starred = join(inbox, "cur", maildirFileName("1.a.host", "cur", "FS"));
      renameSync(join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")), starred);
      const lost = await source.sync(committed);
      expect(lost.documents).toHaveLength(1);
      // Before the retry the file stops opening, so it cannot be re-emitted.
      setFixtureMode(starred, 0o000);
      try {
        const retried = await source.sync(committed);
        expect(retried.documents).toEqual([]);
        // Still on disk, so still named, from what the gateway did commit.
        expect(retried.presentExternalIds).toEqual([...gateway.docs.keys()]);
      } finally {
        setFixtureMode(starred, 0o644);
      }
    },
  );

  test("a resync starts a new generation and re-emits every message", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", message());
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    source.onResync();
    gateway.cursor = null;
    gateway.docs.clear();
    const rebuilt = await gateway.cycle(source);
    expect(rebuilt.emitted).toHaveLength(1);
    expect(gateway.docs.size).toBe(1);
  });

  test("a page still being built when a resync lands records nothing", async () => {
    deliverMessage(
      folder("INBOX"),
      "1.a.host",
      message({
        attachments: [{ filename: "notes.pdf", mimeType: "application/pdf", content: "Agenda" }],
      }),
    );
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let extracting: () => void = () => {};
    const started = new Promise<void>((resolve) => (extracting = resolve));
    const slowExtract: AttachmentExtractFn = async (data) => {
      extracting();
      await gate;
      return { text: new TextDecoder().decode(data), truncated: false };
    };
    const source = makeSource({ extractAttachment: slowExtract });
    const scan = await source.sync(null);
    const late = source.sync(scan.cursor);
    await started; // The page is mid-build.
    source.onResync();
    release();
    await expect(late).rejects.toThrow(/restarted/);

    // The fresh run emits everything, including what the late page built.
    const gateway = new FakeGateway();
    const rebuilt = await gateway.cycle(source);
    expect(rebuilt.emitted.map((d) => d.metadata.documentType).sort()).toEqual([
      "attachment",
      "email",
    ]);
  });

  test("a second sync while one runs is refused", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", message());
    const source = makeSource();
    const first = source.sync(null);
    await expect(source.sync(null)).rejects.toThrow(/already in progress/);
    await first;
  });
});

describe("data cutoff", () => {
  test("mail sent before the cutoff is neither emitted nor named", async () => {
    const inbox = folder("INBOX");
    deliverMessage(
      inbox,
      "1.a.host",
      message({ messageId: "old@example.org", subject: "Old", date: "2024-01-01T00:00:00Z" }),
    );
    deliverMessage(inbox, "2.b.host", message());
    const gateway = new FakeGateway();
    const result = await gateway.cycle(makeSource({ dataCutoff: "2025-01-01T00:00:00Z" }));
    expect(result.emitted.map((d) => d.title)).toEqual(["Welcome to the team"]);
    expect(result.present).toHaveLength(1);
  });
});

describe("attachments", () => {
  test("starring or archiving a message does not extract its attachments again", async () => {
    const inbox = folder("INBOX");
    const archive = folder("Archive");
    deliverMessage(
      inbox,
      "1.a.host",
      message({
        attachments: [{ filename: "scan.pdf", mimeType: "application/pdf", content: "Invoice" }],
      }),
      { flags: "S" },
    );
    let extractions = 0;
    const counting: AttachmentExtractFn = (data) => {
      extractions += 1;
      return Promise.resolve({ text: new TextDecoder().decode(data), truncated: false });
    };
    const gateway = new FakeGateway();
    const source = makeSource({ extractAttachment: counting });
    await gateway.cycle(source);
    expect(extractions).toBe(1);
    const child = [...gateway.docs.values()].find((d) => d.metadata.documentType === "attachment")!;

    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(archive, "cur", maildirFileName("1.a.host", "cur", "FS")),
    );
    const moved = await gateway.cycle(source);
    expect(extractions).toBe(1);
    expect(moved.emitted.map((d) => d.metadata.documentType)).toEqual(["email"]);
    const email = moved.emitted[0]!;
    expect(email.metadata.tags).toEqual(["Archive", "STARRED"]);
    expect(email.content).toContain("scan.pdf");
    // The child document stays, still named.
    expect(moved.present).toContain(child.externalId);
    expect(gateway.docs.has(child.externalId)).toBe(true);
  });

  const withAttachment = () =>
    message({
      attachments: [
        {
          filename: "agenda.pdf",
          mimeType: "application/pdf",
          content: "Quarterly planning agenda",
        },
      ],
    });

  test("an extracted attachment is a child document the snapshot names", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", withAttachment());
    const gateway = new FakeGateway();
    const result = await gateway.cycle(makeSource({ extractAttachment: fakeExtract }));
    const child = result.emitted.find((d) => d.metadata.documentType === "attachment")!;
    expect(child.content).toContain("Quarterly planning agenda");
    expect(child.externalId.startsWith(`${result.emitted[0]!.externalId}/att/`)).toBe(true);
    expect(result.present).toContain(child.externalId);
    const email = result.emitted.find((d) => d.metadata.documentType === "email")!;
    expect(email.content).toContain("agenda.pdf");
  });

  test("turning extraction off re-emits the message and stops naming its child", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", withAttachment());
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource({ extractAttachment: fakeExtract }));
    expect(gateway.docs.size).toBe(2);
    const off = await gateway.cycle(
      makeSource({ extractAttachment: fakeExtract, attachmentsEnabled: false }),
    );
    expect(off.emitted).toHaveLength(1);
    expect(gateway.docs.size).toBe(1);
  });

  test("a failed attachment waits for its message to change, then only it is tried again", async () => {
    const inbox = folder("INBOX");
    deliverMessage(
      inbox,
      "1.a.host",
      message({
        attachments: [
          { filename: "scan.png", mimeType: "image/png", content: "Receipt total" },
          { filename: "notes.pdf", mimeType: "application/pdf", content: "Meeting notes" },
        ],
      }),
      { flags: "S" },
    );
    let ocrUp = false;
    const calls: string[] = [];
    const flaky: AttachmentExtractFn = (data, mime) => {
      calls.push(mime);
      if (mime === "image/png" && !ocrUp) return Promise.resolve(null);
      return Promise.resolve({ text: new TextDecoder().decode(data), truncated: false });
    };
    const gateway = new FakeGateway();
    const source = makeSource({ extractAttachment: flaky });
    await gateway.cycle(source);
    expect(calls.sort()).toEqual(["application/pdf", "image/png"]);

    // Nothing changed: the failure stands and nothing is read again.
    calls.length = 0;
    ocrUp = true;
    expect((await gateway.cycle(source)).emitted).toEqual([]);
    expect(calls).toEqual([]);

    // Starred: the message is emitted again, and only the failed image is re-read.
    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "FS")),
    );
    await gateway.cycle(source);
    expect(calls).toEqual(["image/png"]);
    expect(
      [...gateway.docs.values()].filter((d) => d.metadata.documentType === "attachment"),
    ).toHaveLength(2);
  });

  test("an extraction failure is recorded on the message, not retried as a page failure", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", withAttachment());
    const gateway = new FakeGateway();
    const failing: AttachmentExtractFn = () => Promise.reject(new Error("corrupt file"));
    const result = await gateway.cycle(makeSource({ extractAttachment: failing }));
    expect(result.emitted).toHaveLength(1);
    expect(result.emitted[0]!.metadata.extra?.attachments).toEqual([
      expect.objectContaining({
        filename: "agenda.pdf",
        extracted: false,
        reason: "extraction-failed",
      }),
    ]);
  });
});

describe("a resync that cannot read everything again", () => {
  const long = "A line of the agenda.\n".repeat(30_000);
  const withAgenda = () =>
    message({
      attachments: [{ filename: "agenda.pdf", mimeType: "application/pdf", content: long }],
    });

  test.each([
    ["fails", () => Promise.resolve(null)],
    ["finds no text", () => Promise.resolve({ text: "", truncated: false, noText: true as const })],
  ])("keeps naming every document of an attachment whose read %s", async (_name, worse) => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", withAgenda(), { flags: "S" });
    const gateway = new FakeGateway();
    let extract: AttachmentExtractFn = fakeExtract;
    const source = makeSource({ extractAttachment: (...args) => extract(...args) });
    await gateway.cycle(source);
    const stored = [...gateway.docs.keys()].sort();
    expect(stored.length).toBeGreaterThan(2);

    extract = worse;
    source.onResync();
    gateway.cursor = null;
    expect((await gateway.cycle(source)).present?.sort()).toEqual(stored);
    // The next ordinary cycle, and one that emits the message again, still do.
    expect((await gateway.cycle(source)).present?.sort()).toEqual(stored);
    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "FS")),
    );
    const starred = await gateway.cycle(source);
    expect(starred.emitted).toHaveLength(1);
    expect(starred.present?.sort()).toEqual(stored);
  });

  test("keeps naming a message whose file does not open", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", withAgenda(), { flags: "S" });
    deliverMessage(inbox, "2.a.host", message({ messageId: "other@example.org" }), { flags: "S" });
    const gateway = new FakeGateway();
    const source = makeSource({ extractAttachment: fakeExtract });
    await gateway.cycle(source);
    const stored = [...gateway.docs.keys()].sort();

    const file = join(inbox, "cur", maildirFileName("1.a.host", "cur", "S"));
    setFixtureMode(file, 0);
    source.onResync();
    gateway.cursor = null;
    const resynced = await gateway.cycle(source);
    setFixtureMode(file, 0o600);
    if (!isRoot) expect(resynced.emitted).toHaveLength(1);
    expect(resynced.present?.sort()).toEqual(stored);

    // Readable again, it is emitted by the next cycle.
    if (!isRoot) expect((await gateway.cycle(source)).emitted.length).toBeGreaterThan(1);
  });

  test("still stops naming a message that is gone", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", withAgenda(), { flags: "S" });
    const gateway = new FakeGateway();
    const source = makeSource({ extractAttachment: fakeExtract });
    await gateway.cycle(source);
    unlinkSync(join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")));
    source.onResync();
    gateway.cursor = null;
    expect((await gateway.cycle(source)).present).toEqual([]);
  });
});

describe("pictures no text was read from", () => {
  const withPicture = (messageId: string, content = "pixels") =>
    message({
      messageId,
      subject: "Garden plans",
      attachments: [{ filename: "plan.png", mimeType: "image/png", content }],
    });
  const noText: AttachmentExtractFn = () =>
    Promise.resolve({ text: "", truncated: false, noText: true });
  const noExtractor: AttachmentExtractFn = () =>
    Promise.resolve({ text: "", truncated: false, noExtractor: true });
  const children = (docs: Iterable<DocumentInput>) =>
    [...docs].filter((d) => d.metadata.documentType === "attachment");

  test.each([
    ["OCR found none", noText, "no-text"],
    ["no OCR is configured", noExtractor, "extraction-failed"],
    ["the read failed", () => Promise.resolve(null), "extraction-failed"],
  ])("become documents the snapshot names when %s", async (_name, extractAttachment, reason) => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", withPicture("one@example.org"));
    const gateway = new FakeGateway();
    const source = makeSource({ extractAttachment, pictures: fakePictures() });
    const first = await gateway.cycle(source);
    const [child] = children(first.emitted);
    expect(child!.content).toMatch(/^Picture attached to "Garden plans" sent by /u);
    expect(first.present).toContain(child!.externalId);
    const email = first.emitted.find((d) => d.metadata.documentType === "email")!;
    expect(email.metadata.extra?.attachments).toEqual([
      expect.objectContaining({ extracted: false, reason, attachmentId: expect.any(String) }),
    ]);

    deliverMessage(inbox, "2.a.host", withPicture("two@example.org", "other pixels"));
    const second = await gateway.cycle(source);
    expect(children(second.emitted)).toHaveLength(1);
    expect(second.present).toContain(child!.externalId);
    expect(children(gateway.docs.values())).toHaveLength(2);
  });

  test("text read once their message changes replaces the line in place", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", withPicture("one@example.org", "Bed four: tomatoes"), {
      flags: "S",
    });
    const gateway = new FakeGateway();
    const pictures = fakePictures();
    await gateway.cycle(makeSource({ extractAttachment: noExtractor, pictures }));
    const [described] = children(gateway.docs.values());

    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "FS")),
    );
    await gateway.cycle(makeSource({ extractAttachment: fakeExtract, pictures }));
    expect(children(gateway.docs.values())).toEqual([
      expect.objectContaining({
        externalId: described!.externalId,
        content: expect.stringContaining("Bed four: tomatoes"),
      }),
    ]);
  });

  test("stay markers when the host turns them down or keeps no small copies", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", withPicture("one@example.org"));
    const results = [fakePictures(() => false), undefined].map((pictures, i) =>
      new FakeGateway().cycle(
        makeSource({
          extractAttachment: noText,
          pictures,
          indexPath: join(scratch, `index-${i}.sqlite`),
        }),
      ),
    );
    for (const result of await Promise.all(results)) {
      expect(result.emitted).toHaveLength(1);
      const [marker] = result.emitted[0]!.metadata.extra?.attachments as Array<
        Record<string, unknown>
      >;
      expect(marker).toMatchObject({ extracted: false, reason: "no-text" });
      expect(marker!.attachmentId).toBeUndefined();
    }
  });
});

describe("a resync limited to pictures or PDFs", () => {
  const signal = new AbortController().signal;
  const noText: AttachmentExtractFn = () =>
    Promise.resolve({ text: "", truncated: false, noText: true });
  const picture = { filename: "plan.png", mimeType: "image/png", content: "pixels" };
  const lease = { filename: "lease.pdf", mimeType: "application/pdf", content: "Invented lease" };
  const mail = (id: string, attachments: FixtureMessage["attachments"], day = 1) =>
    message({
      messageId: `${id}@example.org`,
      subject: `Message ${id}`,
      date: `2026-03-0${day}T09:30:00Z`,
      attachments,
    });
  const children = (docs: Iterable<DocumentInput>) =>
    [...docs].filter((d) => d.metadata.documentType === "attachment");

  test("adds copies to pictures already indexed, and nothing later takes them away", async () => {
    const inbox = folder("INBOX");
    const archive = folder("Archive");
    deliverMessage(inbox, "1.a.host", mail("one", [picture, lease]), { flags: "S" });
    deliverMessage(inbox, "2.a.host", mail("two", undefined, 2));
    const gateway = new FakeGateway();
    // Copies were not kept when the mail was first synced.
    await gateway.cycle(makeSource({ extractAttachment: noText }));
    expect(children(gateway.docs.values())).toEqual([]);
    const { cursor } = gateway;

    const extract = vi.fn();
    const pictures = fakePictures();
    const source = makeSource({ extractAttachment: extract, pictures });
    const page = await source.syncContent(null, { content: "pictures", signal });
    expect(extract).not.toHaveBeenCalled();
    expect(pictures.considered.map((p) => [p.mimeType, p.read])).toEqual([["image/png", "failed"]]);
    expect(page).toMatchObject({ hasMore: false, seen: 1, failed: 0 });
    expect(page.documents.map((d) => d.metadata.contentState)).toEqual(["description"]);
    const [child] = page.documents;
    gateway.docs.set(child!.externalId, child!);
    page.committed!();
    expect(gateway.cursor).toBe(cursor);

    // The next snapshot names it, nothing is emitted again, a move keeps it.
    const unchanged = await gateway.cycle(source);
    expect(unchanged.emitted).toEqual([]);
    expect(unchanged.present).toContain(child!.externalId);
    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(archive, "cur", maildirFileName("1.a.host", "cur", "S")),
    );
    const moved = await gateway.cycle(source);
    expect(moved.present).toContain(child!.externalId);
    expect(moved.emitted[0]!.metadata.extra?.attachments).toContainEqual(
      expect.objectContaining({ filename: "plan.png", attachmentId: expect.any(String) }),
    );

    // Deleting the message deletes it, and a later pass does not bring it back.
    unlinkSync(join(archive, "cur", maildirFileName("1.a.host", "cur", "S")));
    await gateway.cycle(source);
    expect(gateway.docs.has(child!.externalId)).toBe(false);
    const after = await source.syncContent(null, { content: "pictures", signal });
    expect(after).toMatchObject({ documents: [], seen: 0 });
  });

  test("leaves mail before the data cutoff alone", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", mail("one", [picture], 1));
    deliverMessage(inbox, "2.a.host", mail("two", [picture], 5));
    await new FakeGateway().cycle(makeSource({ extractAttachment: noText }));
    const page = await makeSource({
      extractAttachment: noText,
      pictures: fakePictures(),
      dataCutoff: "2026-03-03T00:00:00Z",
    }).syncContent(null, { content: "pictures", signal });
    expect(page).toMatchObject({ hasMore: false, seen: 1 });
    expect(page.documents.map((d) => d.sourceCreatedAt.slice(0, 10))).toEqual(["2026-03-05"]);
  });

  test("gives a picture the document an ordinary sync would", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", mail("one", [picture]));
    const narrow = makeSource({ extractAttachment: noText, indexPath: join(scratch, "a.sqlite") });
    await new FakeGateway().cycle(narrow);
    await narrow.dispose();
    const { documents } = await makeSource({
      extractAttachment: noText,
      pictures: fakePictures(),
      indexPath: join(scratch, "a.sqlite"),
    }).syncContent(null, { content: "pictures", signal });
    const ordinary = await new FakeGateway().cycle(
      makeSource({
        extractAttachment: noText,
        pictures: fakePictures(),
        indexPath: join(scratch, "b.sqlite"),
      }),
    );
    expect(documents).toHaveLength(1);
    expect(documents).toEqual(children(ordinary.emitted));
  });

  test("reads a PDF an earlier sync could not, and the snapshot names it", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", mail("one", [picture, lease]));
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource({ extractAttachment: noText }));
    const extract = vi.fn(fakeExtract);
    const source = makeSource({ extractAttachment: extract });
    const page = await source.syncContent(null, { content: "pdfs", signal });
    expect(extract).toHaveBeenCalledTimes(1);
    expect(page.documents.map((d) => [d.title, d.content])).toEqual([
      ["lease.pdf", expect.stringContaining("Invented lease")],
    ]);
    const next = await gateway.cycle(source);
    expect(next.emitted).toEqual([]);
    expect(next.present).toContain(page.documents[0]!.externalId);
  });

  test.each([
    ["stopped before its page was stored", false],
    ["cut short after its page was stored", true],
  ])("a pass %s leaves the PDF for the next read", async (_name, storedPage) => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", mail("one", [picture, lease]), { flags: "S" });
    const gateway = new FakeGateway();
    // Nothing could read the files when the mail was first synced.
    await gateway.cycle(makeSource({ extractAttachment: () => Promise.resolve(null) }));
    const cut = makeSource({ extractAttachment: fakeExtract });
    const page = await cut.syncContent(null, { content: "pdfs", signal });
    const [child] = page.documents;
    if (storedPage) gateway.docs.set(child!.externalId, child!);
    await cut.dispose();

    const extract = vi.fn(fakeExtract);
    const source = makeSource({ extractAttachment: extract });
    // A snapshot names a document the gateway may hold.
    expect((await gateway.cycle(source)).present).toContain(child!.externalId);
    // The pass reads the same page again,
    const again = await source.syncContent(null, { content: "pdfs", signal });
    expect(again.documents).toEqual(page.documents);
    // and so does an ordinary sync, the next time the message is due.
    extract.mockClear();
    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "FS")),
    );
    const due = await gateway.cycle(source);
    expect(extract.mock.calls.map(([, mimeType]) => mimeType)).toContain("application/pdf");
    expect(due.emitted.map((d) => d.externalId)).toContain(child!.externalId);
  });

  test("a PDF that reads worse, or a file that is gone, changes nothing recorded", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", mail("one", [lease]), { flags: "S" });
    const gateway = new FakeGateway();
    await gateway.cycle(makeSource({ extractAttachment: fakeExtract }));
    const present = [...gateway.docs.keys()];
    const failing = makeSource({ extractAttachment: () => Promise.resolve(null) });
    const page = await failing.syncContent(null, { content: "pdfs", signal });
    expect(page).toMatchObject({ documents: [], seen: 1, failed: 1 });
    expect((await gateway.cycle(failing)).present!.sort()).toEqual(present.sort());

    unlinkSync(join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")));
    const gone = await failing.syncContent(null, { content: "pdfs", signal });
    expect(gone).toMatchObject({ documents: [], hasMore: false, seen: 1, failed: 1 });
  });

  test("goes on from the saved position after a restart, newest first", async () => {
    const inbox = folder("INBOX");
    const ids = Array.from({ length: 25 }, (_, i) => `m${String(i).padStart(2, "0")}`);
    for (const [i, id] of ids.entries()) {
      deliverMessage(inbox, `${i}.a.host`, mail(id, [picture], 1 + Math.floor(i / 5)));
    }
    await new FakeGateway().cycle(makeSource({ extractAttachment: noText }));
    const make = () => makeSource({ extractAttachment: noText, pictures: fakePictures() });
    const first = await make().syncContent(null, { content: "pictures", signal });
    expect(first).toMatchObject({ hasMore: true, seen: 20 });
    expect(first.documents[0]!.sourceCreatedAt).toContain("2026-03-05");
    const second = await make().syncContent(JSON.parse(JSON.stringify(first.cursor)), {
      content: "pictures",
      signal,
    });
    expect(second).toMatchObject({ hasMore: false, seen: 5 });
    const read = [...first.documents, ...second.documents].map((d) => d.externalId);
    expect(new Set(read).size).toBe(25);
  });

  test("opens nothing when copies are switched off", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", mail("one", [picture]));
    const source = makeSource({ extractAttachment: noText });
    await new FakeGateway().cycle(source);
    const page = await source.syncContent(null, { content: "pictures", signal });
    expect(page).toMatchObject({ documents: [], hasMore: false, seen: 0 });
  });
});

test("a closed mailbox leaves the others read, and says so", async () => {
  const inbox = folder("INBOX");
  const archive = folder("Archive");
  deliverMessage(inbox, "fixture-inbox", message());
  deliverMessage(archive, "fixture-archive", message({ messageId: "archive@example.org" }));
  const source = makeSource();
  const denied = join(archive, "cur");
  deniedFixturePaths.add(denied);
  try {
    expect((await source.sync(null)).permissionDenied).toBeUndefined();
    const read = await new FakeGateway().cycle(source);
    expect(read.emitted).toHaveLength(1);
    expect(read.present).toBeUndefined();
    expect(read.issues.map((issue) => issue.message).join()).toContain("Archive");
  } finally {
    deniedFixturePaths.delete(denied);
  }
  expect((await source.sync(null)).permissionDenied).toBeUndefined();
});

describe("gaps withhold the snapshot", () => {
  test.skipIf(isRoot)(
    "an unreadable folder keeps its messages and withholds deletions",
    async () => {
      const inbox = folder("INBOX");
      const archive = folder("Archive");
      deliverMessage(inbox, "1.a.host", message(), { flags: "S" });
      deliverMessage(
        archive,
        "2.b.host",
        message({ messageId: "kept@example.org", subject: "Kept" }),
        { flags: "S" },
      );
      const gateway = new FakeGateway();
      const source = makeSource();
      await gateway.cycle(source);
      expect(gateway.docs.size).toBe(2);

      setFixtureMode(join(archive, "cur"), 0o000);
      try {
        rmSync(join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")));
        const impaired = await gateway.cycle(source);
        expect(impaired.present).toBeUndefined();
        expect(impaired.issues).toHaveLength(1);
        expect(gateway.docs.size).toBe(2);
      } finally {
        setFixtureMode(join(archive, "cur"), 0o755);
      }
      const healed = await gateway.cycle(source);
      expect(healed.emitted).toEqual([]);
      expect([...gateway.docs.values()].map((d) => d.title)).toEqual(["Kept"]);
    },
  );

  test.skipIf(isRoot)(
    "an unreadable message file withholds nothing and is read once it opens",
    async () => {
      // The root is itself the inbox, the layout where a gap on one file once
      // stalled every folder.
      createMailbox(root);
      deliverMessage(root, "1.a.host", message(), { flags: "S" });
      const locked = deliverMessage(
        root,
        "2.b.host",
        message({ messageId: "locked@example.org", subject: "Locked" }),
        { flags: "S" },
      );
      deliverMessage(
        folder("Archive"),
        "3.c.host",
        message({ messageId: "c@example.org", subject: "Archived" }),
      );
      setFixtureMode(locked, 0o000);
      const gateway = new FakeGateway();
      const source = makeSource();
      try {
        const first = await gateway.cycle(source);
        expect(first.emitted.map((d) => d.title).sort()).toEqual([
          "Archived",
          "Welcome to the team",
        ]);
        expect(first.present).toHaveLength(2);
        expect(first.issues).toEqual([]);
        expect(first.gaps).toHaveLength(1);
      } finally {
        setFixtureMode(locked, 0o644);
      }
      const healed = await gateway.cycle(source);
      expect(healed.gaps).toEqual([]);
      expect(healed.emitted.map((d) => d.title)).toEqual(["Locked"]);
      expect(gateway.docs.size).toBe(3);
    },
  );

  test.skipIf(isRoot)(
    "a folder that stays unreadable keeps its messages cycle after cycle",
    async () => {
      const inbox = folder("INBOX");
      const archive = folder("Archive");
      deliverMessage(inbox, "1.a.host", message(), { flags: "S" });
      deliverMessage(
        archive,
        "2.b.host",
        message({ messageId: "kept@example.org", subject: "Kept" }),
        {
          flags: "S",
        },
      );
      const gateway = new FakeGateway();
      const source = makeSource();
      await gateway.cycle(source);
      setFixtureMode(join(archive, "cur"), 0o000);
      try {
        for (let cycle = 0; cycle < 3; cycle++) {
          const impaired = await gateway.cycle(source);
          expect(impaired.emitted).toEqual([]);
          expect(impaired.present).toBeUndefined();
          expect(gateway.docs.size).toBe(2);
        }
      } finally {
        setFixtureMode(join(archive, "cur"), 0o755);
      }
      const healed = await gateway.cycle(source);
      expect(healed.emitted).toEqual([]);
      expect(healed.present).toHaveLength(2);
    },
  );

  test.skipIf(isRoot)(
    "a message whose only new copy cannot be read yet is not taken for deleted",
    async () => {
      const inbox = folder("INBOX");
      const archive = folder("Archive");
      deliverMessage(inbox, "1.a.host", message(), { flags: "S" });
      const gateway = new FakeGateway();
      const source = makeSource();
      await gateway.cycle(source);
      // Archived: the copy reappears in another folder under a new name,
      // and that file will not open this cycle.
      rmSync(join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")));
      const moved = deliverMessage(archive, "2.b.host", message(), { flags: "S" });
      setFixtureMode(moved, 0o000);
      try {
        const impaired = await gateway.cycle(source);
        expect(impaired.present).toBeUndefined();
        expect(gateway.docs.size).toBe(1);
      } finally {
        setFixtureMode(moved, 0o644);
      }
      const healed = await gateway.cycle(source);
      expect(healed.present).toHaveLength(1);
      expect(gateway.byTitle("Welcome to the team").metadata.tags).toEqual(["Archive"]);
    },
  );

  test.skipIf(isRoot)(
    "an unreadable root inbox withholds deletions without holding back other folders",
    async () => {
      createMailbox(root);
      const archive = folder("Archive");
      deliverMessage(root, "1.a.host", message(), { flags: "S" });
      deliverMessage(
        archive,
        "2.b.host",
        message({ messageId: "gone@example.org", subject: "Gone" }),
        {
          flags: "S",
        },
      );
      const gateway = new FakeGateway();
      const source = makeSource();
      await gateway.cycle(source);
      setFixtureMode(join(root, "cur"), 0o000);
      try {
        rmSync(join(archive, "cur", maildirFileName("2.b.host", "cur", "S")));
        deliverMessage(
          archive,
          "3.c.host",
          message({ messageId: "new@example.org", subject: "New" }),
        );
        const impaired = await gateway.cycle(source);
        // The root's gap covers the root alone: Archive still ingests.
        expect(impaired.emitted.map((d) => d.title)).toEqual(["New"]);
        expect(impaired.present).toBeUndefined();
        expect(gateway.docs.size).toBe(3);
      } finally {
        setFixtureMode(join(root, "cur"), 0o755);
      }
      await gateway.cycle(source);
      expect([...gateway.docs.values()].map((d) => d.title).sort()).toEqual([
        "New",
        "Welcome to the team",
      ]);
    },
  );

  test("a root that vanished is an error, never an empty snapshot", async () => {
    deliverMessage(folder("INBOX"), "1.a.host", message());
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    rmSync(root, { recursive: true, force: true });
    await expect(gateway.cycle(source)).rejects.toThrow(/not there/);
    expect(gateway.docs.size).toBe(1);
  });
});

test("the snapshot size guard fires", async () => {
  const inbox = folder("INBOX");
  deliverMessage(inbox, "1.a.host", message());
  deliverMessage(inbox, "2.b.host", message({ messageId: "b@example.org" }));
  const gateway = new FakeGateway();
  await expect(gateway.cycle(makeSource({ limits: { maxPresentIds: 1 } }))).rejects.toThrow(
    /more than 1 documents/,
  );
});

test("two sources over two trees share nothing", async () => {
  deliverMessage(folder("INBOX"), "1.a.host", message());
  const otherRoot = join(scratch, "Other");
  deliverMessage(
    createMailbox(join(otherRoot, "INBOX")),
    "9.z.host",
    message({ messageId: "other@example.org", subject: "Other" }),
  );
  const one = new FakeGateway();
  const two = new FakeGateway();
  await one.cycle(makeSource({ indexPath: join(scratch, "one.sqlite") }));
  await two.cycle(
    ownSource({
      sourceId: "maildir:other",
      providerId: "maildir:other",
      root: otherRoot,
      exclude: [],
      indexPath: join(scratch, "two.sqlite"),
      attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
    }),
  );
  expect([...one.docs.values()].map((d) => d.title)).toEqual(["Welcome to the team"]);
  expect([...two.docs.values()].map((d) => d.title)).toEqual(["Other"]);
});

test("unchanged upstream is a no-op", async () => {
  const inbox = folder("INBOX");
  for (let i = 0; i < 5; i++) {
    deliverMessage(
      inbox,
      `${i}.m.host`,
      message({ messageId: `m${i}@example.org`, subject: `Message ${i}` }),
    );
  }
  const source = makeSource({ limits: { scanPageSize: 2, emitPageSize: 2 } });
  await expectUnchangedUpstreamIsNoOp({
    initialCursor: null,
    settleSteps: 6,
    primaryKey: () => ["externalId"],
    async step(cursor) {
      const page = await source.sync(cursor as MaildirCursor | null);
      return {
        cursor: page.cursor,
        hasMore: page.hasMore,
        records: page.documents.map((doc) => ({
          table: "documents",
          row: { externalId: doc.externalId, contentHash: doc.contentHash, metadata: doc.metadata },
        })),
      };
    },
  });
});

describe("a message too long for one document", () => {
  const PART_CHARS = 512 * 1024;
  const longText = (parts: number) =>
    `${"Line of a very long report.\n".repeat(4)}`.repeat(
      Math.ceil((PART_CHARS * (parts - 0.5)) / 112),
    );

  test("is emitted as parts, every one named by the snapshot", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", message({ text: longText(3) }), { flags: "S" });
    deliverMessage(
      inbox,
      "2.b.host",
      message({ messageId: "short@example.org", subject: "Short" }),
      { flags: "S" },
    );
    const gateway = new FakeGateway();
    const source = makeSource();
    const first = await gateway.cycle(source);

    const long = first.emitted.filter((d) => d.title.startsWith("Welcome to the team"));
    expect(long).toHaveLength(3);
    const base = long[0]!.externalId;
    expect(long.map((d) => d.externalId)).toEqual([base, `${base}#part-2`, `${base}#part-3`]);
    expect(long.map((d) => d.continuation)).toEqual([
      { of: base, part: 1, parts: 3 },
      { of: base, part: 2, parts: 3 },
      { of: base, part: 3, parts: 3 },
    ]);
    const short = gateway.byTitle("Short");
    expect(short.continuation).toEqual({ of: short.externalId, part: 1, parts: 1 });
    expect(first.present?.sort()).toEqual(
      [short.externalId, ...long.map((d) => d.externalId)].sort(),
    );

    // A cycle that reads nothing still names every part, from the index.
    const idle = await gateway.cycle(source);
    expect(idle.emitted).toEqual([]);
    expect(idle.present?.sort()).toEqual(first.present?.sort());
    expect(gateway.docs.size).toBe(4);
  });

  test("names its parts again after the source restarts on the same index", async () => {
    const inbox = folder("INBOX");
    deliverMessage(inbox, "1.a.host", message({ text: longText(2) }), { flags: "S" });
    const gateway = new FakeGateway();
    const first = await gateway.cycle(makeSource());
    expect(first.present).toHaveLength(2);

    const restarted = await gateway.cycle(makeSource());
    expect(restarted.emitted).toEqual([]);
    expect(restarted.present?.sort()).toEqual(first.present?.sort());
    expect(gateway.docs.size).toBe(2);
  });

  test("loses every part when its last copy is deleted", async () => {
    const inbox = folder("INBOX");
    const path = deliverMessage(inbox, "1.a.host", message({ text: longText(2) }), { flags: "S" });
    deliverMessage(inbox, "2.b.host", message({ messageId: "kept@example.org", subject: "Kept" }), {
      flags: "S",
    });
    const gateway = new FakeGateway();
    const source = makeSource();
    await gateway.cycle(source);
    expect(gateway.docs.size).toBe(3);

    rmSync(path);
    const after = await gateway.cycle(source);
    expect(after.present).toEqual([gateway.byTitle("Kept").externalId]);
    expect(gateway.docs.size).toBe(1);
  });

  test("keeps its parts when it is starred, and its attachment is not extracted again", async () => {
    const inbox = folder("INBOX");
    deliverMessage(
      inbox,
      "1.a.host",
      message({
        text: longText(2),
        attachments: [{ filename: "scan.pdf", mimeType: "application/pdf", content: "Invoice" }],
      }),
      { flags: "S" },
    );
    let extractions = 0;
    const counting: AttachmentExtractFn = (data) => {
      extractions += 1;
      return Promise.resolve({ text: new TextDecoder().decode(data), truncated: false });
    };
    const gateway = new FakeGateway();
    const source = makeSource({ extractAttachment: counting });
    const first = await gateway.cycle(source);
    expect(first.present).toHaveLength(3);

    renameSync(
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "S")),
      join(inbox, "cur", maildirFileName("1.a.host", "cur", "FS")),
    );
    const starred = await gateway.cycle(source);
    expect(extractions).toBe(1);
    expect(starred.emitted.map((d) => d.continuation?.part)).toEqual([1, 2]);
    expect(starred.emitted.every((d) => d.metadata.extra?.flagged === true)).toBe(true);
    expect(starred.present?.sort()).toEqual(first.present?.sort());
    expect(gateway.docs.size).toBe(3);
  });
});

describe("a message file larger than the parse reads", () => {
  test("is reported as an issue on every cycle while it is on disk", async () => {
    const inbox = folder("INBOX");
    const big = Buffer.alloc(33 * 1024 * 1024, 0x41).toString("base64");
    const raw = [
      "From: jamie.lopez@example.org",
      "To: maya.reeves@example.com",
      "Subject: Video",
      "Date: Sun, 01 Feb 2026 12:00:00 +0000",
      "Message-ID: <video@example.org>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Holiday video attached, enjoy.",
      "--b",
      'Content-Type: video/avi; name="clip.avi"',
      'Content-Disposition: attachment; filename="clip.avi"',
      "Content-Transfer-Encoding: base64",
      "",
      big,
      "--b--",
      "",
    ].join("\r\n");
    const path = deliverMessage(inbox, "1.a.host", raw, { flags: "S" });
    const gateway = new FakeGateway();
    const source = makeSource();

    const first = await gateway.cycle(source);
    expect(first.emitted).toHaveLength(1);
    expect(first.emitted[0]!.content).toContain("Holiday video attached, enjoy.");
    expect(first.emitted[0]!.metadata.extra?.truncated).toBe(true);
    expect(first.issues).toEqual([
      expect.objectContaining({
        code: "maildir-oversized-message",
        scope: "item",
        count: 1,
        message: expect.stringContaining("larger than 32 MiB"),
      }),
    ]);

    const idle = await gateway.cycle(source);
    expect(idle.emitted).toEqual([]);
    expect(idle.issues).toHaveLength(1);

    rmSync(path);
    const gone = await gateway.cycle(source);
    expect(gone.issues).toEqual([]);
    expect(gateway.docs.size).toBe(0);
  }, 60_000);
});
