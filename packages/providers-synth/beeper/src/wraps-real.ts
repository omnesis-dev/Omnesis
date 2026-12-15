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
 *
 * A chat's `generated` entry stands for one long day of messages, written out
 * here from a few numbers and a sentence rather than spelled out in the
 * fixture: enough text that the day does not fit one document.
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

const fixtureAttachmentSchema = z.object({
  kind: z.enum(["image", "video", "voice", "file"]),
  fileName: z.string().optional(),
  durationSec: z.number().positive().optional(),
  /** What a voice note says, as Beeper transcribed it. */
  transcript: z.string().optional(),
});

const fixtureMessageSchema = z.object({
  /** A cast reference (`self`, or a persona id), or a key of the chat's `bots`. */
  from: z.string().min(1),
  time: z.iso.datetime(),
  text: z.string(),
  /** A name another message of the chat can give as `replyTo`. */
  key: z.string().min(1).optional(),
  /** The `key` of the message this one answers. */
  replyTo: z.string().min(1).optional(),
  edited: z.boolean().default(false),
  /** Deleted on the network: Beeper still lists it, marked, and it is never rendered. */
  deleted: z.boolean().default(false),
  attachments: z.array(fixtureAttachmentSchema).default([]),
  /** One reaction key per reacting participant. */
  reactions: z.array(z.string().min(1)).default([]),
});
type FixtureMessage = z.input<typeof fixtureMessageSchema>;

/**
 * One day of `count` messages, `everySeconds` apart from `startsAt`, written
 * by `from` in turn (two in a row each). `{n}` in `text` is the message's
 * number, from 1.
 */
const generatedDaySchema = z.object({
  startsAt: z.iso.datetime(),
  count: z.number().int().positive().max(5000),
  everySeconds: z.number().int().positive(),
  from: z.array(z.string().min(1)).min(1),
  text: z.string().min(1),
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
        /** Network bots in the chat, by the key a message's `from` names: their display names. */
        bots: z.record(z.string(), z.string().min(1)).default({}),
        messages: z.array(fixtureMessageSchema).default([]),
        generated: generatedDaySchema.optional(),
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
      if (chat.messages.length === 0 && !chat.generated)
        ctx.addIssue({ code: "custom", message: `chat ${chat.id} has no messages` });
      const keys = new Set(chat.messages.flatMap((m) => (m.key ? [m.key] : [])));
      for (const m of chat.messages) {
        if (m.replyTo && !keys.has(m.replyTo))
          ctx.addIssue({ code: "custom", message: `chat ${chat.id}: no message ${m.replyTo}` });
      }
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

/** A network bot of one chat, as that chat's account knows it. */
function bot(key: string, name: string, accountID: string): FakeUser {
  return {
    id: `@${accountID}_bot-${key.replace(/[^a-z0-9]+/gi, "-")}:beeper.example`,
    fullName: name,
    isNetworkBot: true,
  };
}

let messageSeq = 0;

/** What tells a chat's fixture messages who wrote them. */
interface ChatScope {
  id: string;
  accountID: string;
  bots: Readonly<Record<string, string>>;
}

function attachmentJson(a: z.infer<typeof fixtureAttachmentSchema>): Record<string, unknown> {
  const type = a.kind === "image" ? "img" : a.kind === "voice" ? "audio" : a.kind;
  return {
    type: type === "file" ? "unknown" : type,
    ...(a.fileName ? { fileName: a.fileName } : {}),
    ...(a.durationSec ? { duration: a.durationSec } : {}),
    ...(a.kind === "voice" ? { isVoiceNote: true } : {}),
    ...(a.transcript ? { transcription: { transcription: a.transcript } } : {}),
  };
}

/**
 * Fixture messages as Beeper serves them. Ids are handed out in order, and a
 * `replyTo` becomes the id of the message that carries that `key`.
 */
function toMessages(messages: readonly FixtureMessage[], chat: ChatScope): FakeMessage[] {
  const parsed = messages.map((m) => fixtureMessageSchema.parse(m));
  const ids = parsed.map(() => `${chat.id}:${++messageSeq}`);
  const byKey = new Map(parsed.flatMap((m, index) => (m.key ? [[m.key, ids[index]!]] : [])));
  return parsed.map((m, index) => {
    const botName = chat.bots[m.from];
    const sender =
      botName !== undefined ? bot(m.from, botName, chat.accountID) : user(m.from, chat.accountID);
    const linked = m.replyTo ? byKey.get(m.replyTo) : undefined;
    return {
      id: ids[index]!,
      senderID: sender.id,
      senderName: sender.fullName,
      timestamp: m.time,
      text: m.text,
      type: "TEXT",
      isSender: m.from === SELF,
      ...(m.deleted ? { isDeleted: true } : {}),
      // An edit lands a few minutes after the message; only its presence is read.
      ...(m.edited
        ? { editedTimestamp: new Date(Date.parse(m.time) + 5 * 60_000).toISOString() }
        : {}),
      ...(m.attachments.length > 0 ? { attachments: m.attachments.map(attachmentJson) } : {}),
      ...(m.reactions.length > 0
        ? { reactions: m.reactions.map((reactionKey) => ({ reactionKey })) }
        : {}),
      ...(linked ? { raw: { linkedMessageID: linked } } : {}),
    };
  });
}

/** The messages a `generated` day stands for. */
export function generatedMessages(spec: z.infer<typeof generatedDaySchema>): FixtureMessage[] {
  const start = Date.parse(spec.startsAt);
  return Array.from({ length: spec.count }, (_, index) => ({
    from: spec.from[Math.floor(index / 2) % spec.from.length]!,
    time: new Date(start + index * spec.everySeconds * 1000).toISOString(),
    text: spec.text.replaceAll("{n}", String(index + 1)),
  }));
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
      participants: [
        ...chat.participants.map((ref) => user(ref, chat.accountID)),
        ...Object.entries(chat.bots).map(([key, name]) => bot(key, name, chat.accountID)),
      ],
      labels: chat.labels,
      isArchived: chat.archived,
      messages: toMessages(
        [...chat.messages, ...(chat.generated ? generatedMessages(chat.generated) : [])],
        chat,
      ),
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
  const fixture = loadBeeperFixture();
  return fixture.postedLater.map((later) => {
    const chat = fake.chats.get(later.chatId)!;
    const bots = fixture.chats.find((c) => c.id === later.chatId)?.bots ?? {};
    chat.messages.push(...toMessages([later], { id: chat.id, accountID: chat.accountID, bots }));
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
