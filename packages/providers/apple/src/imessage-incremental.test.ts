// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The iMessage snapshot reads only what may have changed since the last
 * sync. These tests hold it to three promises:
 *
 * - it signs every day exactly as earlier releases did, so an upgrade
 *   renders nothing again (checked against the frozen reference in
 *   `testing/imessage-legacy-snapshot.ts`, over randomized histories);
 * - after any change to a history, what the gateway holds ends up exactly
 *   what a fresh sync of that history writes — at once for the changes users
 *   make (new messages and reactions, edits and unsends, deletions, pruning,
 *   chat and contact renames), and within one walk through the older months
 *   for those only a re-read can see (an attachment file arriving or going,
 *   a message rewritten in place);
 * - a sync with nothing new reads a bounded share of the history, and the
 *   cursor stays small.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { resolveAttachmentConfig } from "@omnesis/core";
import { AppleIMessageSource } from "./imessage.js";
import { validateAppleIMessageSyncCursor, type AppleIMessageSyncCursor } from "./imessage-types.js";
import { DayIndex, type IMessageDayIndexData } from "./imessage-day-index.js";
import { legacySnapshot } from "./testing/imessage-legacy-snapshot.js";
import { ChatDbFixture, imessageNs } from "./testing/imessage-chat-db.js";
import type { SyncCursor, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { AppleProvider } from "./provider.js";

/** A deterministic random sequence, so a failing seed can be replayed. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  return {
    next,
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}
type Random = ReturnType<typeof random>;

const DAY_MS = 86_400_000;
const NOW = Date.now();

/** What a history is made of, for mutations to pick from. */
interface History {
  chats: Array<{ rowId: number; identifier: string; group: boolean }>;
  messages: Array<{ rowId: number; guid: string; chats: number[]; date: number }>;
  files: Array<{ attachment: number; name: string; message: number; date: number }>;
  contacts: Array<{ pk: number; phone: string }>;
}

const PEERS = ["+15550100101", "+15550100102", "+15550100103", "+15550100104"];
const SELF = "+15550100199";

/**
 * A history over two years with what real ones hold: one-to-one chats, a
 * named group, notes to oneself whose sent and received copies share their
 * files, a conversation split over two chat rows with one identifier,
 * reactions of every form arriving days later, files present and missing,
 * messages already read, edited and unsent, and a few dates as an older macOS
 * stored them.
 *
 * With `crossLinked`, a few messages are also linked to two conversations.
 * Day signatures, as every release has made them, file a reaction to such a
 * message under one of its two days only, while both render it, so these
 * appear only where a test compares signatures with the reference, not where
 * it compares renders with a fresh sync.
 */
function seedHistory(
  fx: ChatDbFixture,
  rng: Random,
  messages: number,
  opts: { crossLinked?: boolean } = {},
): History {
  const history: History = { chats: [], messages: [], files: [], contacts: [] };
  const tx = fx.db.transaction(() => {
    for (const peer of PEERS) {
      history.chats.push({ rowId: fx.chat(peer, [peer]), identifier: peer, group: false });
    }
    const group = fx.chat("chat900001", PEERS.slice(0, 3), "Trip planning");
    history.chats.push({ rowId: group, identifier: "chat900001", group: true });
    const self = fx.chat(SELF, [SELF]);
    history.chats.push({ rowId: self, identifier: SELF, group: false });
    // The same conversation over SMS and iMessage: two chat rows, one identifier.
    const split = fx.chat(PEERS[0]!, [PEERS[0]!]);
    history.chats.push({ rowId: split, identifier: PEERS[0]!, group: false });
    for (const [i, peer] of PEERS.slice(0, 2).entries()) {
      history.contacts.push({ pk: fx.contact(peer, ["Maya", "Jamie"][i]!), phone: peer });
    }

    for (let i = 0; i < messages; i++) {
      const date = new Date(NOW - rng.int(730) * DAY_MS - rng.int(DAY_MS));
      const chat = rng.pick(history.chats);
      const fromMe = rng.chance(0.5);
      const handle = fx.handle(chat.group ? rng.pick(PEERS.slice(0, 3)) : chat.identifier);
      const roll = rng.next();
      if (roll < 0.1 && history.messages.length > 0) {
        const target = rng.pick(history.messages);
        const later = Math.min(target.date + rng.int(5) * DAY_MS * 1e6, imessageNs(new Date(NOW)));
        const m = fx.message({
          chats: target.chats,
          date: later,
          fromMe,
          handle,
          reaction: {
            target: target.guid,
            type: rng.chance(0.2) ? 3000 : 2000 + rng.int(6),
            form: rng.pick(["p", "bp", "bare"] as const),
          },
        });
        history.messages.push({ ...m, chats: target.chats, date: later });
        continue;
      }
      const ns = imessageNs(date);
      const chats =
        opts.crossLinked && roll < 0.12
          ? [chat.rowId, history.chats[(history.chats.indexOf(chat) + 1) % 6]!.rowId]
          : [chat.rowId];
      const m = fx.message({
        chats,
        date: roll < 0.125 ? Math.round(ns / 1e9) : ns,
        fromMe,
        handle,
        text: `note ${i} ${"lorem ".repeat(rng.int(4))}`,
        read: rng.chance(0.7),
        dateEdited: rng.chance(0.03) ? ns + 60e9 : 0,
        dateRetracted: rng.chance(0.02) ? ns + 30e9 : 0,
      });
      history.messages.push({ ...m, chats, date: ns });
      if (rng.chance(0.12)) {
        const name = `file-${i}.txt`;
        const attachment = fx.attachment(name, "text/plain", `body of ${i}`, {
          missing: rng.chance(0.2),
        });
        fx.attach(m.rowId, attachment);
        history.files.push({ attachment, name, message: m.rowId, date: ns });
        if (chat.rowId === self) {
          // The received copy of a note to oneself, joined to the same file.
          const copy = fx.message({ chats: [self], date: ns + 2e9, handle, text: "copy" });
          fx.attach(copy.rowId, attachment);
          history.messages.push({ ...copy, chats: [self], date: ns + 2e9 });
        }
      }
    }
  });
  tx();
  return history;
}

/**
 * What the gateway holds for the source: every document written, less those
 * snapshots left out. As the gateway does, it deletes a document only once
 * `minObservations` snapshots have left it out and `minAgeMs` has passed
 * since the first of them; a snapshot that names it again, or a write, starts
 * over. The default deletes at the first omission, for tests about content.
 */
class GatewayModel {
  readonly docs = new Map<string, DocumentInput>();
  readonly deleted: string[] = [];
  private readonly absent = new Map<string, { since: number; count: number }>();
  constructor(private readonly rules = { minObservations: 1, minAgeMs: 0 }) {}

  apply(result: SyncResult): void {
    const ids = result.documents.map((d) => d.externalId);
    expect(ids.length, "a page carries each id once").toBe(new Set(ids).size);
    for (const doc of result.documents) {
      this.docs.set(doc.externalId, doc);
      this.absent.delete(doc.externalId);
    }
    if (!result.presentExternalIds) return;
    const present = new Set(result.presentExternalIds);
    const now = Date.now();
    for (const id of [...this.docs.keys()]) {
      if (present.has(id)) {
        this.absent.delete(id);
        continue;
      }
      const absence = this.absent.get(id) ?? { since: now, count: 0 };
      absence.count += 1;
      this.absent.set(id, absence);
      if (
        absence.count >= this.rules.minObservations &&
        now - absence.since >= this.rules.minAgeMs
      ) {
        this.docs.delete(id);
        this.absent.delete(id);
        this.deleted.push(id);
      }
    }
  }

  sorted(): DocumentInput[] {
    return [...this.docs.values()].sort((a, b) => a.externalId.localeCompare(b.externalId));
  }
}

describe("AppleIMessageSource incremental snapshot", () => {
  let tmpDir: string;
  let fx: ChatDbFixture;
  let provider: AppleProvider;
  const sources = new Set<AppleIMessageSource>();

  function newSource(opts: { budget?: number; cutoff?: string } = {}): AppleIMessageSource {
    const source = new AppleIMessageSource(provider, {
      sourceId: "apple-imessage:test@example.com",
      providerId: "apple:test@example.com",
      dataCutoff: opts.cutoff,
      attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
      extractAttachment: ((data: Uint8Array) =>
        Promise.resolve({
          text: `Read: ${Buffer.from(data).toString()}`,
          truncated: false,
        })) as AttachmentExtractFn,
      verifiedMessagesPerRun: opts.budget,
    });
    sources.add(source);
    return source;
  }

  /** Syncs as the engine and its schedule would until a run writes nothing. */
  async function syncUntilQuiet(
    source: AppleIMessageSource,
    cursor: SyncCursor | null,
    gateway = new GatewayModel(),
    maxCalls = 40,
  ): Promise<{ cursor: SyncCursor; gateway: GatewayModel; calls: number }> {
    let current = cursor;
    for (let call = 1; call <= maxCalls; call++) {
      const result = await source.sync(current);
      gateway.apply(result);
      current = result.cursor;
      if (!result.hasMore && result.documents.length === 0) {
        return { cursor: result.cursor, gateway, calls: call };
      }
    }
    throw new Error(`sync did not settle in ${maxCalls} calls`);
  }

  /** Runs one cycle: pages until the cursor reaches the newest message. */
  async function syncCycle(
    source: AppleIMessageSource,
    cursor: SyncCursor,
    gateway: GatewayModel,
  ): Promise<SyncCursor> {
    let current = cursor;
    for (let page = 0; page < 20; page++) {
      const result = await source.sync(current);
      gateway.apply(result);
      current = result.cursor;
      if (!result.hasMore) return current;
    }
    throw new Error("cycle did not complete in 20 pages");
  }

  async function freshSync(opts: { cutoff?: string } = {}): Promise<DocumentInput[]> {
    return (await syncUntilQuiet(newSource(opts), null)).gateway.sorted();
  }

  type Signer = {
    signDays(db: unknown, cutoffNs: number | null, scope: unknown): Promise<Map<string, string>>;
  };
  function signDays(source: AppleIMessageSource, scope: unknown, cutoffNs: number | null = null) {
    return (source as unknown as Signer).signDays(provider.getIMessageDb(), cutoffNs, scope);
  }

  function monthRanges(months: Iterable<string>) {
    return [...months].map((month) => {
      const [y, m] = month.split("-").map(Number);
      return { from: `${month}-01`, to: new Date(Date.UTC(y!, m!, 1)).toISOString().slice(0, 10) };
    });
  }

  function legacyCursor(cursor: SyncCursor, daySignatures: Record<string, string>): SyncCursor {
    const { dayIndex: _dayIndex, ...rest } = cursor as AppleIMessageSyncCursor;
    return { ...rest, lastSnapshotSignature: "legacy", lastDaySignatures: daySignatures };
  }

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "imessage-incremental-"));
    fx = new ChatDbFixture(tmpDir);
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const source of sources) source.dispose();
    sources.clear();
    fx.close();
    await provider?.disconnect();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("signs every day exactly as earlier releases did", () => {
    test.each([11, 22, 33, 44, 55, 66])(
      "over a randomized history (seed %i), whole or a month at a time",
      async (seed) => {
        seedHistory(fx, random(seed), 500, { crossLinked: true });
        provider = await fx.provider();
        const source = newSource();
        const db = provider.getIMessageDb()!;
        const reference = legacySnapshot(source, db);
        expect(Object.keys(reference.daySignatures).length).toBeGreaterThan(100);

        const whole = await signDays(source, "all");
        expect(Object.fromEntries(whole)).toEqual(reference.daySignatures);

        const months = new Set(
          Object.keys(reference.daySignatures).map((key) => key.slice(-10, -3)),
        );
        const byMonth = await signDays(source, { dates: monthRanges(months) });
        expect(Object.fromEntries(byMonth)).toEqual(reference.daySignatures);

        // A few months alone sign exactly their own days.
        const some = [...months].filter((_, i) => i % 5 === 0);
        const partial = await signDays(source, { dates: monthRanges(some) });
        const expected = Object.fromEntries(
          Object.entries(reference.daySignatures).filter(([key]) =>
            some.includes(key.slice(-10, -3)),
          ),
        );
        expect(Object.fromEntries(partial)).toEqual(expected);
      },
      60_000,
    );

    test("over a history larger than one step of the whole-history read", async () => {
      seedHistory(fx, random(1111), 25_000, { crossLinked: true });
      provider = await fx.provider();
      const source = newSource();
      const reference = legacySnapshot(source, provider.getIMessageDb()!);
      expect(Object.fromEntries(await signDays(source, "all"))).toEqual(reference.daySignatures);
    }, 180_000);

    test("with a data cutoff", async () => {
      seedHistory(fx, random(77), 400, { crossLinked: true });
      provider = await fx.provider();
      const cutoff = `${new Date(NOW - 300 * DAY_MS).toISOString().slice(0, 10)}T00:00:00.000Z`;
      const source = newSource({ cutoff });
      const cutoffNs = imessageNs(new Date(cutoff));
      // Keep the signing reference frozen; eligibility uses decoded dates,
      // including seconds-format rows the raw legacy cutoff excluded.
      const reference = legacySnapshot(source, provider.getIMessageDb()!);
      const expected = Object.fromEntries(
        Object.entries(reference.daySignatures).filter(
          ([key]) => key.slice(-10) >= cutoff.slice(0, 10),
        ),
      );
      expect(Object.fromEntries(await signDays(source, "all", cutoffNs))).toEqual(expected);
    }, 60_000);

    test("an upgraded cursor renders nothing, lists the ids an earlier release listed, and then stays quiet", async () => {
      seedHistory(fx, random(88), 500, { crossLinked: true });
      provider = await fx.provider();
      const settled = await syncUntilQuiet(newSource(), null);
      const reference = legacySnapshot(newSource(), provider.getIMessageDb()!);

      const upgraded = newSource();
      const first = await upgraded.sync(legacyCursor(settled.cursor, reference.daySignatures));
      expect(first.documents).toEqual([]);
      expect(first.presentExternalIds).toEqual(reference.externalIds);
      expect((first.cursor as AppleIMessageSyncCursor).lastDaySignatures).toBeUndefined();

      const next = await upgraded.sync(first.cursor);
      expect(next.documents).toEqual([]);
      expect(next.presentExternalIds).toBeUndefined();
    }, 60_000);

    test("an upgraded cursor renders the days holding a voice clip again, and only those", async () => {
      const maya = "+15550100101";
      const chat = fx.chat(maya, [maya]);
      const send = (day: string, text: string) =>
        fx.message({
          chats: [chat],
          handle: fx.handle(maya),
          date: imessageNs(new Date(`${day}T12:00:00Z`)),
          text,
        }).rowId;
      send("2026-03-02", "The entry form is open");
      fx.attach(send("2026-03-04", ""), fx.attachment("clip.caf", "audio/x-caf", "sound"));
      fx.attach(send("2026-03-06", ""), fx.attachment("form.txt", "text/plain", "entry form"));
      provider = await fx.provider();
      const settled = await syncUntilQuiet(newSource(), null);
      const reference = legacySnapshot(newSource(), provider.getIMessageDb()!);

      const upgraded = newSource();
      const first = await upgraded.sync(legacyCursor(settled.cursor, reference.daySignatures));
      expect(first.documents.map((doc) => doc.externalId)).toEqual([`${maya}:2026-03-04`]);

      const next = await upgraded.sync(first.cursor);
      expect(next.documents).toEqual([]);
    }, 60_000);
  });

  /**
   * Mutations a history goes through. `prompt` ones reach the gateway on
   * the next sync; the others within one walk through the older months.
   */
  type Mutation = { name: string; prompt: boolean; apply: (h: History, rng: Random) => void };
  const MUTATIONS: Mutation[] = [
    {
      name: "a new message today",
      prompt: true,
      apply: (h, rng) => {
        const chat = rng.pick(h.chats);
        const date = imessageNs(new Date(NOW - rng.int(3600_000)));
        const m = fx.message({
          chats: [chat.rowId],
          date,
          handle: fx.handle(PEERS[0]!),
          text: "today",
        });
        h.messages.push({ ...m, chats: [chat.rowId], date });
      },
    },
    {
      name: "an old message restored from a backup",
      prompt: true,
      apply: (h, rng) => {
        const chat = rng.pick(h.chats);
        const date = imessageNs(new Date(NOW - (200 + rng.int(300)) * DAY_MS));
        const m = fx.message({ chats: [chat.rowId], date, fromMe: true, text: "restored" });
        h.messages.push({ ...m, chats: [chat.rowId], date });
      },
    },
    {
      name: "a reaction today to an old message",
      prompt: true,
      apply: (h, rng) => {
        const target = rng.pick(h.messages);
        fx.message({
          chats: target.chats,
          date: imessageNs(new Date(NOW - 1000)),
          fromMe: true,
          reaction: {
            target: target.guid,
            type: rng.pick([2000, 2001, 3000]),
            form: rng.pick(["p", "bp"] as const),
          },
        });
      },
    },
    {
      name: "an edit and an unsend today",
      prompt: true,
      apply: (h) => {
        const date = imessageNs(new Date(NOW - 2 * DAY_MS));
        const m = fx.message({ chats: [h.chats[0]!.rowId], date, fromMe: true, text: "draft" });
        h.messages.push({ ...m, chats: [h.chats[0]!.rowId], date });
        fx.db
          .prepare("UPDATE message SET text = 'final', date_edited = ? WHERE ROWID = ?")
          .run(date + 60e9, m.rowId);
        const old = h.messages.filter((x) => x.date > imessageNs(new Date(NOW - 6 * DAY_MS)));
        if (old[0])
          fx.db
            .prepare("UPDATE message SET text = NULL, date_retracted = ? WHERE ROWID = ?")
            .run(date, old[0].rowId);
      },
    },
    {
      name: "an old message deleted",
      prompt: true,
      apply: (h, rng) => {
        const victim = rng.pick(h.messages);
        fx.deleteMessage(victim.rowId);
        h.messages = h.messages.filter((m) => m.rowId !== victim.rowId);
      },
    },
    {
      name: "a whole conversation deleted",
      prompt: true,
      apply: (h, rng) => {
        const chat = rng.pick(h.chats.filter((c) => !c.group));
        fx.deleteChat(chat.rowId);
        h.chats = h.chats.filter((c) => c.rowId !== chat.rowId);
        h.messages = h.messages.filter((m) => !m.chats.includes(chat.rowId));
      },
    },
    {
      name: "Messages keeping only the last year",
      prompt: true,
      apply: (h) => {
        const before = imessageNs(new Date(NOW - 365 * DAY_MS));
        fx.prune(before);
        h.messages = h.messages.filter((m) => !(m.date > 1e12 && m.date < before));
      },
    },
    {
      name: "a group renamed and a member added",
      prompt: true,
      apply: (h) => {
        const group = h.chats.find((c) => c.group);
        if (!group) return;
        fx.renameChat(group.rowId, "Trip planning 2027");
        fx.addMember(group.rowId, PEERS[3]!);
      },
    },
    {
      // Restates every day of the contact's conversations, 200 a run.
      name: "a contact renamed",
      prompt: false,
      apply: (h) => {
        if (h.contacts[0]) fx.renameContact(h.contacts[0].pk, "Sarah");
      },
    },
    {
      name: "a file attached to an old message",
      prompt: true,
      apply: (h, rng) => {
        const message = rng.pick(
          h.messages.filter((m) => m.date < imessageNs(new Date(NOW - 30 * DAY_MS))),
        );
        const attachment = fx.attachment("late.txt", "text/plain", "late body");
        fx.attach(message.rowId, attachment);
        h.files.push({ attachment, name: "late.txt", message: message.rowId, date: message.date });
      },
    },
    {
      name: "an old attachment removed",
      prompt: true,
      apply: (h, rng) => {
        const file = h.files.length > 0 ? rng.pick(h.files) : undefined;
        if (!file) return;
        fx.detach(file.attachment);
        h.files = h.files.filter((f) => f !== file);
      },
    },
    {
      name: "a message moved to another conversation",
      prompt: true,
      apply: (h, rng) => {
        const old = h.messages.filter(
          (m) =>
            m.chats.length === 1 &&
            m.date > 1e12 &&
            m.date < imessageNs(new Date(NOW - 60 * DAY_MS)),
        );
        const message = rng.pick(old);
        const to = h.chats.find((c) => !message.chats.includes(c.rowId))!;
        fx.db
          .prepare("UPDATE chat_message_join SET chat_id = ? WHERE message_id = ?")
          .run(to.rowId, message.rowId);
        message.chats = [to.rowId];
      },
    },
    {
      name: "an old attachment's type and name changed in place",
      prompt: true,
      apply: (h, rng) => {
        const file = h.files.length > 0 ? rng.pick(h.files) : undefined;
        if (!file) return;
        fx.db
          .prepare(
            "UPDATE attachment SET mime_type = 'text/markdown', transfer_name = ? WHERE ROWID = ?",
          )
          .run(`${file.name}.md`, file.attachment);
      },
    },
    {
      // Counted in the reaction's own month, so a target in an older month
      // is found by the walk.
      name: "an old reaction deleted",
      prompt: false,
      apply: () => {
        const reaction = fx.db
          .prepare(
            "SELECT ROWID FROM message WHERE associated_message_type BETWEEN 2000 AND 2006 ORDER BY ROWID LIMIT 1",
          )
          .pluck()
          .get() as number | undefined;
        if (reaction !== undefined) fx.deleteMessage(reaction);
      },
    },
    {
      name: "an old message rewritten in place",
      prompt: false,
      apply: (h, rng) => {
        const old = h.messages.filter((m) => m.date < imessageNs(new Date(NOW - 60 * DAY_MS)));
        fx.db
          .prepare("UPDATE message SET text = 'rewritten' WHERE ROWID = ?")
          .run(rng.pick(old).rowId);
      },
    },
    {
      name: "old messages marked read",
      prompt: false,
      apply: () => {
        fx.db
          .prepare("UPDATE message SET is_read = 1, date_read = date + 1 WHERE is_read = 0")
          .run();
      },
    },
    {
      // A file that goes stays as it was read (a failed read keeps the
      // earlier child), so only arrivals and changes are compared here.
      name: "old attachment files downloaded and changed",
      prompt: false,
      apply: (h, rng) => {
        for (const file of h.files) {
          if (!existsSync(fx.filePath(file.attachment, file.name)) || rng.chance(0.4)) {
            fx.writeFile(file.attachment, file.name, `body ${file.attachment}`);
          } else if (rng.chance(0.5)) fx.touchFile(file.attachment, file.name);
        }
      },
    },
  ];

  describe("ends where a fresh sync does after any change", () => {
    const BUDGET = 60;
    const MESSAGES = 600;
    /**
     * A run reads at least one older month, so one walk through two years
     * takes at most one run a month, plus a few for deferred re-renders.
     */
    const WALK = 25 + 6;

    test.each(MUTATIONS.map((m) => [m.name, m] as const))(
      "%s",
      async (_name, mutation) => {
        const rng = random(mutation.name.length * 7919);
        const history = seedHistory(fx, rng, MESSAGES);
        provider = await fx.provider();
        const source = newSource({ budget: BUDGET });
        const { cursor, gateway } = await syncUntilQuiet(source, null);
        expect(gateway.sorted()).toEqual(await freshSync());

        mutation.apply(history, rng);
        const expected = await freshSync();
        let current = await syncCycle(source, cursor, gateway);
        if (mutation.prompt) expect(describeDifference(gateway.sorted(), expected)).toBe("");
        // Within one walk through every month, whatever the change.
        for (let run = 0; run < WALK && !isEqual(gateway.sorted(), expected); run++) {
          current = await syncCycle(source, current, gateway);
        }
        expect(describeDifference(gateway.sorted(), expected)).toBe("");
        // And it settles: once the walk has passed every month, a run writes
        // nothing, and what the gateway holds has not moved.
        await syncUntilQuiet(source, current, gateway, WALK);
        expect(describeDifference(gateway.sorted(), expected)).toBe("");
      },
      120_000,
    );

    test.each([101, 202, 303, 404])(
      "through a random sequence of changes (seed %i)",
      async (seed) => {
        const rng = random(seed);
        const history = seedHistory(fx, rng, MESSAGES);
        provider = await fx.provider();
        const source = newSource({ budget: BUDGET });
        const settled = await syncUntilQuiet(source, null);
        const gateway = settled.gateway;
        let cursor = settled.cursor;
        for (let step = 0; step < 8; step++) {
          const mutation = rng.pick(MUTATIONS);
          mutation.apply(history, rng);
          const expected = await freshSync();
          cursor = await syncCycle(source, cursor, gateway);
          if (mutation.prompt) {
            expect(
              describeDifference(gateway.sorted(), expected),
              `${mutation.name} at step ${step}`,
            ).toBe("");
          }
          for (let run = 0; run < WALK && !isEqual(gateway.sorted(), expected); run++) {
            cursor = await syncCycle(source, cursor, gateway);
          }
          expect(
            describeDifference(gateway.sorted(), expected),
            `${mutation.name} at step ${step}`,
          ).toBe("");
        }
      },
      240_000,
    );

    test("a cycle over several pages lists its ids at the end, even when its last page renders nothing", async () => {
      const history = seedHistory(fx, random(606), MESSAGES);
      provider = await fx.provider();
      const source = newSource({ budget: BUDGET });
      const settled = await syncUntilQuiet(source, null);
      const gateway = settled.gateway;

      // An old day gets a restored message and loses an attachment; the
      // first page re-renders it without that file's child.
      const file = history.files.find(
        (f) =>
          f.date > 1e12 &&
          f.date < imessageNs(new Date(NOW - 60 * DAY_MS)) &&
          existsSync(fx.filePath(f.attachment, f.name)),
      )!;
      const child = () =>
        [...gateway.docs.values()].find(
          (d) => d.metadata.documentType === "attachment" && d.title === file.name,
        );
      expect(child()).toBeDefined();
      const chat = fx.db
        .prepare("SELECT chat_id FROM chat_message_join WHERE message_id = ?")
        .pluck()
        .get(file.message) as number;
      // Build the complete fixture snapshot in one commit before the next sync.
      fx.db.transaction(() => {
        fx.detach(file.attachment);
        fx.message({ chats: [chat], date: file.date + 1e9, fromMe: true, text: "restored" });
        // Enough new messages for a second page that holds only a reaction to
        // a message that no longer exists, so it renders nothing.
        for (let i = 0; i < 499; i++) {
          fx.message({
            chats: [chat],
            date: imessageNs(new Date(NOW - 1000 + i)),
            fromMe: true,
            text: `burst ${i}`,
          });
        }
        fx.message({
          chats: [chat],
          date: imessageNs(new Date(NOW)),
          fromMe: true,
          reaction: { target: "msg-deleted-long-ago", type: 2000, form: "p" },
        });
      })();

      const firstPage = await source.sync(settled.cursor);
      expect(firstPage.hasMore).toBe(true);
      gateway.apply(firstPage);
      const lastPage = await source.sync(firstPage.cursor);
      expect(lastPage.hasMore).toBe(false);
      expect(lastPage.documents).toEqual([]);
      gateway.apply(lastPage);
      expect(child()).toBeUndefined();
      expect(describeDifference(gateway.sorted(), await freshSync())).toBe("");
    }, 120_000);

    test("more changed days than one run renders are finished in the runs that share needs, not by the walk", async () => {
      const history = seedHistory(fx, random(707), 1500);
      provider = await fx.provider();
      const source = newSource({ budget: BUDGET });
      const settled = await syncUntilQuiet(source, null);
      const gateway = settled.gateway;
      // Restates every day of two contacts' conversations: several shares.
      for (const contact of history.contacts) fx.renameContact(contact.pk, "Sarah");
      const expected = await freshSync();
      const due = expected.filter((doc) => !isEqual(gateway.docs.get(doc.externalId), doc)).length;
      expect(due).toBeGreaterThan(400);

      const first = await source.sync(settled.cursor);
      gateway.apply(first);
      expect(
        first.documents.filter((d) => d.metadata.documentType === "conversation"),
      ).toHaveLength(200);
      let cursor = first.cursor;
      let runs = 1;
      while (!isEqual(gateway.sorted(), expected) && runs < 30) {
        const next = await source.sync(cursor);
        gateway.apply(next);
        cursor = next.cursor;
        runs++;
      }
      expect(describeDifference(gateway.sorted(), expected)).toBe("");
      // One run a share, and one more to find the share is done: far fewer
      // than the walk through the older months would take.
      expect(runs).toBeLessThanOrEqual(Math.ceil(due / 200) + 1);
    }, 120_000);

    test("a deletion on a quiet Mac reaches a gateway that waits for three omissions a day apart", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      const history = seedHistory(fx, random(808), MESSAGES);
      provider = await fx.provider();
      const source = newSource({ budget: BUDGET });
      const gateway = new GatewayModel({ minObservations: 3, minAgeMs: DAY_MS });
      let { cursor } = await syncUntilQuiet(source, null, gateway);

      const chat = history.chats.find((c) => !c.group && c.identifier !== SELF)!;
      fx.deleteChat(chat.rowId);
      const expected = await freshSync();
      const listedAt: number[] = [];
      let lastListedIds: string[] | undefined;
      // Half-hourly syncs over a day and a half with nothing new.
      for (let step = 0; step <= 72; step++) {
        const result = await source.sync(cursor);
        gateway.apply(result);
        cursor = result.cursor;
        if (result.presentExternalIds) {
          listedAt.push(Date.now());
          lastListedIds = result.presentExternalIds;
        }
        vi.setSystemTime(Date.now() + 30 * 60_000);
      }
      expect(describeDifference(gateway.sorted(), expected)).toBe("");
      expect(gateway.deleted.some((id) => id.startsWith(`${chat.identifier}:`))).toBe(true);
      // Listed when the deletion was found, then at most hourly.
      for (let i = 1; i < listedAt.length; i++) {
        expect(listedAt[i]! - listedAt[i - 1]!).toBeGreaterThanOrEqual(60 * 60_000);
      }
      // After the burst, a quiet Mac reaffirms the ids daily instead of
      // forgetting omission evidence while the collector was offline.
      vi.setSystemTime(Date.now() + 3 * DAY_MS);
      const later = await source.sync(cursor);
      expect(later.presentExternalIds?.sort()).toEqual(lastListedIds?.sort());
      vi.setSystemTime(Date.now() + 60 * 60_000);
      expect((await source.sync(later.cursor)).presentExternalIds).toBeUndefined();
    }, 120_000);

    test.each(["missing timestamp", "clock rollback"] as const)(
      "snapshot confirmation recovers from %s",
      async (scenario) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(NOW);
        const chat = fx.chat(PEERS[0]!, [PEERS[0]!]);
        fx.message({
          chats: [chat],
          date: imessageNs(new Date(NOW - 120 * DAY_MS)),
          fromMe: true,
          text: "An unchanged historical item",
        });
        provider = await fx.provider();
        const settled = await syncUntilQuiet(newSource(), null);
        const cursor = structuredClone(settled.cursor) as AppleIMessageSyncCursor;
        const coverage = (cursor.dayIndex as IMessageDayIndexData).coverage!;
        if (scenario === "missing timestamp") delete coverage.listedAt;
        else vi.setSystemTime(NOW - DAY_MS);
        const source = newSource();
        const result = await source.sync(cursor);
        expect(result.documents).toEqual([]);
        expect(result.presentExternalIds).toEqual(
          settled.gateway.sorted().map((document) => document.externalId),
        );
        expect(
          ((result.cursor as AppleIMessageSyncCursor).dayIndex as IMessageDayIndexData).coverage
            ?.listedAt,
        ).toBe(Date.now());
        vi.setSystemTime(Date.now() + 30 * 60_000);
        expect((await source.sync(result.cursor)).presentExternalIds).toBeUndefined();
      },
    );

    test("an offline gap cannot strand deletion evidence after the initial relisting window", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      const chat = fx.chat(PEERS[0]!, [PEERS[0]!]);
      fx.message({
        chats: [chat],
        date: imessageNs(new Date(NOW - 120 * DAY_MS)),
        fromMe: true,
        text: "An item deleted before the collector goes offline",
      });
      provider = await fx.provider();
      const gateway = new GatewayModel({ minObservations: 3, minAgeMs: DAY_MS });
      const original = newSource();
      let { cursor } = await syncUntilQuiet(original, null, gateway);
      const id = gateway.sorted()[0]!.externalId;
      fx.deleteChat(chat);
      const omitted = await original.sync(cursor);
      gateway.apply(omitted);
      cursor = omitted.cursor;
      expect(omitted.presentExternalIds).toEqual([]);
      expect(gateway.docs.has(id)).toBe(true);

      // The collector returns after the original three-day burst expired.
      vi.setSystemTime(NOW + 4 * DAY_MS);
      const restarted = newSource();
      const second = await restarted.sync(cursor);
      gateway.apply(second);
      cursor = second.cursor;
      expect(second.presentExternalIds).toEqual([]);
      expect(gateway.docs.has(id)).toBe(true);
      vi.setSystemTime(Date.now() + 60 * 60_000);
      const quiet = await restarted.sync(cursor);
      expect(quiet.presentExternalIds).toBeUndefined();
      cursor = quiet.cursor;

      vi.setSystemTime(NOW + 5 * DAY_MS);
      const corroborated = await restarted.sync(cursor);
      gateway.apply(corroborated);
      expect(corroborated.presentExternalIds).toEqual([]);
      expect(gateway.docs.has(id)).toBe(false);
      expect(gateway.deleted).toContain(id);
    });

    test("a data cutoff moving later and then earlier retains history and reads only the days between", async () => {
      const at = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
      seedHistory(fx, random(909), 1500);
      provider = await fx.provider();
      const settled = await syncUntilQuiet(newSource({ budget: BUDGET, cutoff: at(500) }), null);
      const gateway = settled.gateway;
      let cursor = settled.cursor;

      for (const cutoff of [at(400), at(600)]) {
        const source = newSource({ budget: BUDGET, cutoff });
        const scopes: unknown[] = [];
        const signer = source as unknown as Signer;
        const sign = signer.signDays.bind(signer);
        vi.spyOn(signer, "signDays").mockImplementation((db, cutoffNs, scope) => {
          scopes.push(scope);
          return sign(db, cutoffNs, scope);
        });
        // Import limits do not remove already indexed history. A fresh limited
        // import supplies updates and additions while the held older records stay.
        const retained = new Map(gateway.sorted().map((doc) => [doc.externalId, doc]));
        for (const doc of await freshSync({ cutoff })) retained.set(doc.externalId, doc);
        const expected = [...retained.values()].sort((a, b) =>
          a.externalId.localeCompare(b.externalId),
        );
        for (let run = 0; run < 10 && !isEqual(gateway.sorted(), expected); run++) {
          cursor = await syncCycle(source, cursor, gateway);
        }
        expect(describeDifference(gateway.sorted(), expected), cutoff).toBe("");
        expect(scopes).not.toContain("all");
        expect(gateway.deleted).toEqual([]);
      }
    }, 120_000);

    test("a large backlog of pending days stays listed until each is rendered", async () => {
      seedHistory(fx, random(1010), 1500);
      provider = await fx.provider();
      const source = newSource({ budget: BUDGET });
      const settled = await syncUntilQuiet(source, null);
      const expected = await freshSync();
      // A cursor that lost its records: every day is found again, a share a run.
      const { dayIndex: _dayIndex, ...lost } = settled.cursor as AppleIMessageSyncCursor;
      const gateway = settled.gateway;
      const days = expected.filter((d) => d.metadata.documentType === "conversation").length;
      expect(days).toBeGreaterThan(3 * 200);
      let cursor: SyncCursor = lost;
      let runs = 0;
      do {
        const result = await source.sync(cursor);
        gateway.apply(result);
        cursor = result.cursor;
        runs++;
        // A day still waiting for its render is never left out of the ids.
        expect(gateway.deleted).toEqual([]);
      } while (!isEqual(gateway.sorted(), expected) && runs < 20);
      expect(describeDifference(gateway.sorted(), expected)).toBe("");
      expect(runs).toBeLessThanOrEqual(Math.ceil(days / 200) + 1);
    }, 120_000);

    test("changes the link counts see are found at the next sync, in a month the walk is not reading", async () => {
      const history = seedHistory(fx, random(1212), MESSAGES);
      provider = await fx.provider();
      const source = newSource({ budget: BUDGET });
      const settled = await syncUntilQuiet(source, null);
      const gateway = settled.gateway;
      let cursor = settled.cursor;
      const recent = new Date(NOW - 10 * DAY_MS).toISOString().slice(0, 7);

      /** A month the walk has passed and will not read on the next run. */
      async function quietMonth(): Promise<(date: number) => boolean> {
        let verified: string | undefined;
        for (let run = 0; run < WALK; run++) {
          const coverage = ((cursor as AppleIMessageSyncCursor).dayIndex as IMessageDayIndexData)
            .coverage!;
          verified = coverage.verified;
          if (verified !== undefined && verified < recent) break;
          cursor = await syncCycle(source, cursor, gateway);
        }
        return (date) => {
          const month = new Date(date / 1e6 + Date.UTC(2001, 0, 1)).toISOString().slice(0, 7);
          return date > 1e12 && month >= verified! && month < recent;
        };
      }

      const changes: Array<[string, (quiet: (date: number) => boolean) => void]> = [
        [
          "a message moved to another conversation",
          (quiet) => {
            const message = history.messages.find((m) => m.chats.length === 1 && quiet(m.date))!;
            const to = history.chats.find((c) => !message.chats.includes(c.rowId))!;
            fx.db
              .prepare("UPDATE chat_message_join SET chat_id = ? WHERE message_id = ?")
              .run(to.rowId, message.rowId);
            message.chats = [to.rowId];
          },
        ],
        [
          "an attachment's type changed in place",
          (quiet) => {
            const file = history.files.find((f) => quiet(f.date))!;
            fx.db
              .prepare("UPDATE attachment SET mime_type = 'text/markdown' WHERE ROWID = ?")
              .run(file.attachment);
          },
        ],
        [
          "an attachment removed from its message",
          (quiet) => {
            const file = history.files.find((f) => quiet(f.date))!;
            fx.detach(file.attachment);
            history.files = history.files.filter((f) => f !== file);
          },
        ],
        [
          "a message deleted",
          (quiet) => {
            const message = history.messages.find((m) => quiet(m.date))!;
            fx.deleteMessage(message.rowId);
            history.messages = history.messages.filter((m) => m !== message);
          },
        ],
      ];
      for (const [name, change] of changes) {
        change(await quietMonth());
        const expected = await freshSync();
        cursor = await syncCycle(source, cursor, gateway);
        expect(describeDifference(gateway.sorted(), expected), name).toBe("");
      }
    }, 120_000);

    test("a reaction added and later deleted leaves its day as it was", async () => {
      const history = seedHistory(fx, random(1313), MESSAGES);
      provider = await fx.provider();
      const source = newSource({ budget: BUDGET });
      const settled = await syncUntilQuiet(source, null);
      const gateway = settled.gateway;
      const target = history.messages.find(
        (m) => m.date > 1e12 && m.date < imessageNs(new Date(NOW - 200 * DAY_MS)),
      )!;
      const reaction = fx.message({
        chats: target.chats,
        date: imessageNs(new Date(NOW - 1000)),
        fromMe: true,
        reaction: { target: target.guid, type: 2001, form: "p" },
      });
      // A later message, so the reaction is not the newest row once deleted.
      fx.message({ chats: target.chats, date: imessageNs(new Date(NOW - 500)), fromMe: true });
      let cursor = await syncCycle(source, settled.cursor, gateway);
      expect(describeDifference(gateway.sorted(), await freshSync())).toBe("");

      fx.deleteMessage(reaction.rowId);
      const expected = await freshSync();
      for (let run = 0; run < WALK && !isEqual(gateway.sorted(), expected); run++) {
        cursor = await syncCycle(source, cursor, gateway);
      }
      expect(describeDifference(gateway.sorted(), expected)).toBe("");
    }, 120_000);

    test("deleting the newest message re-renders its day, not the history", async () => {
      const history = seedHistory(fx, random(1414), MESSAGES);
      provider = await fx.provider();
      const source = newSource({ budget: BUDGET });
      const settled = await syncUntilQuiet(source, null);
      const gateway = settled.gateway;
      const newest = history.messages.reduce((a, b) => (a.rowId > b.rowId ? a : b));
      fx.deleteMessage(newest.rowId);
      const expected = await freshSync();
      const result = await source.sync(settled.cursor);
      gateway.apply(result);
      expect(
        result.documents.filter((d) => d.metadata.documentType === "conversation").length,
      ).toBeLessThanOrEqual(1);
      expect((result.cursor as AppleIMessageSyncCursor).lastRowId).toBe(
        (settled.cursor as AppleIMessageSyncCursor).lastRowId,
      );
      expect(describeDifference(gateway.sorted(), expected)).toBe("");
    }, 120_000);

    test("a message edited between the pages of a first sync", async () => {
      const history = seedHistory(fx, random(505), 1400);
      provider = await fx.provider();
      const source = newSource({ budget: BUDGET });
      const gateway = new GatewayModel();
      const firstPage = await source.sync(null);
      expect(firstPage.hasMore).toBe(true);
      gateway.apply(firstPage);
      // A day the first page rendered changes before the cycle is done.
      const early = history.messages.find((m) => m.rowId <= 100 && m.date > 1e12)!;
      fx.db
        .prepare("UPDATE message SET text = 'changed meanwhile' WHERE ROWID = ?")
        .run(early.rowId);
      await syncUntilQuiet(source, firstPage.cursor, gateway);
      expect(gateway.sorted()).toEqual(await freshSync());
    }, 120_000);
  });

  describe("reads a bounded share of the history, and keeps the cursor small", () => {
    async function settledSource(budget: number) {
      seedHistory(fx, random(909), 1500);
      provider = await fx.provider();
      const source = newSource({ budget });
      const { cursor } = await syncUntilQuiet(source, null);
      return { source, cursor };
    }

    function rowsRead(source: AppleIMessageSource) {
      const spy = vi.spyOn(
        source as unknown as { fetchMessageRows: (...args: unknown[]) => unknown[] },
        "fetchMessageRows",
      );
      return () => spy.mock.results.reduce((n, r) => n + (r.value as unknown[]).length, 0);
    }

    test("a sync with nothing new reads the recent days and one share of older months, never the whole history", async () => {
      const { source, cursor } = await settledSource(100);
      const scopes: unknown[] = [];
      const signer = source as unknown as Signer;
      const sign = signer.signDays.bind(signer);
      vi.spyOn(signer, "signDays").mockImplementation((db, cutoffNs, scope) => {
        scopes.push(scope);
        return sign(db, cutoffNs, scope);
      });
      const read = rowsRead(source);
      const quiet = await source.sync(cursor);
      expect(quiet.documents).toEqual([]);
      expect(quiet.presentExternalIds).toBeUndefined();
      expect(scopes).not.toContain("all");
      // The recent week, plus about one share, plus the month the share ends in.
      const recent = fx.db
        .prepare("SELECT COUNT(*) FROM message WHERE date >= ?")
        .pluck()
        .get(imessageNs(new Date(NOW - 9 * DAY_MS))) as number;
      expect(read()).toBeLessThan(recent + 100 + 150);

      // Daily reaffirmation builds only the id inventory, not a full
      // message scan, even after the initial relisting burst expired.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW + 4 * DAY_MS);
      const beforeDaily = read();
      const daily = await source.sync(quiet.cursor);
      expect(daily.documents).toEqual([]);
      expect(daily.presentExternalIds?.length).toBeGreaterThan(0);
      expect(scopes).not.toContain("all");
      expect(read() - beforeDaily).toBeLessThan(recent + 100 + 150);
    }, 60_000);

    test("the walk reaches every month and starts over", async () => {
      const { source, cursor } = await settledSource(100);
      // The months each run reads as whole months: the walk's share, and
      // any whose links changed; the recent week is a range of its own.
      const runs: string[][] = [];
      const signer = source as unknown as Signer;
      const sign = signer.signDays.bind(signer);
      vi.spyOn(signer, "signDays").mockImplementation((db, cutoffNs, scope) => {
        const dates = (scope as { dates?: Array<{ from: string; to?: string }> }).dates ?? [];
        runs.push(
          dates
            .filter((r) => r.to !== undefined && r.from.endsWith("-01") && r.to.endsWith("-01"))
            .map((r) => r.from.slice(0, 7)),
        );
        return sign(db, cutoffNs, scope);
      });
      const months = Object.keys(
        ((cursor as AppleIMessageSyncCursor).dayIndex as IMessageDayIndexData).coverage!.months,
      )
        .filter((m) => /^\d{4}-\d{2}$/.test(m))
        .sort((a, b) => b.localeCompare(a));
      let current = cursor;
      let wrapped = -1;
      // At least one month a run: one run per month reaches them all.
      for (let run = 0; run <= months.length + 1; run++) {
        current = (await source.sync(current)).cursor;
        const coverage = ((current as AppleIMessageSyncCursor).dayIndex as IMessageDayIndexData)
          .coverage!;
        if (wrapped < 0 && coverage.verified === undefined) wrapped = run;
      }
      // The walk resumes where settling left it, reaches the oldest month,
      // and starts over at the newest: one turn covers every month.
      expect(wrapped).toBeGreaterThanOrEqual(0);
      expect(runs[wrapped]).toContain(months[months.length - 1]);
      expect(runs[wrapped + 1]).toContain(months[0]);
      expect([...new Set(runs.slice(0, wrapped + 2).flat())].sort()).toEqual([...months].sort());
    }, 60_000);

    test("a history within one share is read whole on every sync, as before", async () => {
      const { source, cursor } = await settledSource(5000);
      const scopes: unknown[] = [];
      const signer = source as unknown as Signer;
      const sign = signer.signDays.bind(signer);
      vi.spyOn(signer, "signDays").mockImplementation((db, cutoffNs, scope) => {
        scopes.push(scope);
        return sign(db, cutoffNs, scope);
      });
      const quiet = await source.sync(cursor);
      expect(quiet.documents).toEqual([]);
      expect(scopes).toEqual(["all"]);
      expect(quiet.cursor).toEqual(cursor);
    }, 60_000);

    test("the cursor keeps about 18 bytes a day", async () => {
      const { cursor } = await settledSource(100);
      const index = (cursor as AppleIMessageSyncCursor).dayIndex as IMessageDayIndexData;
      const days = DayIndex.decode(index).keys().length;
      expect(days).toBeGreaterThan(400);
      const bytes = JSON.stringify(index.days).length;
      expect(bytes / days).toBeLessThan(26);
    }, 60_000);

    test("a contact renamed reads the whole history once, then the share again", async () => {
      const history = seedHistory(fx, random(919), 900);
      provider = await fx.provider();
      const source = newSource({ budget: 100 });
      const { cursor } = await syncUntilQuiet(source, null);
      fx.renameContact(history.contacts[0]!.pk, "Sarah");
      const scopes: unknown[] = [];
      const signer = source as unknown as Signer;
      const sign = signer.signDays.bind(signer);
      vi.spyOn(signer, "signDays").mockImplementation((db, cutoffNs, scope) => {
        scopes.push(scope);
        return sign(db, cutoffNs, scope);
      });
      const renamed = await source.sync(cursor);
      expect(scopes).toContain("all");
      expect(renamed.documents.some((d) => d.title.includes("Sarah"))).toBe(true);
      scopes.length = 0;
      await source.sync(renamed.cursor);
      expect(scopes).not.toContain("all");
    }, 60_000);

    test("a long check gives the event loop a turn between the ranges it reads", async () => {
      const { source, cursor } = await settledSource(100);
      let turns = 0;
      let running = true;
      const tick = () => {
        turns++;
        if (running) setImmediate(tick);
      };
      setImmediate(tick);
      const turnsAtRange: number[] = [];
      type Dated = { fetchRowsDated: (...args: unknown[]) => unknown };
      const read = (AppleIMessageSource.prototype as unknown as Dated).fetchRowsDated;
      vi.spyOn(source as unknown as Dated, "fetchRowsDated").mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        turnsAtRange.push(turns);
        return read.apply(this, args);
      });
      try {
        await source.sync(cursor);
      } finally {
        running = false;
      }
      expect(turnsAtRange.length).toBeGreaterThan(1);
      for (let i = 1; i < turnsAtRange.length; i++) {
        expect(turnsAtRange[i]).toBeGreaterThan(turnsAtRange[i - 1]!);
      }
    }, 60_000);
  });

  describe("recovers from a cursor it cannot use", () => {
    test("a malformed index is read as absent: the history is checked once, nothing renders, nothing starts over", async () => {
      seedHistory(fx, random(1001), 300);
      provider = await fx.provider();
      const source = newSource({ budget: 60 });
      const { cursor } = await syncUntilQuiet(source, null);
      const broken = {
        ...(cursor as AppleIMessageSyncCursor),
        dayIndex: { days: { x: { y: "short" } } },
      };
      expect(validateAppleIMessageSyncCursor(broken)).not.toBeNull();
      const after = await source.sync(broken);
      // Without a record to compare with, every day is due and renders a
      // share at a time; the gateway is told the full set of ids, so nothing
      // stale survives, and the cursor keeps its place in the history.
      expect(after.presentExternalIds).toBeDefined();
      expect((after.cursor as AppleIMessageSyncCursor).lastRowId).toBe(
        (cursor as AppleIMessageSyncCursor).lastRowId,
      );
      const recovered = await syncUntilQuiet(source, after.cursor);
      const records = DayIndex.decode(
        (recovered.cursor as AppleIMessageSyncCursor).dayIndex as IMessageDayIndexData,
      );
      expect(records.keys().sort()).toEqual(
        Object.keys(legacySnapshot(newSource(), provider.getIMessageDb()!).daySignatures).sort(),
      );
    }, 60_000);
  });
});

/** What differs between two sets of documents, or "" when they are equal. */
function describeDifference(actual: DocumentInput[], expected: DocumentInput[]): string {
  const byId = (docs: DocumentInput[]) => new Map(docs.map((d) => [d.externalId, d]));
  const a = byId(actual);
  const e = byId(expected);
  const lines: string[] = [];
  for (const id of a.keys()) if (!e.has(id)) lines.push(`only held: ${id}`);
  for (const id of e.keys()) if (!a.has(id)) lines.push(`only in a fresh sync: ${id}`);
  for (const [id, doc] of a) {
    const other = e.get(id);
    if (!other || isEqual(doc, other)) continue;
    lines.push(`differs: ${id} (${changedPaths(doc, other).join(", ")})`);
  }
  return lines.slice(0, 15).join("\n");
}

/** The dotted paths at which two values differ, down to the leaves. */
function changedPaths(a: unknown, b: unknown, at = ""): string[] {
  if (isEqual(a, b)) return [];
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a)) {
    return [
      `${at || "value"}: ${JSON.stringify(b)?.slice(0, 60)} → ${JSON.stringify(a)?.slice(0, 60)}`,
    ];
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].flatMap((k) =>
    changedPaths(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
      at ? `${at}.${k}` : k,
    ),
  );
}

function isEqual(a: unknown, b: unknown): boolean {
  try {
    expect(a).toEqual(b);
    return true;
  } catch {
    return false;
  }
}
