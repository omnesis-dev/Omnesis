// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { fakePictures } from "@omnesis/source-sdk/testing";
import {
  computeContentHash,
  ATTACHMENT_PART_CHARS,
  deriveAttachmentStableId,
  resolveAttachmentConfig,
  LogLevel,
  setLogLevel,
} from "@omnesis/core";
import { documentContinuationProblem, SyncError } from "@omnesis/types";
import {
  ImapEmailSource,
  MAX_BODY_CHARS,
  MAX_BODY_FETCH_BYTES,
  validateImapEmailCursor,
} from "./source.js";
import type {
  ImapAttachmentPart,
  ImapClient,
  ImapMailbox,
  ImapMailboxState,
  ImapMessage,
  ImapEmailCursor,
} from "./source.js";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";

class FakeImapClient implements ImapClient {
  readonly opened: string[] = [];
  readonly fetched: number[][] = [];
  connectCalls = 0;
  closeCalls = 0;
  private selected = "";

  constructor(
    private readonly mailboxes: ImapMailbox[],
    private readonly states: Record<string, ImapMailboxState>,
    private readonly messages: Record<string, ImapMessage[]>,
  ) {}

  connect(): Promise<void> {
    this.connectCalls += 1;
    return Promise.resolve();
  }

  list(): Promise<ImapMailbox[]> {
    return Promise.resolve(this.mailboxes);
  }

  open(path: string): Promise<ImapMailboxState> {
    this.selected = path;
    this.opened.push(path);
    return Promise.resolve(this.states[path]);
  }

  search(query: { since?: Date; uid?: string }): Promise<number[]> {
    const rows = this.messages[this.selected] ?? [];
    if (query.since) {
      const dayStart = new Date(query.since);
      dayStart.setUTCHours(0, 0, 0, 0);
      return Promise.resolve(
        rows
          .filter((row) => (row.internalDate?.getTime() ?? 0) >= dayStart.getTime())
          .map((row) => row.uid),
      );
    }
    const [first = 1, last = Infinity] = (query.uid?.split(":") ?? []).map(Number);
    return Promise.resolve(
      rows.filter((row) => row.uid >= first && row.uid <= last).map((row) => row.uid),
    );
  }

  readonly fetchLimits: number[] = [];

  fetch(uids: number[], maxBytes: number): Promise<ImapMessage[]> {
    this.fetched.push(uids);
    this.fetchLimits.push(maxBytes);
    return Promise.resolve(
      (this.messages[this.selected] ?? []).filter((row) => uids.includes(row.uid)),
    );
  }

  readonly metadataOpts: Array<{ attachments?: boolean } | undefined> = [];

  fetchMetadata(
    uids: number[],
    opts?: { attachments?: boolean },
  ): Promise<Array<{ uid: number; date?: Date; attachments?: ImapAttachmentPart[] }>> {
    this.metadataOpts.push(opts);
    return Promise.resolve(
      (this.messages[this.selected] ?? [])
        .filter((row) => uids.includes(row.uid))
        .map((row) => ({
          uid: row.uid,
          date: row.internalDate ?? row.envelope.date,
          ...(opts?.attachments && row.attachments ? { attachments: row.attachments } : {}),
        })),
    );
  }

  readonly attachmentData: Record<string, Uint8Array> = {};
  readonly attachmentFetches: Array<{ uid: number; part: string; maxBytes: number }> = [];

  fetchAttachment(uid: number, part: string, maxBytes: number): Promise<Uint8Array> {
    this.attachmentFetches.push({ uid, part, maxBytes });
    const data = this.attachmentData[`${uid}:${part}`];
    if (!data) return Promise.reject(new Error(`no attachment data for ${uid}:${part}`));
    return Promise.resolve(data);
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    return Promise.resolve();
  }
}

function message(uid: number, date: string, subject: string, body: string): ImapMessage {
  const from = { name: "Sender", address: "sender@example.com" };
  const to = { name: "Recipient", address: "recipient@example.org" };
  return {
    uid,
    envelope: {
      subject,
      date: new Date(date),
      from: [from],
      to: [to],
      messageId: `<message-${uid}@example.com>`,
    },
    internalDate: new Date(date),
    references: uid > 1 ? ["<message-1@example.com>"] : undefined,
    text: body,
  };
}

describe("ImapEmailSource", () => {
  it("rejects malformed persisted cursors", () => {
    expect(validateImapEmailCursor({ phase: "incremental", mailboxes: {} })).toEqual({
      phase: "incremental",
      mailboxes: {},
    });
    expect(
      validateImapEmailCursor({
        phase: "incremental",
        mailboxes: { INBOX: { uidValidity: "41", lastUid: -1 } },
      }),
    ).toBeNull();
    expect(
      validateImapEmailCursor({
        phase: "bootstrap",
        mailboxes: {},
        activeMailbox: {
          path: "INBOX",
          uidValidity: "41",
          highWaterUid: 20,
          afterUid: 21,
        },
      }),
    ).toBeNull();
  });

  it("records an automated sender without letting it create a person", async () => {
    const notice = message(1, "2026-08-02T09:00:00.000Z", "Your receipt", "Thanks for your order.");
    notice.envelope.from = [{ name: "Receipts", address: "notifications@example.com" }];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [notice] },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    const result = await source.sync(null);

    expect(result.documents[0]?.metadata.people).toEqual([
      {
        role: "sender",
        name: "Receipts",
        emails: ["notifications@example.com"],
        allowPersonCreation: false,
      },
      { role: "recipient", name: "Recipient", emails: ["recipient@example.org"] },
    ]);
  });

  it("fails closed when the persisted cursor exceeds the mailbox high-water UID", async () => {
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      {},
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    await expect(
      source.sync({
        phase: "incremental",
        mailboxes: { INBOX: { uidValidity: "41", lastUid: 5 } },
      }),
    ).rejects.toThrow("cursor exceeds mailbox high-water UID");
  });

  it("fails closed when mailbox UIDNEXT is invalid", async () => {
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: Number.NaN } },
      {},
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    await expect(source.sync(null)).rejects.toThrow("invalid UIDNEXT");
  });

  it("fails closed when SEARCH returns duplicate UIDs", async () => {
    const row = message(1, "2026-08-01T09:00:00.000Z", "Duplicate search", "Body");
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [row] },
    );
    client.search = () => Promise.resolve([1, 1]);
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    await expect(source.sync(null)).rejects.toThrow("duplicate UID");
  });

  it("caps snapshot UID scanning even when every message predates the cutoff", async () => {
    const uids = Array.from({ length: 250_000 }, (_, index) => index + 1);
    const mailboxes: ImapMailbox[] = ["A", "B", "C"].map((path) => ({
      path,
      flags: new Set(),
    }));
    const states = Object.fromEntries(
      mailboxes.map((mailbox) => [mailbox.path, { uidValidity: "41", uidNext: 250_001 }]),
    );
    const client = new FakeImapClient(mailboxes, states, {});
    client.search = () => Promise.resolve(uids);
    client.fetchMetadata = (page) =>
      Promise.resolve(page.map((uid) => ({ uid, date: new Date("2026-01-01T00:00:00.000Z") })));
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
      "2026-08-01T00:00:00.000Z",
    );
    const cursor = {
      phase: "incremental" as const,
      mailboxes: {
        A: { uidValidity: "41", lastUid: 250_000 },
        B: { uidValidity: "41", lastUid: 250_000 },
        C: { uidValidity: "41", lastUid: 250_000 },
      },
    };

    const first = await source.sync(cursor);
    const second = await source.sync(first.cursor);

    await expect(source.sync(second.cursor)).rejects.toThrow("safe scanned-UID limit");
  });

  it("fails closed when a server returns an unsafe UID enumeration", async () => {
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 300_000 } },
      {},
    );
    client.search = () => Promise.resolve(Array.from({ length: 250_001 }, (_, index) => index + 1));
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    await expect(source.sync(null)).rejects.toThrow("safe UID limit");
  });

  it("closes a connection that finishes after disposal", async () => {
    let releaseConnect: () => void = () => {};
    const connectGate = new Promise<void>((resolve) => {
      releaseConnect = resolve;
    });
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 52 } },
      {
        INBOX: Array.from({ length: 51 }, (_, index) =>
          message(index + 1, "2026-08-01T09:00:00.000Z", `Message ${index + 1}`, "Body"),
        ),
      },
    );
    client.connect = () => {
      client.connectCalls += 1;
      return connectGate;
    };
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    const sync = source.sync(null);
    await vi.waitFor(() => expect(client.connectCalls).toBe(1));
    const disposal = source.dispose();
    releaseConnect();

    await disposal;
    await expect(sync).rejects.toThrow("lifecycle changed");
    expect(client.closeCalls).toBe(1);
  });

  it("does not connect when the collector already aborted the run", async () => {
    const client = new FakeImapClient([], {}, {});
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    await expect(source.sync(null, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(client.connectCalls).toBe(0);
  });

  it("rejects an overlapping tick while a page is still in flight", async () => {
    let releaseList: (mailboxes: ImapMailbox[]) => void = () => {};
    const listGate = new Promise<ImapMailbox[]>((resolve) => {
      releaseList = resolve;
    });
    const client = new FakeImapClient([], {}, {});
    client.list = () => listGate;
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    const first = source.sync(null);
    await vi.waitFor(() => expect(client.connectCalls).toBe(1));

    await expect(source.sync(null)).rejects.toThrow("already in progress");

    releaseList([]);
    await expect(first).resolves.toMatchObject({ documents: [], hasMore: false });
  });

  it("uses the stable external id as thread id when RFC thread headers are absent", async () => {
    const row = message(1, "2026-08-01T09:00:00.000Z", "Standalone", "Body");
    row.envelope.messageId = undefined;
    row.envelope.inReplyTo = undefined;
    row.references = undefined;
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [row] },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    const result = await source.sync(null);

    expect(result.documents[0].metadata.extra?.threadId).toBe("SU5CT1g:41:1");
  });

  it("fails the page when the server duplicates a fetched UID", async () => {
    const row = message(1, "2026-08-01T09:00:00.000Z", "Duplicate", "Body");
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [row] },
    );
    client.fetch = () => Promise.resolve([row, row]);
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    await expect(source.sync(null)).rejects.toThrow("duplicate fetched UID");
  });

  it("fails the page when a message has no trustworthy timestamp", async () => {
    const row = message(1, "2026-08-01T09:00:00.000Z", "Missing date", "Body");
    row.internalDate = undefined;
    row.envelope.date = undefined;
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [row] },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    await expect(source.sync(null)).rejects.toThrow("no valid date");
    expect(client.closeCalls).toBe(1);
  });

  it("applies the exact cutoff to the final snapshot despite day-granular SINCE", async () => {
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 3 } },
      {
        INBOX: [
          message(1, "2026-08-01T09:00:00.000Z", "Before cutoff", "Old body"),
          message(2, "2026-08-01T13:00:00.000Z", "After cutoff", "Recent body"),
        ],
      },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
      "2026-08-01T12:00:00.000Z",
    );

    const result = await source.sync(null);

    expect(result.documents.map((doc) => doc.title)).toEqual(["After cutoff"]);
    expect(result.presentExternalIds).toEqual(["SU5CT1g:41:2"]);
  });

  it("waits for an in-flight retained connection close during disposal", async () => {
    vi.useFakeTimers();
    try {
      let releaseClose: () => void = () => {};
      const closeGate = new Promise<void>((resolve) => {
        releaseClose = resolve;
      });
      const client = new FakeImapClient(
        [{ path: "INBOX", flags: new Set() }],
        { INBOX: { uidValidity: "41", uidNext: 52 } },
        {
          INBOX: Array.from({ length: 51 }, (_, index) =>
            message(index + 1, "2026-08-01T09:00:00.000Z", `Message ${index + 1}`, "Body"),
          ),
        },
      );
      client.close = () => {
        client.closeCalls += 1;
        return closeGate;
      };
      const source = new ImapEmailSource(
        "imap:account@example.com",
        "imap:account@example.com",
        () => client,
      );
      await source.sync(null);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(client.closeCalls).toBe(1);

      let disposed = false;
      const disposal = source.dispose().then(() => {
        disposed = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(disposed).toBe(false);

      releaseClose();
      await disposal;
      expect(client.closeCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes a retained page-chain connection when the gateway does not continue", async () => {
    vi.useFakeTimers();
    try {
      const client = new FakeImapClient(
        [{ path: "INBOX", flags: new Set() }],
        { INBOX: { uidValidity: "41", uidNext: 52 } },
        {
          INBOX: Array.from({ length: 51 }, (_, index) =>
            message(index + 1, "2026-08-01T09:00:00.000Z", `Message ${index + 1}`, "Body"),
          ),
        },
      );
      const source = new ImapEmailSource(
        "imap:account@example.com",
        "imap:account@example.com",
        () => client,
      );

      const first = await source.sync(null);
      expect(first.hasMore).toBe(true);
      expect(client.closeCalls).toBe(0);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(client.closeCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("checkpoints a bounded bootstrap page before continuing", async () => {
    const rows = Array.from({ length: 51 }, (_, index) =>
      message(
        index + 1,
        `2026-08-${String((index % 19) + 1).padStart(2, "0")}T09:00:00.000Z`,
        `Message ${index + 1}`,
        `Body ${index + 1}`,
      ),
    );
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 52 } },
      { INBOX: rows },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
      "2026-08-01T00:00:00.000Z",
    );

    const first = await source.sync(null);

    expect(first.documents).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    expect(first.frontier).toBeUndefined();
    expect(first.presentExternalIds).toBeUndefined();
    expect(client.fetched[0]).toHaveLength(50);
    expect(client.connectCalls).toBe(1);
    expect(client.closeCalls).toBe(0);
    // A provider could have already pruned older mail under its own
    // retention policy before this account was ever connected; IMAP gives no
    // signal that happened, so bootstrap can never vouch for full coverage.
    expect(first.progress).toMatchObject({ phase: "bootstrap", coverage: "unknown" });

    const second = await source.sync(first.cursor);

    expect(second.documents.map((doc) => doc.title)).toEqual(["Message 51"]);
    expect(second.hasMore).toBe(false);
    expect(second.frontier).toEqual({ cycleStartedAt: first.cursor.cycle?.startedAt });
    expect(second.presentExternalIds).toHaveLength(51);
    expect(client.connectCalls).toBe(1);
    expect(client.closeCalls).toBe(1);
    expect(second.cursor).toEqual({
      phase: "incremental",
      mailboxes: { INBOX: { uidValidity: "41", lastUid: 51 } },
      lastCycleStartedAt: expect.any(String),
    });
    // Steady-state incremental sync is just as unable to detect server-side
    // pruning as bootstrap, so the same uncertainty carries forward.
    expect(second.progress).toMatchObject({ phase: "incremental", coverage: "unknown" });

    // A cycle that finds nothing new has asked every mailbox all the same.
    const quiet = await source.sync(second.cursor);
    expect(quiet.documents).toEqual([]);
    expect(quiet.frontier).toEqual({
      cycleStartedAt: expect.any(String),
      vouchedThrough: second.frontier?.cycleStartedAt,
    });
  });

  it("does not vouch for a message moved behind the reader until it is stored", async () => {
    const states = {
      Projects: { uidValidity: "41", uidNext: 1 },
      INBOX: { uidValidity: "41", uidNext: 1 },
    };
    const messages: Record<string, ImapMessage[]> = {};
    const client = new FakeImapClient(
      [
        { path: "Projects", flags: new Set() },
        { path: "INBOX", flags: new Set() },
      ],
      states,
      messages,
    );
    const source = new ImapEmailSource("imap:fixture", "imap:fixture", () => client);
    const first = await source.sync(null);
    // It arrived in INBOX before this cycle and leaves it once Projects was read.
    messages.Projects = [message(1, "2026-08-01T09:00:00.000Z", "Moved", "Body")];
    states.Projects = { uidValidity: "41", uidNext: 2 };
    const missed = await source.sync(first.cursor);
    expect([...first.documents, ...missed.documents]).toEqual([]);
    expect(missed.frontier?.vouchedThrough).toBeUndefined();

    const found = await source.sync(missed.cursor);
    expect(found.documents.map((doc) => doc.title)).toEqual(["Moved"]);
    const last = await source.sync(found.cursor);
    expect(last.frontier?.vouchedThrough).toBe(missed.frontier?.cycleStartedAt);
  });

  it("dates a resumed cycle from its recorded start, and not at all without one", async () => {
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 1 } },
      {},
    );
    const source = new ImapEmailSource("imap:fixture", "imap:fixture", () => client);
    const midway = {
      phase: "incremental" as const,
      mailboxes: {},
      pendingMailboxPaths: ["INBOX"],
      lastCycleStartedAt: "2026-08-01T08:00:00.000Z",
    };
    const startedAt = "2026-08-01T09:00:00.000Z";
    expect((await source.sync({ ...midway, cycle: { startedAt } })).frontier).toEqual({
      cycleStartedAt: startedAt,
      vouchedThrough: midway.lastCycleStartedAt,
    });
    const undated = await source.sync(midway);
    expect(undated.frontier).toEqual({ upstreamRead: false });
    expect(undated.cursor.lastCycleStartedAt).toBeUndefined();
  });

  it("recovers when a mailbox is renamed during a paged bootstrap", async () => {
    const mailboxes: ImapMailbox[] = [{ path: "INBOX", flags: new Set() }];
    const states: Record<string, ImapMailboxState> = {
      INBOX: { uidValidity: "41", uidNext: 52 },
    };
    const messages: Record<string, ImapMessage[]> = {
      INBOX: Array.from({ length: 51 }, (_, index) =>
        message(index + 1, "2026-08-01T09:00:00.000Z", `Before rename ${index + 1}`, "Body"),
      ),
    };
    const client = new FakeImapClient(mailboxes, states, messages);
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );
    const first = await source.sync(null);
    expect(first.hasMore).toBe(true);

    mailboxes.splice(0, 1, { path: "Archive", flags: new Set() });
    states.Archive = { uidValidity: "41", uidNext: 2 };
    messages.Archive = [message(1, "2026-08-02T09:00:00.000Z", "Renamed mailbox", "Renamed body")];

    const second = await source.sync(first.cursor);

    expect(second.documents.map((doc) => doc.title)).toEqual(["Renamed mailbox"]);
    expect(second.hasMore).toBe(false);
    expect(second.cursor).toEqual({
      phase: "incremental",
      mailboxes: { Archive: { uidValidity: "41", lastUid: 1 } },
      lastCycleStartedAt: expect.any(String),
    });
    expect(second.presentExternalIds).toEqual(["QXJjaGl2ZQ:41:1"]);
  });

  it("an empty LIST never authorizes deleting the account's messages", async () => {
    const mailboxes: ImapMailbox[] = [];
    const client = new FakeImapClient(mailboxes, { INBOX: { uidValidity: "41", uidNext: 1 } }, {});
    const source = new ImapEmailSource("imap:fixture", "imap:fixture", () => client);
    let cursor: ImapEmailCursor = {
      phase: "incremental" as const,
      mailboxes: { INBOX: { uidValidity: "41", lastUid: 12 } },
    };
    for (let cycle = 0; cycle < 3; cycle++) {
      const result = await source.sync(cursor);
      expect(result.presentExternalIds).toBeUndefined();
      expect(result.presentClaims).toBeUndefined();
      expect(result.issues).toEqual([expect.objectContaining({ code: "snapshot-withheld" })]);
      expect(result.deletedExternalIds).toEqual([]);
      expect(result.documents).toEqual([]);
      expect(result.hasMore).toBe(false);
      cursor = result.cursor;
    }
    expect(client.opened).toEqual([]);
    mailboxes.push({ path: "INBOX", flags: new Set() });
    const recovered = await source.sync(cursor);
    expect(recovered.presentExternalIds).toEqual([]);
    expect(recovered.issues).toEqual([]);
  });

  it("a successful nonempty LIST prunes removed mailbox state and reconciles its documents", async () => {
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [message(1, "2026-08-01T09:00:00.000Z", "Kept message", "Body")] },
    );
    const source = new ImapEmailSource("imap:fixture", "imap:fixture", () => client);
    let cursor: ImapEmailCursor = {
      phase: "incremental" as const,
      mailboxes: {
        INBOX: { uidValidity: "41", lastUid: 1 },
        Archive: { uidValidity: "42", lastUid: 10 },
      },
    };
    for (let cycle = 0; cycle < 3; cycle++) {
      const result = await source.sync(cursor);
      expect(result.cursor.mailboxes).toEqual({ INBOX: { uidValidity: "41", lastUid: 1 } });
      expect(result.presentExternalIds).toEqual(["SU5CT1g:41:1"]);
      expect(result.issues).toEqual([]);
      expect(client.opened).not.toContain("Archive");
      cursor = result.cursor;
    }
  });

  it("finds every renumbered mailbox in one pass and asserts nothing until they settle", async () => {
    const client = new FakeImapClient(
      [
        { path: "Archive", flags: new Set() },
        { path: "INBOX", flags: new Set() },
      ],
      {
        Archive: { uidValidity: "99", uidNext: 2 },
        INBOX: { uidValidity: "42", uidNext: 2 },
      },
      {
        Archive: [message(1, "2026-08-02T09:00:00.000Z", "Reset archive", "Body")],
        INBOX: [message(1, "2026-08-02T10:00:00.000Z", "Pending inbox", "Body")],
      },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    const first = await source.sync({
      phase: "bootstrap",
      // Both mailboxes are on the cursor at a UIDVALIDITY neither still has, so
      // both move. One pass has to find both: aborting at the first would
      // re-queue one per cycle, and an account whose server renumbered
      // everything would settle one mailbox at a time.
      mailboxes: {
        Archive: { uidValidity: "41", lastUid: 5 },
        INBOX: { uidValidity: "40", lastUid: 5 },
      },
      pendingMailboxPaths: [],
    });

    expect(first.hasMore).toBe(true);
    // Archive was renumbered, so nothing this cycle holds for it names anything
    // that still exists — Archive goes back to bootstrap and the cycle asserts
    // nothing at all. Not even a claim for INBOX: this page says there is more,
    // and an assertion about what exists is only valid on a page that ends the
    // enumeration it describes.
    expect(first.presentExternalIds).toBeUndefined();
    expect(first.presentClaims).toBeUndefined();
    expect(first.frontier).toBeUndefined();
    expect(first.cursor).toEqual({
      phase: "bootstrap",
      mailboxes: {},
      pendingMailboxPaths: ["Archive", "INBOX"],
    });

    // Both re-bootstrap, one mailbox per call, and the cycle settles.
    let page = await source.sync(first.cursor);
    const titles = [...page.documents.map((doc) => doc.title)];
    const partitions = [...page.documents.map((doc) => doc.partitionKey)];
    for (let i = 0; i < 5 && page.hasMore; i++) {
      page = await source.sync(page.cursor);
      titles.push(...page.documents.map((doc) => doc.title));
      partitions.push(...page.documents.map((doc) => doc.partitionKey));
    }

    expect(page.hasMore).toBe(false);
    expect(titles.sort()).toEqual(["Pending inbox", "Reset archive"]);
    expect(page.cursor.mailboxes).toEqual({
      Archive: { uidValidity: "99", lastUid: 1 },
      INBOX: { uidValidity: "42", lastUid: 1 },
    });
    // Settled: every mailbox read, so the account-wide form is published.
    expect(page.presentExternalIds?.slice().sort()).toEqual(["QXJjaGl2ZQ:99:1", "SU5CT1g:42:1"]);
    // Every message says which mailbox it is in.
    expect(partitions.sort()).toEqual(["Archive", "INBOX"]);
  });

  it("the snapshot ceiling counts the whole account, not one mailbox at a time", async () => {
    // The ceiling bounds the single `presentExternalIds` array this source
    // emits, so it has to count every mailbox already enumerated as well as the
    // one in hand. Counted per mailbox instead, an account of many small
    // mailboxes would sail past it and the guard would never fire.
    const client = new FakeImapClient(
      [
        { path: "INBOX", flags: new Set() },
        { path: "Archive", flags: new Set() },
      ],
      {
        INBOX: { uidValidity: "42", uidNext: 3 },
        Archive: { uidValidity: "43", uidNext: 3 },
      },
      {
        INBOX: [
          message(1, "2026-08-02T10:00:00.000Z", "One", "Body"),
          message(2, "2026-08-02T10:01:00.000Z", "Two", "Body"),
        ],
        Archive: [
          message(1, "2026-08-02T09:00:00.000Z", "Three", "Body"),
          message(2, "2026-08-02T09:01:00.000Z", "Four", "Body"),
        ],
      },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
      undefined,
      // Three ids fit; the fourth is one mailbox past the first.
      { maxPresentIds: 3 },
    );

    let page = await source.sync(null);
    let error: unknown;
    for (let i = 0; i < 6 && page.hasMore; i++) {
      page = await source.sync(page.cursor).catch((err: unknown) => {
        error = err;
        return page;
      });
      if (error) break;
    }

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("safe snapshot limit (3)");
  });

  it("names every mailbox it could not vouch for, and why", async () => {
    // The mailbox would be withheld anyway — a partition nobody covered is one
    // nobody vouched for — so the only thing the explicit record buys is the
    // reason, and the only place the reason surfaces is the operator's log. An
    // unread mailbox that reads as "not read this cycle" when the truth is
    // "renumbered, and being re-bootstrapped right now" is the difference
    // between a line worth acting on and a line worth ignoring.
    const client = new FakeImapClient(
      [
        { path: "Archive", flags: new Set() },
        { path: "INBOX", flags: new Set() },
      ],
      {
        Archive: { uidValidity: "99", uidNext: 2 },
        INBOX: { uidValidity: "42", uidNext: 2 },
      },
      {
        Archive: [message(1, "2026-08-02T09:00:00.000Z", "Reset archive", "Body")],
        INBOX: [message(1, "2026-08-02T10:00:00.000Z", "Pending inbox", "Body")],
      },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
    );

    setLogLevel(LogLevel.INFO);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await source.sync({
        phase: "bootstrap",
        mailboxes: { Archive: { uidValidity: "41", lastUid: 5 } },
        pendingMailboxPaths: ["INBOX"],
      });
      const lines = warn.mock.calls.flat().join(" ");
      expect(lines).toContain("Archive");
      expect(lines).toContain("UIDVALIDITY moved");
    } finally {
      warn.mockRestore();
      setLogLevel(LogLevel.WARN);
    }
  });

  it("fetches only newer UIDs and reboots when UIDVALIDITY changes", async () => {
    const incrementalClient = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 4 } },
      {
        INBOX: [
          message(1, "2026-08-01T09:00:00.000Z", "First", "First body"),
          message(3, "2026-08-03T09:00:00.000Z", "Third", "Third body"),
        ],
      },
    );
    const resetClient = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "99", uidNext: 2 } },
      { INBOX: [message(1, "2026-08-04T09:00:00.000Z", "After reset", "Reset body")] },
    );
    let client = incrementalClient;
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
      "2026-08-01T00:00:00.000Z",
    );

    const incremental = await source.sync({
      phase: "incremental",
      mailboxes: { INBOX: { uidValidity: "41", lastUid: 2 } },
    });

    expect(incremental.documents.map((doc) => doc.title)).toEqual(["Third"]);
    expect(incrementalClient.fetched).toEqual([[3]]);
    expect(incremental.presentExternalIds).toEqual(["SU5CT1g:41:1", "SU5CT1g:41:3"]);

    client = resetClient;
    const reset = await source.sync(incremental.cursor);

    expect(reset.documents.map((doc) => doc.title)).toEqual(["After reset"]);
    expect(resetClient.fetched).toEqual([[1]]);
    expect(reset.cursor).toEqual({
      phase: "incremental",
      mailboxes: { INBOX: { uidValidity: "99", lastUid: 1 } },
      lastCycleStartedAt: expect.any(String),
    });
    expect(reset.presentExternalIds).toEqual(["SU5CT1g:99:1"]);
  });

  it("bootstraps recent email from selectable non-junk mailboxes", async () => {
    const client = new FakeImapClient(
      [
        { path: "INBOX", flags: new Set() },
        { path: "Drafts", flags: new Set(), specialUse: "\\Drafts" },
        { path: "Junk", flags: new Set(), specialUse: "\\Junk" },
        { path: "Trash", flags: new Set(), specialUse: "\\Trash" },
      ],
      {
        INBOX: { uidValidity: "41", uidNext: 4 },
        Drafts: { uidValidity: "42", uidNext: 1 },
        Junk: { uidValidity: "43", uidNext: 1 },
        Trash: { uidValidity: "44", uidNext: 1 },
      },
      {
        INBOX: [
          message(1, "2026-06-01T09:00:00.000Z", "Old planning note", "Old body"),
          message(2, "2026-08-02T09:00:00.000Z", "Budget review", "Review Q4 budget."),
          message(3, "2026-08-03T10:30:00.000Z", "Workshop", "Meet in the workshop room."),
        ],
      },
    );
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
      "2026-08-01T00:00:00.000Z",
    );

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(2);
    expect(result.documents.map((doc) => doc.title)).toEqual(["Budget review", "Workshop"]);
    expect(result.documents[0]).toMatchObject({
      sourceId: "imap:account@example.com",
      providerId: "imap:account@example.com",
      externalId: "SU5CT1g:41:2",
      sourceCreatedAt: "2026-08-02T09:00:00.000Z",
      metadata: {
        documentType: "email",
        people: [
          { role: "sender", name: "Sender", emails: ["sender@example.com"] },
          { role: "recipient", name: "Recipient", emails: ["recipient@example.org"] },
        ],
        extra: {
          mailbox: "INBOX",
          uid: 2,
          uidValidity: "41",
          threadId: "<message-1@example.com>",
          references: ["<message-1@example.com>"],
        },
      },
    });
    expect(result.documents[0].content).toContain("Review Q4 budget.");
    expect(result.presentExternalIds).toEqual(["SU5CT1g:41:2", "SU5CT1g:41:3"]);
    expect(result.cursor).toEqual({
      phase: "incremental",
      mailboxes: { INBOX: { uidValidity: "41", lastUid: 3 } },
      lastCycleStartedAt: expect.any(String),
    });
    expect(client.opened).not.toContain("Drafts");
    expect(client.opened).not.toContain("Junk");
    expect(client.opened).not.toContain("Trash");
  });

  it("derives mail markers and relevance from headers", async () => {
    const bulk = message(2, "2026-08-02T09:00:00.000Z", "Sale", "Deals inside.");
    bulk.listUnsubscribe = "<https://example.com/unsubscribe>";
    bulk.precedence = "bulk";
    bulk.autoSubmitted = "Auto-Generated";
    const automated = message(3, "2026-08-03T09:00:00.000Z", "Build failed", "See run 12.");
    automated.envelope.from = [{ name: "CI", address: "noreply@example.com" }];
    const declined = message(4, "2026-08-04T09:00:00.000Z", "Reply", "Human reply.");
    declined.autoSubmitted = "No (sent by a human)";
    const listed = message(5, "2026-08-05T09:00:00.000Z", "Digest", "This week on the list.");
    listed.precedence = "List";
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 6 } },
      {
        INBOX: [
          message(1, "2026-08-01T09:00:00.000Z", "Plan", "Plain body."),
          bulk,
          automated,
          declined,
          listed,
        ],
      },
    );
    const source = new ImapEmailSource("imap:a@example.com", "imap:a@example.com", () => client);

    const docs = (await source.sync(null)).documents;

    expect(docs[0].metadata).toMatchObject({ relevanceScore: 0.5 });
    expect(docs[0].metadata.bulkMail).toBeUndefined();
    expect(docs[0].metadata.automatedSender).toBeUndefined();
    // 0.5 - 0.25 (List-Unsubscribe) - 0.15 (Precedence: bulk) - 0.3 (Auto-Submitted), clamped.
    expect(docs[1].metadata).toMatchObject({
      relevanceScore: 0,
      bulkMail: true,
      automatedSender: true,
    });
    // A no-reply local part marks the sender automated without any header.
    expect(docs[2].metadata).toMatchObject({ relevanceScore: 0.5, automatedSender: true });
    expect(docs[2].metadata.bulkMail).toBeUndefined();
    // RFC 3834 `Auto-Submitted: no` is an explicit human assertion — any
    // casing, with or without a trailing comment — and costs no relevance.
    expect(docs[3].metadata.automatedSender).toBeUndefined();
    expect(docs[3].metadata.relevanceScore).toBe(0.5);
    // `Precedence: List` (any casing) alone costs exactly its own penalty.
    expect(docs[4].metadata.relevanceScore).toBeCloseTo(0.35);
    expect(docs[4].metadata.bulkMail).toBeUndefined();
    expect(docs[4].metadata.automatedSender).toBeUndefined();
  });

  it("boosts mail in the sent mailbox", async () => {
    const client = new FakeImapClient(
      [{ path: "Sent", flags: new Set(), specialUse: "\\Sent" }],
      { Sent: { uidValidity: "51", uidNext: 2 } },
      { Sent: [message(1, "2026-08-02T09:00:00.000Z", "Outbound", "Wrote this myself.")] },
    );
    const source = new ImapEmailSource("imap:a@example.com", "imap:a@example.com", () => client);

    const docs = (await source.sync(null)).documents;

    expect(docs[0].metadata.relevanceScore).toBeCloseTo(0.9);
  });

  it("promotes schema.org dates from an HTML body", async () => {
    const html =
      `<html><body><script type="application/ld+json">` +
      JSON.stringify({
        "@type": "FlightReservation",
        reservationFor: { "@type": "Flight", departureTime: "2026-10-02T06:00:00Z" },
      }) +
      `</script><script type="application/ld+json">` +
      JSON.stringify({ "@type": "Invoice", paymentDueDate: "2026-09-20" }) +
      `</script><p>Your booking</p></body></html>`;
    const booking = message(1, "2026-08-02T09:00:00.000Z", "Booking", "");
    delete booking.text;
    booking.html = html;
    // A multipart/alternative message: the plain part is the body, but the
    // HTML sibling the client also downloads still gets scanned for markup.
    const alternative = message(3, "2026-08-04T09:00:00.000Z", "Itinerary", "Plain itinerary.");
    alternative.html = html;
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 4 } },
      {
        INBOX: [
          booking,
          message(2, "2026-08-03T09:00:00.000Z", "Plain", "No markup."),
          alternative,
        ],
      },
    );
    const source = new ImapEmailSource("imap:a@example.com", "imap:a@example.com", () => client);

    const docs = (await source.sync(null)).documents;

    expect(docs[0].metadata).toMatchObject({
      scheduledAt: "2026-10-02T06:00:00Z",
      dueAt: "2026-09-20",
    });
    expect(docs[1].metadata.scheduledAt).toBeUndefined();
    expect(docs[1].metadata.dueAt).toBeUndefined();
    expect(docs[2].metadata).toMatchObject({
      scheduledAt: "2026-10-02T06:00:00Z",
      dueAt: "2026-09-20",
    });
    expect(docs[2].content).toContain("Plain itinerary.");
  });

  const attachmentOptions = () => ({
    attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
    extractAttachment: vi.fn(() =>
      Promise.resolve({ text: "Q4 budget: contact david.lin@example.org", truncated: false }),
    ),
  });

  it("extracts eligible attachments into child documents and markers", async () => {
    const mail = message(1, "2026-08-02T09:00:00.000Z", "Budget", "Numbers attached.");
    mail.attachments = [
      { part: "2", filename: "budget.pdf", mimeType: "application/pdf", size: 2048 },
      { part: "3", filename: "tool.exe", mimeType: "application/x-msdownload", size: 100 },
      { part: "4", filename: "huge.pdf", mimeType: "application/pdf", size: 500_000_000 },
      { part: "5", filename: "nosize.pdf", mimeType: "application/pdf", size: null },
    ];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    client.attachmentData["1:2"] = new TextEncoder().encode("pdf-bytes");
    const options = attachmentOptions();
    const source = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => client,
      undefined,
      options,
    );

    const result = await source.sync(null);
    const [email, child, ...rest] = result.documents;

    expect(rest).toHaveLength(0);
    expect(options.extractAttachment).toHaveBeenCalledTimes(1);
    // Child contract: derived stable id under /att/, parent linkage, inherited
    // correspondents plus its own extracted mention.
    const stableId = deriveAttachmentStableId("budget.pdf", 2048, "application/pdf");
    expect(child.externalId).toBe(`${email.externalId}/att/${stableId}`);
    expect(child.metadata.documentType).toBe("attachment");
    expect(child.title).toBe("budget.pdf");
    expect((child.metadata.extra as Record<string, unknown>).parentExternalId).toBe(
      email.externalId,
    );
    expect(child.metadata.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "sender" }),
        expect.objectContaining({ role: "recipient" }),
        expect.objectContaining({ role: "mentioned", emails: ["david.lin@example.org"] }),
      ]),
    );
    // Parent carries markers for all four parts, with skip reasons.
    expect(email.content).toContain("**Attachments:**");
    const infos = (email.metadata.extra as Record<string, unknown>).attachments as Array<
      Record<string, unknown>
    >;
    expect(infos.map((i) => [i.filename, i.extracted, i.reason])).toEqual(
      expect.arrayContaining([
        ["budget.pdf", true, undefined],
        ["tool.exe", false, "type-excluded"],
        ["huge.pdf", false, "too-large"],
        ["nosize.pdf", false, "size-unknown"],
      ]),
    );
    // The snapshot names the child so the sweep can never delete it.
    expect(result.presentExternalIds).toContain(`${email.externalId}/att/${stableId}`);
    // Skipped parts have no child documents and no snapshot ids.
    expect(result.presentExternalIds?.filter((id) => id.includes("/att/"))).toHaveLength(1);
  });

  it("records a marker instead of a child when extraction fails, and fails the page on transient errors", async () => {
    const mail = message(1, "2026-08-02T09:00:00.000Z", "Scan", "See attachment.");
    mail.attachments = [{ part: "2", filename: "scan.pdf", mimeType: "application/pdf", size: 10 }];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    client.attachmentData["1:2"] = new TextEncoder().encode("bytes");
    const source = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => client,
      undefined,
      {
        attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
        extractAttachment: () => Promise.resolve(null),
      },
    );

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(1);
    const infos = (result.documents[0].metadata.extra as Record<string, unknown>)
      .attachments as Array<Record<string, unknown>>;
    expect(infos[0]).toMatchObject({ extracted: false, reason: "extraction-failed" });
    // The failed extraction is still named by the snapshot — naming a missing
    // document is harmless; failing to name a stored one deletes it.
    expect(result.presentExternalIds?.some((id) => id.includes("/att/"))).toBe(true);

    // A non-transient download error becomes a marker; a transient one fails the page.
    const flaky = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    flaky.fetchAttachment = () =>
      Promise.reject(new SyncError("network", "IMAP server is unreachable"));
    const flakySource = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => flaky,
      undefined,
      attachmentOptions(),
    );
    await expect(flakySource.sync(null)).rejects.toThrow("unreachable");

    const broken = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    broken.fetchAttachment = () => Promise.reject(new Error("part vanished"));
    const brokenSource = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => broken,
      undefined,
      attachmentOptions(),
    );
    const brokenResult = await brokenSource.sync(null);
    const brokenInfos = (brokenResult.documents[0].metadata.extra as Record<string, unknown>)
      .attachments as Array<Record<string, unknown>>;
    expect(brokenInfos[0]).toMatchObject({ extracted: false, reason: "download-failed" });
    expect(brokenResult.documents).toHaveLength(1);
  });

  it("keeps a cutoff-boundary message a day-granular server SINCE would drop", async () => {
    // INTERNALDATE 31 Jul 23:00 -05:00 — the instant (2026-08-01T04:00Z) is
    // past the cutoff, but the stored calendar day is 31 Jul. A server that
    // compares SINCE by that day excludes the message when the cutoff is
    // passed verbatim; on the snapshot path that exclusion is a deletion
    // order for a message the page loop ingested. The widened SINCE keeps
    // it, and the exact instant filter runs client-side.
    const boundary = message(1, "2026-08-01T04:00:00.000Z", "Boundary", "On the line.");
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [boundary] },
    );
    const serverOffsetMs = -5 * 3_600_000;
    const localDay = (d: Date) => Math.floor((d.getTime() + serverOffsetMs) / 86_400_000);
    const sinceDay = (d: Date) => Math.floor(d.getTime() / 86_400_000);
    client.search = (query) => {
      let rows = [boundary];
      if (query.since) {
        const since = query.since;
        rows = rows.filter((row) => localDay(row.internalDate!) >= sinceDay(since));
      }
      return Promise.resolve(rows.map((row) => row.uid));
    };
    const source = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => client,
      "2026-08-01T00:00:00.000Z",
    );

    const result = await source.sync(null);

    expect(result.documents.map((d) => d.title)).toEqual(["Boundary"]);
    expect(result.presentExternalIds).toEqual([result.documents[0].externalId]);
  });

  it("applies the cutoff to attachment children in page and snapshot alike", async () => {
    const oldMail = message(1, "2026-06-01T09:00:00.000Z", "Old", "Ancient.");
    oldMail.attachments = [
      { part: "2", filename: "old.pdf", mimeType: "application/pdf", size: 100 },
    ];
    const newMail = message(2, "2026-08-02T09:00:00.000Z", "New", "Fresh.");
    newMail.attachments = [
      { part: "2", filename: "new.pdf", mimeType: "application/pdf", size: 200 },
    ];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 3 } },
      { INBOX: [oldMail, newMail] },
    );
    client.attachmentData["2:2"] = new TextEncoder().encode("bytes");
    const source = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => client,
      "2026-08-01T00:00:00.000Z",
      attachmentOptions(),
    );

    const result = await source.sync(null);

    // Only the post-cutoff message and its child exist and are named.
    expect(result.documents.map((d) => d.title)).toEqual(["New", "new.pdf"]);
    const childId = `${result.documents[0].externalId}/att/${deriveAttachmentStableId("new.pdf", 200, "application/pdf")}`;
    expect(result.documents[1].externalId).toBe(childId);
    expect(result.presentExternalIds).toContain(childId);
    expect(result.presentExternalIds?.some((id) => id.includes("old"))).toBe(false);
    expect(result.presentExternalIds?.filter((id) => id.includes("/att/"))).toEqual([childId]);
  });

  it("recovers generic MIME types from the filename with page/snapshot id parity", async () => {
    const mail = message(1, "2026-08-02T09:00:00.000Z", "Scan", "See attachment.");
    mail.attachments = [
      { part: "2", filename: "report.pdf", mimeType: "application/octet-stream", size: 64 },
    ];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    client.attachmentData["1:2"] = new TextEncoder().encode("bytes");
    const options = attachmentOptions();
    const source = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => client,
      undefined,
      options,
    );

    const result = await source.sync(null);
    const [email, child] = result.documents;

    // The recovered type feeds extraction, the stable id, and the snapshot.
    expect(options.extractAttachment).toHaveBeenCalledWith(
      expect.anything(),
      "application/pdf",
      expect.anything(),
    );
    expect(child.externalId).toBe(
      `${email.externalId}/att/${deriveAttachmentStableId("report.pdf", 64, "application/pdf")}`,
    );
    expect(result.presentExternalIds).toContain(child.externalId);
  });

  it("plumbs the configured size and text limits into download and extraction", async () => {
    const mail = message(1, "2026-08-02T09:00:00.000Z", "Note", "Attached.");
    mail.attachments = [{ part: "2", filename: "note.txt", mimeType: "text/plain", size: 64 }];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    client.attachmentData["1:2"] = new TextEncoder().encode("note");
    const extractAttachment = vi.fn(() => Promise.resolve({ text: "note", truncated: false }));
    const source = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => client,
      undefined,
      {
        attachmentConfig: resolveAttachmentConfig({
          attachmentMaxSizeBytes: 4096,
          attachmentMaxTextLength: 77,
          extractAttachments: true,
        }),
        extractAttachment,
      },
    );

    await source.sync(null);

    expect(client.attachmentFetches).toEqual([{ uid: 1, part: "2", maxBytes: 4096 }]);
    expect(extractAttachment).toHaveBeenCalledWith(expect.anything(), "text/plain", {
      maxTextLength: 77,
    });
  });

  it("records a no-text extraction as a marker, never an empty child", async () => {
    const mail = message(1, "2026-08-02T09:00:00.000Z", "Photo", "See photo.");
    mail.attachments = [{ part: "2", filename: "photo.png", mimeType: "image/png", size: 64 }];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    client.attachmentData["1:2"] = new TextEncoder().encode("png");
    const source = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => client,
      undefined,
      {
        attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
        extractAttachment: () =>
          Promise.resolve({ text: "", truncated: false, noText: true as const }),
      },
    );

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(1);
    const infos = (result.documents[0].metadata.extra as Record<string, unknown>)
      .attachments as Array<Record<string, unknown>>;
    expect(infos[0]).toMatchObject({ extracted: false, reason: "no-text" });
    // Still named: the enumeration is a superset of what exists.
    expect(result.presentExternalIds?.some((id) => id.includes("/att/"))).toBe(true);
  });

  describe("a resync limited to pictures or PDFs", () => {
    const signal = new AbortController().signal;
    const photo = { part: "2", filename: "photo.jpg", mimeType: "image/jpeg", size: 90_000 };
    const lease = { part: "3", filename: "lease.pdf", mimeType: "application/pdf", size: 5_000 };
    const mail = (uid: number, attachments?: ImapAttachmentPart[]) => ({
      ...message(uid, "2026-08-02T09:00:00.000Z", `Mail ${uid}`, "Hello."),
      ...(attachments ? { attachments } : {}),
    });

    function account(mailboxes: Record<string, ImapMessage[]>) {
      const client = new FakeImapClient(
        Object.keys(mailboxes).map((path) => ({ path, flags: new Set<string>() })),
        Object.fromEntries(
          Object.entries(mailboxes).map(([path, rows]) => [
            path,
            { uidValidity: "41", uidNext: Math.max(0, ...rows.map((row) => row.uid)) + 1 },
          ]),
        ),
        mailboxes,
      );
      for (const rows of Object.values(mailboxes)) {
        for (const row of rows) {
          for (const part of row.attachments ?? [])
            client.attachmentData[`${row.uid}:${part.part}`] = new Uint8Array([row.uid]);
        }
      }
      return client;
    }
    function sourceOf(
      client: FakeImapClient,
      pictures?: SourcePictures,
      extractAttachment: AttachmentExtractFn = vi.fn(),
    ) {
      return new ImapEmailSource(
        "imap:a@example.com",
        "imap:a@example.com",
        () => client,
        undefined,
        {
          attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
          extractAttachment,
          pictures,
        },
      );
    }
    async function drain(source: ImapEmailSource, content: "pictures" | "pdfs") {
      const documents: DocumentInput[] = [];
      let cursor = null;
      for (let i = 0; i < 20; i++) {
        const page = await source.syncContent(cursor, { content, signal });
        documents.push(...page.documents);
        cursor = JSON.parse(JSON.stringify(page.cursor));
        if (!page.hasMore) return documents;
      }
      throw new Error("the pass never ended");
    }

    it("fetches only messages holding a picture and downloads only the picture", async () => {
      const client = account({ INBOX: [mail(1), mail(2, [photo, lease]), mail(3, [lease])] });
      const noText = () => Promise.resolve({ text: "", truncated: false, noText: true as const });
      const ordinary = await sourceOf(client, fakePictures(), noText).sync(null);
      const child = ordinary.documents.find((doc) => doc.title === "photo.jpg")!;
      client.fetched.length = 0;
      client.attachmentFetches.length = 0;

      const extract = vi.fn();
      const pictures = fakePictures();
      const source = sourceOf(client, pictures, extract);
      const page = await source.syncContent(null, { content: "pictures", signal });
      expect(client.fetched).toEqual([[2]]);
      expect(client.attachmentFetches.map(({ uid, part }) => [uid, part])).toEqual([[2, "2"]]);
      expect(extract).not.toHaveBeenCalled();
      expect(pictures.considered.map((p) => p.read)).toEqual(["failed"]);
      expect(page.documents).toEqual([child]);
      expect(page).toMatchObject({ hasMore: false, seen: 1, failed: 0 });

      // What an ordinary sync lists as present covers what the pass added.
      const later = await sourceOf(client).sync(ordinary.cursor);
      expect(later.presentExternalIds).toContain(child.externalId);
    });

    it("reads PDFs alone, and counts one that vanished without returning anything", async () => {
      const client = account({ INBOX: [mail(1, [photo, lease]), mail(2, [lease])] });
      delete client.attachmentData["2:3"];
      const extract = vi.fn(async () => ({ text: "Invented lease", truncated: false }));
      const page = await sourceOf(client, fakePictures(), extract).syncContent(null, {
        content: "pdfs",
        signal,
      });
      expect(client.attachmentFetches.map(({ uid, part }) => [uid, part])).toEqual([
        [1, "3"],
        [2, "3"],
      ]);
      expect(page.documents.map((doc) => doc.content)).toEqual(["Invented lease"]);
      expect(page).toMatchObject({ seen: 2, failed: 1 });
    });

    it("walks every mailbox, newest first, each page by a new process", async () => {
      const inbox = Array.from({ length: 70 }, (_, i) => mail(i + 1, [photo]));
      const client = account({ INBOX: inbox, Archive: [], Work: [mail(9, [photo])] });
      const first = await sourceOf(client, fakePictures()).syncContent(
        { path: "INBOX" },
        { content: "pictures", signal },
      );
      expect(client.fetched[0]![0]).toBe(21);
      expect(first.cursor).toEqual({ path: "INBOX", uidValidity: "41", beforeUid: 21 });

      const documents: DocumentInput[] = [];
      let cursor = null;
      for (let hasMore = true; hasMore;) {
        const page = await sourceOf(client, fakePictures()).syncContent(cursor, {
          content: "pictures",
          signal,
        });
        documents.push(...page.documents);
        cursor = page.cursor;
        hasMore = page.hasMore;
      }
      expect(new Set(documents.map((doc) => doc.externalId)).size).toBe(71);
      expect(documents).toHaveLength(71);
    });

    it("starts a renumbered mailbox again and ends when its mailboxes are gone", async () => {
      const client = account({ INBOX: [mail(1, [photo]), mail(2, [photo])] });
      const again = await sourceOf(client, fakePictures()).syncContent(
        { path: "INBOX", uidValidity: "40", beforeUid: 2 },
        { content: "pictures", signal },
      );
      expect(again.documents).toHaveLength(2);
      const gone = await sourceOf(client, fakePictures()).syncContent(
        { path: "Zebra" },
        { content: "pictures", signal },
      );
      expect(gone).toMatchObject({ documents: [], hasMore: false });
    });

    it("does not connect when copies are switched off", async () => {
      const client = account({ INBOX: [mail(1, [photo])] });
      expect(await drain(sourceOf(client), "pictures")).toEqual([]);
      expect(client.connectCalls).toBe(0);
    });
  });

  describe("pictures no text was read from", () => {
    const mailWithPicture = (uid: number) => {
      const mail = message(uid, "2026-08-02T09:00:00.000Z", `Photo ${uid}`, "See photo.");
      mail.attachments = [
        { part: "2", filename: "photo.png", mimeType: "image/png", size: 90_000 },
      ];
      return mail;
    };
    function pictureSource(extractAttachment: AttachmentExtractFn, pictures?: SourcePictures) {
      const messages = [mailWithPicture(1)];
      const state = { uidValidity: "41", uidNext: 2 };
      const client = new FakeImapClient(
        [{ path: "INBOX", flags: new Set() }],
        { INBOX: state },
        { INBOX: messages },
      );
      client.attachmentData["1:2"] = new Uint8Array([1, 2, 3]);
      client.attachmentData["2:2"] = new Uint8Array([4, 5, 6]);
      const source = new ImapEmailSource(
        "imap:a@example.com",
        "imap:a@example.com",
        () => client,
        undefined,
        {
          attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
          extractAttachment,
          pictures,
        },
      );
      const deliver = () => {
        messages.push(mailWithPicture(2));
        state.uidNext = 3;
      };
      return { source, deliver };
    }
    const noText = () => Promise.resolve({ text: "", truncated: false, noText: true as const });
    const noExtractor = () =>
      Promise.resolve({ text: "", truncated: false, noExtractor: true as const });

    it.each([
      ["OCR found none", noText, "no-text", "no-text"],
      ["no OCR is configured", noExtractor, "failed", "extraction-failed"],
      ["the read failed", () => Promise.resolve(null), "failed", "extraction-failed"],
    ])("become documents saying what they are when %s", async (_name, extract, read, reason) => {
      const pictures = fakePictures();
      const { source, deliver } = pictureSource(extract, pictures);
      const first = await source.sync(null);
      const [email, child] = first.documents;
      expect(first.documents).toHaveLength(2);
      expect(child!.externalId.startsWith(`${email!.externalId}/att/`)).toBe(true);
      expect(child!.content).toMatch(/^Picture attached to "Photo 1"/u);
      expect(first.presentExternalIds).toContain(child!.externalId);
      expect(email!.metadata.extra?.attachments).toEqual([
        expect.objectContaining({ extracted: false, reason, attachmentId: expect.any(String) }),
      ]);
      expect(pictures.considered).toEqual([
        expect.objectContaining({ externalId: child!.externalId, read }),
      ]);

      deliver();
      const second = await source.sync(first.cursor);
      expect(second.documents.map((d) => d.title)).toEqual(["Photo 2", "photo.png"]);
      expect(second.presentExternalIds).toContain(child!.externalId);
    });

    it("stay markers when the host turns them down or keeps no small copies", async () => {
      for (const pictures of [fakePictures(() => false), undefined]) {
        const { source } = pictureSource(noText, pictures);
        const result = await source.sync(null);
        expect(result.documents).toHaveLength(1);
        const [marker] = result.documents[0]!.metadata.extra?.attachments as Array<
          Record<string, unknown>
        >;
        expect(marker).toMatchObject({ extracted: false, reason: "no-text" });
        expect(marker!.attachmentId).toBeUndefined();
      }
    });
  });

  it("stays on the cheap snapshot path when extraction is off despite an extractor", async () => {
    const mail = message(1, "2026-08-02T09:00:00.000Z", "Budget", "Numbers attached.");
    mail.attachments = [
      { part: "2", filename: "budget.pdf", mimeType: "application/pdf", size: 2048 },
    ];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    const extractAttachment = vi.fn();
    const source = new ImapEmailSource(
      "imap:a@example.com",
      "imap:a@example.com",
      () => client,
      undefined,
      {
        attachmentConfig: resolveAttachmentConfig({ extractAttachments: false }),
        extractAttachment,
      },
    );

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(1);
    expect(extractAttachment).not.toHaveBeenCalled();
    expect(client.attachmentFetches).toEqual([]);
    // No cutoff, no attachments: the snapshot never pays for metadata pages.
    expect(client.metadataOpts).toEqual([]);
    expect(result.presentExternalIds?.every((id) => !id.includes("/att/"))).toBe(true);
  });

  it("leaves attachments untouched when extraction is disabled", async () => {
    const mail = message(1, "2026-08-02T09:00:00.000Z", "Budget", "Numbers attached.");
    mail.attachments = [
      { part: "2", filename: "budget.pdf", mimeType: "application/pdf", size: 2048 },
    ];
    const client = new FakeImapClient(
      [{ path: "INBOX", flags: new Set() }],
      { INBOX: { uidValidity: "41", uidNext: 2 } },
      { INBOX: [mail] },
    );
    const source = new ImapEmailSource("imap:a@example.com", "imap:a@example.com", () => client);

    const result = await source.sync(null);

    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].content).not.toContain("**Attachments:**");
    expect(
      (result.documents[0].metadata.extra as Record<string, unknown>).attachments,
    ).toBeUndefined();
    expect(result.presentExternalIds?.every((id) => !id.includes("/att/"))).toBe(true);
  });
});

describe("an IMAP message too long for one document", () => {
  const ID = "SU5CT1g:41:1";
  const DATE = "2026-08-02T09:00:00.000Z";
  const HEADER =
    "**From:** Sender <sender@example.com>\n" +
    "**To:** Recipient <recipient@example.org>\n" +
    `**Date:** ${DATE}\n---\n`;

  function account(
    rows: ImapMessage[],
    options?: ConstructorParameters<typeof ImapEmailSource>[4],
    cutoff?: string,
  ) {
    const inbox = [...rows];
    const state = { uidValidity: "41", uidNext: Math.max(0, ...rows.map((row) => row.uid)) + 1 };
    const states = { INBOX: state };
    const client = new FakeImapClient([{ path: "INBOX", flags: new Set() }], states, {
      INBOX: inbox,
    });
    const source = new ImapEmailSource(
      "imap:account@example.com",
      "imap:account@example.com",
      () => client,
      cutoff,
      options,
    );
    return { client, source, inbox, state };
  }

  /** The body text a part's content carries, after its heading. */
  function bodyOf(content: string): string {
    return content.slice(content.indexOf("\n---\n") + "\n---\n".length);
  }

  it("downloads text up to a ceiling far above what one document carries", async () => {
    const { client, source } = account([message(1, DATE, "Report", "Short.")]);
    await source.sync(null);
    expect(client.fetchLimits).toEqual([MAX_BODY_FETCH_BYTES]);
    expect(MAX_BODY_FETCH_BYTES).toBeGreaterThanOrEqual(MAX_BODY_CHARS * 16);
  });

  it("renders a body within the limit exactly as one document, with no cursor entry", async () => {
    for (const length of [0, 1, MAX_BODY_CHARS - 1, MAX_BODY_CHARS]) {
      const body = "x".repeat(length);
      const { source } = account([message(1, DATE, "Report", body)]);
      const result = await source.sync(null);
      expect(result.documents).toHaveLength(1);
      const [doc] = result.documents;
      expect(doc!.externalId).toBe(ID);
      expect(doc!.title).toBe("Report");
      expect(doc!.content).toBe(`# Report\n${HEADER}${body}`.replace(/\n$/, ""));
      expect(doc!.contentHash).toBe(computeContentHash(doc!.content));
      expect(doc!.continuation).toEqual({ of: ID, part: 1, parts: 1 });
      expect(result.presentExternalIds).toEqual([ID]);
      expect(result.cursor).toEqual({
        phase: "incremental",
        mailboxes: { INBOX: { uidValidity: "41", lastUid: 1 } },
        lastCycleStartedAt: expect.any(String),
      });
      expect(result.issues).toEqual([]);
    }
  });

  it("continues a body one character over the limit in a second document", async () => {
    const { source } = account([message(1, DATE, "Report", "x".repeat(MAX_BODY_CHARS + 1))]);
    const result = await source.sync(null);
    expect(result.documents.map((doc) => doc.externalId)).toEqual([ID, `${ID}#part-2`]);
    expect(result.documents.map((doc) => doc.title)).toEqual(["Report", "Report (part 2 of 2)"]);
    expect(result.documents[1]!.content).toBe(`# Report (part 2 of 2)\n${HEADER}x`);
    expect(result.documents.map((doc) => doc.continuation)).toEqual([
      { of: ID, part: 1, parts: 2 },
      { of: ID, part: 2, parts: 2 },
    ]);
    expect(result.presentExternalIds).toEqual([ID, `${ID}#part-2`]);
    expect(result.cursor.largeMessages).toEqual({ [ID]: { parts: 2 } });
    expect(validateImapEmailCursor(result.cursor)).toEqual(result.cursor);
  });

  it("indexes a multi-megabyte body whole, every part a complete document", async () => {
    const line = "Line of the export with figures 1234567890 and words.";
    const body = Array.from(
      { length: Math.ceil((3 * 1024 * 1024) / (line.length + 1)) },
      () => line,
    ).join("\n");
    const { source } = account([message(1, DATE, "Export", body)]);
    const result = await source.sync(null);
    const docs = result.documents;
    expect(docs.length).toBe(Math.ceil(body.length / MAX_BODY_CHARS));
    expect(docs.map((doc) => bodyOf(doc.content)).join("\n")).toBe(body);
    docs.forEach((doc, index) => {
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(doc.continuation?.parts).toBe(docs.length);
      expect(doc.contentHash).toBe(computeContentHash(doc.content));
      expect(bodyOf(doc.content).endsWith("words.")).toBe(true);
      expect(doc.partitionKey).toBe("INBOX");
      expect(doc.metadata.people).toEqual(docs[0]!.metadata.people);
      expect(doc.metadata.extra).toMatchObject({ mailbox: "INBOX", uid: 1, truncated: false });
      expect(doc.title).toBe(
        index === 0 ? "Export" : `Export (part ${index + 1} of ${docs.length})`,
      );
    });
    expect(result.presentExternalIds).toEqual(docs.map((doc) => doc.externalId));
  });

  it("loses nothing of a body with no break, or with astral characters on the cut", async () => {
    for (let lead = 0; lead < 4; lead += 1) {
      const body = `${"a".repeat(MAX_BODY_CHARS - 3 + lead)}${"😀".repeat(6)}${"b".repeat(MAX_BODY_CHARS)}`;
      const { source } = account([message(1, DATE, "Report", body)]);
      const result = await source.sync(null);
      const bodies = result.documents.map((doc) => bodyOf(doc.content));
      expect(bodies.join("")).toBe(body);
      for (const piece of bodies) {
        expect(/[\ud800-\udbff]$/.test(piece)).toBe(false);
        expect(/^[\udc00-\udfff]/.test(piece)).toBe(false);
      }
    }
  });

  it("splits CJK, right-to-left and repeated paragraphs whole, and names every part", async () => {
    for (const { body, mark } of scriptBodies(MAX_BODY_CHARS)) {
      const { source } = account([message(1, DATE, "Report", body)]);
      const result = await source.sync(null);
      expectWholeScript(result.documents, ID, body, mark);
      expect(result.presentExternalIds).toEqual(result.documents.map((doc) => doc.externalId));
      expect(result.cursor.largeMessages).toEqual({ [ID]: { parts: result.documents.length } });
    }
  });

  it("puts attachments on the first part and names parts and children in the snapshot", async () => {
    const mail = message(1, DATE, "Report", "y".repeat(MAX_BODY_CHARS * 2 + 5));
    mail.attachments = [{ part: "2", filename: "figures.txt", mimeType: "text/plain", size: 7 }];
    const { client, source } = account([mail], {
      attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
      extractAttachment: () => Promise.resolve({ text: "Figures", truncated: false }),
    });
    client.attachmentData["1:2"] = new TextEncoder().encode("Figures");
    const result = await source.sync(null);
    const emails = result.documents.filter((doc) => doc.metadata.documentType === "email");
    const children = result.documents.filter((doc) => doc.metadata.documentType === "attachment");
    expect(emails.map((doc) => doc.externalId)).toEqual([ID, `${ID}#part-2`, `${ID}#part-3`]);
    expect(emails[0]!.content).toContain("figures.txt");
    expect(emails[0]!.metadata.extra?.attachments).toHaveLength(1);
    for (const later of emails.slice(1)) {
      expect(later.content).not.toContain("figures.txt");
      expect(later.metadata.extra?.attachments).toBeUndefined();
    }
    expect(children).toHaveLength(1);
    expect(children[0]!.metadata.extra?.parentExternalId).toBe(ID);
    expect([...(result.presentExternalIds ?? [])].sort()).toEqual(
      result.documents.map((doc) => doc.externalId).sort(),
    );
  });

  it("continues a long attachment text in further children and names them on later cycles", async () => {
    const text = "f".repeat(ATTACHMENT_PART_CHARS * 2 + 3);
    const mail = message(1, DATE, "Report", "See the export.");
    mail.attachments = [
      { part: "2", filename: "export.txt", mimeType: "text/plain", size: 64 },
      { part: "3", filename: "short.txt", mimeType: "text/plain", size: 5 },
    ];
    const { client, source } = account([mail], {
      attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
      extractAttachment: (data) =>
        Promise.resolve({ text: new TextDecoder().decode(data), truncated: false }),
    });
    client.attachmentData["1:2"] = new TextEncoder().encode(text);
    client.attachmentData["1:3"] = new TextEncoder().encode("Short");
    const first = await source.sync(null);

    const longId = deriveAttachmentStableId("export.txt", 64, "text/plain");
    const shortId = deriveAttachmentStableId("short.txt", 5, "text/plain");
    const base = `${ID}/att/${longId}`;
    const children = first.documents.filter((doc) => doc.metadata.documentType === "attachment");
    expect(children.map((doc) => doc.externalId)).toEqual([
      base,
      `${base}#part-2`,
      `${base}#part-3`,
      `${ID}/att/${shortId}`,
    ]);
    expect(
      children
        .slice(0, 3)
        .map((doc) => doc.content)
        .join(""),
    ).toBe(text);
    expect(first.cursor.largeMessages).toEqual({ [ID]: { attachmentParts: { [longId]: 3 } } });
    const expected = [ID, ...children.map((doc) => doc.externalId)].sort();
    expect([...(first.presentExternalIds ?? [])].sort()).toEqual(expected);

    // The cursor is all that survives to the next cycle, as JSON.
    const stored = JSON.parse(JSON.stringify(first.cursor)) as ImapEmailCursor;
    expect(validateImapEmailCursor(stored)).toEqual(first.cursor);
    const second = await source.sync(stored);
    expect(second.documents).toEqual([]);
    expect([...(second.presentExternalIds ?? [])].sort()).toEqual(expected);
    expect(second.cursor.largeMessages).toEqual(first.cursor.largeMessages);
  });

  it("rejects a cursor whose record of long attachments is malformed, and keeps a sound one", () => {
    const base = { phase: "incremental", mailboxes: {} };
    for (const attachmentParts of [[], "x", { a: 1 }, { a: 2.5 }, { a: "2" }, { a: 1001 }]) {
      expect(
        validateImapEmailCursor({ ...base, largeMessages: { m: { attachmentParts } } }),
      ).toBeNull();
    }
    const sound = {
      ...base,
      largeMessages: { m: { parts: 2, attachmentParts: { a: 2, b: 1000 } } },
    };
    expect(validateImapEmailCursor(sound)).toEqual(sound);
  });

  it("keeps naming the parts on later cycles that read nothing, on both snapshot paths", async () => {
    const rows = [
      message(1, DATE, "Report", "z".repeat(MAX_BODY_CHARS * 2 + 1)),
      message(2, DATE, "Note", "Short."),
    ];
    for (const cutoff of [undefined, "2026-08-01T00:00:00.000Z"]) {
      const { client, source } = account(rows, undefined, cutoff);
      const first = await source.sync(null);
      const expected = [ID, `${ID}#part-2`, `${ID}#part-3`, "SU5CT1g:41:2"];
      expect(first.presentExternalIds).toEqual(expected);
      // The cursor is all that survives to the next cycle, as JSON.
      const stored = JSON.parse(JSON.stringify(first.cursor)) as ImapEmailCursor;
      expect(validateImapEmailCursor(stored)).toEqual(first.cursor);
      const second = await source.sync(stored);
      expect(second.documents).toEqual([]);
      expect(second.presentExternalIds).toEqual(expected);
      expect(second.cursor.largeMessages).toEqual({ [ID]: { parts: 3 } });
      expect(client.metadataOpts.length > 0).toBe(cutoff !== undefined);
    }
  });

  it("carries the record across the pages of one cycle", async () => {
    const rows = [message(1, DATE, "Report", "p".repeat(MAX_BODY_CHARS + 1))];
    for (let uid = 2; uid <= 60; uid += 1) rows.push(message(uid, DATE, `Note ${uid}`, "Short."));
    const { source } = account(rows);
    const first = await source.sync(null);
    expect(first.hasMore).toBe(true);
    expect(first.presentExternalIds).toBeUndefined();
    expect(first.cursor.largeMessages).toEqual({ [ID]: { parts: 2 } });
    const second = await source.sync(first.cursor);
    expect(second.hasMore).toBe(false);
    expect(second.presentExternalIds).toHaveLength(61);
    expect(second.presentExternalIds).toContain(`${ID}#part-2`);
    expect(second.cursor.largeMessages).toEqual({ [ID]: { parts: 2 } });
  });

  it("stops naming every part, and forgets the message, once it is expunged", async () => {
    const { source, inbox } = account([
      message(1, DATE, "Report", "q".repeat(MAX_BODY_CHARS + 1)),
      message(2, DATE, "Note", "Short."),
    ]);
    const first = await source.sync(null);
    expect(first.presentExternalIds).toContain(`${ID}#part-2`);
    inbox.splice(0, 1);
    const second = await source.sync(first.cursor);
    expect(second.presentExternalIds).toEqual(["SU5CT1g:41:2"]);
    expect(second.cursor.largeMessages).toBeUndefined();
  });

  it("forgets the old numbering and records the new one when the mailbox is renumbered", async () => {
    const { source, state } = account([message(1, DATE, "Report", "r".repeat(MAX_BODY_CHARS + 1))]);
    const first = await source.sync(null);
    state.uidValidity = "77";
    let cursor = first.cursor;
    let result = await source.sync(cursor);
    for (let page = 0; result.hasMore && page < 5; page += 1) {
      cursor = result.cursor;
      result = await source.sync(cursor);
    }
    expect(result.hasMore).toBe(false);
    const renumbered = "SU5CT1g:77:1";
    expect(result.presentExternalIds).toEqual([renumbered, `${renumbered}#part-2`]);
    expect(result.cursor.largeMessages).toEqual({ [renumbered]: { parts: 2 } });
  });

  it("reports a message whose text reached the download ceiling, on every cycle", async () => {
    const cut = message(1, DATE, "Dump", "d".repeat(MAX_BODY_CHARS + 1));
    cut.truncated = true;
    const { source, inbox } = account([cut, message(2, DATE, "Note", "Short.")]);
    const first = await source.sync(null);
    expect(first.documents[0]!.metadata.extra?.truncated).toBe(true);
    expect(first.documents[1]!.metadata.extra?.truncated).toBe(true);
    expect(first.documents[2]!.metadata.extra?.truncated).toBe(false);
    expect(first.cursor.largeMessages).toEqual({ [ID]: { parts: 2, cut: true } });
    const issue = expect.objectContaining({
      code: "imap-oversized-message",
      scope: "item",
      count: 1,
      message: expect.stringContaining("8 MiB"),
    });
    expect(first.issues).toEqual([issue]);
    const second = await source.sync(first.cursor);
    expect(second.documents).toEqual([]);
    expect(second.issues).toEqual([issue]);
    inbox.splice(0, 1);
    const third = await source.sync(second.cursor);
    expect(third.issues).toEqual([]);
  });

  it("records a cut message that still fits one document", async () => {
    const cut = message(1, DATE, "Dump", "short but cut");
    cut.truncated = true;
    const { source } = account([cut]);
    const result = await source.sync(null);
    expect(result.presentExternalIds).toEqual([ID]);
    expect(result.cursor.largeMessages).toEqual({ [ID]: { cut: true } });
    expect(result.issues).toHaveLength(1);
  });

  it("rejects a cursor whose record of long messages is malformed", () => {
    const base = { phase: "incremental", mailboxes: {} };
    for (const largeMessages of [
      [],
      "x",
      { a: null },
      { a: { parts: 1 } },
      { a: { parts: 2.5 } },
      { a: { parts: 1001 } },
      { a: { parts: "2" } },
      { a: { cut: false } },
      { a: [] },
    ]) {
      expect(validateImapEmailCursor({ ...base, largeMessages })).toBeNull();
    }
    for (const largeMessages of [
      {},
      { a: {} },
      { a: { parts: 2 } },
      { a: { parts: 1000, cut: true } },
    ]) {
      expect(validateImapEmailCursor({ ...base, largeMessages })).toEqual({
        ...base,
        largeMessages,
      });
    }
  });
});

/**
 * Bodies several documents long in scripts whose cut points are not ASCII
 * spaces: CJK lines, right-to-left lines, and one paragraph with a joined
 * emoji repeated word for word. `mark` occurs only in the body.
 */
function scriptBodies(limit: number): Array<{ body: string; mark: string }> {
  const repeated = (line: string, separator: string): string =>
    Array.from(
      { length: Math.ceil((limit * 2.3) / (line.length + separator.length)) },
      () => line,
    ).join(separator);
  return [
    {
      body: repeated(
        "\u6f22\u5b57\u304b\u306a\u4ea4\u3058\u308a\u6587\u306e\u4e00\u884c\u3067\u3059\u3002",
        "\n",
      ),
      mark: "\u6f22",
    },
    {
      body: repeated(
        "\u0645\u0631\u062d\u0628\u0627 \u0628\u0627\u0644\u0639\u0627\u0644\u0645 \u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd",
        "\n",
      ),
      mark: "\u0645",
    },
    {
      body: repeated(
        "The same paragraph, word for word. \u{1F469}\u200D\u{1F469}\u200D\u{1F467}",
        "\n\n",
      ),
      mark: "\u{1F467}",
    },
  ];
}

/** How many times `mark` occurs in `text`. */
function occurrences(text: string, mark: string): number {
  return text.split(mark).length - 1;
}

/** Every part is sound, whole characters only, and together they hold every `mark` of `body`. */
function expectWholeScript(
  parts: readonly DocumentInput[],
  baseId: string,
  body: string,
  mark: string,
): void {
  expect(parts.length).toBeGreaterThan(2);
  parts.forEach((part, index) => {
    expect(part.continuation).toEqual({ of: baseId, part: index + 1, parts: parts.length });
    expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
    expect(part.content.isWellFormed()).toBe(true);
    expect(part.contentHash).toBe(computeContentHash(part.content));
  });
  expect(parts.reduce((total, part) => total + occurrences(part.content, mark), 0)).toBe(
    occurrences(body, mark),
  );
}
