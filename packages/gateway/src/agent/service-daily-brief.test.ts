// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Morning brief conversation: one standing, pinned, undeletable thread
 * that each morning's brief is appended to as an assistant message. A reply
 * runs as an ordinary chat turn whose model context starts at the latest
 * brief, with that brief's items in the system prompt.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "@omnesis/core";
import { createFreshTestMemoryDatabase } from "../testing/fresh-database.js";
import {
  sendMorningBrief,
  recoverMorningDeliveries,
  type MorningBriefSenderDeps,
} from "../brain/observations/morning-brief.js";
import {
  pendingMorningDeliveries,
  prepareMorningDelivery,
} from "../brain/storage/morning-delivery.js";
import {
  markMorningBriefSent,
  getSentMorningBrief,
  listMorningBriefReferences,
  listMorningBriefItemsForMessage,
  replaceMorningBriefItems,
} from "../brain/storage/morning-brief-items.js";
import { createObservation, getObservation } from "../brain/storage/observations.js";
import {
  AgentError,
  AgentService,
  type AgentServiceDeps,
  MORNING_BRIEF_REDACTED_TEXT,
  MORNING_BRIEF_TITLE,
} from "./service.js";
import { StoredConversationReader } from "./conversation-reader.js";
import { FsConversationStore, DAILY_BRIEF_REF_LIMIT } from "./conversation-store.js";
import type { ChatBackend, ChatMessage, DocumentPort, SearchPort, TurnInput } from "@omnesis/agent";
import type { AgentEvent } from "@omnesis/core";

const stubSearch: SearchPort = {
  async search(input) {
    return { query: input.query, durationMs: 1, results: [] };
  },
};
const stubDocument: DocumentPort = { fetch: async () => null };

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function capturingBackend(seen: TurnInput[]): ChatBackend {
  return {
    name: "scripted",
    model: "scripted-model",
    // eslint-disable-next-line @typescript-eslint/require-await
    async *runTurn(input: TurnInput): AsyncIterable<AgentEvent> {
      seen.push(input);
      const ids = { sessionId: input.sessionId, messageId: input.messageId };
      yield { type: "agent.message.start", payload: { ...ids, role: "assistant" } };
      yield { type: "agent.text.delta", payload: { ...ids, delta: "Done — moved it to Friday." } };
      yield { type: "agent.message.end", payload: { ...ids, stopReason: "end_turn" } };
    },
  };
}

function makeService(
  options: Pick<
    AgentServiceDeps,
    "readState" | "notifyConversation" | "refreshAfterRedaction"
  > = {},
  existingDir?: string,
) {
  const dir = existingDir ?? mkdtempSync(join(tmpdir(), "omnesis-daily-brief-test-"));
  if (!existingDir) tempDirs.push(dir);
  const store = new FsConversationStore(dir);
  const seen: TurnInput[] = [];
  let n = 0;
  const service = new AgentService({
    backendFactory: () => capturingBackend(seen),
    ports: { search: stubSearch, document: stubDocument },
    systemPrompt: "default chat prompt",
    sessionIdGen: () => `s_${++n}`,
    idleTimeoutMs: 60_000,
    store,
    ...options,
  });
  return { service, store, seen, dir };
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 100; i += 1) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out");
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const brief = (day: string) => ({
  day,
  runId: `run_${day}`,
  text: `Good morning. Two things for ${day}: the lease form, and Maya's train.`,
  notify: false,
});

describe("Morning brief conversation", () => {
  it("creates one pinned conversation and appends each day to it", async () => {
    const { service, store } = makeService();
    const first = await service.appendMorningBrief(brief("2026-03-10"));
    const second = await service.appendMorningBrief(brief("2026-03-11"));
    expect(second.conversationId).toBe(first.conversationId);
    expect(second.messageId).not.toBe(first.messageId);

    const record = await store.load(first.conversationId);
    expect(record).toMatchObject({ title: MORNING_BRIEF_TITLE, pinned: true });
    expect(record!.messages.map((m) => m.role)).toEqual(["assistant", "assistant"]);
    expect(record!.origin).toEqual({
      kind: "daily_brief",
      runId: "run_2026-03-11",
      briefs: [
        {
          day: "2026-03-10",
          messageIndex: 0,
          messageId: first.messageId,
          sentAt: expect.stringMatching(ISO_UTC),
        },
        {
          day: "2026-03-11",
          messageIndex: 1,
          messageId: second.messageId,
          sentAt: expect.stringMatching(ISO_UTC),
        },
      ],
    });
    const listed = await store.list();
    expect(listed.filter((c) => c.origin?.kind === "daily_brief")).toHaveLength(1);
  });

  it.each(["retry", "recovery", "unpublished"])(
    "applies only the original delivery after interrupted publication (%s)",
    async (mode) => {
      const { service, store } = makeService();
      const db = createFreshTestMemoryDatabase();
      try {
        const now = Date.parse("2026-03-10T07:00:00Z");
        const day = "2026-03-10";
        for (const id of ["presented", "omitted", "replacement"]) {
          createObservation(db, { id, summary: id, createdByRun: "first" }, now - 1);
        }
        for (const id of ["earlier", "later"])
          db.prepare(
            `INSERT INTO documents
          (id, provider_id, source_id, external_id, title, content, content_hash,
           source_created_at, source_updated_at, ingested_at, updated_at)
          VALUES (?, 'p', 'files:fixture', ?, 'One', 'Body', 'h', '2026-03-10', '2026-03-10', '2026-03-10', '2026-03-10')`,
          ).run(id, id);
        replaceMorningBriefItems(db, day, "first", ["presented", "omitted"]);
        const deps: MorningBriefSenderDeps = {
          db,
          getPort: () => service,
          clock: () => now,
          getPushEnabled: () => false,
          log: createLogger("test").child("receipt"),
          prepare: async (input, ts) => prepareMorningDelivery(db, input, ts),
          markSent: async (input, ts) => markMorningBriefSent(db, input, ts),
        };
        const save = store.save.bind(store);
        if (mode === "unpublished")
          store.save = async () => {
            throw new Error("Interrupted");
          };
        await expect(
          sendMorningBrief(
            {
              ...deps,
              markSent: async () => {
                throw new Error("Interrupted");
              },
            },
            {
              day,
              runId: "first",
              text: "First schedule.",
              omittedObservationIds: ["omitted"],
              referenceDocumentIds: ["earlier"],
            },
          ),
        ).rejects.toThrow("Interrupted");
        store.save = save;
        expect(pendingMorningDeliveries(db)).toHaveLength(1);
        expect(getObservation(db, "presented")?.state).toBe("live");
        expect(getSentMorningBrief(db, day)).toBeNull();
        replaceMorningBriefItems(db, day, "second", ["replacement"]);
        if (mode !== "retry") await recoverMorningDeliveries(db, service, deps.markSent);
        if (mode === "unpublished") expect(getSentMorningBrief(db, day)).toBeNull();
        else if (mode === "recovery") expect(getSentMorningBrief(db, day)?.runId).toBe("first");
        await sendMorningBrief(deps, {
          day,
          runId: "second",
          text: "Second schedule.",
          referenceDocumentIds: ["later"],
        });
        const result = getSentMorningBrief(db, day)!;
        const original = mode !== "unpublished";
        expect(result.runId).toBe(original ? "first" : "second");
        expect(pendingMorningDeliveries(db)).toEqual([]);
        const record = await store.load(result.conversationId);
        expect(record?.messages).toEqual([
          {
            role: "assistant",
            parts: [{ kind: "text", text: original ? "First schedule." : "Second schedule." }],
          },
        ]);
        expect(listMorningBriefReferences(db, result)).toEqual([original ? "earlier" : "later"]);
        expect(
          listMorningBriefItemsForMessage(db, result.messageId).map((item) => item.observationId),
        ).toEqual(original ? ["presented", "omitted"] : ["replacement"]);
        expect(getObservation(db, "presented")?.state).toBe(original ? "shipped" : "live");
        expect(getObservation(db, "omitted")?.state).toBe(original ? "dropped" : "live");
        expect(getObservation(db, "replacement")?.state).toBe(original ? "live" : "shipped");
      } finally {
        db.close();
      }
    },
  );

  it("recovers multiple pending days with one read and retains a backdated retry", async () => {
    const { service, store } = makeService();
    const db = createFreshTestMemoryDatabase();
    try {
      const first = await service.appendMorningBrief(brief("2026-03-01"));
      const { conversationId } = first;
      for (const d of [2, 3, 4, 5, 6, 7, 8, 1]) {
        expect(
          prepareMorningDelivery(
            db,
            {
              day: "2026-03-0" + d,
              messageId: d === 1 ? first.messageId : "not-published-" + d,
              conversationId,
              runId: "run_" + d,
              rankedObservationIds: [],
            },
            d,
          ),
        ).toBe(true);
      }
      expect(pendingMorningDeliveries(db)).toHaveLength(7);
      const load = store.load.bind(store);
      let reads = 0;
      store.load = async (id, options) => {
        reads++;
        return load(id, options);
      };
      await recoverMorningDeliveries(db, service, async (input, ts) =>
        markMorningBriefSent(db, input, ts),
      );
      expect(reads).toBe(1);
      expect(getSentMorningBrief(db, "2026-03-01")?.messageId).toBe(first.messageId);
      expect(pendingMorningDeliveries(db)).toHaveLength(6);
    } finally {
      db.close();
    }
  });

  it("checks the calendar after writing the draft, discards it on change and can retry", async () => {
    const { service, store, dir } = makeService();
    const first = await service.appendMorningBrief(brief("2026-03-10"));
    const staged = () => readdirSync(dir).filter((file) => file.includes(".tmp-"));
    const next = brief("2026-03-11");
    await expect(
      service.appendMorningBrief({
        ...next,
        async checkCalendar() {
          expect(staged()).toHaveLength(1);
          throw new Error("Event moved");
        },
      }),
    ).rejects.toThrow("Event moved");
    expect(staged()).toEqual([]);
    expect((await store.load(first.conversationId))?.messages).toHaveLength(1);
    await service.appendMorningBrief(next);
    expect((await store.load(first.conversationId))?.messages).toHaveLength(2);
  });

  it("checks the draft inside the store lock before publishing the conversation", async () => {
    const { service, store } = makeService();
    const first = await service.appendMorningBrief(brief("2026-03-10"));
    const save = store.save.bind(store);
    let changed = false;
    store.save = (record, assertCurrent) => {
      // An unrelated store operation is ahead of the draft in the queue.
      void store.runExclusive(async () => {
        changed = true;
      });
      return save(record, assertCurrent);
    };
    const next = brief("2026-03-11");
    await expect(
      service.appendMorningBrief({
        ...next,
        assertCurrent: () => {
          if (changed) throw new Error("Draft changed");
        },
      }),
    ).rejects.toThrow("Draft changed");
    expect((await store.load(first.conversationId))!.messages).toHaveLength(1);
    await service.appendMorningBrief(next);
    expect((await store.load(first.conversationId))!.messages).toHaveLength(2);
  });

  it("does not push a stored message that became outdated before notification", async () => {
    let changed = false;
    const pushed: string[] = [];
    const { service, store } = makeService({
      readState: {
        agentContentArrived: async () => {
          changed = true;
          return { notify: true };
        },
        markSeen: async () => undefined,
        expectContentViewed: () => undefined,
        finishExpectedContent: () => undefined,
        isViewing: () => false,
        unreadAmong: () => new Set(),
        forget: async () => undefined,
        viewingTtlMs: () => 1000,
      },
      notifyConversation: (message) => {
        pushed.push(message.body);
      },
    });
    const { conversationId } = await service.appendMorningBrief({
      ...brief("2026-03-10"),
      notify: true,
      assertCurrent: () => {
        if (changed) throw new Error("Source corrected");
      },
    });
    expect(changed).toBe(true);
    expect((await store.load(conversationId))!.messages).toHaveLength(1);
    expect(pushed).toEqual([]);
  });

  it("keeps a user's unpin across later briefs", async () => {
    const { service, store } = makeService();
    const { conversationId } = await service.appendMorningBrief(brief("2026-03-10"));
    await service.setConversationPinned(conversationId, false);
    await service.appendMorningBrief(brief("2026-03-11"));
    expect((await store.load(conversationId))!.pinned).toBe(false);
  });

  it("bounds the brief references it keeps", async () => {
    const { service, store } = makeService();
    let id = "";
    for (let i = 0; i < DAILY_BRIEF_REF_LIMIT + 3; i += 1) {
      id = (await service.appendMorningBrief({ ...brief(`day-${i}`), text: `brief ${i}` }))
        .conversationId;
    }
    const origin = (await store.load(id))!.origin;
    expect(origin?.kind === "daily_brief" && origin.briefs.length).toBe(DAILY_BRIEF_REF_LIMIT);
    expect(origin?.kind === "daily_brief" && origin.briefs.at(-1)?.day).toBe(
      `day-${DAILY_BRIEF_REF_LIMIT + 2}`,
    );
  });

  it("can withdraw a brief beyond the recent references after a reply and restart", async () => {
    const { service, store, dir, seen } = makeService();
    const firstDay = "2026-01-01";
    const first = await service.appendMorningBrief(brief(firstDay));
    const { conversationId } = first;
    // An older transcript has an assistant message with no remaining reference.
    // Even identical text cannot establish which message it was.
    const original = (await store.load(conversationId))!;
    if (original.origin?.kind !== "daily_brief") throw new Error("Missing brief origin");
    original.messages.unshift(structuredClone(original.messages[0]!));
    original.origin.briefs[0]!.messageIndex = 1;
    await store.save(original);
    for (let i = 1; i <= DAILY_BRIEF_REF_LIMIT; i++) {
      const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      await service.appendMorningBrief(brief(day));
    }

    const visible = await new StoredConversationReader(store).loadConversation(conversationId);
    expect(JSON.stringify(visible)).not.toContain(first.messageId);
    const session = await service.createSession("token:t1", { resumeFromId: conversationId });
    expect(JSON.stringify(session)).not.toContain(first.messageId);
    service.sendMessage("token:t1", conversationId, "What is next?");
    await waitFor(
      () => Promise.resolve(service.conversationControls(conversationId).busy),
      (busy) => !busy,
    );
    expect(seen.at(-1)?.history).toHaveLength(2);
    expect(JSON.stringify(seen.at(-1)?.history)).not.toContain(firstDay);
    await service.dispose();
    await store.close();

    const restarted = makeService({}, dir);
    expect(await restarted.service.redactMorningBrief(conversationId, first.messageId)).toBe(true);
    const record = (await restarted.store.load(conversationId))!;
    expect(record.messages[0]).toEqual(original.messages[0]);
    expect(record.messages[1]?.parts).toEqual([
      { kind: "text", text: MORNING_BRIEF_REDACTED_TEXT },
    ]);
    expect(record.messages.slice(2, -2)).toEqual(visible!.messages.slice(2));
    expect(record.messages.slice(-2).map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(record.origin).toEqual(visible!.origin);
    expect((await restarted.service.publishedMorningBriefs(conversationId)).get(firstDay)).toBe(
      first.messageId,
    );
    expect(await restarted.service.appendMorningBrief(brief(firstDay))).toEqual(first);
    expect(await restarted.service.redactMorningBrief(conversationId, "mb_missing")).toBe(false);

    // A replacement at the archived index must never inherit the old identity.
    record.messages[1] = structuredClone(original.messages[0]!);
    await restarted.store.save(record);
    expect(await restarted.service.redactMorningBrief(conversationId, first.messageId)).toBe(false);
    expect((await restarted.store.load(conversationId))?.messages[1]).toEqual(original.messages[0]);
  });

  it("appends a day once, even when asked again", async () => {
    const { service, store } = makeService();
    const first = await service.appendMorningBrief(brief("2026-03-10"));
    const again = await service.appendMorningBrief(brief("2026-03-10"));
    expect(again).toEqual(first);
    expect((await store.load(first.conversationId))!.messages).toHaveLength(1);
  });

  it("preserves a known thread through a broken file, an ordinary list and a restart", async () => {
    const { service, store, dir } = makeService();
    const first = await service.appendMorningBrief(brief("2026-03-10"));
    const path = join(dir, first.conversationId + ".json");
    const good = readFileSync(path, "utf8");
    for (const broken of [
      "{incomplete",
      JSON.stringify({ ...JSON.parse(good), id: "s_other" }),
      JSON.stringify({ ...JSON.parse(good), origin: undefined }),
    ]) {
      writeFileSync(path, broken);
      await store.list();
      await expect(store.list({ requireReadable: true })).rejects.toThrow();
    }
    writeFileSync(path, "{incomplete");
    await store.list();
    const resumed = makeService({}, dir);
    await expect(resumed.service.publishedMorningBriefs(first.conversationId)).rejects.toThrow();
    await expect(resumed.service.appendMorningBrief(brief("2026-03-11"))).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe("{incomplete");
    writeFileSync(path, good);
    const next = await resumed.service.appendMorningBrief(brief("2026-03-11"));
    expect(next.conversationId).toBe(first.conversationId);
    expect((await resumed.store.load(first.conversationId))?.messages).toHaveLength(2);
  });

  it("refuses the append when the listed thread cannot be loaded and retries the same day safely", async () => {
    const { service, store } = makeService();
    const first = await service.appendMorningBrief(brief("2026-03-10"));
    const load = store.load.bind(store);
    const original = await load(first.conversationId);
    let reads = 0;
    store.load = async (id) => (++reads === 1 ? null : load(id));
    await expect(service.appendMorningBrief(brief("2026-03-10"))).rejects.toMatchObject({
      code: "agent_unavailable",
    });
    expect(await load(first.conversationId)).toEqual(original);
    expect(await service.appendMorningBrief(brief("2026-03-10"))).toEqual(first);
    expect(reads).toBe(2);
    await service.appendMorningBrief(brief("2026-03-11"));
    expect(reads).toBe(3);
    expect((await load(first.conversationId))?.messages).toHaveLength(2);
  });

  it("waits for an idle voice session to release the brief before a rollover or redaction", async () => {
    const { service, store } = makeService();
    const { conversationId, messageId } = await service.appendMorningBrief(brief("2026-03-10"));
    const voice = await service.openVoiceSession("token:t1", { conversationId });
    try {
      await expect(service.appendMorningBrief(brief("2026-03-11"))).rejects.toMatchObject({
        code: "session_busy",
      });
      await expect(service.redactMorningBrief(conversationId, messageId)).rejects.toMatchObject({
        code: "session_busy",
      });
      expect((await store.load(conversationId))?.messages).toHaveLength(1);
    } finally {
      await voice.close();
    }
    expect(await service.redactMorningBrief(conversationId, messageId)).toBe(true);
    await service.appendMorningBrief(brief("2026-03-11"));
    const record = await store.load(conversationId);
    expect(record?.messages).toHaveLength(2);
    expect(record?.messages[0]?.parts).toEqual([
      { kind: "text", text: MORNING_BRIEF_REDACTED_TEXT },
    ]);
  });

  it("keeps an interrupted owner message for review without sending it under a new day", async () => {
    const { service, store, seen } = makeService();
    const { conversationId } = await service.appendMorningBrief(brief("2026-03-10"));
    const original = (await store.load(conversationId))!;
    const saved = {
      id: "m1",
      clientMessageId: "m1",
      mode: "queue" as const,
      text: "Which option did we pick?",
      status: "queued" as const,
    };
    await store.save({
      ...original,
      controls: { queuedFor: { kind: "operator" }, submissions: [saved] },
    });
    await service.appendMorningBrief(brief("2026-03-11"));
    await service.createSession("token:t1", {
      resumeFromId: conversationId,
      caller: { kind: "operator" },
    });
    expect(service.conversationControls(conversationId).queuedMessages).toMatchObject([
      { id: saved.id, text: saved.text, status: "failed", error: expect.any(String) },
    ]);
    expect(seen).toHaveLength(0);
  });

  it("retries the searchable copy after an interrupted withdrawal, even across restart", async () => {
    const { service, dir, store } = makeService({
      refreshAfterRedaction: async () => {
        throw new Error("index not ready");
      },
    });
    const { conversationId, messageId } = await service.appendMorningBrief(brief("2026-03-10"));
    await expect(service.redactMorningBrief(conversationId, messageId)).rejects.toThrow(
      "index not ready",
    );
    const edited = await store.load(conversationId);
    expect(JSON.stringify(edited?.messages)).toContain(MORNING_BRIEF_REDACTED_TEXT);
    let observed = false;
    const resumed = makeService(
      {
        refreshAfterRedaction: async (record) => {
          expect(record.messages).toEqual(edited?.messages);
          expect(await store.load(conversationId)).toEqual(record);
          observed = true;
        },
      },
      dir,
    );
    await expect(resumed.service.redactMorningBrief(conversationId, messageId)).resolves.toBe(true);
    expect(observed).toBe(true);
  });

  it("redacts one brief and keeps the others", async () => {
    const { service, store } = makeService();
    const monday = await service.appendMorningBrief(brief("2026-03-10"));
    await service.appendMorningBrief(brief("2026-03-11"));
    expect(await service.redactMorningBrief(monday.conversationId, monday.messageId)).toBe(true);
    const record = await store.load(monday.conversationId);
    expect(JSON.stringify(record!.messages[0])).toContain(MORNING_BRIEF_REDACTED_TEXT);
    expect(JSON.stringify(record!.messages[0])).not.toContain("Two things for 2026-03-10");
    expect(JSON.stringify(record!.messages[1])).toContain("Two things for 2026-03-11");
    expect(await service.redactMorningBrief(monday.conversationId, "mb_unknown")).toBe(false);
  });

  it("cannot be deleted", async () => {
    const { service, store } = makeService();
    const { conversationId } = await service.appendMorningBrief(brief("2026-03-10"));
    await expect(service.deleteConversation(conversationId)).rejects.toMatchObject({
      code: "conversation_permanent",
    });
    await expect(service.deleteConversation(conversationId)).rejects.toBeInstanceOf(AgentError);
    expect(await store.load(conversationId)).not.toBeNull();
  });

  it("withholds the live items on a context-free request without rewriting the conversation", async () => {
    const { service, store, seen } = makeService();
    service.setDailyBriefContextProvider(() => "private item notes");
    const { conversationId } = await service.appendMorningBrief(brief("2026-03-10"));
    await service.createSession("token:t1", {
      resumeFromId: conversationId,
      caller: { kind: "operator" },
    });
    service.sendMessage("token:t1", conversationId, "Use only this message.");
    await waitFor(
      () => store.load(conversationId),
      (r) => (r?.messages.length ?? 0) >= 3,
    );
    const input = seen.at(-1)!;
    expect(input.systemPrompt).not.toContain("private item notes");
    expect(JSON.stringify(input.history)).toContain("2026-03-10");
  });
  it("a reply sees only the latest brief, with its context in the system prompt", async () => {
    const { service, store, seen } = makeService();
    const contexts: Array<{ day: string; messageId: string }> = [];
    service.setDailyBriefContextProvider((latest) => {
      contexts.push(latest);
      return `## Items for ${latest.day}`;
    });
    await service.appendMorningBrief(brief("2026-03-10"));
    const today = await service.appendMorningBrief(brief("2026-03-11"));

    const session = await service.createSession("token:t1", { resumeFromId: today.conversationId });
    expect(session.messages).toHaveLength(2);
    service.sendMessage("token:t1", today.conversationId, "Move the lease form to Friday");
    await waitFor(
      () => store.load(today.conversationId),
      (record) => (record?.messages.length ?? 0) >= 4,
    );

    expect(contexts).toEqual([
      expect.objectContaining({ day: "2026-03-11", messageId: today.messageId }),
    ]);
    const turn = seen.at(-1)!;
    expect(turn.systemPrompt).toContain("## Items for 2026-03-11");
    const history: ChatMessage[] = [...turn.history];
    // A short user line introduces today's brief; yesterday's is out of context.
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ role: "user" });
    expect(JSON.stringify(history[0])).toContain("2026-03-11");
    expect(JSON.stringify(history[1])).toContain("Two things for 2026-03-11");
    expect(JSON.stringify(history)).not.toContain("Two things for 2026-03-10");

    // The stored transcript keeps every day and the reply.
    const record = await store.load(today.conversationId);
    expect(record!.messages.map((m) => m.role)).toEqual([
      "assistant",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(record!.title).toBe(MORNING_BRIEF_TITLE);
  });

  it("keeps the latest morning context and history boundary after a live zone change", async () => {
    const { service, store, seen } = makeService();
    service.setDailyBriefContextProvider((latest) => "Items for " + latest.day);
    await service.appendMorningBrief(brief("2026-03-10"));
    const { conversationId } = await service.appendMorningBrief(brief("2026-03-11"));
    await service.createSession("token:t1", { resumeFromId: conversationId, timeZone: "UTC" });
    await service.createSession("token:t1", {
      resumeFromId: conversationId,
      timeZone: "Europe/Paris",
    });
    service.sendMessage("token:t1", conversationId, "What is first?");
    await waitFor(
      () => store.load(conversationId),
      (record) => (record?.messages.length ?? 0) >= 4,
    );
    const turn = seen.at(-1)!;
    expect(turn.timeZone).toBe("Europe/Paris");
    expect(turn.systemPrompt).toContain("Items for 2026-03-11");
    expect(JSON.stringify(turn.history)).toContain("Two things for 2026-03-11");
    expect(JSON.stringify(turn.history)).not.toContain("Two things for 2026-03-10");
  });

  it("a new brief evicts an idle live session so the next reply sees it", async () => {
    const { service, store, seen } = makeService();
    const first = await service.appendMorningBrief(brief("2026-03-10"));
    await service.createSession("token:t1", { resumeFromId: first.conversationId });
    service.sendMessage("token:t1", first.conversationId, "Thanks");
    // A reply that has reached the store is not yet a finished turn: the
    // service still counts its persistence as in flight for a few ticks, and
    // a brief that arrives in that gap is refused as "in the middle of a
    // turn". Wait for the conversation to report idle, which clears only once
    // the turn has settled and its write has been accounted for.
    await waitFor(
      () => Promise.resolve(service.conversationControls(first.conversationId).busy),
      (busy) => !busy,
    );
    expect((await store.load(first.conversationId))?.messages).toHaveLength(3);
    await service.appendMorningBrief(brief("2026-03-11"));
    const record = await store.load(first.conversationId);
    expect(record!.messages.map((m) => m.role)).toEqual([
      "assistant",
      "user",
      "assistant",
      "assistant",
    ]);

    await service.createSession("token:t1", { resumeFromId: first.conversationId });
    service.sendMessage("token:t1", first.conversationId, "What's first today?");
    await waitFor(
      () => store.load(first.conversationId),
      (r) => (r?.messages.length ?? 0) >= 6,
    );
    const history = JSON.stringify(seen.at(-1)!.history);
    expect(history).toContain("Two things for 2026-03-11");
    expect(history).not.toContain("Thanks");
  });
});
