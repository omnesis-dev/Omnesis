// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { describe, expect, test } from "vitest";
import { expectUnchangedUpstreamIsNoOp } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId, SyncError } from "@omnesis/types";
import { BeeperClient, OPEN_BEEPER_REMEDIATION, REAUTH_REMEDIATION } from "./client.js";
import { MemoryTokens } from "./credentials.js";
import { BeeperSource } from "./source.js";
import { decodeBeeperCursor } from "./state.js";
import {
  DAVID,
  FakeBeeper,
  INSTAGRAM_ACCOUNT,
  JAMIE,
  LINKEDIN_ACCOUNT,
  MATRIX_ACCOUNT,
  MAYA,
  OWNER,
  msg,
} from "./testing/fake-beeper.js";
import type { SyncOptions, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { BeeperCursor } from "./state.js";
import type { BeeperTuning } from "./types.js";

const NOW = Date.parse("2026-03-10T12:00:00.000Z");
const SOURCE_ID = SourceId("beeper:nova-beeper.example");

interface SourceOpts {
  tuning?: Partial<BeeperTuning>;
  historyDays?: number;
  dataCutoff?: string;
  account?: string;
  fetchImpl?: typeof fetch;
}

/** What a test drives: one network's source, or every network in turn. */
interface Syncer {
  sync(cursor: BeeperCursor | null, opts?: SyncOptions): Promise<SyncResult<BeeperCursor>>;
}

/**
 * A cursor walked by {@link Inbox}: the one cursor every network's source
 * shares (each keeps only its own entry under `accounts`), plus the networks
 * still to walk this cycle and what the walked ones reported.
 */
type InboxCursor = BeeperCursor & { inbox?: { queue: string[]; issues: SyncIssue[] } };

/**
 * Every network connected in the fake Beeper synced the way the collector
 * syncs them, one source each, walked one after another in a cycle, so a test
 * can assert across networks with a single cursor.
 */
class Inbox implements Syncer {
  private readonly sources = new Map<string, BeeperSource>();

  constructor(
    private readonly fake: FakeBeeper,
    private readonly make: (account: string) => BeeperSource,
  ) {}

  async sync(prior: BeeperCursor | null, opts?: SyncOptions): Promise<SyncResult<BeeperCursor>> {
    const cur: InboxCursor = structuredClone((prior as InboxCursor | null) ?? { v: 1 });
    const inbox = (cur.inbox ??= {
      queue: this.fake.accounts.filter((a) => a.status !== "disabled").map((a) => a.accountID),
      issues: [],
    });
    const account = inbox.queue[0];
    const { inbox: _, ...shared } = cur;
    const page = await this.source(account).sync(shared, opts);
    const next: InboxCursor = { ...page.cursor, inbox };
    if (page.hasMore) return { ...page, cursor: next };
    inbox.queue.shift();
    inbox.issues.push(...(page.issues ?? []));
    if (inbox.queue.length > 0) return { ...page, cursor: next, hasMore: true, issues: undefined };
    delete next.inbox;
    return { ...page, cursor: next, issues: inbox.issues };
  }

  private source(account: string): BeeperSource {
    let src = this.sources.get(account);
    if (!src) this.sources.set(account, (src = this.make(account)));
    return src;
  }
}

function source(fake: FakeBeeper, opts: SourceOpts = {}): { src: Syncer; token: string } {
  const token = fake.issueToken();
  const { fetchImpl = fake.fetch, account, ...rest } = opts;
  const make = (forAccount: string): BeeperSource =>
    new BeeperSource({
      client: new BeeperClient(new MemoryTokens({ accessToken: token }), { fetchImpl }),
      providerId: ProviderId("beeper:nova-beeper.example"),
      sourceId: SOURCE_ID,
      now: () => NOW,
      account: forAccount,
      ...rest,
    });
  return { src: account !== undefined ? make(account) : new Inbox(fake, make), token };
}

interface Cycle {
  docs: DocumentInput[];
  cursor: BeeperCursor;
  issues: SyncIssue[] | undefined;
  calls: number;
}

/** Run `sync()` until the source says the cycle is done. */
async function cycle(src: Syncer, start: BeeperCursor | null): Promise<Cycle> {
  const docs: DocumentInput[] = [];
  let cursor = start;
  for (let calls = 1; calls <= 500; calls++) {
    const page = await src.sync(cursor);
    docs.push(...page.documents);
    cursor = page.cursor;
    if (!page.hasMore) return { docs, cursor, issues: page.issues, calls };
  }
  throw new Error("the cycle never finished");
}

function populated(): FakeBeeper {
  const fake = new FakeBeeper();
  fake.addChat({
    id: "!li-maya:beeper.example",
    accountID: LINKEDIN_ACCOUNT.accountID,
    participants: [LINKEDIN_ACCOUNT.user, MAYA],
    messages: [
      msg(MAYA, "2026-03-07T09:00:00.000Z", "Are you free to talk this week?"),
      msg("self", "2026-03-07T09:30:00.000Z", "Thursday works."),
      msg(MAYA, "2026-03-08T08:00:00.000Z", "Thursday it is."),
    ],
  });
  fake.addChat({
    id: "!ig-jamie:beeper.example",
    accountID: INSTAGRAM_ACCOUNT.accountID,
    participants: [INSTAGRAM_ACCOUNT.user, JAMIE],
    messages: [msg(JAMIE, "2026-03-09T18:00:00.000Z", "Saw your post about the trail.")],
  });
  return fake;
}

/** Step the source until the cursor it hands back satisfies `ready`. */
async function advance(
  src: Syncer,
  start: BeeperCursor | null,
  ready: (cursor: BeeperCursor) => boolean,
): Promise<{ cursor: BeeperCursor; docs: DocumentInput[] }> {
  const docs: DocumentInput[] = [];
  let cursor = start;
  for (let i = 0; i < 200; i++) {
    const page = await src.sync(cursor);
    docs.push(...page.documents);
    cursor = page.cursor;
    if (ready(cursor)) return { cursor, docs };
    if (!page.hasMore) break;
  }
  throw new Error("the cursor never reached the wanted state");
}

/** A walk of `account` that has listed its chats and read none of them yet. */
const listed = (account: string) => (cursor: BeeperCursor) =>
  cursor.pass?.walk?.account === account && cursor.pass.walk.pending.length > 0;

const ids = (docs: DocumentInput[]): string[] => docs.map((d) => d.externalId).sort();

async function failure(run: Promise<unknown>): Promise<SyncError> {
  const err = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SyncError);
  return err as SyncError;
}

describe("Beeper sync: first cycle", () => {
  test("renders every chat's days across networks, each labelled with its network", async () => {
    const fake = populated();
    const { src } = source(fake);
    const result = await cycle(src, null);

    expect(ids(result.docs)).toEqual([
      "!ig-jamie:beeper.example:2026-03-09",
      "!li-maya:beeper.example:2026-03-07",
      "!li-maya:beeper.example:2026-03-08",
    ]);
    const linkedin = result.docs.filter((d) => d.metadata.extra?.network === "LinkedIn");
    expect(linkedin).toHaveLength(2);
    expect(linkedin.every((d) => d.metadata.tags?.[0] === "linkedin")).toBe(true);
    expect(linkedin.every((d) => d.metadata.extra?.bridgeType === "linkedin")).toBe(true);
    const instagram = result.docs.find((d) => d.metadata.extra?.network === "Instagram")!;
    expect(instagram.metadata.tags).toEqual(["instagram"]);

    // Each account keeps its own watermark.
    expect(result.cursor).toMatchObject({
      v: 1,
      accounts: {
        [LINKEDIN_ACCOUNT.accountID]: { watermark: Date.parse("2026-03-08T08:00:00.000Z") },
        [INSTAGRAM_ACCOUNT.accountID]: { watermark: Date.parse("2026-03-09T18:00:00.000Z") },
      },
    });
    expect(result.cursor.pass).toBeUndefined();
    expect(result.issues).toEqual([]);
  });

  test("never issues anything but a GET, and only to the read endpoints", async () => {
    const fake = populated();
    const { src } = source(fake);
    await cycle(src, null);
    expect(fake.writes()).toEqual([]);
    expect(new Set(fake.requests.map((r) => r.method))).toEqual(new Set(["GET"]));
    for (const request of fake.requests) {
      expect(request.path).toMatch(/^\/v1\/(accounts|chats(\/[^/]+(\/messages)?)?)$/);
    }
  });

  test("leaves out chats and days older than the history window", async () => {
    const fake = populated();
    fake.addChat({
      id: "!li-old:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      participants: [LINKEDIN_ACCOUNT.user, DAVID],
      messages: [msg(DAVID, "2025-11-01T10:00:00.000Z", "From last year.")],
    });
    fake.chats
      .get("!li-maya:beeper.example")!
      .messages.push(msg(MAYA, "2025-12-01T10:00:00.000Z", "An older note in the same chat."));
    const { src } = source(fake, { historyDays: 30 });
    const result = await cycle(src, null);
    expect(ids(result.docs)).toEqual([
      "!ig-jamie:beeper.example:2026-03-09",
      "!li-maya:beeper.example:2026-03-07",
      "!li-maya:beeper.example:2026-03-08",
    ]);
  });

  test("pages the chat list and a long chat without losing or repeating a day", async () => {
    const fake = new FakeBeeper();
    fake.messagePageSize = 3;
    for (let chat = 0; chat < 7; chat++) {
      fake.addChat({
        id: `!li-${chat}:beeper.example`,
        accountID: LINKEDIN_ACCOUNT.accountID,
        participants: [LINKEDIN_ACCOUNT.user, MAYA],
        messages: Array.from({ length: 8 }, (_, i) =>
          msg(MAYA, new Date(Date.UTC(2026, 2, 1 + chat, 8, i * 5)).toISOString(), `note ${i}`),
        ),
      });
    }
    const { src } = source(fake, { tuning: { listPageSize: 3, chatsPerCall: 2 } });
    const result = await cycle(src, null);
    expect(result.docs).toHaveLength(7);
    expect(new Set(ids(result.docs)).size).toBe(7);
    expect(result.docs.every((d) => d.metadata.extra?.messageCount === 8)).toBe(true);
    // The cursor in flight never queues more than one list page.
    expect(result.calls).toBeGreaterThan(7);
  });

  test("reads a merged chat through its member chats", async () => {
    const fake = populated();
    fake.addChat({
      id: "!merged-maya:beeper.example",
      accountID: MATRIX_ACCOUNT.accountID,
      participants: [OWNER, MAYA],
      messages: [],
      merge: ["!li-maya:beeper.example"],
    });
    const { src } = source(fake);
    const first = await cycle(src, null);
    expect(ids(first.docs)).toEqual([
      "!ig-jamie:beeper.example:2026-03-09",
      "!li-maya:beeper.example:2026-03-07",
      "!li-maya:beeper.example:2026-03-08",
    ]);
    const second = await cycle(src, first.cursor);
    expect(second.docs).toEqual([]);
  });

  test("honours the data cutoff", async () => {
    const fake = populated();
    const { src } = source(fake, { dataCutoff: "2026-03-08T00:00:00.000Z" });
    const result = await cycle(src, null);
    expect(ids(result.docs)).toEqual([
      "!ig-jamie:beeper.example:2026-03-09",
      "!li-maya:beeper.example:2026-03-08",
    ]);
  });
});

describe("Beeper sync: shapes a real Beeper sends", () => {
  test("the order of messages inside a page does not matter", async () => {
    const render = async (order: "ascending" | "descending") => {
      const fake = populated();
      fake.messagePageSize = 2;
      fake.messageOrder = order;
      const { src } = source(fake);
      return (await cycle(src, null)).docs.map((d) => `${d.externalId} ${d.contentHash}`).sort();
    };
    expect(await render("descending")).toEqual(await render("ascending"));
  });

  test("a message with no type is an ordinary message", async () => {
    const fake = new FakeBeeper();
    fake.addChat({
      id: "!li-maya:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      participants: [LINKEDIN_ACCOUNT.user, MAYA],
      messages: [
        msg(MAYA, "2026-03-08T08:00:00.000Z", "No type on the wire.", { type: undefined }),
        msg(MAYA, "2026-03-08T08:01:00.000Z", "", {
          type: undefined,
          attachments: [{ type: "img", fileName: "ridge.jpg" }],
        }),
      ],
    });
    const { src } = source(fake);
    const result = await cycle(src, null);
    expect(result.docs).toHaveLength(1);
    expect(result.docs[0].metadata.extra).toMatchObject({ messageCount: 2, attachmentCount: 1 });
    expect(result.docs[0].content).toContain("[image: ridge.jpg]");
    expect(result.issues).toEqual([]);
  });

  test("a chat id with no sigil and reserved characters is requested encoded and kept whole", async () => {
    const fake = new FakeBeeper();
    const id = "imsg##thread:0a1b2c3d4e5f/group?x=1";
    fake.addChat({
      id,
      accountID: INSTAGRAM_ACCOUNT.accountID,
      participants: [INSTAGRAM_ACCOUNT.user, JAMIE],
      messages: [msg(JAMIE, "2026-03-09T18:00:00.000Z", "Hello from an odd id.")],
    });
    const { src } = source(fake);
    const result = await cycle(src, null);
    expect(result.docs.map((d) => d.externalId)).toEqual([`${id}:2026-03-09`]);
    expect(result.docs[0].metadata.extra?.chatId).toBe(id);
    const reads = fake.requests.filter((r) => r.path.startsWith("/v1/chats/"));
    expect(reads.map((r) => decodeURIComponent(r.path))).toEqual([
      `/v1/chats/${id}`,
      `/v1/chats/${id}/messages`,
    ]);
    // Encoded as one path segment: no slash, question mark or hash of the id reaches the path.
    expect(reads.every((r) => r.path.split("/").length <= 5)).toBe(true);
    expect(reads.every((r) => !("x" in r.query))).toBe(true);
  });

  test("a chat that holds no message yields nothing and is not read again", async () => {
    const fake = populated();
    fake.addChat({
      id: "!li-empty:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      participants: [LINKEDIN_ACCOUNT.user, DAVID],
      messages: [],
      lastActivity: "2026-03-09T17:00:00.000Z",
    });
    const { src } = source(fake);
    const first = await cycle(src, null);
    expect(first.docs).toHaveLength(3);
    expect(first.issues).toEqual([]);
    const before = fake.requests.length;
    const second = await cycle(src, first.cursor);
    expect(second.docs).toEqual([]);
    expect(fake.requests.slice(before).map((r) => r.path)).toEqual(
      Array.from({ length: 3 }, () => ["/v1/accounts", "/v1/messages/search", "/v1/chats"]).flat(),
    );
  });

  test("every request refuses redirects", async () => {
    const fake = populated();
    const { src } = source(fake);
    await cycle(src, null);
    expect(fake.requests.length).toBeGreaterThan(4);
    expect(new Set(fake.requests.map((r) => r.redirect))).toEqual(new Set(["error"]));
  });
});

describe("Beeper sync: incremental", () => {
  test("a second cycle over an unchanged inbox emits nothing", async () => {
    const fake = populated();
    const { src } = source(fake);
    const first = await cycle(src, null);
    const before = fake.requests.length;
    const second = await cycle(src, first.cursor);
    expect(second.docs).toEqual([]);
    expect(second.cursor.accounts).toEqual(first.cursor.accounts);
    // Each network's source reads the accounts, searches its recent messages
    // and reads one page of its chat list: no chat is read again.
    expect(fake.requests.slice(before).map((r) => r.path)).toEqual(
      Array.from({ length: 3 }, () => ["/v1/accounts", "/v1/messages/search", "/v1/chats"]).flat(),
    );
  });

  test("a new message re-emits only its chat's day, whole", async () => {
    const fake = populated();
    const { src } = source(fake);
    const first = await cycle(src, null);
    fake.chats
      .get("!ig-jamie:beeper.example")!
      .messages.push(msg("self", "2026-03-09T19:00:00.000Z", "It was a good day out."));
    const second = await cycle(src, first.cursor);
    expect(ids(second.docs)).toEqual(["!ig-jamie:beeper.example:2026-03-09"]);
    expect(second.docs[0].metadata.extra).toMatchObject({
      messageCount: 2,
      direction: "sent",
      lastMessageFromSelf: true,
    });
    expect(second.cursor.accounts?.[INSTAGRAM_ACCOUNT.accountID]?.watermark).toBe(
      Date.parse("2026-03-09T19:00:00.000Z"),
    );
    // The other network's watermark has not moved.
    expect(second.cursor.accounts?.[LINKEDIN_ACCOUNT.accountID]).toEqual(
      first.cursor.accounts?.[LINKEDIN_ACCOUNT.accountID],
    );
  });

  test("a message delivered late, dated before the watermark, is still picked up", async () => {
    const fake = populated();
    const { src } = source(fake);
    const first = await cycle(src, null);
    // The bridge catches up on a chat whose activity lands behind the watermark.
    fake.addChat({
      id: "!li-david:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      participants: [LINKEDIN_ACCOUNT.user, DAVID],
      messages: [msg(DAVID, "2026-03-09T07:00:00.000Z", "Sent this morning, arrived tonight.")],
    });
    const second = await cycle(src, first.cursor);
    expect(ids(second.docs)).toEqual(["!li-david:beeper.example:2026-03-09"]);
    const third = await cycle(src, second.cursor);
    expect(third.docs).toEqual([]);
  });

  test("an absence in Beeper never deletes a document", async () => {
    const fake = populated();
    const { src } = source(fake);
    const first = await cycle(src, null);
    fake.chats.delete("!li-maya:beeper.example");
    const page = await src.sync(first.cursor);
    expect(page.deletedExternalIds).toEqual([]);
    expect(page.presentExternalIds).toBeUndefined();
    const second = await cycle(src, first.cursor);
    expect(second.docs).toEqual([]);
  });

  test("unchanged upstream is a no-op across repeated cycles", async () => {
    const fake = populated();
    const { src } = source(fake);
    await expectUnchangedUpstreamIsNoOp({
      initialCursor: null,
      async step(cursor) {
        const result = await cycle(src, cursor as BeeperCursor | null);
        return {
          records: result.docs.map((doc) => ({
            table: "documents",
            row: { externalId: doc.externalId, contentHash: doc.contentHash },
          })),
          cursor: result.cursor,
          hasMore: false,
        };
      },
      primaryKey: () => ["externalId"],
      settleSteps: 3,
    });
  });

  test("the cursor stays small however many chats a first sync reads", async () => {
    const fake = new FakeBeeper();
    for (let chat = 0; chat < 60; chat++) {
      fake.addChat({
        id: `!li-${chat}:beeper.example`,
        accountID: LINKEDIN_ACCOUNT.accountID,
        participants: [LINKEDIN_ACCOUNT.user, MAYA],
        messages: [msg(MAYA, new Date(Date.UTC(2026, 0, 1 + chat, 8)).toISOString(), "hello")],
      });
    }
    const { src } = source(fake, { tuning: { listPageSize: 20 } });
    const result = await cycle(src, null);
    expect(result.docs).toHaveLength(60);
    // Only the chats inside the late-arrival window are remembered.
    expect(Object.keys(result.cursor.accounts?.[LINKEDIN_ACCOUNT.accountID]?.recent ?? {})).toEqual(
      ["!li-59:beeper.example"],
    );
  });
});

describe("Beeper sync: one network is one source", () => {
  test("a source reads only its own network, and its siblings read theirs", async () => {
    const fake = populated();
    const linkedin = source(fake, { account: LINKEDIN_ACCOUNT.accountID }).src;
    const instagram = source(fake, { account: INSTAGRAM_ACCOUNT.accountID }).src;

    const first = await cycle(linkedin, null);
    expect(ids(first.docs)).toEqual([
      "!li-maya:beeper.example:2026-03-07",
      "!li-maya:beeper.example:2026-03-08",
    ]);
    expect(first.docs.every((d) => d.metadata.extra?.network === "LinkedIn")).toBe(true);
    expect(Object.keys(first.cursor.accounts ?? {})).toEqual([LINKEDIN_ACCOUNT.accountID]);
    const lists = fake.requests.filter((r) => r.path === "/v1/chats");
    expect(lists.map((r) => r.query.accountIDs)).toEqual([LINKEDIN_ACCOUNT.accountID]);

    expect(ids((await cycle(instagram, null)).docs)).toEqual([
      "!ig-jamie:beeper.example:2026-03-09",
    ]);

    // New activity on Instagram is nothing to the LinkedIn source.
    fake.chats
      .get("!ig-jamie:beeper.example")!
      .messages.push(msg("self", "2026-03-09T19:00:00.000Z", "Reply."));
    expect((await cycle(linkedin, first.cursor)).docs).toEqual([]);
  });

  test("a sibling network logged out in Beeper is not this source's issue", async () => {
    const fake = populated();
    fake.accounts = [
      MATRIX_ACCOUNT,
      LINKEDIN_ACCOUNT,
      { ...INSTAGRAM_ACCOUNT, status: "reconnect_required" },
    ];
    const linkedin = source(fake, { account: LINKEDIN_ACCOUNT.accountID }).src;
    expect((await cycle(linkedin, null)).issues).toEqual([]);
    const instagram = source(fake, { account: INSTAGRAM_ACCOUNT.accountID }).src;
    expect((await cycle(instagram, null)).issues).toEqual([
      expect.objectContaining({ code: "beeper-account-not-connected", subject: "Instagram" }),
    ]);
  });

  test("a network removed from Beeper stops the source with what to do, and deletes nothing", async () => {
    const fake = populated();
    const { src } = source(fake, { account: INSTAGRAM_ACCOUNT.accountID });
    const first = await cycle(src, null);
    fake.accounts = [MATRIX_ACCOUNT, LINKEDIN_ACCOUNT];
    const err = await failure(src.sync(first.cursor));
    // Nothing clears it but the owner: no retry loop, and no sign-in prompt.
    expect(err.kind).toBe("permission");
    expect(err.remediation?.summary).toMatch(/connect the network in beeper again/i);
  });
});

describe("Beeper sync: a cursor from an earlier build", () => {
  const legacy = (pass: Record<string, unknown>, accounts?: Record<string, unknown>) =>
    decodeBeeperCursor({ v: 1, ...(accounts ? { accounts } : {}), pass });

  test("a cycle that had its network still to walk walks it", async () => {
    const fake = populated();
    const { src } = source(fake, { account: INSTAGRAM_ACCOUNT.accountID });
    const cursor = legacy({ queue: [INSTAGRAM_ACCOUNT.accountID], skipped: 0, truncated: 0 });
    expect(cursor).not.toBeNull();
    const result = await cycle(src, cursor);
    expect(ids(result.docs)).toEqual(["!ig-jamie:beeper.example:2026-03-09"]);
    expect(result.cursor.pass).toBeUndefined();
    expect(result.cursor.accounts?.[INSTAGRAM_ACCOUNT.accountID]?.watermark).toBe(
      Date.parse("2026-03-09T18:00:00.000Z"),
    );
  });

  test("a cycle whose walk was done ends, keeping the watermark it stored", async () => {
    const fake = populated();
    const { src } = source(fake, { account: INSTAGRAM_ACCOUNT.accountID });
    const watermark = Date.parse("2026-03-09T18:00:00.000Z");
    const cursor = legacy(
      { queue: [], skipped: 0, truncated: 0 },
      { [INSTAGRAM_ACCOUNT.accountID]: { watermark, recent: {} } },
    );
    const page = await src.sync(cursor);
    expect(page.hasMore).toBe(false);
    expect(page.documents).toEqual([]);
    expect(page.cursor).toEqual({
      v: 1,
      accounts: { [INSTAGRAM_ACCOUNT.accountID]: { watermark, recent: {} } },
    });
  });
});

describe("Beeper sync: networks connected at different times", () => {
  const WHATSAPP = {
    accountID: "whatsapp",
    network: "WhatsApp",
    bridgeType: "whatsapp",
    user: { id: "@whatsapp_nova:beeper.example", fullName: "Nova", isSelf: true },
  };

  test("a network connected later is read from the start of its own history", async () => {
    const fake = populated();
    const { src } = source(fake);
    const first = await cycle(src, null);
    expect(first.docs).toHaveLength(3);

    // Months of older chats arrive with a network connected after the others
    // have synced: all of it is dated before every existing watermark.
    fake.accounts = [...fake.accounts, WHATSAPP];
    fake.addChat({
      id: "!wa-david:beeper.example",
      accountID: WHATSAPP.accountID,
      participants: [WHATSAPP.user, DAVID],
      messages: [
        msg(DAVID, "2025-09-01T10:00:00.000Z", "From last autumn."),
        msg(DAVID, "2026-01-15T10:00:00.000Z", "And from the winter."),
      ],
    });
    const second = await cycle(src, first.cursor);
    expect(ids(second.docs)).toEqual([
      "!wa-david:beeper.example:2025-09-01",
      "!wa-david:beeper.example:2026-01-15",
    ]);
    expect(second.docs.every((d) => d.metadata.extra?.network === "WhatsApp")).toBe(true);
    expect(second.cursor.accounts?.[WHATSAPP.accountID]?.watermark).toBe(
      Date.parse("2026-01-15T10:00:00.000Z"),
    );
    // The networks already synced are untouched, and nothing is read twice.
    expect(second.cursor.accounts?.[LINKEDIN_ACCOUNT.accountID]).toEqual(
      first.cursor.accounts?.[LINKEDIN_ACCOUNT.accountID],
    );
    expect((await cycle(src, second.cursor)).docs).toEqual([]);
  });

  test("an account still backfilling keeps its watermark, so older chats that arrive are read", async () => {
    const fake = new FakeBeeper();
    fake.accounts = [MATRIX_ACCOUNT, { ...LINKEDIN_ACCOUNT, status: "backfilling" }];
    fake.addChat({
      id: "!li-maya:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      participants: [LINKEDIN_ACCOUNT.user, MAYA],
      messages: [msg(MAYA, "2026-03-08T08:00:00.000Z", "The newest chat arrives first.")],
    });
    const { src } = source(fake);
    const first = await cycle(src, null);
    expect(first.docs).toHaveLength(1);
    expect(first.cursor.accounts?.[LINKEDIN_ACCOUNT.accountID]).toBeUndefined();

    // The backfill reaches an older chat, then finishes.
    fake.addChat({
      id: "!li-david:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      participants: [LINKEDIN_ACCOUNT.user, DAVID],
      messages: [msg(DAVID, "2025-12-01T10:00:00.000Z", "Backfilled a day later.")],
    });
    fake.accounts = [MATRIX_ACCOUNT, LINKEDIN_ACCOUNT];
    const second = await cycle(src, first.cursor);
    expect(ids(second.docs)).toContain("!li-david:beeper.example:2025-12-01");
    expect(second.cursor.accounts?.[LINKEDIN_ACCOUNT.accountID]?.watermark).toBe(
      Date.parse("2026-03-08T08:00:00.000Z"),
    );
    expect((await cycle(src, second.cursor)).docs).toEqual([]);
  });

  test("each account's chat list is asked for by account, and a stray chat is not taken on trust", async () => {
    const fake = populated();
    const { src } = source(fake);
    await cycle(src, null);
    const lists = fake.requests.filter((r) => r.path === "/v1/chats");
    expect(lists.map((r) => r.query.accountIDs)).toEqual([
      MATRIX_ACCOUNT.accountID,
      LINKEDIN_ACCOUNT.accountID,
      INSTAGRAM_ACCOUNT.accountID,
    ]);

    // A server that ignores the filter: every chat is still read exactly once.
    const loose = populated();
    const original = loose.fetch;
    const ignoring: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      url.searchParams.delete("accountIDs");
      return original(url.toString(), init);
    };
    const unfiltered = source(loose, { fetchImpl: ignoring }).src;
    const result = await cycle(unfiltered, null);
    expect(ids(result.docs)).toEqual([
      "!ig-jamie:beeper.example:2026-03-09",
      "!li-maya:beeper.example:2026-03-07",
      "!li-maya:beeper.example:2026-03-08",
    ]);
  });
});

describe("Beeper sync: errors", () => {
  test("Beeper closed is something to open, and the cycle resumes where it stopped", async () => {
    const fake = populated();
    const { src } = source(fake, { tuning: { chatsPerCall: 1 } });
    // LinkedIn is read; Instagram is listed and its chat is still queued.
    const { cursor, docs } = await advance(src, null, listed(INSTAGRAM_ACCOUNT.accountID));
    expect(docs).toHaveLength(2);

    fake.down = true;
    const err = await failure(src.sync(cursor));
    expect(err.kind).toBe("transient");
    expect(err.remediation).toEqual(OPEN_BEEPER_REMEDIATION);
    expect(err.message).toMatch(/not answering/);

    fake.down = false;
    const rest = await cycle(src, cursor);
    expect(ids([...docs, ...rest.docs])).toEqual([
      "!ig-jamie:beeper.example:2026-03-09",
      "!li-maya:beeper.example:2026-03-07",
      "!li-maya:beeper.example:2026-03-08",
    ]);
  });

  test("Beeper closed at the start of a cycle fails before anything is listed", async () => {
    const fake = populated();
    fake.down = true;
    const { src } = source(fake);
    const err = await failure(src.sync(null));
    expect(err.remediation?.summary).toMatch(/open beeper/i);
  });

  test("a refused token is an auth failure that asks for a new approval", async () => {
    const fake = populated();
    const { src, token } = source(fake);
    const first = await cycle(src, null);
    fake.revoke(token);
    const err = await failure(src.sync(first.cursor));
    expect(err.kind).toBe("auth");
    expect(err.scope).toBe("connection");
    expect(err.remediation).toEqual(REAUTH_REMEDIATION);
  });

  test("a 429 is a rate limit that carries the server's delay and keeps the cursor", async () => {
    const fake = populated();
    const { src } = source(fake);
    const started = await advance(src, null, (c) => c.pass?.walk?.listing === true);
    fake.failNext.push({ status: 429, headers: { "Retry-After": "7" } });
    const err = await failure(src.sync(started.cursor));
    expect(err.kind).toBe("rate-limit");
    expect(err.retryAfterMs).toBe(7_000);
    const rest = await cycle(src, started.cursor);
    expect(rest.docs).toHaveLength(3);
  });

  test("a server error mid-chat leaves the chat queued", async () => {
    const fake = populated();
    const { src } = source(fake);
    const { cursor } = await advance(src, null, listed(INSTAGRAM_ACCOUNT.accountID));
    // The chat itself reads; its messages fail.
    fake.failNext.push({ status: 200, body: populatedChatBody() }, { status: 503 });
    const err = await failure(src.sync(cursor));
    expect(err.kind).toBe("transient");
    const rest = await cycle(src, cursor);
    expect(ids(rest.docs)).toEqual(["!ig-jamie:beeper.example:2026-03-09"]);
  });

  test("an account logged out inside Beeper is reported without failing the others", async () => {
    const fake = populated();
    fake.accounts = [
      MATRIX_ACCOUNT,
      LINKEDIN_ACCOUNT,
      { ...INSTAGRAM_ACCOUNT, status: "reconnect_required" },
    ];
    const { src } = source(fake);
    const result = await cycle(src, null);
    expect(result.docs).toHaveLength(3);
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: "beeper-account-not-connected",
        scope: "partition",
        kind: "auth",
        subject: "Instagram",
        count: 1,
      }),
    ]);
    expect(result.issues![0].remediation?.summary).toMatch(/reconnect instagram in beeper/i);

    // Reconnected in Beeper: the next cycle reports recovery with an empty list.
    fake.accounts = [MATRIX_ACCOUNT, LINKEDIN_ACCOUNT, INSTAGRAM_ACCOUNT];
    const next = await cycle(src, result.cursor);
    expect(next.issues).toEqual([]);
  });

  test.each([
    ["connected", undefined],
    ["backfilling", { upstreamRead: false }],
    ["reconnect_required", { upstreamRead: false }],
  ])("a network that is %s in Beeper dates the read accordingly", async (status, frontier) => {
    const fake = populated();
    fake.accounts = [{ ...INSTAGRAM_ACCOUNT, status }];
    const src = source(fake, { account: INSTAGRAM_ACCOUNT.accountID }).src;
    let page = await src.sync(null);
    while (page.hasMore) {
      expect(page.frontier).toBeUndefined();
      page = await src.sync(page.cursor);
    }
    expect(page.frontier).toEqual(frontier);
  });

  test("a malformed message is skipped and counted, not fatal", async () => {
    const fake = populated();
    fake.chats.get("!ig-jamie:beeper.example")!.messages.push({
      id: "m-broken",
      senderID: JAMIE.id,
      timestamp: "2026-03-09T18:30:00.000Z",
      text: "unreadable",
      // What goes on the wire in place of the timestamp above.
      raw: { timestamp: "not a time" },
    });
    const { src } = source(fake);
    const result = await cycle(src, null);
    expect(result.docs).toHaveLength(3);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "beeper-unreadable-items", scope: "item", count: 1 }),
    ]);
  });

  test("a chat removed between listing and reading is skipped, not fatal", async () => {
    const fake = populated();
    const { src } = source(fake);
    const { cursor, docs } = await advance(src, null, listed(INSTAGRAM_ACCOUNT.accountID));
    fake.chats.delete("!ig-jamie:beeper.example");
    const rest = await cycle(src, cursor);
    expect(ids([...docs, ...rest.docs])).toEqual([
      "!li-maya:beeper.example:2026-03-07",
      "!li-maya:beeper.example:2026-03-08",
    ]);
    expect(rest.issues).toEqual([
      expect.objectContaining({ code: "beeper-unreadable-items", count: 1 }),
    ]);
  });

  test("a chat with more history than one cycle reads drops only its incomplete day", async () => {
    const fake = new FakeBeeper();
    fake.messagePageSize = 2;
    fake.addChat({
      id: "!li-long:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      participants: [LINKEDIN_ACCOUNT.user, MAYA],
      messages: [
        msg(MAYA, "2026-03-05T08:00:00.000Z", "one"),
        msg(MAYA, "2026-03-06T08:00:00.000Z", "two"),
        msg(MAYA, "2026-03-06T09:00:00.000Z", "three"),
        msg(MAYA, "2026-03-07T08:00:00.000Z", "four"),
        msg(MAYA, "2026-03-07T09:00:00.000Z", "five"),
      ],
    });
    const { src } = source(fake, { tuning: { maxMessagePagesPerChat: 2 } });
    const result = await cycle(src, null);
    // Two pages reach back to 09:00 on the 6th; that day may be incomplete.
    expect(ids(result.docs)).toEqual(["!li-long:beeper.example:2026-03-07"]);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "beeper-history-truncated", severity: "info", count: 1 }),
    ]);
  });

  describe("a chat whose older messages Beeper is still loading", () => {
    const loadingChat = (loading: FakeBeeper["loading"]): FakeBeeper => {
      const fake = new FakeBeeper();
      fake.loading = loading;
      fake.addChat({
        id: "!li-loading:beeper.example",
        accountID: LINKEDIN_ACCOUNT.accountID,
        participants: [LINKEDIN_ACCOUNT.user, MAYA],
        messages: [
          msg(MAYA, "2026-03-05T08:00:00.000Z", "one"),
          msg(MAYA, "2026-03-06T08:00:00.000Z", "two"),
          msg(MAYA, "2026-03-07T08:00:00.000Z", "three"),
        ],
      });
      return fake;
    };
    const tuning = { historyWaitMs: 0, maxHistoryWaits: 3 };

    test.each([
      ["past the newest ones", 1],
      ["from the first page on", 0],
    ])("is asked again until they arrive, %s", async (_where, messages) => {
      const fake = loadingChat({ messages, emptyAnswers: 3 });
      const result = await cycle(source(fake, { tuning }).src, null);
      expect(ids(result.docs)).toEqual([
        "!li-loading:beeper.example:2026-03-05",
        "!li-loading:beeper.example:2026-03-06",
        "!li-loading:beeper.example:2026-03-07",
      ]);
      expect(result.issues ?? []).toEqual([]);
    });

    test("is rendered as far as it goes, and reported, when they never arrive", async () => {
      const fake = loadingChat({ messages: 1, emptyAnswers: Infinity });
      const result = await cycle(source(fake, { tuning }).src, null);
      expect(ids(result.docs)).toEqual(["!li-loading:beeper.example:2026-03-07"]);
      expect(result.issues).toEqual([
        expect.objectContaining({ code: "beeper-history-truncated", count: 1 }),
      ]);
    });
  });

  test("an abort stops the cycle and is not turned into a sync error", async () => {
    const fake = populated();
    const { src } = source(fake);
    const controller = new AbortController();
    controller.abort();
    const original = fake.fetch;
    const aborting: typeof fetch = (input, init) => {
      init?.signal?.throwIfAborted();
      return original(input, init);
    };
    const client = new BeeperClient(new MemoryTokens({ accessToken: fake.issueToken() }), {
      fetchImpl: aborting,
    });
    const aborted = new BeeperSource({
      client,
      providerId: ProviderId("beeper:nova-beeper.example"),
      sourceId: SOURCE_ID,
      now: () => NOW,
      account: LINKEDIN_ACCOUNT.accountID,
    });
    void src;
    const err = await aborted.sync(null, { signal: controller.signal }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(err).not.toBeInstanceOf(SyncError);
  });
});

/** A chat body for the forced-response queue, so the chat reads and its messages fail. */
function populatedChatBody(): Record<string, unknown> {
  return {
    id: "!ig-jamie:beeper.example",
    accountID: INSTAGRAM_ACCOUNT.accountID,
    network: "Instagram",
    title: "Jamie",
    type: "single",
    participants: { items: [INSTAGRAM_ACCOUNT.user, JAMIE], hasMore: false, total: 2 },
    unreadCount: 0,
  };
}
