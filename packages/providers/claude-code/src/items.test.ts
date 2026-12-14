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

const SOURCE_ID = SourceId("claude-code:local");
const PROVIDER_ID = ProviderId("claude-code:local");

/** A local instant in January 2026, so a day key reads the same in any timezone. */
function iso(day: number, hour: number, minute = 0): string {
  return new Date(2026, 0, day, hour, minute).toISOString();
}

function node(
  type: "user" | "assistant" | "system",
  uuid: string,
  parentUuid: string | null,
  timestamp: string,
  extra: Record<string, unknown>,
  sessionId = "claude-session-1",
): Record<string, unknown> {
  return {
    type,
    uuid,
    parentUuid,
    sessionId,
    timestamp,
    cwd: "/work/northstar-cli",
    isSidechain: false,
    ...(type === "user" ? { userType: "external" } : {}),
    ...extra,
  };
}

const prompt = (
  uuid: string,
  parentUuid: string | null,
  timestamp: string,
  text: string,
  sessionId?: string,
): Record<string, unknown> =>
  node(
    "user",
    uuid,
    parentUuid,
    timestamp,
    { message: { role: "user", content: text } },
    sessionId,
  );

const answer = (
  uuid: string,
  parentUuid: string,
  timestamp: string,
  text: string,
  sessionId?: string,
): Record<string, unknown> =>
  node(
    "assistant",
    uuid,
    parentUuid,
    timestamp,
    {
      message: {
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "text", text }],
      },
    },
    sessionId,
  );

/** An assistant step that called a tool, and the tool's result: neither is a turn. */
const toolStep = (
  uuid: string,
  parentUuid: string,
  timestamp: string,
): Record<string, unknown>[] => [
  node("assistant", uuid, parentUuid, timestamp, {
    message: {
      role: "assistant",
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "Reading the parser first." },
        { type: "tool_use", id: `tool-${uuid}`, name: "Read", input: {} },
      ],
    },
  }),
  node("user", `${uuid}-result`, uuid, timestamp, {
    toolUseResult: { ok: true },
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: `tool-${uuid}`, content: "file body" }],
    },
  }),
];

describe("Claude Code session items", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "claude-code-items-"));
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
    prompt("u1", null, iso(7, 23, 40), "Why does the 🚀 parser reject `fences`?"),
    ...toolStep("a-tool", "u1", iso(7, 23, 41)),
    answer(
      "a1",
      "a-tool-result",
      iso(7, 23, 50),
      "It counts backticks: 日本語 works, ``` does not.",
    ),
    prompt("u2", "a1", iso(8, 0, 5), "مرحبا — and across midnight?"),
    answer("a2", "u2", iso(8, 0, 6), "Same rule on the next day 𝒳."),
  ];

  test("each turn is an item under the session-scoped uuid, with exactly its own words", async () => {
    const documents = await documentsOf({ "session.jsonl": conversation });
    expect(documents.map((document) => document.externalId)).toEqual([
      "cli:claude-session-1:2026-01-07",
      "cli:claude-session-1:2026-01-08",
    ]);
    const items = documents.map(itemsOf);
    expect(items.map((day) => day.map((item) => item.id))).toEqual([
      ["claude-session-1:u1", "claude-session-1:a1"],
      ["claude-session-1:u2", "claude-session-1:a2"],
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
    expect(items.flat().map((item) => item.fingerprint)).toEqual(words.map(itemFingerprint));
    expect(items.flat().map((item) => item.at)).toEqual([
      iso(7, 23, 40),
      iso(7, 23, 50),
      iso(8, 0, 5),
      iso(8, 0, 6),
    ]);
  });

  test("a turn's parent is the nearest turn above it in the tree, past steps that are not turns", async () => {
    const documents = await documentsOf({ "session.jsonl": conversation });
    expect(documents.flatMap((document) => itemsOf(document).map((item) => item.parent))).toEqual([
      undefined,
      // Two records — a tool call and its result — sit between the answer and the prompt.
      { id: "claude-session-1:u1" },
      { id: "claude-session-1:a1", externalId: "cli:claude-session-1:2026-01-07" },
      { id: "claude-session-1:u2" },
    ]);
  });

  test("the owner's prompts and the agent's answers are told apart on the items, not in the body", async () => {
    const [first] = await documentsOf({ "session.jsonl": conversation });
    const items = itemsOf(first!);
    expect(items.map((item) => [item.author, item.flags])).toEqual([
      [{ isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "Claude Code" }, ["automated", "repliesToSelf"]],
    ]);
    expect(first!.content).toBe(
      "# Claude Code · CLI — northstar\\-cli — 2026\\-01\\-07\n\n" +
        "**23:40 · Unknown participant**\n\n```text\nWhy does the 🚀 parser reject `fences`?\n```\n\n" +
        "**23:50 · Agent (Claude Code)**\n\n````text\nIt counts backticks: 日本語 works, ``` does not.\n````",
    );
    expect(first!.metadata.people).toEqual([]);
  });

  test("a rewound branch leaves the conversation, and the turn that replaced it hangs off the same parent", async () => {
    const rewound = [
      ...conversation.slice(0, 4),
      prompt("u2-retry", "a1", iso(8, 0, 20), "Different question after the rewind"),
      answer("a2-retry", "u2-retry", iso(8, 0, 21), "Answer on the new branch"),
    ];
    const documents = await documentsOf({ "session.jsonl": rewound });
    const next = itemsOf(documents[1]!);
    expect(next.map((item) => [item.id, item.parent])).toEqual([
      [
        "claude-session-1:u2-retry",
        { id: "claude-session-1:a1", externalId: "cli:claude-session-1:2026-01-07" },
      ],
      ["claude-session-1:a2-retry", { id: "claude-session-1:u2-retry" }],
    ]);
    expect(documents[1]!.content).not.toContain("across midnight");
    // The day before the rewind is untouched by it.
    const [before] = await documentsOf({ "session.jsonl": conversation });
    expect(itemsOf(documents[0]!)).toEqual(itemsOf(before!));
  });

  test("a compaction does not cut the chain of parents", async () => {
    // The continuation starts a fresh root and names the answer it continues from.
    const compacted = [
      ...conversation.slice(0, 4),
      node("system", "boundary", null, iso(8, 0, 2), {
        subtype: "compact_boundary",
        logicalParentUuid: "a1",
      }),
      prompt("u2", "boundary", iso(8, 0, 5), "مرحبا — and across midnight?"),
      answer("a2", "u2", iso(8, 0, 6), "Same rule on the next day 𝒳."),
    ];
    const documents = await documentsOf({ "session.jsonl": compacted });
    expect(
      documents.flatMap((document) => itemsOf(document).map((item) => [item.id, item.parent])),
    ).toEqual([
      ["claude-session-1:u1", undefined],
      ["claude-session-1:a1", { id: "claude-session-1:u1" }],
      [
        "claude-session-1:u2",
        { id: "claude-session-1:a1", externalId: "cli:claude-session-1:2026-01-07" },
      ],
      ["claude-session-1:a2", { id: "claude-session-1:u2" }],
    ]);
  });

  test("a forked session that copied the uuids of its origin still has ids of its own", async () => {
    const fork = [
      prompt(
        "u1",
        null,
        iso(7, 23, 40),
        "Why does the 🚀 parser reject `fences`?",
        "claude-fork-9",
      ),
      answer("a1", "u1", iso(7, 23, 50), "Copied answer", "claude-fork-9"),
      prompt("u9", "a1", iso(7, 23, 55), "A question only the fork has", "claude-fork-9"),
      answer("a9", "u9", iso(7, 23, 56), "An answer only the fork has", "claude-fork-9"),
    ];
    const documents = await documentsOf({ "session.jsonl": conversation, "fork.jsonl": fork });
    const ids = documents.flatMap((document) => itemsOf(document).map((item) => item.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(["claude-session-1:u1", "claude-fork-9:u1", "claude-fork-9:a9"]),
    );
    const forked = documents.find(
      (document) => document.externalId === "cli:claude-fork-9:2026-01-07",
    )!;
    expect(itemsOf(forked).map((item) => item.parent)).toEqual([
      undefined,
      { id: "claude-fork-9:u1" },
      { id: "claude-fork-9:a1" },
      { id: "claude-fork-9:u9" },
    ]);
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
