// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * The wraps-real Beeper twin: the REAL client, chat walk and normalizer over
 * the in-memory `FakeBeeper` server instead of a running Beeper app. The only
 * seams are the client's `fetch`, the sign-in, and the clock the source
 * measures its first history window from.
 *
 * The inbox comes from the active universe's `sources/beeper/fake-corpus.json`:
 * the Beeper user, the chat accounts connected in it, and their chats. People
 * are named by reference into the universe's cast, never spelled out, so a
 * person in a Beeper chat is the same person every other source knows.
 * Messages under `postedLater` are not in Beeper until a test posts them
 * through {@link getBeeperWrapsRealController}, the way a chat gains activity
 * after a sync has passed.
 */

import { z } from "zod";
import {
  loadActiveUniverse,
  loadSourceFixtureJson,
  resolvePerson,
  sourceFixtureClock,
} from "@omnesis/providers-synth-common";
import { FakeBeeper } from "@omnesis/provider-beeper/testing";
import type { FakeMessage, FakeUser } from "@omnesis/provider-beeper/testing";

const BEEPER_DESCRIPTOR_ID = "beeper";
const FIXTURE_FILE = "fake-corpus.json";
const SELF = "self";

const fixtureMessageSchema = z.object({
  /** A cast reference: `self`, or a persona id. */
  from: z.string().min(1),
  time: z.iso.datetime(),
  text: z.string(),
});

const fixtureSchema = z
  .object({
    owner: z.object({ userId: z.string().min(1), username: z.string().min(1) }),
    accounts: z
      .array(
        z.object({
          /** Beeper's account id; also the Omnesis account id of that network's source. */
          accountID: z.string().regex(/^[A-Za-z0-9._-]+$/),
          network: z.string().min(1),
          bridgeType: z.string().min(1),
          status: z.string().optional(),
        }),
      )
      .min(1),
    chats: z.array(
      z.object({
        id: z.string().min(1),
        accountID: z.string().min(1),
        title: z.string().optional(),
        type: z.enum(["single", "group"]).default("single"),
        /** Cast references; `self` is the owner. */
        participants: z.array(z.string()).min(2),
        labels: z.array(z.string()).default([]),
        archived: z.boolean().default(false),
        messages: z.array(fixtureMessageSchema).min(1),
      }),
    ),
    postedLater: z.array(fixtureMessageSchema.extend({ chatId: z.string().min(1) })).default([]),
  })
  .superRefine((fixture, ctx) => {
    const accounts = new Set(fixture.accounts.map((a) => a.accountID));
    const chats = new Set(fixture.chats.map((c) => c.id));
    for (const chat of fixture.chats) {
      if (!accounts.has(chat.accountID))
        ctx.addIssue({ code: "custom", message: `chat ${chat.id} names no account` });
    }
    for (const later of fixture.postedLater) {
      if (!chats.has(later.chatId))
        ctx.addIssue({ code: "custom", message: `postedLater names no chat ${later.chatId}` });
    }
  });

/** `sources/beeper/fake-corpus.json`. */
export type BeeperFakeCorpusFixture = z.infer<typeof fixtureSchema>;

let cachedFixture: BeeperFakeCorpusFixture | null = null;

function loadBeeperFixture(): BeeperFakeCorpusFixture {
  cachedFixture ??= fixtureSchema.parse(
    loadSourceFixtureJson(loadActiveUniverse(), BEEPER_DESCRIPTOR_ID, FIXTURE_FILE),
  );
  return cachedFixture;
}

/** True when the active universe ships a Beeper inbox. */
export function universeHasBeeperCorpus(): boolean {
  try {
    loadBeeperFixture();
    return true;
  } catch {
    return false;
  }
}

/** One source per network the universe's Beeper has connected: its account id and its label. */
export function beeperSources(): Array<{ accountId: string; label: string }> {
  return loadBeeperFixture().accounts.map((account) => ({
    accountId: account.accountID,
    label: `${account.network} via Beeper`,
  }));
}

/**
 * A cast member as one chat account knows them: a user id of that account's
 * own, with the name and the first email of the cast entry.
 */
function user(ref: string, accountID: string): FakeUser {
  const person = resolvePerson(ref);
  const key = ref === SELF ? "self" : ref.replace(/[^a-z0-9]+/gi, "-");
  return {
    id: `@${accountID}_${key}:beeper.example`,
    fullName: person.name,
    ...(person.emails[0] ? { email: person.emails[0] } : {}),
    ...(ref === SELF ? { isSelf: true } : {}),
  };
}

let messageSeq = 0;

function toMessage(
  m: z.infer<typeof fixtureMessageSchema>,
  accountID: string,
  chatId: string,
): FakeMessage {
  const sender = user(m.from, accountID);
  return {
    id: `${chatId}:${++messageSeq}`,
    senderID: sender.id,
    senderName: sender.fullName,
    timestamp: m.time,
    text: m.text,
    type: "TEXT",
    isSender: m.from === SELF,
  };
}

/**
 * The instant the source reads as now: the fixture clock's `syncedAt`, moving
 * forward with real time from the first read. The history window is measured
 * back from it, so the fixture's dated chats stay inside it whenever the suite
 * runs.
 */
let clockOrigin: { fixtureMs: number; realMs: number } | null = null;
export function fixtureNow(): Date {
  clockOrigin ??= {
    fixtureMs: Date.parse(
      sourceFixtureClock(BEEPER_DESCRIPTOR_ID, {
        snapshotDay: "2026-11-20",
        syncedAt: "2026-11-20T18:00:00.000Z",
      }).syncedAt,
    ),
    realMs: Date.now(),
  };
  return new Date(clockOrigin.fixtureMs + (Date.now() - clockOrigin.realMs));
}

/** The test's handle on a live wraps-real source. */
export interface BeeperWrapsRealController {
  /**
   * The simulated Beeper: `down`, `requests`, `failNext`, `accounts`, …
   * Closing Beeper is `server.down = true`.
   */
  server: FakeBeeper;
  /**
   * Post the fixture's `postedLater` messages into their chats from now on,
   * and return them. Each is posted once; a second call returns nothing.
   */
  postLater(): Array<{ chatId: string; time: string }>;
}

let server: FakeBeeper | null = null;
let token: string | null = null;
let posted = false;

/** The one simulated Beeper of this process, built from the universe on first use. */
export function simulatedBeeper(): FakeBeeper {
  if (server) return server;
  const fixture = loadBeeperFixture();
  const fake = new FakeBeeper();
  fake.accounts = [
    {
      accountID: "matrix",
      network: "Beeper",
      bridgeType: "matrix",
      user: { id: fixture.owner.userId, username: fixture.owner.username, isSelf: true },
    },
    ...fixture.accounts.map((account) => ({
      ...account,
      user: user(SELF, account.accountID),
    })),
  ];
  for (const chat of fixture.chats) {
    fake.addChat({
      id: chat.id,
      accountID: chat.accountID,
      title: chat.title,
      type: chat.type,
      participants: chat.participants.map((ref) => user(ref, chat.accountID)),
      labels: chat.labels,
      isArchived: chat.archived,
      messages: chat.messages.map((m) => toMessage(m, chat.accountID, chat.id)),
    });
  }
  server = fake;
  return fake;
}

/** A token the simulated Beeper accepts, minted once as a completed sign-in would. */
export function simulatedAccessToken(): string {
  token ??= simulatedBeeper().issueToken();
  return token;
}

function postLater(): Array<{ chatId: string; time: string }> {
  if (posted) return [];
  posted = true;
  const fake = simulatedBeeper();
  return loadBeeperFixture().postedLater.map((later) => {
    const chat = fake.chats.get(later.chatId)!;
    chat.messages.push(toMessage(later, chat.accountID, chat.id));
    return { chatId: later.chatId, time: later.time };
  });
}

const controllers = new Map<string, BeeperWrapsRealController>();

export function registerController(sourceId: string): void {
  controllers.set(sourceId, { server: simulatedBeeper(), postLater });
}

export function unregisterController(sourceId: string): void {
  controllers.delete(sourceId);
}

/** The controller of a fully qualified `beeper:<account id>` source; every network shares one server. */
export function getBeeperWrapsRealController(
  sourceId: string,
): BeeperWrapsRealController | undefined {
  return controllers.get(sourceId);
}
