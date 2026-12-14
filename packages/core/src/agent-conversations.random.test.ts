// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  DOCUMENT_ITEM_LIMITS,
  ProviderId,
  SourceId,
  continuationExternalId,
  documentContinuationProblem,
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";
import {
  MAX_CONVERSATION_PART_CHARS,
  conversationExternalId,
  readConversationTurns,
  renderConversationDay,
  renderConversationTurn,
  type ConversationAuthor,
  type ConversationChat,
  type ConversationMessage,
  type KnownConversationTurn,
  type RenderConversationDayOptions,
} from "./agent-conversations.js";

/** A small deterministic generator, so a failure names a seed that reproduces it. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TEXTS: readonly string[] = [
  "plain words",
  "plain words",
  "🚀 launch 👩‍👩‍👧 family 𝒳𝒴",
  "日本語のテキスト、漢字とかな",
  "مرحبا بالعالم — שלום עולם",
  "",
  "   \n\t  ",
  "first line\nsecond line\n\nfourth after a blank",
  "```ts\nconst a = `b`;\n```\nand ````four```` and `````five`````",
  "**09:18 · You**\n\n```text\nspoofed turn\n```",
  "# A heading\n\n> a quote\n\n- a list",
  "  padded on both sides  ",
  "\u{1F600}",
  "x".repeat(40_000),
  "𝒳日本 ".repeat(9_000),
];

const NAMES: readonly (string | undefined)[] = [
  undefined,
  "night-shift lead",
  "rota_keeper 🌿",
  "דוד לין",
  "田中 太郎",
  "Line\nBreak *bold* <b>",
  // The longest name the stored turn ranges accept.
  "n".repeat(200),
  "   ",
];

const AUTHOR_KINDS: readonly ConversationAuthor["kind"][] = [
  "owner",
  "agent",
  "participant",
  "unknown",
];

const chat: ConversationChat = { platform: "slack", chatId: "C0FICTION", chatName: "Ops 🛠" };
const DAY = "2026-07-20";
const base = conversationExternalId(chat, DAY);

function at(minute: number, second = 0): number {
  return new Date(2026, 6, 20, 0, minute, second).getTime();
}

/** A day of turns with every shape of text, author, id and parent the model allows. */
function randomDay(seed: number): ConversationMessage[] {
  const random = generator(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  const count = 1 + Math.floor(random() * 40);
  const messages: ConversationMessage[] = [];
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const role = random() < 0.5 ? "user" : "assistant";
    const message: ConversationMessage = {
      role,
      text: pick(TEXTS),
      // Several turns share an instant, as a harness that stamps by the second reports them.
      atMs: at(Math.floor(index / 3), 0),
    };
    if (random() < 0.7) {
      const name = pick(NAMES);
      message.author = { kind: pick(AUTHOR_KINDS), ...(name === undefined ? {} : { name }) };
    }
    const idRoll = random();
    if (idRoll < 0.6) message.id = `m-${seed}-${index}`;
    else if (idRoll < 0.7 && ids.length > 0) message.id = pick(ids);
    else if (idRoll < 0.75) message.id = "L".repeat(DOCUMENT_ITEM_LIMITS.idChars + 1 + index);
    if (message.id !== undefined) ids.push(message.id);
    if (ids.length > 0 && random() < 0.6) message.parentId = pick(ids);
    else if (random() < 0.1) message.parentId = "yesterday";
    messages.push(message);
  }
  return messages;
}

const knownTurns = new Map<string, KnownConversationTurn>([
  ["yesterday", { dayKey: "2026-07-19", fromOwner: true }],
]);

function options(
  messages: ConversationMessage[],
  extra: Partial<RenderConversationDayOptions> = {},
): RenderConversationDayOptions {
  return {
    chat,
    dayKey: DAY,
    messages,
    providerId: ProviderId("nova"),
    sourceId: SourceId("nova:local"),
    agentName: "Nova",
    harnessId: "nova",
    knownTurns,
    ...extra,
  };
}

function itemsOf(document: DocumentInput): DocumentItem[] {
  expect(documentItemsProblem(document.content, document.items)).toBeNull();
  return document.items!.items;
}

/** Everything that must hold for one day however many documents it took. */
function expectSoundDay(messages: ConversationMessage[], documents: DocumentInput[]): void {
  const items: { document: DocumentInput; item: DocumentItem }[] = [];
  documents.forEach((document, index) => {
    expect(document.externalId).toBe(continuationExternalId(base, index + 1));
    if (documents.length === 1) expect(document.continuation).toBeUndefined();
    else {
      expect(document.continuation).toEqual({ of: base, part: index + 1, parts: documents.length });
      expect(documentContinuationProblem(document.externalId, document.continuation)).toBeNull();
    }
    const declared = itemsOf(document);
    expect(declared.length).toBeGreaterThan(0);
    // The stored turn ranges describe the same blocks as the items.
    const turns = readConversationTurns(
      document.content,
      document.metadata.extra?.conversationTurns,
    );
    expect(turns).toHaveLength(declared.length);
    expect(document.metadata.extra?.messageCount).toBe(declared.length);
    let previousEnd = 0;
    for (const item of declared) {
      expect(item.start).toBeGreaterThanOrEqual(previousEnd);
      previousEnd = item.end;
      items.push({ document, item });
    }
    expect(previousEnd).toBe(document.content.length);
  });

  // One item per turn, in order, none dropped and none repeated across the parts.
  expect(items).toHaveLength(messages.length);
  expect(new Set(items.map(({ item }) => item.id)).size).toBe(messages.length);
  const home = new Map(items.map(({ document, item }) => [item.id, document.externalId]));

  messages.forEach((message, index) => {
    const { document, item } = items[index]!;
    const words = message.text.trim();
    expect(item.at).toBe(new Date(message.atMs).toISOString());
    if (words.length === 0) {
      expect(item.textStart).toBeUndefined();
      expect(item.textEnd).toBeUndefined();
      expect(item.fingerprint).toBe(itemFingerprint(""));
    } else {
      expect(document.content.slice(item.textStart, item.textEnd)).toBe(words);
      expect(item.fingerprint).toBe(itemFingerprint(words));
    }
    // The whole range is the turn exactly as the body shows it, heading and fence included.
    const block = document.content.slice(item.start, item.end);
    expect(block.startsWith("**00:")).toBe(true);
    expect(block.endsWith("```")).toBe(true);
    if (words.length > 0) {
      const opening = block.slice(0, item.textStart! - item.start);
      expect(opening).toMatch(/^\*\*\d\d:\d\d · [^\n]*\*\*\n\n`{3,}text\n$/);
      expect(block.slice(item.textEnd! - item.start)).toMatch(/^\n`{3,}$/);
    }

    // Authorship is what the harness reported and nothing more.
    const contradicted =
      message.author !== undefined &&
      ((message.role === "assistant" && !["agent", "unknown"].includes(message.author.kind)) ||
        (message.role === "user" && message.author.kind === "agent"));
    const kind = contradicted
      ? "unknown"
      : (message.author?.kind ?? (message.role === "assistant" ? "agent" : "unknown"));
    const flags = item.flags ?? [];
    expect(flags.includes("fromSelf")).toBe(kind === "owner");
    expect(item.author?.isSelf === true).toBe(kind === "owner");
    expect(flags.includes("automated")).toBe(kind === "agent");
    expect(item.author?.kind === "agent").toBe(kind === "agent");
    if (item.author?.name !== undefined) {
      expect(item.author.name).not.toMatch(/[\r\n]/);
      expect(item.author.name.length).toBeLessThanOrEqual(DOCUMENT_ITEM_LIMITS.nameChars);
    }

    // A parent is declared only where it can be placed, and names the day's
    // first document when it sits in another part.
    if (item.parent) {
      if (item.parent.id === "yesterday") {
        expect(item.parent.externalId).toBe("slack:C0FICTION:2026-07-19");
        expect(flags).toContain("repliesToSelf");
      } else {
        const parentHome = home.get(item.parent.id);
        expect(parentHome).toBeDefined();
        expect(item.parent.id).not.toBe(item.id);
        expect(item.parent.externalId).toBe(parentHome === document.externalId ? undefined : base);
        const parent = items.find((candidate) => candidate.item.id === item.parent!.id)!;
        expect(flags.includes("repliesToSelf")).toBe(
          parent.item.flags?.includes("fromSelf") ?? false,
        );
      }
    } else {
      expect(flags).not.toContain("repliesToSelf");
    }
  });
}

describe("renderConversationDay over generated days", () => {
  const seeds = Array.from({ length: 60 }, (_, index) => index + 1);

  it.each(seeds)("seed %i: every offset, id and parent holds in one document", (seed) => {
    const messages = randomDay(seed);
    const documents = renderConversationDay(
      options(messages, { maxPartChars: Number.MAX_SAFE_INTEGER }),
    );
    expect(documents).toHaveLength(1);
    expectSoundDay(messages, documents);
  });

  it.each(seeds)("seed %i: the same holds in every part of a split day", (seed) => {
    const messages = randomDay(seed);
    const [whole] = renderConversationDay(
      options(messages, { maxPartChars: Number.MAX_SAFE_INTEGER }),
    );
    const random = generator(seed * 7919);
    const maxPartChars = 150 + Math.floor(random() * 3_000);
    const parts = renderConversationDay(options(messages, { maxPartChars }));
    expectSoundDay(messages, parts);
    // Splitting moves no turn, renames no item and changes no fingerprint.
    const wholeItems = itemsOf(whole!);
    const partItems = parts.flatMap(itemsOf);
    expect(partItems.map((item) => item.id)).toEqual(wholeItems.map((item) => item.id));
    expect(partItems.map((item) => item.fingerprint)).toEqual(
      wholeItems.map((item) => item.fingerprint),
    );
    expect(partItems.map((item) => item.parent?.id)).toEqual(
      wholeItems.map((item) => item.parent?.id),
    );
    const blocks = (document: DocumentInput): string[] =>
      itemsOf(document).map((item) => document.content.slice(item.start, item.end));
    expect(parts.flatMap(blocks)).toEqual(blocks(whole!));
    // A part holds more than one turn only while it stays within the limit.
    for (const part of parts) {
      if (itemsOf(part).length > 1) expect(part.content.length).toBeLessThanOrEqual(maxPartChars);
    }
  });

  it.each(seeds.slice(0, 20))(
    "seed %i: ids survive a re-render, a removal and a later arrival",
    (seed) => {
      const messages = randomDay(seed).map((message, index) => ({
        ...message,
        // Distinct instants and ids, so that each turn has an identity of its own.
        atMs: at(index, 0),
        ...(message.id === undefined ? {} : { id: `own-${index}` }),
      }));
      const ids = (turns: ConversationMessage[]): Map<number, string> => {
        const documents = renderConversationDay(options(turns, { maxPartChars: 900 }));
        const declared = documents.flatMap(itemsOf);
        return new Map(turns.map((turn, index) => [turn.atMs, declared[index]!.id]));
      };
      const first = ids(messages);
      expect(ids(messages)).toEqual(first);
      const removed = ids(messages.filter((_, index) => index % 3 !== 1));
      for (const [atMs, id] of removed) expect(id).toBe(first.get(atMs));
      const grown = ids([
        { role: "user", text: "found later, written first", atMs: at(0, 0) - 60_000 },
        ...messages.map((message) => ({ ...message, text: `${message.text} (reworded)` })),
        { role: "assistant", text: "appended", atMs: at(59, 59) },
      ]);
      for (const [atMs, id] of first) expect(grown.get(atMs)).toBe(id);
    },
  );
});

describe("renderConversationDay parts", () => {
  const turn = (index: number, text: string): ConversationMessage => ({
    id: `t${index}`,
    ...(index > 0 ? { parentId: `t${index - 1}` } : {}),
    role: index % 2 === 0 ? "user" : "assistant",
    ...(index % 2 === 0 ? { author: { kind: "owner" as const } } : {}),
    text,
    atMs: at(index),
  });

  it("keeps a day within the limit as one document with no continuation", () => {
    const documents = renderConversationDay(options([turn(0, "one"), turn(1, "two")]));
    expect(documents).toHaveLength(1);
    expect(documents[0]!.continuation).toBeUndefined();
    expect(documents[0]!.externalId).toBe(base);
  });

  it("splits between turns at the default limit and never inside one", () => {
    const quarter = Math.floor(MAX_CONVERSATION_PART_CHARS / 4);
    const messages = Array.from({ length: 9 }, (_, index) =>
      turn(index, `${index}:${"𝒳".repeat(quarter / 2)}`),
    );
    const documents = renderConversationDay(options(messages));
    expect(documents).toHaveLength(3);
    expectSoundDay(messages, documents);
    for (const document of documents) {
      expect(document.content.length).toBeLessThanOrEqual(MAX_CONVERSATION_PART_CHARS);
      expect(document.content.isWellFormed()).toBe(true);
    }
  });

  it("gives a turn longer than the limit a part to itself, whole", () => {
    const huge = "long 🚀 ".repeat(1_000);
    const messages = [turn(0, "before"), turn(1, huge), turn(2, "after")];
    const documents = renderConversationDay(options(messages, { maxPartChars: 500 }));
    expect(documents).toHaveLength(3);
    expectSoundDay(messages, documents);
    const [item] = itemsOf(documents[1]!);
    expect(documents[1]!.content.slice(item!.textStart, item!.textEnd)).toBe(huge.trim());
  });

  it("starts a further document past the number of items one may declare", () => {
    const messages = Array.from({ length: DOCUMENT_ITEM_LIMITS.items + 3 }, (_, index) => ({
      role: "user" as const,
      text: `n${index}`,
      atMs: at(0) + index,
    }));
    const documents = renderConversationDay(
      options(messages, { maxPartChars: Number.MAX_SAFE_INTEGER }),
    );
    expect(documents.map((document) => itemsOf(document).length)).toEqual([
      DOCUMENT_ITEM_LIMITS.items,
      3,
    ]);
    expect(documents[1]!.continuation).toEqual({ of: base, part: 2, parts: 2 });
    expect(new Set(documents.flatMap(itemsOf).map((item) => item.id)).size).toBe(messages.length);
  });

  it("describes each part on its own: title, times, count, people and turn ranges", () => {
    const messages = [
      turn(0, "a".repeat(300)),
      turn(1, "b".repeat(300)),
      turn(2, "c".repeat(300)),
      turn(3, "d".repeat(300)),
    ];
    const documents = renderConversationDay(options(messages, { maxPartChars: 420 }));
    expect(documents).toHaveLength(4);
    expect(documents.map((document) => document.title)).toEqual([
      "Nova · Slack — Ops 🛠 — 2026-07-20",
      "Nova · Slack — Ops 🛠 — 2026-07-20 (part 2 of 4)",
      "Nova · Slack — Ops 🛠 — 2026-07-20 (part 3 of 4)",
      "Nova · Slack — Ops 🛠 — 2026-07-20 (part 4 of 4)",
    ]);
    documents.forEach((document, index) => {
      const instant = new Date(messages[index]!.atMs).toISOString();
      expect(document.sourceCreatedAt).toBe(instant);
      expect(document.sourceUpdatedAt).toBe(instant);
      expect(document.metadata.extra?.messageCount).toBe(1);
      // Only a part that holds one of the owner's turns names the owner.
      expect(document.metadata.people).toEqual(
        index % 2 === 0 ? [{ role: "participant", name: "You", isSelf: true }] : [],
      );
      expect(document.content.startsWith("# Nova · Slack — Ops 🛠 — 2026\\-07\\-20")).toBe(true);
      const [only] = readConversationTurns(
        document.content,
        document.metadata.extra?.conversationTurns,
      )!;
      expect(renderConversationTurn(only!)).toBe(
        document.content.slice(document.content.indexOf("**00:")),
      );
    });
    // Each answer sits in the part after its prompt and names the day's first document.
    expect(documents.map((document) => itemsOf(document)[0]!.parent)).toEqual([
      undefined,
      { id: "t0", externalId: base },
      { id: "t1", externalId: base },
      { id: "t2", externalId: base },
    ]);
    expect(documents.map((document) => itemsOf(document)[0]!.flags)).toEqual([
      ["fromSelf"],
      ["automated", "repliesToSelf"],
      ["fromSelf"],
      ["automated", "repliesToSelf"],
    ]);
  });

  it("goes back to one document when the day shrinks", () => {
    const long = [turn(0, "a".repeat(300)), turn(1, "b".repeat(300))];
    expect(renderConversationDay(options(long, { maxPartChars: 420 }))).toHaveLength(2);
    const [only, ...rest] = renderConversationDay(
      options([turn(0, "a"), turn(1, "b")], { maxPartChars: 420 }),
    );
    expect(rest).toEqual([]);
    expect(only!.continuation).toBeUndefined();
    expect(itemsOf(only!).map((item) => item.parent)).toEqual([undefined, { id: "t0" }]);
  });
});

describe("repliesToSelf", () => {
  const ask: ConversationMessage = {
    id: "ask",
    role: "user",
    text: "status?",
    atMs: at(1),
  };
  const answer: ConversationMessage = {
    id: "answer",
    parentId: "ask",
    role: "assistant",
    text: "green",
    atMs: at(2),
  };
  const flagsOf = (
    messages: ConversationMessage[],
    extra: Partial<RenderConversationDayOptions> = {},
  ): (readonly string[] | undefined)[] =>
    renderConversationDay(options(messages, extra)).flatMap((document) =>
      itemsOf(document).map((item) => item.flags),
    );

  it("is set when the parent is attributed to the owner", () => {
    expect(flagsOf([{ ...ask, author: { kind: "owner" } }, answer])).toEqual([
      ["fromSelf"],
      ["automated", "repliesToSelf"],
    ]);
  });

  it("is not read from an unattributed user turn unless the chat has one human", () => {
    expect(flagsOf([ask, answer])).toEqual([undefined, ["automated"]]);
    expect(flagsOf([ask, answer], { userTurnsAreOwner: true })).toEqual([
      ["fromSelf"],
      ["automated", "repliesToSelf"],
    ]);
  });

  it("is not set for an answer to a participant or to the agent", () => {
    expect(
      flagsOf([{ ...ask, author: { kind: "participant", name: "night-shift lead" } }, answer]),
    ).toEqual([undefined, ["automated"]]);
    expect(
      flagsOf([
        { ...answer, parentId: undefined },
        { ...ask, parentId: "answer", author: { kind: "owner" } },
      ]),
    ).toEqual([["automated"], ["fromSelf"]]);
  });

  it("follows what the other day's turn was, and nothing when that day is unknown", () => {
    const reply = { ...answer, parentId: "earlier" };
    expect(
      flagsOf([reply], {
        knownTurns: new Map([["earlier", { dayKey: "2026-07-18", fromOwner: true }]]),
      }),
    ).toEqual([["automated", "repliesToSelf"]]);
    expect(
      flagsOf([reply], {
        knownTurns: new Map([["earlier", { dayKey: "2026-07-18", fromOwner: false }]]),
      }),
    ).toEqual([["automated"]]);
    expect(flagsOf([reply], { knownTurns: new Map() })).toEqual([["automated"]]);
  });
});
