// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  DOCUMENT_ITEM_LIMITS,
  ProviderId,
  SourceId,
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";
import {
  createLocalAgentSessionDocumentEventProfile,
  createLocalAgentSessionSource,
  type ParsedLocalAgentSession,
} from "./local-agent-sessions.js";
import { validateDocumentEventProfile } from "./structured-source.js";
import type { ConversationMessage } from "@omnesis/core";

const PROVIDER = ProviderId("fictional-agent:local");
const SOURCE = SourceId("fictional-agent:local");

/** A local instant in July 2026, so day keys and `HH:MM` read the same in any timezone. */
function at(day: number, hour: number, minute = 0): number {
  return new Date(2026, 6, day, hour, minute).getTime();
}

function itemsOf(document: DocumentInput): DocumentItem[] {
  expect(documentItemsProblem(document.content, document.items)).toBeNull();
  return document.items!.items;
}

function wordsOf(document: DocumentInput, item: DocumentItem): string | undefined {
  return item.textStart === undefined
    ? undefined
    : document.content.slice(item.textStart, item.textEnd);
}

describe("items of local agent session documents", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "local-agent-items-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** Each file is one already-parsed session; the adapter under test is the shared source. */
  async function documentsOf(
    sessions: ParsedLocalAgentSession[],
    options: { dataCutoff?: string } = {},
  ): Promise<DocumentInput[]> {
    sessions.forEach((session, index) =>
      writeFileSync(join(root, `session-${index}.json`), JSON.stringify(session)),
    );
    const instance = createLocalAgentSessionSource({
      sourceId: SOURCE,
      providerId: PROVIDER,
      ...options,
      adapter: {
        harnessId: "fictional-agent",
        agentName: "Nova",
        roots: [{ path: root }],
        fileExtensions: [".json"],
        parserVersion: 1,
        parseSession: async (path) =>
          JSON.parse(readFileSync(path, "utf8")) as ParsedLocalAgentSession,
      },
    });
    const page = await instance.sync(null);
    expect(page.hasMore).toBe(false);
    return [...page.documents].sort((a, b) => a.externalId.localeCompare(b.externalId));
  }

  /** A session whose turns form one chain across three days, as a tool with a turn tree reports it. */
  const chain: ConversationMessage[] = [
    { id: "u1", role: "user", text: "Why does the 🚀 build fail?", atMs: at(20, 23, 50) },
    {
      id: "a1",
      parentId: "u1",
      role: "assistant",
      text: "`tsc` reports 日本語.",
      atMs: at(20, 23, 58),
    },
    { id: "u2", parentId: "a1", role: "user", text: "مرحبا — fix it", atMs: at(21, 0, 4) },
    {
      id: "a2",
      parentId: "u2",
      role: "assistant",
      text: "```ts\nconst x = `y`;\n```",
      atMs: at(21, 0, 9),
    },
    { id: "u3", parentId: "a2", role: "user", text: "𝒳 thanks", atMs: at(23, 8, 0) },
  ];

  test("declares every turn as an item of its day with the session-scoped id of the tool", async () => {
    const documents = await documentsOf([{ id: "sess-1", cwd: "/work/atlas", messages: chain }]);
    expect(documents.map((document) => document.externalId)).toEqual([
      "cli:sess-1:2026-07-20",
      "cli:sess-1:2026-07-21",
      "cli:sess-1:2026-07-23",
    ]);
    const items = documents.map(itemsOf);
    expect(items.map((day) => day.map((item) => item.id))).toEqual([
      ["sess-1:u1", "sess-1:a1"],
      ["sess-1:u2", "sess-1:a2"],
      ["sess-1:u3"],
    ]);
    expect(items.flat().map((item) => item.at)).toEqual(
      chain.map((message) => new Date(message.atMs).toISOString()),
    );
    expect(
      documents.flatMap((document) => itemsOf(document).map((item) => wordsOf(document, item))),
    ).toEqual(chain.map((message) => message.text));
    expect(items.flat().map((item) => item.fingerprint)).toEqual(
      chain.map((message) => itemFingerprint(message.text)),
    );
  });

  test("names each turn's parent, with the other day's document when it is not in this one", async () => {
    const documents = await documentsOf([{ id: "sess-1", messages: chain }]);
    expect(documents.flatMap((document) => itemsOf(document).map((item) => item.parent))).toEqual([
      undefined,
      { id: "sess-1:u1" },
      { id: "sess-1:a1", externalId: "cli:sess-1:2026-07-20" },
      { id: "sess-1:u2" },
      { id: "sess-1:a2", externalId: "cli:sess-1:2026-07-21" },
    ]);
    // The document a parent names is one this sync produced.
    const produced = new Set(documents.map((document) => document.externalId));
    for (const item of documents.flatMap(itemsOf)) {
      if (item.parent?.externalId) expect(produced.has(item.parent.externalId)).toBe(true);
    }
  });

  test("says the user turns are the owner's and the agent's are automated, without changing the body", async () => {
    const [first] = await documentsOf([{ id: "sess-1", messages: chain }]);
    const items = itemsOf(first!);
    expect(items[0]!.author).toEqual({ isSelf: true });
    expect(items[0]!.flags).toEqual(["fromSelf"]);
    expect(items[1]!.author).toEqual({ kind: "agent", name: "Nova" });
    expect(items[1]!.flags).toEqual(["automated"]);
    expect(first!.content).toBe(
      "# Nova · CLI — 2026\\-07\\-20\n\n" +
        "**23:50 · Unknown participant**\n\n```text\nWhy does the 🚀 build fail?\n```\n\n" +
        "**23:58 · Agent (Nova)**\n\n```text\n`tsc` reports 日本語.\n```",
    );
    expect(first!.metadata.people).toEqual([]);
  });

  test("moves a parent up to the nearest turn that is itself in a document", async () => {
    const messages: ConversationMessage[] = [
      { id: "old", role: "user", text: "before the cutoff", atMs: at(18, 9) },
      { id: "u1", parentId: "old", role: "user", text: "first kept", atMs: at(20, 9) },
      { id: "blank", parentId: "u1", role: "assistant", text: "   ", atMs: at(20, 9, 1) },
      { id: "a1", parentId: "blank", role: "assistant", text: "answer", atMs: at(20, 9, 2) },
      { id: "u2", parentId: "missing", role: "user", text: "orphan", atMs: at(20, 9, 3) },
      { id: "loop-a", parentId: "loop-b", role: "user", text: "", atMs: at(20, 9, 4) },
      { id: "loop-b", parentId: "loop-a", role: "user", text: "", atMs: at(20, 9, 4) },
      { id: "u3", parentId: "loop-a", role: "user", text: "inside a cycle", atMs: at(20, 9, 5) },
      { id: "u4", parentId: "u4", role: "user", text: "its own parent", atMs: at(20, 9, 6) },
    ];
    const [document] = await documentsOf([{ id: "sess-2", messages }], {
      dataCutoff: new Date(at(19, 0)).toISOString(),
    });
    const items = itemsOf(document!);
    expect(items.map((item) => [item.id, item.parent])).toEqual([
      ["sess-2:u1", undefined],
      ["sess-2:a1", { id: "sess-2:u1" }],
      ["sess-2:u2", undefined],
      ["sess-2:u3", undefined],
      ["sess-2:u4", undefined],
    ]);
  });

  test("keeps the ids of two sessions apart when a fork copied the tool's turn ids", async () => {
    const forked = chain.slice(0, 2);
    const documents = await documentsOf([
      { id: "sess-1", messages: forked },
      { id: "sess-fork", messages: forked },
    ]);
    const ids = documents.flatMap((document) => itemsOf(document).map((item) => item.id));
    expect(ids).toEqual(["sess-1:u1", "sess-1:a1", "sess-fork:u1", "sess-fork:a1"]);
    expect(documents.flatMap((document) => itemsOf(document).map((item) => item.parent))).toEqual([
      undefined,
      { id: "sess-1:u1" },
      undefined,
      { id: "sess-fork:u1" },
    ]);
  });

  test("shortens an id too long to declare, the same way for the turn and for whoever names it", async () => {
    const sessionId = "s".repeat(200);
    const long = "t".repeat(100);
    const documents = await documentsOf([
      {
        id: sessionId,
        messages: [
          { id: long, role: "user", text: "long id", atMs: at(20, 9) },
          { id: "a1", parentId: long, role: "assistant", text: "same day", atMs: at(20, 9, 1) },
          { id: "u2", parentId: long, role: "user", text: "next day", atMs: at(21, 9) },
        ],
      },
    ]);
    const [first, second] = documents.map(itemsOf);
    expect(first![0]!.id).toMatch(/^turn:[0-9a-f]{32}$/);
    expect(first![1]!.id).toBe(`${sessionId}:a1`);
    expect(first![1]!.id.length).toBeLessThanOrEqual(DOCUMENT_ITEM_LIMITS.idChars);
    expect(first![1]!.parent).toEqual({ id: first![0]!.id });
    expect(second![0]!.parent).toEqual({
      id: first![0]!.id,
      externalId: `cli:${sessionId}:2026-07-20`,
    });
  });

  describe("for a tool that records no turn ids", () => {
    const bare: ConversationMessage[] = [
      { role: "user", text: "first", atMs: at(20, 9) },
      { role: "assistant", text: "second", atMs: at(20, 9) },
      { role: "user", text: "third", atMs: at(21, 9) },
      { role: "assistant", text: "fourth", atMs: at(21, 9, 5) },
    ];

    async function ids(messages: ConversationMessage[], sessionId = "sess-3"): Promise<string[]> {
      const documents = await documentsOf([{ id: sessionId, messages }]);
      for (const item of documents.flatMap(itemsOf)) expect(item.parent).toBeUndefined();
      return documents.flatMap((document) => itemsOf(document).map((item) => item.id));
    }

    test("derives ids that survive the session growing and a turn being rewritten", async () => {
      const first = await ids(bare);
      expect(new Set(first).size).toBe(4);
      for (const id of first) expect(id).toMatch(/^turn:[0-9a-f]{32}$/);
      const grown = await ids([
        { role: "user", text: "found later, written earlier", atMs: at(20, 8) },
        ...bare.map((message) => ({ ...message, text: `${message.text}, reworded` })),
        { role: "user", text: "appended", atMs: at(21, 10) },
      ]);
      expect(grown.slice(1, 5)).toEqual(first);
      expect(new Set(grown).size).toBe(6);
    });

    test("keeps the surviving ids when the tool rolls a turn back", async () => {
      const first = await ids(bare);
      const rolledBack = await ids(bare.slice(0, 2));
      expect(rolledBack).toEqual(first.slice(0, 2));
    });

    test("gives the same instants a different id in another session", async () => {
      const first = await ids(bare);
      const other = await ids(bare, "sess-4");
      expect(new Set([...first, ...other]).size).toBe(8);
    });
  });

  test("the profile declares the items and whether they are threaded", () => {
    for (const threaded of [true, false]) {
      const profile = createLocalAgentSessionDocumentEventProfile({
        harnessId: "fictional-agent",
        agentName: "Nova",
        projectFolderSince: 2,
        threaded,
      });
      expect(profile.items).toEqual({
        noun: "turn",
        authored: true,
        threaded,
        flags: ["fromSelf", "automated"],
      });
      expect(() => validateDocumentEventProfile(profile, "fictional local sessions")).not.toThrow();
    }
  });
});
