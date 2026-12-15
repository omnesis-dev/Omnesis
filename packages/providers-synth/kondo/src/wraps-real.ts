// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The wraps-real Kondo twin: the REAL MCP client, inbox walk and normalizer
 * over the in-memory `FakeKondo` server instead of Kondo's relay. The only
 * seams are the client's `fetch`, the sign-in, and the clock the source
 * measures its first history window from.
 *
 * The inbox comes from the active universe's `sources/kondo/fake-corpus.json`:
 * its owner, labels, the LinkedIn members in it and their chats. Messages under
 * `postedLater` are not in Kondo until a test posts them through
 * {@link getKondoWrapsRealController}, the way a chat gains activity after a
 * sync has passed.
 *
 * A chat's `generated` entry stands for one long day of messages, written out
 * here from a few numbers and a sentence rather than spelled out in the
 * fixture: enough text that the day does not fit one document.
 */

import { z } from "zod";
import {
  loadActiveUniverse,
  loadSourceFixtureJson,
  sourceFixtureClock,
} from "@omnesis/providers-synth-common";
import { FakeKondo } from "@omnesis/provider-kondo/testing";
import type { FakeMessage, FakeParticipant } from "@omnesis/provider-kondo/testing";

const KONDO_DESCRIPTOR_ID = "kondo";
const FIXTURE_FILE = "fake-corpus.json";
const SELF = "self";

const memberSchema = z.object({
  fullName: z.string(),
  profileUrn: z.string().regex(/^[0-9]+$/),
  profileUrl: z.url().optional(),
});

const fixtureMessageSchema = z.object({
  /** `self`, or a key of `members`. */
  from: z.string().min(1),
  time: z.iso.datetime(),
  text: z.string(),
});

type FixtureMessage = z.infer<typeof fixtureMessageSchema>;

/**
 * One day of `count` messages, `everySeconds` apart from `startsAt`, written by
 * `from` in turn, two messages each. `{n}` in `text` is the message's number,
 * from 1.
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
    owner: memberSchema,
    labels: z.array(z.object({ key: z.string().min(1), name: z.string().min(1) })),
    members: z.record(z.string(), memberSchema),
    chats: z.array(
      z.object({
        threadKey: z.string().min(1),
        /** `self`, or keys of `members`. */
        participants: z.array(z.string()).min(2),
        labelKeys: z.array(z.string()).default([]),
        archived: z.boolean().default(false),
        messages: z.array(fixtureMessageSchema).default([]),
        generated: generatedDaySchema.optional(),
      }),
    ),
    postedLater: z.array(fixtureMessageSchema.extend({ threadKey: z.string().min(1) })).default([]),
  })
  .superRefine((fixture, ctx) => {
    const known = (key: string) => key === SELF || Object.hasOwn(fixture.members, key);
    const threads = new Set(fixture.chats.map((chat) => chat.threadKey));
    for (const chat of fixture.chats) {
      if (chat.messages.length === 0 && !chat.generated)
        ctx.addIssue({ code: "custom", message: `chat ${chat.threadKey} has no messages` });
      const senders = [...chat.messages.map((m) => m.from), ...(chat.generated?.from ?? [])];
      for (const key of [...chat.participants, ...senders]) {
        if (!known(key)) ctx.addIssue({ code: "custom", message: `unknown member ${key}` });
      }
    }
    for (const later of fixture.postedLater) {
      if (!threads.has(later.threadKey))
        ctx.addIssue({ code: "custom", message: `postedLater names no chat ${later.threadKey}` });
      if (!known(later.from))
        ctx.addIssue({ code: "custom", message: `unknown member ${later.from}` });
    }
  });

/** `sources/kondo/fake-corpus.json`. */
export type KondoFakeCorpusFixture = z.infer<typeof fixtureSchema>;

let cachedFixture: KondoFakeCorpusFixture | null = null;

function loadKondoFixture(): KondoFakeCorpusFixture {
  cachedFixture ??= fixtureSchema.parse(
    loadSourceFixtureJson(loadActiveUniverse(), KONDO_DESCRIPTOR_ID, FIXTURE_FILE),
  );
  return cachedFixture;
}

/** True when the active universe ships a Kondo inbox. */
export function universeHasKondoCorpus(): boolean {
  try {
    loadKondoFixture();
    return true;
  } catch {
    return false;
  }
}

/** The LinkedIn member whose inbox the universe connects; the account is their member id. */
export function kondoOwner(): KondoFakeCorpusFixture["owner"] {
  return loadKondoFixture().owner;
}

function participant(key: string): FakeParticipant {
  const fixture = loadKondoFixture();
  return key === SELF ? fixture.owner : fixture.members[key]!;
}

/** A fixture message as Kondo serves it: the sender's name, and whether the owner wrote it. */
function toMessage(m: FixtureMessage): FakeMessage {
  return {
    sender: participant(m.from).fullName,
    self: m.from === SELF,
    time: m.time,
    text: m.text,
  };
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
      sourceFixtureClock(KONDO_DESCRIPTOR_ID, {
        snapshotDay: "2026-11-20",
        syncedAt: "2026-11-20T18:00:00.000Z",
      }).syncedAt,
    ),
    realMs: Date.now(),
  };
  return new Date(clockOrigin.fixtureMs + (Date.now() - clockOrigin.realMs));
}

/** The test's handle on a live wraps-real source. */
export interface KondoWrapsRealController {
  /**
   * The simulated Kondo: `tabConnected`, `calls`, `forbidden`, `failNext`, …
   * Closing the Kondo tab is `server.tabConnected = false`.
   */
  server: FakeKondo;
  /**
   * Post the fixture's `postedLater` messages into their chats from now on,
   * and return them. Each is posted once; a second call returns nothing.
   */
  postLater(): Array<FakeMessage & { threadKey: string }>;
}

let server: FakeKondo | null = null;
let grant: string | null = null;
let posted = false;

/** The one simulated Kondo of this process, built from the universe on first use. */
export function simulatedKondo(): FakeKondo {
  if (server) return server;
  const fixture = loadKondoFixture();
  const fake = new FakeKondo({ labels: fixture.labels, linkedin: fixture.owner.fullName });
  for (const chat of fixture.chats) {
    fake.addChat({
      threadKey: chat.threadKey,
      profileUrn: fixture.owner.profileUrn,
      participants: chat.participants.map(participant),
      labelKeys: chat.labelKeys,
      archived: chat.archived,
      messages: [
        ...chat.messages,
        ...(chat.generated ? generatedMessages(chat.generated) : []),
      ].map(toMessage),
    });
  }
  server = fake;
  return fake;
}

/** An access token the simulated Kondo accepts, minted once as a completed sign-in would. */
export function simulatedAccessToken(): string {
  grant ??= simulatedKondo().issueGrant("synthetic-kondo").accessToken;
  return grant;
}

function postLater(): Array<FakeMessage & { threadKey: string }> {
  if (posted) return [];
  posted = true;
  return loadKondoFixture().postedLater.map((later) => {
    const message = toMessage(later);
    simulatedKondo().post(later.threadKey, message);
    return { ...message, threadKey: later.threadKey };
  });
}

const controllers = new Map<string, KondoWrapsRealController>();

export function registerController(sourceId: string): void {
  controllers.set(sourceId, { server: simulatedKondo(), postLater });
}

export function unregisterController(sourceId: string): void {
  controllers.delete(sourceId);
}

/** The controller of a fully qualified `kondo:<member id>` source. */
export function getKondoWrapsRealController(
  sourceId: string,
): KondoWrapsRealController | undefined {
  return controllers.get(sourceId);
}
