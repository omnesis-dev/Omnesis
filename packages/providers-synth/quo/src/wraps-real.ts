// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The wraps-real Quo twin: the REAL client, sync walk, contact lookup and
 * normalizer over the in-memory `FakeQuo` API instead of `api.quo.com`. The
 * only seams are the client's `fetch`, the sign-in, and the clock the source
 * reads its first sync's history window from.
 *
 * The workspace comes from the active universe's
 * `sources/quo-messages/fake-corpus.json`: its organization, numbers,
 * contacts and texts. Its calls, when the universe has any, come from
 * `sources/quo-calls/fake-corpus.json`, each with its summary, transcript or
 * voicemail. Texts under `listedLater` are not listed until a test
 * releases them through {@link getQuoWrapsRealController}, the way Quo lists
 * a new text, or one whose delivery settled late, after a sync has passed.
 */

import { z } from "zod";
import {
  loadActiveUniverse,
  loadSourceFixtureJson,
  sourceFixtureClock,
} from "@omnesis/providers-synth-common";
import { FakeQuo } from "@omnesis/provider-quo/testing";
import type { FakeCall, FakeMessage } from "@omnesis/provider-quo/testing";

const QUO_DESCRIPTOR_ID = "quo-messages";
const QUO_CALLS_DESCRIPTOR_ID = "quo-calls";
/** The workspace member every fixture call is answered or placed by, as the texts' `userId`. */
const MEMBER_ID = "USexample01";
const FIXTURE_FILE = "fake-corpus.json";

/** The key the twin's context presents; the simulated API knows it. */
export const SIMULATED_API_KEY = "synthetic-quo-key";

const fixtureMessageSchema = z.object({
  id: z.string().regex(/^AC[A-Za-z0-9]+$/),
  direction: z.enum(["incoming", "outgoing"]),
  from: z.string(),
  to: z.array(z.string()).min(1),
  phoneNumberId: z.string().nullable(),
  conversationId: z.string().min(1),
  text: z.string(),
  createdAt: z.iso.datetime(),
  status: z.string().optional(),
  media: z.array(z.object({ url: z.string(), type: z.string().nullable() })).optional(),
});
type FixtureMessage = z.infer<typeof fixtureMessageSchema>;

const fixtureSchema = z.object({
  organization: z.object({ id: z.string().regex(/^OR[A-Za-z0-9]+$/), name: z.string() }),
  phoneNumbers: z.array(z.object({ id: z.string(), phoneNumber: z.string(), name: z.string() })),
  contacts: z.array(
    z.object({
      firstName: z.string().nullable(),
      lastName: z.string().nullable(),
      company: z.string().nullable(),
      phones: z.array(z.string()).min(1),
    }),
  ),
  messages: z.array(fixtureMessageSchema),
  listedLater: z.array(fixtureMessageSchema).default([]),
});

const fixtureCallSchema = z.object({
  id: z.string().regex(/^AC[A-Za-z0-9]+$/),
  direction: z.enum(["incoming", "outgoing"]),
  status: z.string(),
  phoneNumberId: z.string(),
  /** The outside party: the caller of an incoming call. */
  from: z.string().optional(),
  /** The outside party: the callee of an outgoing call. */
  to: z.string().optional(),
  createdAt: z.iso.datetime(),
  duration: z.number().int().min(0),
  summary: z.array(z.string()).optional(),
  nextSteps: z.array(z.string()).optional(),
  transcript: z
    .array(z.object({ speaker: z.string(), member: z.boolean().optional(), text: z.string() }))
    .optional(),
  voicemail: z.string().optional(),
});
type FixtureCall = z.infer<typeof fixtureCallSchema>;

/** `sources/quo-calls/fake-corpus.json`. */
const callsFixtureSchema = z.object({ calls: z.array(fixtureCallSchema) });

/** `sources/quo-messages/fake-corpus.json`. */
export type QuoFakeCorpusFixture = z.infer<typeof fixtureSchema>;

let cachedFixture: QuoFakeCorpusFixture | null = null;

function loadQuoFixture(): QuoFakeCorpusFixture {
  cachedFixture ??= fixtureSchema.parse(
    loadSourceFixtureJson(loadActiveUniverse(), QUO_DESCRIPTOR_ID, FIXTURE_FILE),
  );
  return cachedFixture;
}

/** The universe's calls, or none when it ships no `quo-calls` fixture. */
function loadCallsFixture(): FixtureCall[] {
  let raw: unknown;
  try {
    raw = loadSourceFixtureJson(loadActiveUniverse(), QUO_CALLS_DESCRIPTOR_ID, FIXTURE_FILE);
  } catch {
    return [];
  }
  return callsFixtureSchema.parse(raw).calls;
}

/** True when the active universe ships a Quo workspace. */
export function universeHasQuoCorpus(): boolean {
  try {
    loadQuoFixture();
    return true;
  } catch {
    return false;
  }
}

/** The workspace the universe connects: its organization, which is the account. */
export function quoOrganization(): QuoFakeCorpusFixture["organization"] {
  return loadQuoFixture().organization;
}

/** A fixture text as Quo serves it: settled, never edited, delivered if sent. */
function toMessage(m: FixtureMessage): FakeMessage {
  const outgoing = m.direction === "outgoing";
  return {
    ...m,
    userId: outgoing ? "USexample01" : null,
    status: m.status ?? (outgoing ? "delivered" : "received"),
    updatedAt: m.createdAt,
    media: (m.media ?? []).map((item) => ({ url: item.url, type: item.type })),
  };
}

/** A fixture call as Quo serves it: settled, answered by the member when it lasted. */
function toCall(c: FixtureCall, lineNumber: string): FakeCall {
  const outgoing = c.direction === "outgoing";
  const outside = (outgoing ? c.to : c.from) ?? "anonymous";
  const start = Date.parse(c.createdAt);
  const answered = c.duration > 0;
  const own = { phoneNumber: lineNumber, actorId: MEMBER_ID };
  const other = { phoneNumber: outside, actorId: null };
  return {
    id: c.id,
    phoneNumberId: c.phoneNumberId,
    actorId: MEMBER_ID,
    direction: c.direction,
    status: c.status,
    participants: outgoing ? [own, other] : [other, own],
    answeredAt: answered ? new Date(start + 5_000).toISOString() : null,
    answeredBy: answered && !outgoing ? MEMBER_ID : null,
    initiatedBy: outgoing ? MEMBER_ID : null,
    completedAt: new Date(start + 5_000 + c.duration * 1000).toISOString(),
    createdAt: c.createdAt,
    updatedAt: new Date(start + 5_000 + c.duration * 1000).toISOString(),
    callRoute: outgoing ? null : "phone-number",
    duration: c.duration,
    forwardedFrom: null,
    forwardedTo: null,
    aiHandled: null,
    summary: c.summary
      ? {
          status: "completed",
          type: "human",
          summary: c.summary,
          nextSteps: c.nextSteps ?? [],
          jobs: null,
          title: null,
        }
      : { status: "absent", type: null, summary: null, nextSteps: null, jobs: null, title: null },
    ...(c.voicemail
      ? {
          voicemail: {
            id: `VM${c.id.slice(2)}`,
            status: "completed" as const,
            duration: 15,
            recordingUrl: null,
            transcript: c.voicemail,
          },
        }
      : {}),
  };
}

/**
 * The instant the source reads as now: the fixture clock's `syncedAt`, moving
 * forward with real time from the first read. The history window is measured
 * back from it, so the fixture's dated texts stay inside it whenever the
 * suite runs, while the source's caches still age.
 */
let clockOrigin: { fixtureMs: number; realMs: number } | null = null;
export function fixtureNow(): Date {
  clockOrigin ??= {
    fixtureMs: Date.parse(
      sourceFixtureClock(QUO_DESCRIPTOR_ID, {
        snapshotDay: "2026-11-20",
        syncedAt: "2026-11-20T18:00:00.000Z",
      }).syncedAt,
    ),
    realMs: Date.now(),
  };
  return new Date(clockOrigin.fixtureMs + (Date.now() - clockOrigin.realMs));
}

/** The test's handle on a live wraps-real source. */
export interface QuoWrapsRealController {
  /** The simulated API: `add`, `addContact`, `requests`, `failNext`, `outage`, … */
  server: FakeQuo;
  /**
   * List the fixture's `listedLater` texts from now on, and return them. Each
   * is released once; a second call returns nothing.
   */
  releaseListedLater(): FakeMessage[];
}

let server: FakeQuo | null = null;
let released = false;

/** The one simulated API of this process, built from the universe on first use. */
export function simulatedQuo(): FakeQuo {
  if (server) return server;
  const fixture = loadQuoFixture();
  const fake = new FakeQuo({
    apiKey: SIMULATED_API_KEY,
    orgId: fixture.organization.id,
    orgName: fixture.organization.name,
    phoneNumbers: fixture.phoneNumbers,
  });
  for (const contact of fixture.contacts) fake.addContact(contact);
  for (const message of fixture.messages) fake.add(toMessage(message));
  // Members are named nowhere in the universe; a transcript names the member's line instead.
  fake.users.length = 0;
  for (const call of loadCallsFixture()) {
    const line = fixture.phoneNumbers.find((n) => n.id === call.phoneNumberId);
    if (!line)
      throw new Error(`Quo call fixture ${call.id} names an unknown number ${call.phoneNumberId}`);
    fake.addCall(toCall(call, line.phoneNumber));
    if (call.transcript) {
      fake.setTranscript(
        call.id,
        call.transcript.map((t) => ({
          speaker: t.speaker,
          actorId: t.member ? MEMBER_ID : null,
          text: t.text,
        })),
      );
    }
  }
  server = fake;
  return fake;
}

function releaseListedLater(): FakeMessage[] {
  if (released) return [];
  released = true;
  return loadQuoFixture().listedLater.map((m) => simulatedQuo().add(toMessage(m)));
}

const controllers = new Map<string, QuoWrapsRealController>();

export function registerController(sourceId: string): void {
  controllers.set(sourceId, { server: simulatedQuo(), releaseListedLater });
}

export function unregisterController(sourceId: string): void {
  controllers.delete(sourceId);
}

/** The controller of a fully qualified `quo-messages:<organization>` or `quo-calls:<organization>` source. */
export function getQuoWrapsRealController(sourceId: string): QuoWrapsRealController | undefined {
  return controllers.get(sourceId);
}
