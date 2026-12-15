// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const SOURCE_ID = SourceId("pi:local");
const PROVIDER_ID = ProviderId("pi:local");

/** A local instant in January 2026, so a day key reads the same in any timezone. */
function at(day: number, hour: number, minute = 0): number {
  return new Date(2026, 0, day, hour, minute).getTime();
}

function header(id: string, version = 3): Record<string, unknown> {
  return {
    type: "session",
    version,
    id,
    timestamp: new Date(at(6, 8)).toISOString(),
    cwd: "/work/northstar-cli",
  };
}

function entry(
  id: string,
  parentId: string | null,
  role: "user" | "assistant" | "toolResult",
  atMs: number,
  text: string,
  stopReason = "stop",
): Record<string, unknown> {
  return {
    type: "message",
    id,
    parentId,
    timestamp: new Date(atMs).toISOString(),
    message: {
      role,
      content: [{ type: "text", text }],
      timestamp: atMs,
      ...(role === "assistant" ? { provider: "fictional", model: "code-model", stopReason } : {}),
    },
  };
}

describe("Pi session items", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pi-items-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  async function documentsOf(files: Record<string, Record<string, unknown>[]>) {
    for (const [name, rows] of Object.entries(files)) {
      writeFileSync(join(root, name), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
    }
    const instance = await source.create!({
      accountId: "local",
      sourceId: SOURCE_ID,
      providerId: PROVIDER_ID,
      config: { sessionsPath: root },
    });
    const result = await instance.sync(null);
    expect(result.hasMore).toBe(false);
    return [...result.documents].sort((a, b) => a.externalId.localeCompare(b.externalId));
  }

  function itemsOf(document: DocumentInput): DocumentItem[] {
    expect(documentItemsProblem(document.content, document.items)).toBeNull();
    return document.items!.items;
  }

  const conversation = [
    header("pi-session-1"),
    entry("u1", null, "user", at(6, 23, 40), "Why does the 🚀 parser reject `fences`?"),
    entry("a-tool", "u1", "assistant", at(6, 23, 41), "Reading the parser first.", "toolUse"),
    entry("t1", "a-tool", "toolResult", at(6, 23, 42), "private tool output"),
    entry("a1", "t1", "assistant", at(6, 23, 50), "It counts backticks: 日本語 works."),
    entry("u2", "a1", "user", at(7, 0, 5), "مرحبا — and across midnight?"),
    entry("a2", "u2", "assistant", at(7, 0, 6), "Same rule on the next day 𝒳."),
  ];

  test("each turn is an item under the session-scoped entry id, with exactly its own words", async () => {
    const documents = await documentsOf({ "session.jsonl": conversation });
    expect(documents.map((document) => document.externalId)).toEqual([
      "cli:pi-session-1:2026-01-06",
      "cli:pi-session-1:2026-01-07",
    ]);
    expect(documents.map((document) => itemsOf(document).map((item) => item.id))).toEqual([
      ["pi-session-1:u1", "pi-session-1:a1"],
      ["pi-session-1:u2", "pi-session-1:a2"],
    ]);
    const words = [
      "Why does the 🚀 parser reject `fences`?",
      "It counts backticks: 日本語 works.",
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
    expect(items.map((item) => item.at)).toEqual(
      [at(6, 23, 40), at(6, 23, 50), at(7, 0, 5), at(7, 0, 6)].map((ms) =>
        new Date(ms).toISOString(),
      ),
    );
  });

  test("a turn's parent is the nearest turn above it in the tree, past entries that are not turns", async () => {
    const documents = await documentsOf({ "session.jsonl": conversation });
    expect(documents.flatMap((document) => itemsOf(document).map((item) => item.parent))).toEqual([
      undefined,
      { id: "pi-session-1:u1" },
      { id: "pi-session-1:a1", externalId: "cli:pi-session-1:2026-01-06" },
      { id: "pi-session-1:u2" },
    ]);
  });

  test("the owner's prompts and the agent's answers are told apart on the items, not in the body", async () => {
    const [first] = await documentsOf({ "session.jsonl": conversation });
    expect(itemsOf(first!).map((item) => [item.author, item.flags])).toEqual([
      [{ isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "Pi" }, ["automated", "repliesToSelf"]],
    ]);
    expect(first!.content).toBe(
      "# Pi · CLI — northstar\\-cli — 2026\\-01\\-06\n\n" +
        "**23:40 · Unknown participant**\n\n```text\nWhy does the 🚀 parser reject `fences`?\n```\n\n" +
        "**23:50 · Agent (Pi)**\n\n```text\nIt counts backticks: 日本語 works.\n```",
    );
    expect(first!.metadata.people).toEqual([]);
  });

  test("an abandoned branch leaves the conversation, and the turn that replaced it hangs off the same parent", async () => {
    const branched = [
      ...conversation,
      entry("u2-retry", "a1", "user", at(7, 0, 20), "Different question on a new branch"),
      entry("a2-retry", "u2-retry", "assistant", at(7, 0, 21), "Answer on the new branch"),
    ];
    const documents = await documentsOf({ "session.jsonl": branched });
    expect(itemsOf(documents[1]!).map((item) => [item.id, item.parent])).toEqual([
      [
        "pi-session-1:u2-retry",
        { id: "pi-session-1:a1", externalId: "cli:pi-session-1:2026-01-06" },
      ],
      ["pi-session-1:a2-retry", { id: "pi-session-1:u2-retry" }],
    ]);
    expect(documents[1]!.content).not.toContain("across midnight");
  });

  test("a legacy session without entry ids is identified by its position in the append-only file", async () => {
    const legacy = (rows: number): Record<string, unknown>[] => [
      header("pi-legacy", 1),
      ...[
        { role: "user", text: "Explain the migration", atMs: at(6, 9) },
        { role: "assistant", text: "It keeps prior sessions readable.", atMs: at(6, 10) },
        { role: "user", text: "And the rollback?", atMs: at(6, 11) },
        { role: "assistant", text: "Restore the previous file.", atMs: at(6, 12) },
      ]
        .slice(0, rows)
        .map(({ role, text, atMs }) => ({
          type: "message",
          timestamp: new Date(atMs).toISOString(),
          message: {
            role,
            content: [{ type: "text", text }],
            timestamp: atMs,
            ...(role === "assistant"
              ? { provider: "fictional", model: "code-model", stopReason: "stop" }
              : {}),
          },
        })),
    ];
    const [short] = await documentsOf({ "legacy.jsonl": legacy(2) });
    const [grown] = await documentsOf({ "legacy.jsonl": legacy(4) });
    expect(itemsOf(short!).map((item) => item.id)).toEqual([
      "pi-legacy:legacy-0",
      "pi-legacy:legacy-1",
    ]);
    expect(itemsOf(grown!).map((item) => [item.id, item.parent])).toEqual([
      ["pi-legacy:legacy-0", undefined],
      ["pi-legacy:legacy-1", { id: "pi-legacy:legacy-0" }],
      ["pi-legacy:legacy-2", { id: "pi-legacy:legacy-1" }],
      ["pi-legacy:legacy-3", { id: "pi-legacy:legacy-2" }],
    ]);
  });

  test("a forked session that copied the entry ids of its origin still has ids of its own", async () => {
    const fork = [header("pi-fork-9"), ...conversation.slice(1, 5)];
    const documents = await documentsOf({ "session.jsonl": conversation, "fork.jsonl": fork });
    const ids = documents.flatMap((document) => itemsOf(document).map((item) => item.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(["pi-session-1:u1", "pi-fork-9:u1", "pi-fork-9:a1"]),
    );
  });

  test("declares threaded turn items in its profile and a revision for them", () => {
    expect(source.documentEventProfile?.items).toEqual({
      noun: "turn",
      authored: true,
      threaded: true,
      flags: ["fromSelf", "automated", "repliesToSelf"],
    });
    expect(source.contract?.outputRevision).toBe(3);
  });
});
