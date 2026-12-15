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

const SOURCE_ID = SourceId("antigravity:local");
const PROVIDER_ID = ProviderId("antigravity:local");

/** A local instant in January 2026, so a day key reads the same in any timezone. */
function iso(day: number, hour: number, minute = 0): string {
  return new Date(2026, 0, day, hour, minute).toISOString();
}

type Row = Record<string, unknown>;

/** One prompt and its answer, as two transcript steps. */
function exchange(step: number, at: string, prompt: string, reply: string): Row[] {
  return [
    {
      step_index: step,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: at,
      content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>`,
    },
    {
      step_index: step + 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: at,
      model: "gemini-4-neon-high",
      content: reply,
    },
  ];
}

describe("Antigravity session items", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "antigravity-items-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  async function documentsOf(conversations: Record<string, Row[]>): Promise<DocumentInput[]> {
    for (const [id, rows] of Object.entries(conversations)) {
      const path = join(home, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
    }
    const instance = await source.create!({
      accountId: "local",
      sourceId: SOURCE_ID,
      providerId: PROVIDER_ID,
      config: { antigravityHome: home },
    });
    const result = await instance.sync(null);
    expect(result.hasMore).toBe(false);
    return [...result.documents].sort((a, b) => a.externalId.localeCompare(b.externalId));
  }

  function itemsOf(document: DocumentInput): DocumentItem[] {
    expect(documentItemsProblem(document.content, document.items)).toBeNull();
    return document.items!.items;
  }

  const firstDay = exchange(
    0,
    iso(8, 23, 40),
    "Why does the 🚀 parser reject `fences`?",
    "It counts backticks: 日本語 works, ``` does not.",
  );
  const nextDay = exchange(
    2,
    iso(9, 0, 5),
    "مرحبا — and across midnight?",
    "Same rule on the next day 𝒳.",
  );

  test("each turn is an item with a derived id and exactly its own words", async () => {
    const documents = await documentsOf({ "conv-1": [...firstDay, ...nextDay] });
    expect(documents.map((document) => document.externalId)).toEqual([
      "cli:conv-1:2026-01-08",
      "cli:conv-1:2026-01-09",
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
      // Antigravity records no link between turns.
      expect(item.parent).toBeUndefined();
    }
    expect(items.map((item) => [item.author, item.flags])).toEqual([
      [{ isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "Antigravity" }, ["automated"]],
      [{ isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "Antigravity" }, ["automated"]],
    ]);
    expect(documents[0]!.content).toBe(
      "# Antigravity · CLI — 2026\\-01\\-08\n\n" +
        "**23:40 · Unknown participant**\n\n```text\nWhy does the 🚀 parser reject `fences`?\n```\n\n" +
        "**23:40 · Agent (Antigravity)**\n\n````text\nIt counts backticks: 日本語 works, ``` does not.\n````",
    );
    expect(documents[0]!.metadata.people).toEqual([]);
  });

  test("ids hold when the conversation grows and when a turn is reworded, and differ between conversations", async () => {
    const base = (await documentsOf({ "conv-1": firstDay })).flatMap(itemsOf);
    const grown = (await documentsOf({ "conv-1": [...firstDay, ...nextDay] })).flatMap(itemsOf);
    expect(grown.slice(0, 2)).toEqual(base);
    const reworded = (
      await documentsOf({
        "conv-1": exchange(0, iso(8, 23, 40), "Why are fences rejected?", "Backticks are counted."),
      })
    ).flatMap(itemsOf);
    expect(reworded.map((item) => item.id)).toEqual(base.map((item) => item.id));
    expect(reworded.map((item) => item.fingerprint)).not.toEqual(
      base.map((item) => item.fingerprint),
    );
    const two = await documentsOf({ "conv-1": firstDay, "conv-2": firstDay });
    const ids = two.flatMap((document) => itemsOf(document).map((item) => item.id));
    expect(new Set(ids).size).toBe(4);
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
