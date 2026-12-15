// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  ProviderId,
  SourceId,
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";
import source from "./index.js";

const SOURCE_ID = SourceId("codex:local");
const PROVIDER_ID = ProviderId("codex:local");

/** A local instant in January 2026, so a day key reads the same in any timezone. */
function iso(day: number, hour: number, minute = 0): string {
  return new Date(2026, 0, day, hour, minute).toISOString();
}

type Row = Record<string, unknown>;

const meta = (id: string): Row => ({
  type: "session_meta",
  timestamp: iso(8, 9),
  payload: { id, session_id: id, cwd: "/work/northstar-cli", source: "cli" },
});
const prompt = (timestamp: string, message: string): Row => ({
  type: "event_msg",
  timestamp,
  payload: { type: "user_message", message },
});
const answer = (timestamp: string, text: string): Row => ({
  type: "response_item",
  timestamp,
  payload: {
    type: "message",
    role: "assistant",
    phase: "final_answer",
    content: [{ type: "output_text", text }],
  },
});
const rollback = (timestamp: string, turns: number): Row => ({
  type: "event_msg",
  timestamp,
  payload: { type: "thread_rolled_back", num_turns: turns },
});

describe("Codex session items", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "codex-items-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  async function documentsOf(files: Record<string, Row[]>): Promise<DocumentInput[]> {
    for (const [name, rows] of Object.entries(files)) {
      const path = join(home, "sessions", name);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
    }
    const instance = await source.create!({
      accountId: "local",
      sourceId: SOURCE_ID,
      providerId: PROVIDER_ID,
      config: { codexHome: home },
    });
    const result = await instance.sync(null);
    expect(result.hasMore).toBe(false);
    return [...result.documents].sort((a, b) => a.externalId.localeCompare(b.externalId));
  }

  function itemsOf(document: DocumentInput): DocumentItem[] {
    expect(documentItemsProblem(document.content, document.items)).toBeNull();
    return document.items!.items;
  }

  const firstDay = [
    meta("codex-session-1"),
    prompt(iso(8, 23, 40), "Why does the 🚀 parser reject `fences`?"),
    answer(iso(8, 23, 40), "It counts backticks: 日本語 works, ``` does not."),
  ];
  const nextDay = [
    prompt(iso(9, 0, 5), "مرحبا — and across midnight?"),
    answer(iso(9, 0, 6), "Same rule on the next day 𝒳."),
  ];

  test("each turn is an item with a derived id and exactly its own words", async () => {
    const documents = await documentsOf({ "rollout-a.jsonl": [...firstDay, ...nextDay] });
    expect(documents.map((document) => document.externalId)).toEqual([
      "cli:codex-session-1:2026-01-08",
      "cli:codex-session-1:2026-01-09",
    ]);
    const words = [
      "Why does the 🚀 parser reject `fences`?",
      "It counts backticks: 日本語 works, ``` does not.",
      "مرحبا — and across midnight?",
      "Same rule on the next day 𝒳.",
    ];
    expect(
      documents.flatMap((document) =>
        itemsOf(document).map((item) => document.content.slice(item.textStart, item.textEnd)),
      ),
    ).toEqual(words);
    const items = documents.flatMap(itemsOf);
    expect(items.map((item) => item.fingerprint)).toEqual(words.map(itemFingerprint));
    expect(new Set(items.map((item) => item.id)).size).toBe(4);
    for (const item of items) {
      expect(item.id).toMatch(/^turn:[0-9a-f]{32}$/);
      // Codex records no link between turns.
      expect(item.parent).toBeUndefined();
    }
    expect(items.map((item) => [item.author, item.flags])).toEqual([
      [{ isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "Codex" }, ["automated"]],
      [{ isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "Codex" }, ["automated"]],
    ]);
    expect(documents[0]!.content).toBe(
      "# Codex · CLI — northstar\\-cli — 2026\\-01\\-08\n\n" +
        "**23:40 · Unknown participant**\n\n```text\nWhy does the 🚀 parser reject `fences`?\n```\n\n" +
        "**23:40 · Agent (Codex)**\n\n````text\nIt counts backticks: 日本語 works, ``` does not.\n````",
    );
    expect(documents[0]!.metadata.people).toEqual([]);
  });

  test("ids hold when the session grows, when a turn is reworded and when a later turn is rolled back", async () => {
    const base = (await documentsOf({ "rollout-a.jsonl": firstDay })).flatMap(itemsOf);
    const grown = (await documentsOf({ "rollout-a.jsonl": [...firstDay, ...nextDay] })).flatMap(
      itemsOf,
    );
    expect(grown.slice(0, 2)).toEqual(base);
    const rolledBack = (
      await documentsOf({
        "rollout-a.jsonl": [
          ...firstDay,
          ...nextDay,
          rollback(iso(9, 0, 10), 1),
          prompt(iso(9, 0, 20), "A different question after the rollback"),
          answer(iso(9, 0, 21), "A different answer"),
        ],
      })
    ).flatMap(itemsOf);
    expect(rolledBack.slice(0, 2)).toEqual(base);
    expect(rolledBack).toHaveLength(4);
    const dropped = new Set(grown.slice(2).map((item) => item.id));
    for (const item of rolledBack) expect(dropped.has(item.id)).toBe(false);
    const reworded = (
      await documentsOf({
        "rollout-a.jsonl": [
          firstDay[0]!,
          prompt(iso(8, 23, 40), "Why does the parser reject fences?"),
          firstDay[2]!,
        ],
      })
    ).flatMap(itemsOf);
    expect(reworded.map((item) => item.id)).toEqual(base.map((item) => item.id));
    expect(reworded[0]!.fingerprint).not.toBe(base[0]!.fingerprint);
    expect(reworded[1]!.fingerprint).toBe(base[1]!.fingerprint);
  });

  test("turns written in the same instant, and the same instants in another session, have ids of their own", async () => {
    const burst = [
      meta("codex-session-1"),
      prompt(iso(8, 10), "first"),
      prompt(iso(8, 10), "second"),
      prompt(iso(8, 10), "third"),
      answer(iso(8, 10), "one answer"),
    ];
    const documents = await documentsOf({
      "rollout-a.jsonl": burst,
      "rollout-b.jsonl": [meta("codex-session-2"), ...burst.slice(1)],
    });
    const ids = documents.flatMap((document) => itemsOf(document).map((item) => item.id));
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
  });

  test("declares unthreaded turn items in its profile and a revision for them", () => {
    expect(source.documentEventProfile?.items).toEqual({
      noun: "turn",
      authored: true,
      threaded: false,
      flags: ["fromSelf", "automated"],
    });
    expect(source.contract?.outputRevision).toBe(3);
  });
});
