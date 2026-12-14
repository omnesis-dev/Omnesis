// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The `default` and `e2e-minimal` universes' WhatsApp fixtures, mapped by the
 * fixture twin with the universe's own cast: every day declares sound items,
 * and the days written to exercise items hold what suites rely on finding.
 */

import { describe, expect, test } from "vitest";
import { getPerson, loadSourceFixtureJson, loadUniverse } from "@omnesis/providers-synth-common";
import { documentItemsProblem, ProviderId, SourceId } from "@omnesis/types";
import { loadChats, mapChat } from "./fixtures.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";

type Entry = ReturnType<typeof loadChats>[number];

const ctx = {
  sourceId: SourceId("whatsapp-messages:+15550100"),
  providerId: ProviderId("whatsapp:+15550100"),
};
const CHOIR = "chat_items_choir";
const CAROL = "chat_carol";

/** Cast names, read from the universe the way the twin reads them. */
const JANE = getPerson("p_jane").name;
const ALEX = getPerson("p_alex").name;
const EMMA = getPerson("p_emma").name;
const CAROL_NAME = getPerson("p_carol").name;

const entries = loadChats();
const docs = new Map<string, DocumentInput>();
for (const entry of entries) {
  const mapped = mapChat(entry, ctx, entries);
  const parent = Array.isArray(mapped) ? mapped[0]! : mapped;
  docs.set(parent.externalId, parent);
}

function doc(externalId: string): DocumentInput {
  const found = docs.get(externalId);
  expect(found, externalId).toBeDefined();
  return found!;
}

function item(externalId: string, id: string): DocumentItem {
  const found = doc(externalId).items!.items.find((entry) => entry.id === id);
  expect(found, id).toBeDefined();
  return found!;
}

function words(externalId: string, id: string): string | undefined {
  const entry = item(externalId, id);
  return entry.textStart === undefined
    ? undefined
    : doc(externalId).content.slice(entry.textStart, entry.textEnd);
}

describe("default universe: every WhatsApp day", () => {
  test("declares sound items whose words are the fixture's own", () => {
    expect(entries.length).toBeGreaterThan(20);
    for (const entry of entries) {
      const mapped = doc(entry.externalId);
      expect(documentItemsProblem(mapped.content, mapped.items), entry.externalId).toBeNull();
      const rendered = entry.messages.filter((message) => !message.deleted);
      expect(mapped.items!.items).toHaveLength(rendered.length);
      mapped.items!.items.forEach((declared, index) => {
        const message = rendered[index]!;
        const text =
          declared.textStart === undefined
            ? ""
            : mapped.content.slice(declared.textStart, declared.textEnd);
        expect(text, declared.id).toBe(message.system ? "" : message.text);
        expect(declared.at).toBe(message.at);
      });
    }
  });

  test("no two items of the source share an id, and every parent exists where it is said to be", () => {
    const where = new Map<string, string>();
    for (const [externalId, mapped] of docs) {
      for (const declared of mapped.items!.items) {
        expect(where.has(declared.id), declared.id).toBe(false);
        where.set(declared.id, externalId);
      }
    }
    for (const [externalId, mapped] of docs) {
      for (const declared of mapped.items!.items) {
        if (!declared.parent) continue;
        expect(where.get(declared.parent.id)).toBe(declared.parent.externalId ?? externalId);
      }
    }
  });

  test("a day whose messages declare no ids takes them from its entry", () => {
    const first = doc("synth-whatsapp-001");
    expect(first.content).toBe(
      `# ${JANE} — 2025-09-04\n\n` +
        `[08:14] ${JANE}: Got a sec for the vendor compare?\n` +
        "[08:16] You: In 20 — eating breakfast.\n" +
        `[08:42] ${JANE}: Cool. SOC2 thing is going to bite us.`,
    );
    expect(first.items!.items.map((declared) => declared.id)).toEqual([
      "chat_jane:synth-whatsapp-001#1",
      "chat_jane:synth-whatsapp-001#2",
      "chat_jane:synth-whatsapp-001#3",
    ]);
    expect(first.items!.items.map((declared) => declared.flags)).toEqual([
      undefined,
      ["fromSelf"],
      undefined,
    ]);
  });
});

describe("default universe: the days written for items", () => {
  test("a group and a one-to-one chat each span at least three days", () => {
    for (const chatId of [CHOIR, CAROL]) {
      const days = entries.filter(
        (entry) => entry.chatId === chatId && entry.externalId.startsWith("synth-whatsapp-items-"),
      );
      expect(new Set(days.map((entry) => entry.date)).size).toBeGreaterThanOrEqual(3);
    }
    expect(entries.find((entry) => entry.chatId === CHOIR)?.participants).toEqual([
      "p_jane",
      "p_alex",
      "p_emma",
    ]);
  });

  test("several messages from one sender in a day are separate items", () => {
    const fromJane = doc("synth-whatsapp-items-choir-1").items!.items.filter(
      (declared) => declared.author?.name === JANE,
    );
    expect(fromJane.map((declared) => declared.id)).toEqual([
      `${CHOIR}:choir-0101`,
      `${CHOIR}:choir-0102`,
      `${CHOIR}:choir-0103`,
    ]);
    const fromCarol = doc("synth-whatsapp-items-carol-1").items!.items.filter(
      (declared) => declared.author?.name === CAROL_NAME,
    );
    expect(fromCarol).toHaveLength(3);
  });

  test("a reply to the owner's message of the day before names that day", () => {
    expect(item("synth-whatsapp-items-choir-2", `${CHOIR}:choir-0201`)).toMatchObject({
      parent: { id: `${CHOIR}:choir-0104`, externalId: "synth-whatsapp-items-choir-1" },
      flags: ["repliesToSelf"],
      author: { name: JANE },
    });
    expect(item("synth-whatsapp-items-carol-2", `${CAROL}:carol-0201`)).toMatchObject({
      parent: { id: `${CAROL}:carol-0101`, externalId: "synth-whatsapp-items-carol-1" },
      flags: ["repliesToSelf"],
    });
    // The owner answering within the day.
    expect(item("synth-whatsapp-items-choir-2", `${CHOIR}:choir-0202`)).toMatchObject({
      parent: { id: `${CHOIR}:choir-0201` },
      flags: ["fromSelf"],
    });
  });

  test("a mention of the owner in the group", () => {
    const mention = item("synth-whatsapp-items-choir-1", `${CHOIR}:choir-0105`);
    expect(mention.flags).toEqual(["mentionsSelf"]);
    expect(mention.author?.name).toBe(ALEX);
    expect(words("synth-whatsapp-items-choir-1", `${CHOIR}:choir-0105`)).toContain("@John");
  });

  test("an edited message, and a deleted one that leaves no item and no parent", () => {
    expect(item("synth-whatsapp-items-choir-1", `${CHOIR}:choir-0106`).flags).toEqual(["edited"]);
    expect(item("synth-whatsapp-items-carol-2", `${CAROL}:carol-0203`).flags).toEqual(["edited"]);
    for (const [externalId, id, text] of [
      ["synth-whatsapp-items-choir-1", `${CHOIR}:choir-0107`, "Wrong chat, sorry."],
      ["synth-whatsapp-items-carol-2", `${CAROL}:carol-0204`, "Oops, typo above."],
    ] as const) {
      expect(doc(externalId).items!.items.some((declared) => declared.id === id)).toBe(false);
      expect(doc(externalId).content).not.toContain(text);
    }
    // The reply to the deleted message still shows what it quoted.
    const orphan = item("synth-whatsapp-items-choir-2", `${CHOIR}:choir-0205`);
    expect(orphan.parent).toBeUndefined();
    expect(doc("synth-whatsapp-items-choir-2").content).toContain(
      `> _${ALEX}: Wrong chat, sorry._`,
    );
  });

  test("a voice note's transcript and a media caption are the words; placeholders are not", () => {
    const choir = doc("synth-whatsapp-items-choir-1");
    expect(choir.content).toContain(
      `[08:44] ${EMMA}: [Voice note, 0:14]: Quick one: the caretaker locks up at nine`,
    );
    expect(words("synth-whatsapp-items-choir-1", `${CHOIR}:choir-0109`)).toBe(
      "Quick one: the caretaker locks up at nine, so we need the chairs stacked by quarter to.",
    );
    expect(choir.content).toContain(`[09:01] ${ALEX}: [Image: seating-plan.jpg] Seating plan with`);
    expect(words("synth-whatsapp-items-choir-1", `${CHOIR}:choir-0110`)).toBe(
      "Seating plan with the two new tenors marked.",
    );
    expect(words("synth-whatsapp-items-choir-2", `${CHOIR}:choir-0206`)).toBeUndefined();
    expect(doc("synth-whatsapp-items-choir-2").content).toContain(
      `[07:30] ${ALEX}: [Document: choir-consent-form.pdf]\n`,
    );
  });

  test("a system line is an item with the system flag and no author", () => {
    const line = item("synth-whatsapp-items-choir-1", `${CHOIR}:choir-0108`);
    expect(line.flags).toEqual(["system"]);
    expect(line.author).toBeUndefined();
    expect(line.textStart).toBeUndefined();
    expect(doc("synth-whatsapp-items-choir-1").content).toContain(
      "[08:30] _The group description was changed_",
    );
  });

  test("emoji, CJK and right-to-left text come back out of their ranges whole", () => {
    expect(words("synth-whatsapp-items-choir-2", `${CHOIR}:choir-0203`)).toBe(
      "🎶✨ ready!! 明日は晴れるといいね",
    );
    expect(words("synth-whatsapp-items-choir-2", `${CHOIR}:choir-0204`)).toBe(
      "مرحبا بالجميع — see you at the side door",
    );
    expect(words("synth-whatsapp-items-carol-3", `${CAROL}:carol-0301`)).toBe(
      "Duets on Sunday? 🎹 日曜日 / الأحد",
    );
    expect(words("synth-whatsapp-items-carol-3", `${CAROL}:carol-0303`)).toBe("👍🏽");
  });

  test("the busy day holds several hundred items, with replies, mentions and edits among them", () => {
    const busy = doc("synth-whatsapp-items-choir-busy");
    const declared = busy.items!.items;
    expect(declared).toHaveLength(320);
    expect(busy.metadata.extra?.messageCount).toBe(320);
    expect(new Set(declared.map((entry) => entry.id)).size).toBe(320);
    expect(declared.filter((entry) => entry.parent).length).toBe(8);
    expect(declared.filter((entry) => entry.flags?.includes("mentionsSelf")).length).toBe(3);
    expect(declared.filter((entry) => entry.flags?.includes("edited")).length).toBe(2);
    expect(declared.filter((entry) => entry.flags?.includes("fromSelf")).length).toBeGreaterThan(
      30,
    );
    expect(
      declared.every((entry, index) => index === 0 || entry.at > declared[index - 1]!.at),
    ).toBe(true);
    expect(item("synth-whatsapp-items-choir-busy", `${CHOIR}:choir-busy-040`).parent).toEqual({
      id: `${CHOIR}:choir-busy-030`,
    });
  });
});

describe("e2e-minimal universe", () => {
  const minimal = loadSourceFixtureJson<Entry[]>(
    loadUniverse("e2e-minimal"),
    "whatsapp-messages",
    "messages.json",
  );

  test("keeps its first three days and carries the same item days as the default universe", () => {
    expect(minimal.slice(0, 3)).toEqual(entries.slice(0, 3));
    const generated = (list: Entry[]) =>
      list.filter((entry) => entry.externalId.startsWith("synth-whatsapp-items-"));
    expect(generated(minimal)).toEqual(generated(entries));
    expect(generated(minimal)).toHaveLength(7);
    expect(minimal).toHaveLength(10);
  });

  test("every day declares sound items, and cross-day parents resolve inside the universe", () => {
    const ids = new Map<string, string>();
    const mapped = minimal.map((entry) => {
      const result = mapChat(entry, ctx, minimal);
      const parent = Array.isArray(result) ? result[0]! : result;
      expect(documentItemsProblem(parent.content, parent.items), entry.externalId).toBeNull();
      for (const declared of parent.items!.items) ids.set(declared.id, parent.externalId);
      return parent;
    });
    const parents = mapped.flatMap((parent) =>
      parent.items!.items.flatMap((declared) =>
        declared.parent ? [{ ...declared.parent, from: parent.externalId }] : [],
      ),
    );
    expect(parents.filter((parent) => parent.externalId).length).toBe(2);
    for (const parent of parents) {
      expect(ids.get(parent.id)).toBe(parent.externalId ?? parent.from);
    }
  });
});
