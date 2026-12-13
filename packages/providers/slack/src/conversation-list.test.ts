// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a Slack day record carries for a filter to match on, and the list the
 * source publishes of the conversations that exist.
 *
 * Every test drives the real source over the fictional Slack server.
 */

import { describe, it, expect } from "vitest";
import { SourceId, ProviderId } from "@omnesis/types";
import {
  FilterListNotReadyError,
  collectFilterList,
  validateDocumentEventProfile,
} from "@omnesis/source-sdk";
import { SlackSource } from "./source.js";
import { CHANNEL, CREDENTIAL, FakeSlack, MemoryAnalytics } from "./fake-slack.js";
import { SLACK_CONVERSATION_FIELD } from "./conversation-list.js";
import { SLACK_OUTPUT_REVISION, profileFor } from "./profile.js";
import { slackTs } from "./types.js";
import provider from "./index.js";
import type { SlackCursor } from "./state.js";
import type { DocumentInput } from "@omnesis/types";

const NOW = Date.parse("2026-05-20T12:00:00Z");
const signal = new AbortController().signal;

const ARCHIVED = { id: "COLD000", name: "old-launch", is_member: true, is_archived: true };
const DM = { id: "DRIVER0", is_im: true, user: "UOTHER0" };
const STRANGER_DM = { id: "DGHOST0", is_im: true, user: "UGHOST0" };

function harness() {
  const server = new FakeSlack();
  const db = new MemoryAnalytics();
  server.conversations = [CHANNEL, ARCHIVED, DM, STRANGER_DM];
  const source = new SlackSource({
    accountId: "TEXAMPLE-USELF00",
    sourceId: SourceId("slack:TEXAMPLE-USELF00"),
    providerId: ProviderId("slack:TEXAMPLE-USELF00"),
    session: false,
    historyDays: 2,
    host: { now: () => new Date(NOW), analytics: db },
    acquire: () => Promise.resolve(CREDENTIAL),
    clientOptions: { fetchImpl: server.fetch, paceMs: 0 },
  });
  return { server, db, source };
}

async function cycle(h: ReturnType<typeof harness>): Promise<DocumentInput[]> {
  let cursor: SlackCursor | null = null;
  const docs: DocumentInput[] = [];
  for (let i = 0; i < 500; i++) {
    const r = await h.source.syncStructured(cursor);
    h.db.commit(r.analytics);
    docs.push(...(r.documents ?? []));
    cursor = r.cursor;
    if (!r.hasMore) return docs;
  }
  throw new Error("cycle did not terminate");
}

describe("slack: the conversation of every day record", () => {
  it("every day carries its conversation's id, and every id is in the list", async () => {
    const h = harness();
    h.server.messages = [{ ts: slackTs(NOW - 3_600_000), user: "UOTHER0", text: "Kickoff notes" }];
    const docs = await cycle(h);
    const carried = docs.map((doc) => (doc.metadata.extra as Record<string, unknown>).channelId);
    const listed = new Set(h.source.listConversations().map((item) => item.id));

    expect(carried.length).toBeGreaterThan(0);
    expect(carried.filter((id) => !listed.has(id as string))).toEqual([]);
  });
});

describe("slack: the list of conversations", () => {
  it("before a cycle has listed the conversations, there is nothing whole to publish", () => {
    expect(() => harness().source.listConversations()).toThrow(FilterListNotReadyError);
  });

  it("lists archived conversations and names a direct message after the other person", async () => {
    const h = harness();
    await cycle(h);
    const items = await collectFilterList(() => h.source.listConversations(), { signal });

    expect(items).toEqual([
      { id: "CEXAMPLE", label: "workshop" },
      { id: "COLD000", label: "old-launch" },
      // Someone the people listing does not know is named by id.
      { id: "DGHOST0", label: "UGHOST0" },
      {
        id: "DRIVER0",
        label: h.server.users.find((u) => u.id === "UOTHER0")?.profile?.display_name,
      },
    ]);
    // The list costs no request of its own: one conversation listing per cycle,
    // asked for with archived conversations included.
    const listings = h.server.calls.filter((c) => c.method === "users.conversations");
    expect(listings.every((c) => c.params.get("exclude_archived") === "false")).toBe(true);
  });

  it("reads no history from an archived conversation", async () => {
    const h = harness();
    await cycle(h);
    const reads = h.server.calls.filter((c) => c.method === "conversations.history");
    expect(reads.some((c) => c.params.get("channel") === ARCHIVED.id)).toBe(false);
  });

  it("a cycle whose conversation listing fails keeps the list of the last whole one", async () => {
    const h = harness();
    await cycle(h);
    const before = h.source.listConversations();
    h.server.conversations = [CHANNEL];
    h.server.outage = true;
    await expect(h.source.syncStructured(null)).rejects.toThrow();

    expect(h.source.listConversations()).toEqual(before);
  });

  it("the official source attaches the producer under the field its profile declares", async () => {
    const official = provider.sources.find((s) => s.id === "slack")!;
    const instance = await official.create(
      {
        sourceId: SourceId("slack:TEXAMPLE-USELF00"),
        providerId: ProviderId("slack:TEXAMPLE-USELF00"),
        host: { configDir: "/nonexistent", now: () => new Date(NOW) },
      } as never,
      { accountId: "TEXAMPLE-USELF00", configDir: "/nonexistent" },
    );
    expect(Object.keys(instance.filterLists ?? {})).toEqual([SLACK_CONVERSATION_FIELD]);
  });
});

describe("slack: what the source declares", () => {
  it("the official source filters on the conversation every stored day carries", () => {
    const official = provider.sources.find((s) => s.id === "slack")!;
    expect(official.contract?.outputRevision).toBe(SLACK_OUTPUT_REVISION);
    expect(() =>
      validateDocumentEventProfile(profileFor(false), "slack", {
        outputRevision: SLACK_OUTPUT_REVISION,
        partitioned: false,
      }),
    ).not.toThrow();
    expect(profileFor(false).metadataFields?.filter((f) => f.filter)).toEqual([
      expect.objectContaining({
        path: SLACK_CONVERSATION_FIELD,
        filter: {
          capability: "membership",
          minVersion: 0,
          scope: "global",
          noun: { one: "conversation", many: "conversations" },
          picker: "search",
        },
      }),
    ]);
  });

  it("the experimental session source declares no filter", () => {
    expect(profileFor(true).metadataFields?.some((f) => f.filter)).toBe(false);
    expect(profileFor(true).personFilter).toBeUndefined();
  });
});
