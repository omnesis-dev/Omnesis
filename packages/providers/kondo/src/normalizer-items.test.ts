// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

/**
 * The items a LinkedIn chat day declares, and the further documents a day too
 * long for one continues in.
 *
 * Kondo gives a message no id and names its sender by display name only, so
 * these tests also pin down what an item id and an author can and cannot be
 * relied on for. Every document rendered here is checked against the
 * declaration's own validators.
 */

import { describe, expect, test } from "vitest";
import { cleanPersonName } from "@omnesis/core";
import {
  continuationExternalId,
  documentContinuationProblem,
  documentItemsProblem,
  DOCUMENT_ITEM_LIMITS,
  itemFingerprint,
  personIdentifiers,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import { DAVID, JAMIE, MAYA, OWNER, OWNER_URN, msg } from "./testing/fake-kondo.js";
import { itemIds, MAX_PART_CHARS, messageId, normalizeChat } from "./normalizer.js";
import { parseChat } from "./types.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { NormalizeContext } from "./normalizer.js";
import type { FakeMessage, FakeParticipant } from "./testing/fake-kondo.js";

const ctx: NormalizeContext = {
  providerId: ProviderId(`kondo:${OWNER_URN}`),
  sourceId: SourceId(`kondo:${OWNER_URN}`),
  ownerUrn: OWNER_URN,
  labels: {},
  archived: false,
};

const at = (time: string, day = "2026-03-08"): string => `${day}T${time}.000Z`;

function render(
  messages: FakeMessage[],
  options: {
    participants?: Array<Partial<FakeParticipant>>;
    threadKey?: string;
    fromDay?: string;
    context?: NormalizeContext;
  } = {},
): DocumentInput[] {
  const chat = parseChat({
    profileUrn: OWNER_URN,
    threadKey: options.threadKey ?? "thread-a",
    participants: options.participants ?? [OWNER, MAYA],
    messages,
  });
  if (!chat) throw new Error("fixture did not parse");
  const docs = normalizeChat(chat, options.context ?? ctx, options.fromDay);
  const seen = new Set<string>();
  for (const doc of docs) {
    expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
    if (doc.continuation) {
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
    }
    for (const item of doc.items!.items) {
      expect(seen.has(item.id), `item ${item.id} is declared twice`).toBe(false);
      seen.add(item.id);
    }
  }
  return docs;
}

const itemsOf = (doc: DocumentInput): DocumentItem[] => doc.items!.items;
const shown = (doc: DocumentInput, item: DocumentItem): string =>
  doc.content.slice(item.start, item.end);
const words = (doc: DocumentInput, item: DocumentItem): string | undefined =>
  item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
const facts = (docs: DocumentInput[]): Array<[string, string]> =>
  docs.flatMap((doc) =>
    itemsOf(doc).map((item) => [item.id, item.fingerprint] as [string, string]),
  );

describe("the items of a LinkedIn chat day", () => {
  test("a day that fits one document reads exactly as it did before items, one item a line", () => {
    const [doc] = render([
      msg(MAYA, at("09:15:00"), "Are you open to a Q4 budget review chat?"),
      msg("self", at("09:40:00"), "Sure, Thursday works."),
    ]);
    expect(doc!.content).toBe(
      [
        "# LinkedIn chat with Maya Reeves — 2026-03-08",
        "",
        "**09:15** Maya Reeves: Are you open to a Q4 budget review chat?",
        "**09:40** Sarah Mendez: Sure, Thursday works.",
      ].join("\n"),
    );
    expect(doc!.continuation).toEqual({ of: "thread-a:2026-03-08", part: 1, parts: 1 });
    const [a, b] = itemsOf(doc!);
    expect(itemsOf(doc!)).toHaveLength(2);
    expect(shown(doc!, a!)).toBe("**09:15** Maya Reeves: Are you open to a Q4 budget review chat?");
    expect(words(doc!, a!)).toBe("Are you open to a Q4 budget review chat?");
    expect(a).toMatchObject({
      at: "2026-03-08T09:15:00.000Z",
      fingerprint: itemFingerprint("Are you open to a Q4 budget review chat?"),
    });
    expect(a!.flags).toBeUndefined();
    expect(a!.parent).toBeUndefined();
    expect(shown(doc!, b!)).toBe("**09:40** Sarah Mendez: Sure, Thursday works.");
    expect(words(doc!, b!)).toBe("Sure, Thursday works.");
    expect(b!.flags).toEqual(["fromSelf"]);
  });

  test("an item's time is the message's instant in ISO form, however Kondo wrote it", () => {
    const [doc] = render([
      { sender: "Maya Reeves", self: false, time: "2026-03-08T10:15:00+01:00", text: "offset" },
      { sender: "Maya Reeves", self: false, time: "8 Mar 2026 09:30:00 GMT", text: "prose" },
    ]);
    expect(itemsOf(doc!).map((item) => [item.at, words(doc!, item)])).toEqual([
      ["2026-03-08T09:15:00.000Z", "offset"],
      ["2026-03-08T09:30:00.000Z", "prose"],
    ]);
  });

  test("text is declared as it is shown: trimmed; a message with none is not an item", () => {
    const [doc] = render([
      msg(MAYA, at("09:00:00"), "  padded \n"),
      msg(MAYA, at("09:01:00"), "   "),
      msg("self", at("09:02:00"), ""),
    ]);
    expect(itemsOf(doc!).map((item) => words(doc!, item))).toEqual(["padded"]);
    expect(doc!.metadata.extra).toMatchObject({ messageCount: 1 });
  });

  describe("authors", () => {
    test("the owner carries the identifiers of their own entry in the chat's people", () => {
      const [doc] = render([msg("self", at("09:00:00"), "hi"), msg(MAYA, at("09:01:00"), "hello")]);
      const self = doc!.metadata.people![0]!;
      expect(itemsOf(doc!)[0]!.author).toEqual({
        name: "Sarah Mendez",
        identifiers: personIdentifiers(self),
        isSelf: true,
      });
      expect(itemsOf(doc!)[0]!.author!.identifiers).toEqual([
        { kind: "lid", value: `linkedin:${OWNER_URN}` },
        { kind: "lid", value: "linkedin-in:sarah-mendez-example" },
      ]);
    });

    test("the owner of an inbox whose member id is unknown is the self person, unidentified", () => {
      const [doc] = render([msg("self", at("09:00:00"), "hi")], {
        participants: [MAYA],
        context: { ...ctx, ownerUrn: undefined },
      });
      expect(itemsOf(doc!)[0]!.author).toEqual({ name: "Sarah Mendez", isSelf: true });
      expect(itemsOf(doc!)[0]!.flags).toEqual(["fromSelf"]);
    });

    test("in a chat with one other person, that person is the author of what the owner did not write", () => {
      const [doc] = render([
        msg(MAYA, at("09:00:00"), "one"),
        msg("self", at("09:01:00"), "two"),
        msg(MAYA, at("09:02:00"), "three"),
      ]);
      const maya = doc!.metadata.people!.find((p) => p.name === "Maya Reeves")!;
      const identifiers = [
        { kind: "lid", value: `linkedin:${MAYA.profileUrn}` },
        { kind: "lid", value: "linkedin-in:maya-reeves-example" },
      ];
      expect(personIdentifiers(maya)).toEqual(identifiers);
      const [first, , third] = itemsOf(doc!);
      expect(first!.author).toEqual({ name: "Maya Reeves", identifiers });
      expect(third!.author).toEqual({ name: "Maya Reeves", identifiers });
    });

    test("a sender name the roster does not know makes a second person, and then nobody is identified", () => {
      const [doc] = render([
        msg(MAYA, at("09:00:00"), "one"),
        { sender: "Maya R.", self: false, time: at("09:01:00"), text: "two" },
        { sender: "LinkedIn Member", self: false, time: at("09:02:00"), text: "three" },
      ]);
      expect(doc!.metadata.people!.map((p) => p.name)).toEqual([
        "Sarah Mendez",
        "Maya Reeves",
        "Maya R.",
      ]);
      const [exact, renamed, placeholder] = itemsOf(doc!);
      // A name is all that ties a message to a member, and two people are in play.
      expect(exact!.author).toEqual({ name: "Maya Reeves" });
      expect(renamed!.author).toEqual({ name: "Maya R." });
      expect(placeholder!.author).toBeUndefined();
      expect(shown(doc!, placeholder!)).toBe("**09:02** LinkedIn Member: three");
    });

    test("a placeholder name in a one-to-one chat still resolves to the one other member", () => {
      const [doc] = render(
        [{ sender: "LinkedIn Member", self: false, time: at("09:00:00"), text: "hello" }],
        { participants: [OWNER, { fullName: "LinkedIn Member", profileUrn: "100000009" }] },
      );
      expect(itemsOf(doc!)[0]!.author).toEqual({
        identifiers: [{ kind: "lid", value: "linkedin:100000009" }],
      });
    });

    test("in a group an author is a name and nothing more, even when the name matches a member", () => {
      const [doc] = render(
        [
          msg(MAYA, at("09:00:00"), "Kickoff"),
          msg(JAMIE, at("09:01:00"), "Here"),
          msg("self", at("09:02:00"), "Thanks both"),
        ],
        { participants: [OWNER, MAYA, JAMIE] },
      );
      const [maya, jamie, self] = itemsOf(doc!);
      expect(maya!.author).toEqual({ name: "Maya Reeves" });
      expect(jamie!.author).toEqual({ name: "Jamie Lopez" });
      expect(self!.author).toMatchObject({ name: "Sarah Mendez", isSelf: true });
      expect(self!.author!.identifiers).toContainEqual({
        kind: "lid",
        value: `linkedin:${OWNER_URN}`,
      });
      // The document still links both members; only the per-message author is unresolved.
      expect(doc!.metadata.people).toHaveLength(3);
    });

    test("a name too long to declare is left out of the author, not cut", () => {
      const name = "N".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1);
      const [doc] = render([{ sender: name, self: false, time: at("09:00:00"), text: "x" }]);
      for (const item of itemsOf(doc!)) expect(item.author?.name).toBeUndefined();
    });
  });

  describe("ids: what a watch can and cannot rely on", () => {
    const base = (): FakeMessage[] => [
      msg(MAYA, at("09:00:00"), "first"),
      msg("self", at("09:05:00"), "second"),
      msg(MAYA, at("09:10:00"), "third"),
    ];

    test("an id is made of thread, instant and direction, never of the text or the name", () => {
      const m = msg(MAYA, at("09:00:00"), "Hello");
      const [one] = itemIds("t", [m]);
      expect(one).toMatch(/^[0-9a-f]{24}$/u);
      expect(itemIds("t", [{ ...m, text: "Hello, edited" }])).toEqual([one]);
      expect(itemIds("t", [{ ...m, sender: "Someone Else" }])).toEqual([one]);
      // The same instant written another way is the same instant.
      expect(itemIds("t", [{ ...m, time: "2026-03-08T09:00:00Z" }])).toEqual([one]);
      expect(itemIds("t", [{ ...m, self: true }])).not.toEqual([one]);
      expect(itemIds("u", [m])).not.toEqual([one]);
      expect(itemIds("t", [{ ...m, time: at("09:00:01") }])).not.toEqual([one]);
      // It is not the key that removes duplicates, which does read the text.
      expect(one).not.toBe(messageId("t", m));
    });

    test("an edit keeps the id and changes the fingerprint of that message only", () => {
      const before = render(base());
      const edited = base();
      edited[1] = { ...edited[1]!, text: "second, revised" };
      const after = render(edited);
      expect(facts(after).map(([id]) => id)).toEqual(facts(before).map(([id]) => id));
      expect(facts(after)[0]).toEqual(facts(before)[0]);
      expect(facts(after)[2]).toEqual(facts(before)[2]);
      expect(facts(after)[1]![1]).not.toBe(facts(before)[1]![1]);
      expect(facts(after)[1]![1]).toBe(itemFingerprint("second, revised"));
      // Kondo says nothing of edits, so nothing is flagged as one.
      expect(itemsOf(after[0]!)[1]!.flags).toEqual(["fromSelf"]);
    });

    test("ids and fingerprints survive earlier messages arriving, in any order Kondo lists them", () => {
      const before = render(base());
      const after = render([
        msg("self", at("23:00:00", "2026-03-07"), "the night before"),
        ...base().reverse(),
        msg(MAYA, at("08:00:00"), "earlier that morning"),
      ]);
      expect(facts([after[1]!]).slice(1)).toEqual(facts(before));
    });

    test("ids and fingerprints survive a rename of the sender, the owner and a relabelled chat", () => {
      const before = render(base());
      const renamed = base().map((m) => ({
        ...m,
        sender: m.self ? "Sarah 🚀 Mendez-Lin" : "Maya Reeves, PhD",
      }));
      const after = render(renamed, {
        participants: [
          { ...OWNER, fullName: "Sarah 🚀 Mendez-Lin" },
          { ...MAYA, fullName: "Maya Reeves, PhD" },
        ],
      });
      expect(after[0]!.content).not.toBe(before[0]!.content);
      expect(facts(after)).toEqual(facts(before));
      expect(itemsOf(after[0]!).map((item) => words(after[0]!, item))).toEqual([
        "first",
        "second",
        "third",
      ]);
    });

    test("a message Kondo hands back twice is one item", () => {
      const m = msg(MAYA, at("09:00:00"), "once");
      const [doc] = render([m, { ...m }, { ...m, time: "2026-03-08T09:00:00Z" }]);
      expect(itemsOf(doc!)).toHaveLength(1);
      expect(itemsOf(doc!)[0]!.id).toBe(itemIds("thread-a", [m])[0]);
    });

    test("two messages in the same instant from the same side stay two items", () => {
      const twins = [
        msg(MAYA, at("09:00:00"), "one"),
        msg(MAYA, at("09:00:00"), "two"),
        msg(MAYA, at("09:00:00"), "three"),
        msg("self", at("09:00:00"), "mine"),
      ];
      const [doc] = render(twins);
      const ids = itemsOf(doc!).map((item) => item.id);
      const [digest] = itemIds("thread-a", [twins[0]!]);
      expect(ids.slice(0, 3)).toEqual([digest, `${digest}:2`, `${digest}:3`]);
      expect(ids[3]).toMatch(/^[0-9a-f]{24}$/u);
      expect(ids[3]).not.toBe(digest);
      expect(itemsOf(doc!).map((item) => words(doc!, item))).toEqual([
        "one",
        "two",
        "three",
        "mine",
      ]);
      // Editing one of them keeps every id.
      const edited = [...twins];
      edited[1] = { ...edited[1]!, text: "two, revised" };
      const [after] = render(edited);
      expect(itemsOf(after!).map((item) => item.id)).toEqual(ids);
      expect(itemsOf(after!)[1]!.fingerprint).toBe(itemFingerprint("two, revised"));
      expect(itemsOf(after!)[0]!.fingerprint).toBe(itemsOf(doc!)[0]!.fingerprint);
    });

    test("the limits: a re-dated message is a new item; same-instant items follow their order", () => {
      const before = render(base());
      // Kondo re-dating a message: the old item is gone and a new one appears.
      const redated = base();
      redated[1] = { ...redated[1]!, time: at("09:05:01") };
      const after = render(redated);
      expect(facts(after)[1]![0]).not.toBe(facts(before)[1]![0]);
      expect(facts(after)[1]![1]).toBe(facts(before)[1]![1]);

      // Among messages sharing an instant and a side, an id belongs to a
      // position: removing the first hands its id to the next, and that reads
      // as an edit of the first rather than a deletion.
      const twins = [msg(MAYA, at("10:00:00"), "one"), msg(MAYA, at("10:00:00"), "two")];
      const [both] = render(twins);
      const [left] = render([twins[1]!]);
      expect(itemsOf(left!)).toHaveLength(1);
      expect(itemsOf(left!)[0]!.id).toBe(itemsOf(both!)[0]!.id);
      expect(itemsOf(left!)[0]!.fingerprint).toBe(itemsOf(both!)[1]!.fingerprint);
      // Listed the other way round, the two swap ids.
      const [swapped] = render([twins[1]!, twins[0]!]);
      expect(itemsOf(swapped!).map((item) => [item.id, words(swapped!, item)])).toEqual([
        [itemsOf(both!)[0]!.id, "two"],
        [itemsOf(both!)[1]!.id, "one"],
      ]);
    });

    test("a position among same-instant messages counts messages that render nothing", () => {
      const [doc] = render([msg(MAYA, at("09:00:00"), " "), msg(MAYA, at("09:00:00"), "shown")]);
      const [digest] = itemIds("thread-a", [msg(MAYA, at("09:00:00"), "")]);
      expect(itemsOf(doc!).map((item) => item.id)).toEqual([`${digest}:2`]);
    });

    test("ids do not depend on the day a render starts from", () => {
      const messages = [
        msg(MAYA, at("09:00:00", "2026-03-07"), "old"),
        msg(MAYA, at("09:00:00"), "new"),
      ];
      const whole = render(messages);
      const tail = render(messages, { fromDay: "2026-03-08" });
      expect(tail).toHaveLength(1);
      expect(facts(tail)).toEqual(facts([whole[1]!]));
    });
  });

  describe("text that is hard to index", () => {
    const cases: Array<[string, string, string]> = [
      ["emoji with joiners and skin tones", "Maya 🧗🏽‍♀️ Reeves", "on my way 👩‍👩‍👧‍👦🏳️‍🌈 👍🏿"],
      ["astral characters at both ends", "𝑀aya Reeves", "𝄞 clef and 𐍈"],
      ["CJK", "玛雅", "明天上午十点开会。場所は四階です"],
      ["right-to-left", "مايا ريفز", "نلتقي غدًا في العاشرة — שלום עולם"],
      ["markdown and line breaks", "Maya *Reeves*", "**bold**\n> quoted\n_x_: y"],
    ];
    test.each(cases)("%s in names and text", (_label, name, text) => {
      const [doc] = render(
        [
          { sender: name, self: false, time: at("09:00:00"), text },
          msg("self", at("09:01:00"), text),
          { sender: name, self: false, time: at("09:02:00"), text: `${text}\n${text}` },
        ],
        { participants: [OWNER, { ...MAYA, fullName: name }] },
      );
      expect(doc!.title).toBe(`LinkedIn chat with ${name} — 2026-03-08`);
      const items = itemsOf(doc!);
      expect(items.map((item) => words(doc!, item))).toEqual([text, text, `${text}\n${text}`]);
      expect(items[0]!.fingerprint).toBe(itemFingerprint(text));
      expect(items[0]!.author!.name).toBe(name);
      expect(shown(doc!, items[0]!)).toBe(`**09:00** ${name}: ${text}`);
      // Items tile the body: only the title and line breaks lie between them.
      let offset = `# ${doc!.title}\n\n`.length;
      for (const [index, item] of items.entries()) {
        expect(item.start).toBe(offset + (index > 0 ? 1 : 0));
        offset = item.end;
      }
      expect(offset).toBe(doc!.content.length);
    });
  });
});

describe("a day too long for one document", () => {
  /** `count` messages a second apart from 00:00:00, alternating sides, each `chars` long. */
  function longDay(count: number, chars: number): FakeMessage[] {
    return Array.from({ length: count }, (_, i) => {
      const clock = new Date(i * 1000).toISOString().slice(11, 19);
      const text = `${i} 🗒️ ${"x".repeat(chars)}`.slice(0, chars);
      return msg(i % 2 === 0 ? MAYA : "self", at(clock), text);
    });
  }
  const BASE = "thread-a:2026-03-08";

  test("continues in further documents: every message once, whole, in order", () => {
    const messages = longDay(450, 1000);
    const docs = render(messages);
    expect(docs).toHaveLength(3);
    expect(docs.map((d) => d.externalId)).toEqual(
      [1, 2, 3].map((part) => continuationExternalId(BASE, part)),
    );
    expect(docs.map((d) => d.externalId)).toEqual([BASE, `${BASE}#part-2`, `${BASE}#part-3`]);
    expect(docs.map((d) => d.continuation)).toEqual([
      { of: BASE, part: 1, parts: 3 },
      { of: BASE, part: 2, parts: 3 },
      { of: BASE, part: 3, parts: 3 },
    ]);
    expect(docs.map((d) => d.title)).toEqual([
      "LinkedIn chat with Maya Reeves — 2026-03-08",
      "LinkedIn chat with Maya Reeves — 2026-03-08 (part 2)",
      "LinkedIn chat with Maya Reeves — 2026-03-08 (part 3)",
    ]);
    for (const doc of docs) {
      expect(doc.content.startsWith(`# ${doc.title}\n\n**`)).toBe(true);
      expect(doc.content.length).toBeLessThanOrEqual(MAX_PART_CHARS);
      expect(doc.content).not.toContain("more messages");
      // No item is cut: each is one whole line of its document.
      expect(itemsOf(doc).map((item) => shown(doc, item))).toEqual(
        doc.content.split("\n").slice(2),
      );
    }
    expect(docs.flatMap((d) => itemsOf(d).map((item) => words(d, item)))).toEqual(
      messages.map((m) => m.text),
    );
    expect(facts(docs).map(([id]) => id)).toEqual(itemIds("thread-a", messages));
  });

  test("each document's counts and times describe its own messages", () => {
    const messages = longDay(450, 1000);
    const docs = render(messages);
    const counts = docs.map((d) => Number(d.metadata.extra?.messageCount));
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(450);
    let from = 0;
    for (const [index, doc] of docs.entries()) {
      const mine = messages.slice(from, from + counts[index]!);
      from += mine.length;
      const own = mine.filter((m) => m.self);
      expect(itemsOf(doc)).toHaveLength(mine.length);
      expect(doc.metadata.extra).toMatchObject({
        date: "2026-03-08",
        messageCount: mine.length,
        selfMessageCount: own.length,
        direction: "sent",
        lastMessageFromSelf: mine[mine.length - 1]!.self,
        lastSelfMessageAt: own[own.length - 1]!.time,
      });
      expect(doc.sourceCreatedAt).toBe(mine[0]!.time);
      expect(doc.sourceUpdatedAt).toBe(mine[mine.length - 1]!.time);
      // The chat's people are the same on every document of the day.
      expect(doc.metadata.people).toEqual(docs[0]!.metadata.people);
    }
  });

  test("a single message longer than a document gets one to itself, uncut", () => {
    const huge = "y".repeat(MAX_PART_CHARS + 5);
    const docs = render([
      msg(MAYA, at("09:00:00"), "before"),
      msg(MAYA, at("09:01:00"), huge),
      msg(MAYA, at("09:02:00"), "after"),
    ]);
    expect(docs.map((d) => itemsOf(d).map((item) => words(d, item)))).toEqual([
      ["before"],
      [huge],
      ["after"],
    ]);
  });

  test("the number of documents follows the day as it grows and shrinks", () => {
    const messages = longDay(450, 1000);
    const three = render(messages);
    const two = render(messages.slice(0, 300));
    const one = render(messages.slice(0, 100));
    expect([three.length, two.length, one.length]).toEqual([3, 2, 1]);
    expect(two.map((d) => d.continuation?.parts)).toEqual([2, 2]);
    expect(one[0]!.continuation).toEqual({ of: "thread-a:2026-03-08", part: 1, parts: 1 });
    expect(one[0]!.externalId).toBe(BASE);
    // Growing at the end leaves the documents before the last as they were.
    expect(two[0]!.contentHash).toBe(three[0]!.contentHash);
    expect(two[0]!.items).toEqual(three[0]!.items);
    expect(facts(two)).toEqual(facts(three).slice(0, 300));
    // A message arriving early in the day moves later ones across documents, not their ids.
    const early = msg(DAVID, "2026-03-08T00:00:00.500Z", "z".repeat(5000));
    const shifted = render([early, ...messages]);
    expect(new Set(facts(shifted).map(([id]) => id)).size).toBe(451);
    expect(facts(shifted).filter(([id]) => facts(three).some(([known]) => known === id))).toEqual(
      facts(three),
    );
  });
});

/**
 * The body of one day as a single document: a title, a blank line, one line a
 * message. Written out independently of the renderer under test.
 */
function referenceDays(
  threadMessages: FakeMessage[],
  others: string[],
  selfName: string,
): Map<string, { content: string; texts: string[] }> {
  const unique = new Map<string, FakeMessage>();
  for (const m of threadMessages) {
    unique.set(JSON.stringify([new Date(m.time).toISOString(), m.self, m.text]), m);
  }
  const sorted = [...unique.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const days = new Map<string, { lines: string[]; texts: string[] }>();
  for (const m of sorted) {
    const text = m.text.trim();
    if (!text) continue;
    const iso = new Date(m.time).toISOString();
    const who = cleanPersonName(m.sender || undefined) ?? (m.self ? selfName : "Unknown");
    const day = days.get(iso.slice(0, 10)) ?? { lines: [], texts: [] };
    days.set(iso.slice(0, 10), day);
    day.lines.push(`**${iso.slice(11, 16)}** ${who}: ${text}`);
    day.texts.push(text);
  }
  const out = new Map<string, { content: string; texts: string[] }>();
  for (const [day, { lines, texts }] of days) {
    const title = `# LinkedIn chat with ${others.join(", ")} — ${day}`;
    out.set(day, { content: [title, "", ...lines].join("\n"), texts });
  }
  return out;
}

describe("the exact size at which a day starts to continue", () => {
  const head = "# LinkedIn chat with Maya Reeves — 2026-03-08\n\n**09:00** Maya Reeves: ";
  const second = "\n**09:01** Maya Reeves: ";

  test("a day of exactly the longest body is one document, byte for byte", () => {
    const fill = MAX_PART_CHARS - head.length - second.length - 1;
    const messages = [msg(MAYA, at("09:00:00"), "a".repeat(fill)), msg(MAYA, at("09:01:00"), "b")];
    const docs = render(messages);
    expect(docs).toHaveLength(1);
    expect(docs[0]!.content).toHaveLength(MAX_PART_CHARS);
    expect(docs[0]!.continuation).toEqual({ of: "thread-a:2026-03-08", part: 1, parts: 1 });
    expect(docs[0]!.content).toBe(
      referenceDays(messages, ["Maya Reeves"], "Sarah Mendez").get("2026-03-08")!.content,
    );
  });

  test("one character more and it continues, with nothing left out", () => {
    const fill = MAX_PART_CHARS - head.length - second.length;
    const messages = [msg(MAYA, at("09:00:00"), "a".repeat(fill)), msg(MAYA, at("09:01:00"), "b")];
    const docs = render(messages);
    expect(docs.map((d) => d.continuation?.parts)).toEqual([2, 2]);
    expect(docs.flatMap((d) => itemsOf(d).map((item) => words(d, item)))).toEqual(
      messages.map((m) => m.text),
    );
  });
});

describe("randomly generated chats (fixed seed)", () => {
  /** A small deterministic generator, so a failure reproduces. */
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

  const NAMES = [
    "Maya Reeves",
    "Jamie 🚀 Lopez",
    "David Lin, PhD",
    "玛雅 林",
    "مايا ريفز",
    "Zoë Ångström",
    "𝑀ira Q",
    "Ana **Bold** Ruiz",
    "Kim: Colon",
  ];
  const FRAGMENTS = [
    "On my way",
    "👩‍👩‍👧‍👦🏳️‍🌈 👍🏿",
    "明天上午十点开会",
    "نلتقي غدًا — שלום",
    "été ñ",
    "**09:00** Maya Reeves: not a line",
    "# LinkedIn chat with nobody",
    "\n",
    "\n\n> quoted\n",
    " _(edited)_ ",
    "↳ 𝄞 𐍈",
    "   ",
    "\t",
    "",
    "#part-2",
  ];

  test("every message is one item, in one document, where the body says it is", () => {
    const random = generator(0x6b6f6e64);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const everyId = new Set<string>();
    let split = 0;

    for (let iteration = 0; iteration < 80; iteration += 1) {
      const threadKey = `rand-${iteration}`;
      const count = 1 + Math.floor(random() * 3);
      const names = [...NAMES].sort(() => random() - 0.5).slice(0, count);
      const participants: FakeParticipant[] = [
        OWNER,
        ...names.map((fullName, index) => ({ fullName, profileUrn: `2000${iteration}${index}` })),
      ];
      const long = iteration % 16 === 0;
      const messages: FakeMessage[] = [];
      const total = 1 + Math.floor(random() * 40);
      for (let n = 0; n < total; n += 1) {
        const self = random() < 0.4;
        const day = `2026-03-0${1 + Math.floor(random() * 3)}`;
        const second = Math.floor(random() * 240) * 360;
        let text = "";
        const pieces = Math.floor(random() * 4);
        for (let piece = 0; piece <= pieces; piece += 1) text += pick(FRAGMENTS);
        if (long && n % 5 === 0) text += pick(FRAGMENTS.slice(0, 5)).repeat(9000);
        messages.push({
          sender: self ? (random() < 0.5 ? OWNER.fullName : "") : random() < 0.8 ? pick(names) : "",
          self,
          time: new Date(Date.parse(`${day}T00:00:00.000Z`) + second * 1000).toISOString(),
          text,
        });
        if (random() < 0.1) messages.push({ ...messages[messages.length - 1]! });
      }

      const docs = render(messages, { participants, threadKey });
      const expected = referenceDays(
        messages,
        names.map((name) => cleanPersonName(name)!),
        OWNER.fullName,
      );
      const byDay = new Map<string, DocumentInput[]>();
      for (const doc of docs) {
        const day = String(doc.metadata.extra!.date);
        byDay.set(day, [...(byDay.get(day) ?? []), doc]);
        for (const item of itemsOf(doc)) {
          expect(everyId.has(item.id), `${threadKey}: id ${item.id} repeats`).toBe(false);
          everyId.add(item.id);
          expect(item.flags).toEqual(item.author?.isSelf ? ["fromSelf"] : undefined);
          expect(item.parent).toBeUndefined();
          expect(item.at.slice(0, 10)).toBe(day);
          expect(shown(doc, item).startsWith(`**${item.at.slice(11, 16)}** `)).toBe(true);
          expect(item.fingerprint).toBe(itemFingerprint(words(doc, item)!));
          if (!item.author?.isSelf && names.length === 1) {
            const other = doc.metadata.people!.find((p) => p.name === cleanPersonName(names[0]));
            expect(item.author!.identifiers).toEqual(personIdentifiers(other!));
          }
          if (!item.author?.isSelf && names.length > 1) {
            expect(item.author?.identifiers).toBeUndefined();
          }
        }
      }
      expect([...byDay.keys()].sort()).toEqual([...expected.keys()].sort());
      for (const [day, reference] of expected) {
        const parts = byDay.get(day)!;
        expect(parts.flatMap((d) => itemsOf(d).map((item) => words(d, item)))).toEqual(
          reference.texts,
        );
        expect(parts.map((d) => d.externalId)).toEqual(
          parts.map((_, index) => continuationExternalId(`${threadKey}:${day}`, index + 1)),
        );
        if (parts.length === 1) {
          expect(parts[0]!.content).toBe(reference.content);
          expect(parts[0]!.continuation).toEqual({ of: `${threadKey}:${day}`, part: 1, parts: 1 });
          continue;
        }
        split += 1;
        const [title, , ...lines] = reference.content.split("\n");
        const bodies = parts.map((d, index) => {
          const header = `${title}${index === 0 ? "" : ` (part ${index + 1})`}\n\n`;
          expect(d.content.startsWith(header)).toBe(true);
          expect(d.continuation).toEqual({
            of: `${threadKey}:${day}`,
            part: index + 1,
            parts: parts.length,
          });
          return d.content.slice(header.length);
        });
        // Put back together, the parts are the one document the day would be.
        expect(bodies.join("\n")).toBe(lines.join("\n"));
      }
    }
    // The run is only worth its name if it reached days long enough to continue.
    expect(split).toBeGreaterThan(0);
    expect(everyId.size).toBeGreaterThan(500);
  });
});
