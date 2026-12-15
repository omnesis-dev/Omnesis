// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  ProviderId,
  SourceId,
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";
import { mapConversation, type ConversationFixture } from "./index.js";

/** The universe written for conversation items: the fixture this twin is asserted on. */
const conversations = JSON.parse(
  readFileSync(
    new URL(
      "../../../../evals/universes/agent-turns/sources/openclaw/conversations.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as ConversationFixture[];

/** The one document a fixture day renders to. */
function render(entry: ConversationFixture): DocumentInput {
  const documents = mapConversation(
    entry,
    SourceId("openclaw:synthetic"),
    ProviderId("openclaw:synthetic"),
  );
  expect(documents).toHaveLength(1);
  return documents[0]!;
}

function itemsOf(document: DocumentInput): DocumentItem[] {
  expect(documentItemsProblem(document.content, document.items)).toBeNull();
  return document.items!.items;
}

describe("openclaw synthetic twin: items of the agent-turns universe", () => {
  const documents = conversations.map(render);
  const allotment = conversations.filter((entry) => entry.chatId === "turns-openclaw-allotment");
  const terminal = conversations.find((entry) => entry.chatId === "turns-openclaw-terminal")!;

  test("every turn of every conversation is an item holding exactly its words", () => {
    conversations.forEach((entry, index) => {
      const document = documents[index]!;
      const items = itemsOf(document);
      expect(items.map((item) => document.content.slice(item.textStart, item.textEnd))).toEqual(
        entry.messages.map((message) => message.text),
      );
      expect(items.map((item) => item.fingerprint)).toEqual(
        entry.messages.map((message) => itemFingerprint(message.text)),
      );
      expect(items.map((item) => item.at)).toEqual(
        entry.messages.map((message) => new Date(message.at).toISOString()),
      );
      expect(items.every((item) => item.parent === undefined)).toBe(true);
    });
    const ids = documents.flatMap((document) => itemsOf(document).map((item) => item.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("a chat that runs over two days keeps the harness's ids, one document a day", () => {
    expect(allotment).toHaveLength(2);
    const [first, second] = allotment.map(render);
    expect(first!.externalId).toBe(`telegram:turns-openclaw-allotment:${allotment[0]!.day}`);
    expect(second!.externalId).toBe(`telegram:turns-openclaw-allotment:${allotment[1]!.day}`);
    expect([...itemsOf(first!), ...itemsOf(second!)].map((item) => item.id)).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((n) => `openclaw-allotment-000${n}`),
    );
  });

  test("authors and flags follow what the harness reported, turn by turn", () => {
    const [first, second] = allotment.map(render);
    expect(itemsOf(first!).map((item) => [item.author, item.flags])).toEqual([
      [{ name: "You", isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "OpenClaw" }, ["automated"]],
      [{ name: "David Lin" }, undefined],
      [{ kind: "agent", name: "OpenClaw" }, ["automated"]],
    ]);
    expect(itemsOf(second!).map((item) => [item.author, item.flags])).toEqual([
      [{ name: "You", isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "OpenClaw" }, ["automated"]],
      // The harness attributed this turn to nobody, so the item claims nobody.
      [undefined, undefined],
    ]);
  });

  test("turns the fixture gives no id still get distinct ids that do not depend on their neighbours", () => {
    const items = itemsOf(render(terminal));
    expect(items).toHaveLength(3);
    for (const item of items) expect(item.id).toMatch(/^turn:[0-9a-f]{32}$/);
    expect(new Set(items.map((item) => item.id)).size).toBe(3);
    const grown = itemsOf(
      render({
        ...terminal,
        messages: [
          {
            role: "user",
            text: "An invented earlier question",
            at: terminal.messages[0]!.at.replace("12:00:00", "11:00:00"),
          },
          ...terminal.messages.map((message) => ({
            ...message,
            text: `${message.text} (reworded)`,
          })),
        ],
      }),
    );
    expect(grown.slice(1).map((item) => item.id)).toEqual(items.map((item) => item.id));
    expect(grown.slice(1).map((item) => item.fingerprint)).not.toEqual(
      items.map((item) => item.fingerprint),
    );
  });
});
