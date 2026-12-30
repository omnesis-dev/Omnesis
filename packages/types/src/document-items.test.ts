// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  continuationExternalId,
  continuationExternalIds,
  DOCUMENT_CONTINUATION_MAX_PARTS,
  DOCUMENT_ITEM_FLAGS,
  DOCUMENT_ITEM_LIMITS,
  DOCUMENT_ITEMS_VERSION,
  documentContinuationProblem,
  documentItemsProblem,
  itemFingerprint,
  ItemizedText,
  renderItemizedParts,
  renderTextParts,
  splitTextAtBoundaries,
  type DocumentItem,
  type ItemizedBlock,
  type ItemWriter,
} from "./document-items.js";

const BODY = "**08:16** Maya: On my way\n**08:17** Jamie: See you there";

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "m1",
    at: "2026-03-02T08:16:00.000Z",
    start: 0,
    end: 25,
    textStart: 16,
    textEnd: 25,
    fingerprint: "abc",
    ...overrides,
  };
}

function declaration(...items: unknown[]): unknown {
  return { version: DOCUMENT_ITEMS_VERSION, items };
}

describe("documentItemsProblem", () => {
  it("accepts a sound declaration", () => {
    expect(
      documentItemsProblem(
        BODY,
        declaration(
          item({
            author: {
              name: "Maya Reeves",
              identifiers: [{ kind: "email", value: "maya@example.com" }],
              isSelf: false,
              kind: "person",
            },
            flags: [...DOCUMENT_ITEM_FLAGS],
            parent: { id: "m0", externalId: "chat/2026-03-01" },
          }),
          item({ id: "m2", start: 26, end: BODY.length, textStart: 44, textEnd: BODY.length }),
        ),
      ),
    ).toBeNull();
  });

  it("accepts an empty list, adjacent items and an empty text range", () => {
    expect(documentItemsProblem("", declaration())).toBeNull();
    expect(
      documentItemsProblem(
        "abcd",
        declaration(
          item({ start: 0, end: 2, textStart: 1, textEnd: 1 }),
          item({ id: "m2", start: 2, end: 4, textStart: undefined, textEnd: undefined }),
        ),
      ),
    ).toBeNull();
  });

  it.each([
    ["null", null],
    ["a string", "items"],
    ["a list", []],
    ["undefined", undefined],
  ])("refuses a declaration that is %s", (_, value) => {
    expect(documentItemsProblem(BODY, value)).toBe("items is not an object");
  });

  it("refuses another version", () => {
    expect(documentItemsProblem(BODY, { version: 2, items: [] })).toBe("items.version is not 1");
    expect(documentItemsProblem(BODY, { items: [] })).toBe("items.version is not 1");
  });

  it("refuses items that are not a list", () => {
    expect(documentItemsProblem(BODY, { version: 1, items: {} })).toBe("items.items is not a list");
    expect(documentItemsProblem(BODY, { version: 1 })).toBe("items.items is not a list");
  });

  it("refuses more items than one document may declare", () => {
    const many = new Array<unknown>(DOCUMENT_ITEM_LIMITS.items + 1).fill(item());
    expect(documentItemsProblem(BODY, declaration(...many))).toBe(
      `items.items holds more than ${DOCUMENT_ITEM_LIMITS.items} items`,
    );
  });

  it.each([
    ["null", null],
    ["a number", 7],
    ["a list", []],
  ])("refuses an item that is %s", (_, value) => {
    expect(documentItemsProblem(BODY, declaration(value))).toBe("item 0 is not an object");
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["not a string", 12],
    ["too long", "x".repeat(DOCUMENT_ITEM_LIMITS.idChars + 1)],
  ])("refuses an id that is %s", (_, id) => {
    expect(documentItemsProblem(BODY, declaration(item({ id })))).toBe(
      "item 0 has an empty or oversized id",
    );
  });

  it("accepts an id of exactly the longest length", () => {
    expect(
      documentItemsProblem(
        BODY,
        declaration(item({ id: "x".repeat(DOCUMENT_ITEM_LIMITS.idChars) })),
      ),
    ).toBeNull();
  });

  it("refuses a repeated id and names the later item", () => {
    expect(
      documentItemsProblem(
        BODY,
        declaration(item(), item({ start: 26, end: 30, textStart: 26, textEnd: 30 })),
      ),
    ).toBe("item 1 repeats the id of an earlier item");
  });

  it.each([
    ["missing", undefined],
    ["a number", 1_700_000_000_000],
    ["unreadable", "half past eight"],
  ])("refuses a time that is %s", (_, at) => {
    expect(documentItemsProblem(BODY, declaration(item({ at })))).toBe(
      "item 0 has no readable time",
    );
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["too long", "f".repeat(DOCUMENT_ITEM_LIMITS.fingerprintChars + 1)],
  ])("refuses a fingerprint that is %s", (_, fingerprint) => {
    expect(documentItemsProblem(BODY, declaration(item({ fingerprint })))).toBe(
      "item 0 has an empty or oversized fingerprint",
    );
  });

  it.each([
    ["a missing start", { start: undefined }],
    ["a missing end", { end: undefined }],
    ["a negative start", { start: -1 }],
    ["a fractional start", { start: 0.5 }],
    ["a fractional end", { end: 24.5 }],
    ["a string offset", { start: "0" }],
    ["an empty range", { start: 5, end: 5, textStart: undefined, textEnd: undefined }],
    ["a reversed range", { start: 9, end: 5, textStart: undefined, textEnd: undefined }],
    ["an end past the body", { end: BODY.length + 1 }],
    ["NaN", { start: Number.NaN }],
  ])("refuses a range with %s", (_, overrides) => {
    expect(documentItemsProblem(BODY, declaration(item(overrides)))).toBe(
      "item 0 has a range outside the body",
    );
  });

  it("accepts a transcribed mark, and refuses one that is not true", () => {
    expect(documentItemsProblem(BODY, declaration(item({ transcribed: true })))).toBeNull();
    for (const transcribed of [false, null, "yes", 1]) {
      expect(documentItemsProblem(BODY, declaration(item({ transcribed })))).toBe(
        "item 0 has a transcribed mark that is not true",
      );
    }
  });

  it("refuses an item that starts before the previous one ends", () => {
    expect(
      documentItemsProblem(
        BODY,
        declaration(item(), item({ id: "m2", start: 24, end: 40, textStart: 30, textEnd: 40 })),
      ),
    ).toBe("item 1 starts before the previous item ends");
  });

  it("refuses items out of body order", () => {
    expect(
      documentItemsProblem(
        BODY,
        declaration(
          item({ id: "m2", start: 26, end: 40, textStart: 30, textEnd: 40 }),
          item({ id: "m1" }),
        ),
      ),
    ).toBe("item 1 starts before the previous item ends");
  });

  it("refuses a range that splits a surrogate pair at either end", () => {
    const body = "a😀b";
    expect(
      documentItemsProblem(
        body,
        declaration(item({ start: 2, end: 4, textStart: undefined, textEnd: undefined })),
      ),
    ).toBe("item 0 has a range that splits a character");
    expect(
      documentItemsProblem(
        body,
        declaration(item({ start: 0, end: 2, textStart: undefined, textEnd: undefined })),
      ),
    ).toBe("item 0 has a range that splits a character");
    expect(
      documentItemsProblem(
        body,
        declaration(item({ start: 1, end: 3, textStart: undefined, textEnd: undefined })),
      ),
    ).toBeNull();
  });

  it("does not take a lone surrogate for half of a pair", () => {
    const body = "a\ud83db";
    expect(
      documentItemsProblem(
        body,
        declaration(item({ start: 0, end: 2, textStart: undefined, textEnd: undefined })),
      ),
    ).toBeNull();
  });

  it("refuses half a text range", () => {
    expect(documentItemsProblem(BODY, declaration(item({ textEnd: undefined })))).toBe(
      "item 0 has half a text range",
    );
    expect(documentItemsProblem(BODY, declaration(item({ textStart: undefined })))).toBe(
      "item 0 has half a text range",
    );
  });

  it.each([
    ["before the item", { start: 5, textStart: 4 }],
    ["after the item", { end: 20, textEnd: 21 }],
    ["reversed", { textStart: 20, textEnd: 18 }],
    ["fractional", { textStart: 16.5 }],
    ["not a number", { textEnd: "25" }],
    ["negative", { textStart: -3 }],
  ])("refuses a text range that is %s", (_, overrides) => {
    expect(documentItemsProblem(BODY, declaration(item(overrides)))).toBe(
      "item 0 has a text range outside its own range",
    );
  });

  it("refuses a text range that splits a surrogate pair", () => {
    const body = "Maya: 😀!";
    expect(
      documentItemsProblem(
        body,
        declaration(item({ start: 0, end: body.length, textStart: 7, textEnd: body.length })),
      ),
    ).toBe("item 0 has a text range that splits a character");
    expect(
      documentItemsProblem(
        body,
        declaration(item({ start: 0, end: body.length, textStart: 6, textEnd: 7 })),
      ),
    ).toBe("item 0 has a text range that splits a character");
  });

  it.each([
    ["not a list", "fromSelf"],
    ["an unknown flag", ["fromSelf", "pinned"]],
    ["a non-string", [1]],
  ])("refuses flags that are %s", (_, flags) => {
    expect(documentItemsProblem(BODY, declaration(item({ flags })))).toBe(
      "item 0 has an unknown flag",
    );
  });

  it("accepts no flags", () => {
    expect(documentItemsProblem(BODY, declaration(item({ flags: [] })))).toBeNull();
  });

  it.each([
    ["a string", "Maya", "author is not an object"],
    ["null", null, "author is not an object"],
    ["a list", [], "author is not an object"],
    ["an empty name", { name: "" }, "author.name is empty or too long"],
    [
      "a long name",
      { name: "n".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1) },
      "author.name is empty or too long",
    ],
    ["a numeric name", { name: 5 }, "author.name is empty or too long"],
    ["a string isSelf", { isSelf: "yes" }, "author.isSelf is not a flag"],
    ["an unknown kind", { kind: "bot" }, "author.kind is not person or agent"],
    [
      "identifiers that are not a list",
      { identifiers: {} },
      "author.identifiers is not a short list",
    ],
    [
      "too many identifiers",
      {
        identifiers: new Array(DOCUMENT_ITEM_LIMITS.identifiers + 1).fill({
          kind: "email",
          value: "maya@example.com",
        }),
      },
      "author.identifiers is not a short list",
    ],
    ["a null identifier", { identifiers: [null] }, "author.identifiers holds a non-object"],
    ["a string identifier", { identifiers: ["x"] }, "author.identifiers holds a non-object"],
    [
      "an unknown identifier kind",
      { identifiers: [{ kind: "handle", value: "maya" }] },
      "author.identifiers holds an unknown kind",
    ],
    [
      "an empty identifier value",
      { identifiers: [{ kind: "phone", value: "" }] },
      "author.identifiers holds an empty or oversized value",
    ],
    [
      "an oversized identifier value",
      {
        identifiers: [{ kind: "lid", value: "v".repeat(DOCUMENT_ITEM_LIMITS.identifierChars + 1) }],
      },
      "author.identifiers holds an empty or oversized value",
    ],
    [
      "a numeric identifier value",
      { identifiers: [{ kind: "phone", value: 15550100101 }] },
      "author.identifiers holds an empty or oversized value",
    ],
  ])("refuses an author with %s", (_, author, problem) => {
    expect(documentItemsProblem(BODY, declaration(item({ author })))).toBe(`item 0: ${problem}`);
  });

  it("accepts every identifier kind, an agent and an empty author", () => {
    expect(
      documentItemsProblem(
        BODY,
        declaration(
          item({
            author: {
              kind: "agent",
              isSelf: true,
              identifiers: [
                { kind: "email", value: "maya@example.com" },
                { kind: "phone", value: "+15550100101" },
                { kind: "lid", value: "example:42" },
              ],
            },
          }),
        ),
      ),
    ).toBeNull();
    expect(documentItemsProblem(BODY, declaration(item({ author: {} })))).toBeNull();
  });

  it.each([
    ["a string", "m0", "item 0 has a parent that is not an object"],
    ["null", null, "item 0 has a parent that is not an object"],
    ["no id", {}, "item 0 has a parent with an empty or oversized id"],
    ["an empty id", { id: "" }, "item 0 has a parent with an empty or oversized id"],
    [
      "an oversized id",
      { id: "p".repeat(DOCUMENT_ITEM_LIMITS.idChars + 1) },
      "item 0 has a parent with an empty or oversized id",
    ],
    [
      "an empty document id",
      { id: "m0", externalId: "" },
      "item 0 has a parent with an empty or oversized document id",
    ],
    [
      "an oversized document id",
      { id: "m0", externalId: "e".repeat(DOCUMENT_ITEM_LIMITS.externalIdChars + 1) },
      "item 0 has a parent with an empty or oversized document id",
    ],
    ["itself", { id: "m1" }, "item 0 names itself as its parent"],
  ])("refuses a parent that is %s", (_, parent, problem) => {
    expect(documentItemsProblem(BODY, declaration(item({ parent })))).toBe(problem);
  });

  it("accepts a parent with the item's own id in another document, and a later item as parent", () => {
    expect(
      documentItemsProblem(
        BODY,
        declaration(
          item({ parent: { id: "m1", externalId: "chat/2026-03-01" } }),
          item({ id: "m2", start: 26, end: 30, textStart: 26, textEnd: 30, parent: { id: "m9" } }),
        ),
      ),
    ).toBeNull();
  });

  it("names the first problem of the first unsound item", () => {
    expect(
      documentItemsProblem(
        BODY,
        declaration(
          item(),
          item({
            id: "m2",
            start: 26,
            end: 30,
            textStart: 26,
            textEnd: 30,
            at: "x",
            fingerprint: "",
          }),
        ),
      ),
    ).toBe("item 1 has no readable time");
  });
});

describe("documentContinuationProblem", () => {
  it("accepts every part of a split document", () => {
    expect(documentContinuationProblem("day", { of: "day", part: 1, parts: 3 })).toBeNull();
    expect(documentContinuationProblem("day#part-3", { of: "day", part: 3, parts: 3 })).toBeNull();
    expect(documentContinuationProblem("day", { of: "day", part: 1, parts: 1 })).toBeNull();
    expect(
      documentContinuationProblem(continuationExternalId("day", DOCUMENT_CONTINUATION_MAX_PARTS), {
        of: "day",
        part: DOCUMENT_CONTINUATION_MAX_PARTS,
        parts: DOCUMENT_CONTINUATION_MAX_PARTS,
      }),
    ).toBeNull();
  });

  it.each([
    ["null", null],
    ["a string", "day"],
    ["a list", []],
  ])("refuses a continuation that is %s", (_, value) => {
    expect(documentContinuationProblem("day", value)).toBe("continuation is not an object");
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["a number", 4],
    ["too long", "d".repeat(DOCUMENT_ITEM_LIMITS.externalIdChars + 1)],
  ])("refuses a base id that is %s", (_, of) => {
    expect(documentContinuationProblem("day", { of, part: 1, parts: 2 })).toBe(
      "continuation.of is empty or too long",
    );
  });

  it.each([
    ["a missing part", { part: undefined, parts: 2 }],
    ["a missing count", { part: 1, parts: undefined }],
    ["a string part", { part: "1", parts: 2 }],
    ["a fractional part", { part: 1.5, parts: 2 }],
    ["a fractional count", { part: 1, parts: 2.5 }],
    ["part zero", { part: 0, parts: 2 }],
    ["a negative part", { part: -1, parts: 2 }],
    ["a part past the count", { part: 3, parts: 2 }],
    ["more parts than allowed", { part: 1, parts: DOCUMENT_CONTINUATION_MAX_PARTS + 1 }],
    ["NaN", { part: Number.NaN, parts: 2 }],
  ])("refuses %s", (_, shape) => {
    expect(documentContinuationProblem("day", { of: "day", ...shape })).toBe(
      "continuation.part is not a position within continuation.parts",
    );
  });

  it("refuses a continuation that names another document", () => {
    expect(documentContinuationProblem("day#part-2", { of: "day", part: 3, parts: 3 })).toBe(
      "continuation does not match the document's externalId",
    );
    expect(documentContinuationProblem("day#part-1", { of: "day", part: 1, parts: 2 })).toBe(
      "continuation does not match the document's externalId",
    );
    expect(documentContinuationProblem("other", { of: "day", part: 1, parts: 2 })).toBe(
      "continuation does not match the document's externalId",
    );
  });
});

describe("continuationExternalId", () => {
  it("keeps the base id for part 1 and names later parts", () => {
    expect(continuationExternalId("chat/2026-03-02", 1)).toBe("chat/2026-03-02");
    expect(continuationExternalId("chat/2026-03-02", 0)).toBe("chat/2026-03-02");
    expect(continuationExternalId("chat/2026-03-02", 2)).toBe("chat/2026-03-02#part-2");
    expect(continuationExternalId("chat/2026-03-02", 1000)).toBe("chat/2026-03-02#part-1000");
  });
});

describe("itemFingerprint", () => {
  it("is stable for the same words", () => {
    expect(itemFingerprint("On my way")).toBe(itemFingerprint("On my way"));
    expect(itemFingerprint("")).toBe(itemFingerprint(""));
  });

  it("differs when the words change", () => {
    const values = [
      "",
      " ",
      "On my way",
      "On my way!",
      "on my way",
      "On my  way",
      "yaw ym nO",
      "😀",
      "😃",
      "日本語",
      "日本话",
      "שלום",
      "á",
      "á",
    ].map(itemFingerprint);
    expect(new Set(values).size).toBe(values.length);
  });

  it("fits the declared length for any input", () => {
    for (const text of ["", "a", "x".repeat(100_000), "😀".repeat(999), "\u0000￿"]) {
      const fingerprint = itemFingerprint(text);
      expect(fingerprint.length).toBeGreaterThan(0);
      expect(fingerprint.length).toBeLessThanOrEqual(DOCUMENT_ITEM_LIMITS.fingerprintChars);
      expect(fingerprint).toMatch(/^[0-9a-z]+$/);
    }
  });

  it("does not collide over a few thousand near-identical strings", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 5000; index += 1) seen.add(itemFingerprint(`message ${index}`));
    expect(seen.size).toBe(5000);
  });
});

describe("ItemizedText", () => {
  it("records where each item and its words land", () => {
    const out = new ItemizedText();
    out.append("# Chat\n\n");
    out.item({ id: "m1", at: "2026-03-02T08:16:00.000Z" }, (w) => {
      w.append("**08:16** Maya: ").text("On my way").append(" _(edited)_");
    });
    out.append("\n");
    out.item({ id: "m2", at: Date.UTC(2026, 2, 2, 8, 17) }, (w) => {
      w.append("**08:17** Jamie: ");
      w.text("See you ");
      w.text("there");
    });
    const { content, items } = out.finish();
    expect(content).toBe(
      "# Chat\n\n**08:16** Maya: On my way _(edited)_\n**08:17** Jamie: See you there",
    );
    expect(items.version).toBe(DOCUMENT_ITEMS_VERSION);
    expect(items.items).toHaveLength(2);
    const [first, second] = items.items as [DocumentItem, DocumentItem];
    expect(content.slice(first.start, first.end)).toBe("**08:16** Maya: On my way _(edited)_");
    expect(content.slice(first.textStart, first.textEnd)).toBe("On my way");
    expect(first.fingerprint).toBe(itemFingerprint("On my way"));
    expect(content.slice(second.start, second.end)).toBe("**08:17** Jamie: See you there");
    expect(content.slice(second.textStart, second.textEnd)).toBe("See you there");
    expect(second.fingerprint).toBe(itemFingerprint("See you there"));
    expect(second.at).toBe("2026-03-02T08:17:00.000Z");
    expect(documentItemsProblem(content, items)).toBeNull();
    expect(out.size).toBe(content.length);
    expect(out.count).toBe(2);
  });

  it("counts offsets in UTF-16 code units across emoji, CJK, RTL and combining marks", () => {
    const names = ["Maya 🧑‍🚀", "山田太郎", "דנה", "Zoë"];
    const words = ["on my way 👍🏽", "了解しました。明日また", "שלום, מה שלומך?", "été 🇫🇷"];
    const out = new ItemizedText();
    out.append("🗓️ 2026-03-02\n");
    names.forEach((name, index) => {
      out.item({ id: `m${index}`, at: "2026-03-02T08:16:00.000Z", author: { name } }, (w) => {
        w.append(`${name}: `)
          .text(words[index] as string)
          .append(" ❤️×2");
      });
      out.append("\n");
    });
    const { content, items } = out.finish();
    expect(documentItemsProblem(content, items)).toBeNull();
    items.items.forEach((declared, index) => {
      expect(content.slice(declared.textStart, declared.textEnd)).toBe(words[index]);
      expect(content.slice(declared.start, declared.end)).toBe(
        `${names[index]}: ${words[index]} ❤️×2`,
      );
      expect(declared.author).toEqual({ name: names[index] });
    });
  });

  it("omits the text range of an item with no words and fingerprints nothing", () => {
    const out = new ItemizedText();
    out.item({ id: "sys", at: "2026-03-02T08:16:00.000Z", flags: ["system"] }, (w) => {
      w.append("_Jamie joined_");
    });
    const { content, items } = out.finish();
    const [declared] = items.items as [DocumentItem];
    expect(declared).not.toHaveProperty("textStart");
    expect(declared).not.toHaveProperty("textEnd");
    expect(declared.fingerprint).toBe(itemFingerprint(""));
    expect(declared.flags).toEqual(["system"]);
    expect(documentItemsProblem(content, items)).toBeNull();
  });

  it("treats empty words as no words", () => {
    const out = new ItemizedText();
    out.item({ id: "m1", at: "2026-03-02T08:16:00.000Z" }, (w) => {
      w.append("**08:16** Maya: ").text("").append("📎 photo");
    });
    out.item({ id: "m2", at: "2026-03-02T08:17:00.000Z" }, (w) => {
      w.text("").append("\n> quoted\n").text("Agreed").text("").append(" 👍");
    });
    const { content, items } = out.finish();
    const [first, second] = items.items as [DocumentItem, DocumentItem];
    expect(first).not.toHaveProperty("textStart");
    expect(content.slice(second.textStart, second.textEnd)).toBe("Agreed");
    expect(documentItemsProblem(content, items)).toBeNull();
  });

  it("does not declare an item whose rendering is empty, and leaves its id free", () => {
    const out = new ItemizedText();
    out.append("head");
    out.item({ id: "m1", at: "2026-03-02T08:16:00.000Z" }, () => {});
    out.item({ id: "m1", at: "2026-03-02T08:16:00.000Z" }, (w) => {
      w.append("").text("");
    });
    expect(out.count).toBe(0);
    expect(out.size).toBe(4);
    out.item({ id: "m1", at: "2026-03-02T08:16:00.000Z" }, (w) => w.text("now"));
    const { content, items } = out.finish();
    expect(content).toBe("headnow");
    expect(items.items.map((declared) => declared.id)).toEqual(["m1"]);
    expect(documentItemsProblem(content, items)).toBeNull();
  });

  it("marks only the items whose words were written as a transcript", () => {
    const at = "2026-03-02T08:16:00.000Z";
    const out = new ItemizedText();
    out.item({ id: "typed", at }, (w) => w.append("Maya: ").text("On my way"));
    out.item({ id: "spoken", at }, (w) =>
      w.append("\nMaya: [Voice note]: ").transcript("On my way"),
    );
    out.item({ id: "captioned", at }, (w) => w.append("\n").transcript("Listen").text(" to this"));
    out.item({ id: "silent", at }, (w) => w.append("\n[Voice note]").transcript(""));
    const { content, items } = out.finish();
    const [typed, spoken, captioned, silent] = items.items;
    expect(typed).not.toHaveProperty("transcribed");
    expect(spoken!.transcribed).toBe(true);
    expect(content.slice(spoken!.textStart, spoken!.textEnd)).toBe("On my way");
    // The mark is no change of words.
    expect(spoken!.fingerprint).toBe(typed!.fingerprint);
    expect(captioned!.transcribed).toBe(true);
    expect(content.slice(captioned!.textStart, captioned!.textEnd)).toBe("Listen to this");
    expect(silent).not.toHaveProperty("transcribed");
    expect(documentItemsProblem(content, items)).toBeNull();
  });

  it("throws on two separate runs of text", () => {
    const out = new ItemizedText();
    expect(() =>
      out.item({ id: "m1", at: "2026-03-02T08:16:00.000Z" }, (w) => {
        w.text("first").append(" — ").text("second");
      }),
    ).toThrow("Item m1 has two separate runs of text");
  });

  it("throws on an id written twice", () => {
    const out = new ItemizedText();
    out.item({ id: "m1", at: "2026-03-02T08:16:00.000Z" }, (w) => w.text("a"));
    expect(() =>
      out.item({ id: "m1", at: "2026-03-02T08:17:00.000Z" }, (w) => w.text("b")),
    ).toThrow("Item id written twice in one document: m1");
  });

  it("throws on a time that is not one", () => {
    const out = new ItemizedText();
    expect(() => out.item({ id: "m1", at: Number.NaN }, (w) => w.text("a"))).toThrow(RangeError);
  });

  it("takes the fingerprint from fingerprintOf when given", () => {
    const render = (outcome: string) => {
      const out = new ItemizedText();
      out.item({ id: "call", at: "2026-03-02T08:16:00.000Z", fingerprintOf: outcome }, (w) => {
        w.append("📞 Call");
      });
      return (out.finish().items.items[0] as DocumentItem).fingerprint;
    };
    expect(render("missed")).toBe(itemFingerprint("missed"));
    expect(render("missed")).not.toBe(render("answered:120"));
    const out = new ItemizedText();
    out.item({ id: "m", at: "2026-03-02T08:16:00.000Z", fingerprintOf: "" }, (w) => w.text("hi"));
    expect((out.finish().items.items[0] as DocumentItem).fingerprint).toBe(itemFingerprint(""));
  });

  it("carries author, parent and de-duplicated flags, and omits what is absent", () => {
    const out = new ItemizedText();
    const author = {
      name: "Maya Reeves",
      identifiers: [{ kind: "phone" as const, value: "+15550100101" }],
    };
    out.item(
      {
        id: "m1",
        at: "2026-03-02T08:16:00.000Z",
        author,
        flags: ["edited", "fromSelf", "edited"],
        parent: { id: "m0", externalId: "chat/2026-03-01" },
      },
      (w) => w.text("a"),
    );
    out.item({ id: "m2", at: "2026-03-02T08:17:00.000Z", flags: [] }, (w) => w.text("b"));
    const [first, second] = out.finish().items.items as [DocumentItem, DocumentItem];
    expect(first.author).toEqual(author);
    expect(first.flags).toEqual(["edited", "fromSelf"]);
    expect(first.parent).toEqual({ id: "m0", externalId: "chat/2026-03-01" });
    expect(Object.keys(second).sort()).toEqual(
      ["at", "end", "fingerprint", "id", "start", "textEnd", "textStart"].sort(),
    );
  });

  it("changes only the edited item's fingerprint, and shifts later offsets", () => {
    const render = (first: string) => {
      const out = new ItemizedText();
      out.item({ id: "m1", at: "2026-03-02T08:16:00.000Z" }, (w) => w.append("A: ").text(first));
      out.append("\n");
      out.item({ id: "m2", at: "2026-03-02T08:17:00.000Z" }, (w) => w.append("B: ").text("ok"));
      return out.finish().items.items as [DocumentItem, DocumentItem];
    };
    const before = render("see you");
    const after = render("see you tomorrow");
    expect(after[0].fingerprint).not.toBe(before[0].fingerprint);
    expect(after[1].fingerprint).toBe(before[1].fingerprint);
    expect(after[1].start).toBe(before[1].start + " tomorrow".length);
  });
});

/** A small deterministic generator, so a failing case can be replayed from its seed. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = ["a", "b", " ", "é", "😀", "👍🏽", "日", "本", "ש", "ל", "\n", "🇫🇷", "é"];

function randomText(random: () => number, maxPieces: number): string {
  const pieces = Math.floor(random() * (maxPieces + 1));
  let out = "";
  for (let index = 0; index < pieces; index += 1) {
    out += ALPHABET[Math.floor(random() * ALPHABET.length)] as string;
  }
  return out;
}

function messageBlock(id: string, heading: string, words: string, marker = ""): ItemizedBlock {
  return {
    facts: { id, at: "2026-03-02T08:16:00.000Z" },
    write: (w) => {
      w.append(heading).text(words);
      if (marker) w.append(marker);
    },
  };
}

/** What a block renders on its own. */
function renderingOf(block: ItemizedBlock): string {
  let out = "";
  const add = (text: string): ItemWriter => {
    out += text;
    return writer;
  };
  const writer: ItemWriter = { append: add, text: add, transcript: add };
  block.write(writer);
  return out;
}

/** One document from the same blocks, written directly through `ItemizedText`. */
function plainRender(
  header: string,
  separator: string,
  blocks: readonly ItemizedBlock[],
  footer = "",
) {
  const out = new ItemizedText();
  out.append(header);
  blocks.forEach((block, index) => {
    if (index > 0) out.append(separator);
    if (block.facts) out.item(block.facts, block.write);
    else out.append(renderingOf(block));
  });
  out.append(footer);
  return out.finish();
}

describe("renderItemizedParts", () => {
  const header = (part: number, parts: number) =>
    parts > 1 ? `# Chat (part ${part} of ${parts})\n\n` : "# Chat\n\n";

  it("returns one part declared whole, identical to a plain render, when it fits", () => {
    const blocks = [
      messageBlock("m1", "**08:16** Maya: ", "On my way"),
      messageBlock("m2", "**08:17** Jamie: ", "See you there 👋"),
    ];
    const parts = renderItemizedParts({
      externalId: "chat/2026-03-02",
      maxChars: 10_000,
      separator: "\n",
      header,
      blocks,
    });
    expect(parts).toHaveLength(1);
    const [only] = parts;
    expect(only?.continuation).toEqual({ of: "chat/2026-03-02", part: 1, parts: 1 });
    expect(only?.externalId).toBe("chat/2026-03-02");
    const plain = plainRender("# Chat\n\n", "\n", blocks);
    expect(only?.content).toBe(plain.content);
    expect(only?.items).toEqual(plain.items);
  });

  it("does not split a body that fits exactly with the single-document header", () => {
    const blocks = [
      messageBlock("m1", "A: ", "x".repeat(40)),
      messageBlock("m2", "B: ", "y".repeat(40)),
    ];
    const plain = plainRender("# Chat\n\n", "\n", blocks);
    const exact = renderItemizedParts({
      externalId: "day",
      maxChars: plain.content.length,
      separator: "\n",
      header,
      blocks,
    });
    expect(exact).toHaveLength(1);
    expect(exact[0]?.content).toBe(plain.content);
    const oneLess = renderItemizedParts({
      externalId: "day",
      maxChars: plain.content.length - 1,
      separator: "\n",
      header,
      blocks,
    });
    expect(oneLess).toHaveLength(2);
  });

  it("returns a header-only part for no blocks", () => {
    const parts = renderItemizedParts({
      externalId: "day",
      maxChars: 5,
      separator: "\n",
      header,
      footer: () => "\n— end",
      blocks: [],
    });
    expect(parts).toEqual([
      {
        content: "# Chat\n\n\n— end",
        items: { version: 1, items: [] },
        externalId: "day",
        continuation: { of: "day", part: 1, parts: 1 },
      },
    ]);
  });

  it("splits between blocks, never inside one, and numbers the parts", () => {
    const blocks = Array.from({ length: 10 }, (_, index) =>
      messageBlock(`m${index}`, `P${index}: `, "w".repeat(30), " ✓"),
    );
    const parts = renderItemizedParts({
      externalId: "day",
      maxChars: 120,
      separator: "\n",
      header,
      blocks,
    });
    expect(parts.length).toBeGreaterThan(1);
    parts.forEach((part, index) => {
      expect(part.externalId).toBe(continuationExternalId("day", index + 1));
      expect(part.continuation).toEqual({ of: "day", part: index + 1, parts: parts.length });
      expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
      expect(part.content.startsWith(`# Chat (part ${index + 1} of ${parts.length})\n\n`)).toBe(
        true,
      );
      expect(part.content.length).toBeLessThanOrEqual(120);
      expect(documentItemsProblem(part.content, part.items)).toBeNull();
      for (const declared of part.items.items) {
        expect(part.content.slice(declared.textStart, declared.textEnd)).toBe("w".repeat(30));
        expect(part.content.slice(declared.start, declared.end)).toMatch(/^P\d: w{30} ✓$/);
      }
    });
    expect(parts.flatMap((part) => part.items.items.map((declared) => declared.id))).toEqual(
      blocks.map((block) => block.facts?.id),
    );
  });

  it("gives an oversized block a part to itself", () => {
    const blocks = [
      messageBlock("small-1", "A: ", "hi"),
      messageBlock("huge", "B: ", "z".repeat(500)),
      messageBlock("small-2", "C: ", "bye"),
    ];
    const parts = renderItemizedParts({
      externalId: "day",
      maxChars: 60,
      separator: "\n",
      header,
      blocks,
    });
    expect(parts.map((part) => part.items.items.map((declared) => declared.id))).toEqual([
      ["small-1"],
      ["huge"],
      ["small-2"],
    ]);
    expect(parts[1]?.content.length).toBeGreaterThan(60);
    expect(parts[1]?.content).toContain("z".repeat(500));
  });

  it("still makes progress when the header alone is past the limit", () => {
    const parts = renderItemizedParts({
      externalId: "day",
      maxChars: 3,
      separator: "\n",
      header,
      blocks: [
        messageBlock("m1", "", "a"),
        messageBlock("m2", "", "b"),
        messageBlock("m3", "", "c"),
      ],
    });
    expect(parts).toHaveLength(3);
    expect(parts.map((part) => part.items.items.length)).toEqual([1, 1, 1]);
  });

  it("counts the header and the footer of every part", () => {
    const blocks = Array.from({ length: 6 }, (_, index) =>
      messageBlock(`m${index}`, "", "x".repeat(10)),
    );
    const footer = (part: number, parts: number) => (part < parts ? "\n…continues" : "");
    const fits = (maxChars: number) =>
      renderItemizedParts({ externalId: "day", maxChars, separator: "\n", header, footer, blocks });
    // Two blocks and their separator are 21 characters; whether they share a
    // part depends on the header and footer being charged against the limit.
    const sized = (part: number) => header(part, 1000).length + footer(part, 1000).length;
    const roomy = fits(sized(1) + 21);
    expect(roomy.map((part) => part.items.items.length)).toEqual([2, 2, 2]);
    const tight = fits(sized(1) + 20);
    expect(tight.map((part) => part.items.items.length)).toEqual([1, 1, 1, 1, 1, 1]);
    for (const part of [...roomy, ...tight]) {
      expect(part.content.startsWith("# Chat (part ")).toBe(true);
      expect(documentItemsProblem(part.content, part.items)).toBeNull();
    }
    expect(roomy[0]?.content.endsWith("\n…continues")).toBe(true);
    expect(roomy[2]?.content.endsWith("x")).toBe(true);
  });

  it("renders blocks that are not items without declaring them", () => {
    const blocks: ItemizedBlock[] = [
      { write: (w) => w.append("── morning ──") },
      messageBlock("m1", "A: ", "hello"),
      { write: (w) => w.text("── evening ──") },
      messageBlock("m2", "B: ", "bye"),
    ];
    const [only] = renderItemizedParts({
      externalId: "day",
      maxChars: 1000,
      separator: "\n",
      header: () => "",
      blocks,
    });
    expect(only?.content).toBe("── morning ──\nA: hello\n── evening ──\nB: bye");
    expect(only?.items.items.map((declared) => declared.id)).toEqual(["m1", "m2"]);
    expect(documentItemsProblem(only?.content ?? "", only?.items)).toBeNull();
  });

  it("starts a further part at the item limit", () => {
    const blocks = Array.from({ length: DOCUMENT_ITEM_LIMITS.items + 1 }, (_, index) =>
      messageBlock(`m${index}`, "", "x"),
    );
    const parts = renderItemizedParts({
      externalId: "day",
      maxChars: Number.MAX_SAFE_INTEGER,
      separator: "",
      header: () => "",
      blocks,
    });
    expect(parts.map((part) => part.items.items.length)).toEqual([DOCUMENT_ITEM_LIMITS.items, 1]);
    for (const part of parts) expect(documentItemsProblem(part.content, part.items)).toBeNull();
  });

  it("throws on an id used by two blocks, even in different parts", () => {
    expect(() =>
      renderItemizedParts({
        externalId: "day",
        maxChars: 12,
        separator: "\n",
        header: () => "",
        blocks: [messageBlock("m1", "", "x".repeat(10)), messageBlock("m1", "", "y".repeat(10))],
      }),
    ).toThrow("Item id written twice in one document: m1");
  });

  it("throws when the whole would need more parts than allowed", () => {
    const blocks = Array.from({ length: DOCUMENT_CONTINUATION_MAX_PARTS + 1 }, (_, index) =>
      messageBlock(`m${index}`, "", "xx"),
    );
    expect(() =>
      renderItemizedParts({
        externalId: "day",
        maxChars: 1,
        separator: "",
        header: () => "",
        blocks,
      }),
    ).toThrow(/needs 1001 documents/);
  });

  it("holds its guarantees over seeded random bodies", () => {
    const random = mulberry32(20261214);
    for (let round = 0; round < 300; round += 1) {
      const blockCount = Math.floor(random() * 25);
      const separator = randomText(random, 2);
      const maxChars = 20 + Math.floor(random() * 200);
      const withFooter = random() < 0.5;
      const expectedWords: string[] = [];
      const blocks: ItemizedBlock[] = [];
      for (let index = 0; index < blockCount; index += 1) {
        const heading = randomText(random, 6);
        const words = randomText(random, 30);
        const marker = randomText(random, 3);
        if (random() < 0.15) {
          blocks.push({ write: (w) => w.append(`${heading}|`) });
          continue;
        }
        if (heading.length + words.length + marker.length > 0) expectedWords.push(words);
        blocks.push(messageBlock(`r${round}-m${index}`, heading, words, marker));
      }
      const options = {
        externalId: `day-${round}`,
        maxChars,
        separator,
        header: (part: number, parts: number) => (parts > 1 ? `[${part}/${parts}]\n` : "[all]\n"),
        ...(withFooter ? { footer: (part: number, parts: number) => `\n<${part}:${parts}>` } : {}),
        blocks,
      };
      const parts = renderItemizedParts(options);
      const context = `round ${round}`;
      expect(parts.length, context).toBeGreaterThanOrEqual(1);
      const seenWords: string[] = [];
      const renderings = blocks.map(renderingOf);
      const inners: string[] = [];
      parts.forEach((part, index) => {
        expect(part.externalId, context).toBe(
          continuationExternalId(options.externalId, index + 1),
        );
        expect(part.continuation, context).toEqual({
          of: options.externalId,
          part: index + 1,
          parts: parts.length,
        });
        expect(documentContinuationProblem(part.externalId, part.continuation), context).toBeNull();
        expect(documentItemsProblem(part.content, part.items), context).toBeNull();
        for (const declared of part.items.items) {
          const words =
            declared.textStart === undefined
              ? ""
              : part.content.slice(declared.textStart, declared.textEnd);
          seenWords.push(words);
          expect(declared.fingerprint, context).toBe(itemFingerprint(words));
        }
        const head = options.header(index + 1, parts.length);
        const foot = withFooter ? `\n<${index + 1}:${parts.length}>` : "";
        expect(part.content.startsWith(head), context).toBe(true);
        expect(part.content.endsWith(foot), context).toBe(true);
        const inner = part.content.slice(head.length, part.content.length - foot.length);
        inners.push(inner);
        // A part past the limit holds exactly one block: nothing could be moved out of it.
        if (part.content.length > maxChars && parts.length > 1) {
          expect(renderings, context).toContain(inner);
        }
      });
      // Parts end where a separator would have been, so joining them by it
      // gives back the undivided body: nothing dropped, repeated or cut.
      expect(inners.join(separator), context).toBe(renderings.join(separator));
      const nonEmpty = (list: string[]) => list.filter((words) => words.length > 0);
      expect(nonEmpty(seenWords), context).toEqual(nonEmpty(expectedWords));
      const ids = parts.flatMap((part) => part.items.items.map((declared) => declared.id));
      expect(new Set(ids).size, context).toBe(ids.length);
      if (parts.length === 1) {
        const plain = plainRender("[all]\n", separator, blocks, withFooter ? "\n<1:1>" : "");
        expect(parts[0]?.content, context).toBe(plain.content);
      }
    }
  });
});

/** Whether `text` begins or ends with half a character. */
function hasLoneSurrogateAtEdge(text: string): boolean {
  if (text.length === 0) return false;
  const first = text.charCodeAt(0);
  const last = text.charCodeAt(text.length - 1);
  return (first >= 0xdc00 && first <= 0xdfff) || (last >= 0xd800 && last <= 0xdbff);
}

describe("splitTextAtBoundaries", () => {
  it("returns a text within the limit whole", () => {
    expect(splitTextAtBoundaries("", 10)).toEqual([""]);
    expect(splitTextAtBoundaries("short", 10)).toEqual(["short"]);
    expect(splitTextAtBoundaries("exactly-10", 10)).toEqual(["exactly-10"]);
  });

  it("cuts a text one unit past the limit", () => {
    expect(splitTextAtBoundaries("exactly-10!", 10)).toEqual(["exactly-10", "!"]);
  });

  it("refuses a limit that is not a positive whole number", () => {
    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => splitTextAtBoundaries("text", limit)).toThrow(/cannot be split/);
    }
  });

  it("prefers the last paragraph break in the second half of the limit", () => {
    const text = `${"a".repeat(60)}\n${"b".repeat(10)}\n\n${"c".repeat(10)}\n${"d".repeat(40)}`;
    const pieces = splitTextAtBoundaries(text, 100);
    expect(pieces[0]).toBe(`${"a".repeat(60)}\n${"b".repeat(10)}\n\n`);
    expect(pieces.join("")).toBe(text);
  });

  it("falls back to the last line break when the window holds no paragraph break", () => {
    const text = `${"a".repeat(10)}\n\n${"b".repeat(60)}\n${"c".repeat(60)}`;
    const pieces = splitTextAtBoundaries(text, 100);
    // The paragraph break sits in the first half of the limit, outside the window.
    expect(pieces[0]).toBe(`${"a".repeat(10)}\n\n${"b".repeat(60)}\n`);
    expect(pieces.join("")).toBe(text);
  });

  it("falls back to a space or tab in the final quarter when there is no line break", () => {
    const spaced = `${"a".repeat(90)} ${"b".repeat(40)}`;
    expect(splitTextAtBoundaries(spaced, 100)[0]).toBe(`${"a".repeat(90)} `);
    const tabbed = `${"a".repeat(90)}\t${"b".repeat(40)}`;
    expect(splitTextAtBoundaries(tabbed, 100)[0]).toBe(`${"a".repeat(90)}\t`);
    // A space before the final quarter is not worth losing a quarter of the part for.
    const early = `${"a".repeat(60)} ${"b".repeat(80)}`;
    expect(splitTextAtBoundaries(early, 100)[0]).toHaveLength(100);
  });

  it("cuts at the limit when the text has no break at all", () => {
    const text = "x".repeat(1_050);
    const pieces = splitTextAtBoundaries(text, 100);
    expect(pieces).toHaveLength(11);
    expect(pieces.slice(0, 10).every((piece) => piece.length === 100)).toBe(true);
    expect(pieces[10]).toHaveLength(50);
    expect(pieces.join("")).toBe(text);
  });

  it("never separates the halves of an astral character, wherever the limit falls", () => {
    // Every alignment of the pairs against the limit, and every limit from 1.
    for (const prefix of ["", "a", "ab"]) {
      const text = `${prefix}${"😀".repeat(40)}`;
      for (let limit = 1; limit <= 9; limit += 1) {
        const pieces = splitTextAtBoundaries(text, limit);
        expect(pieces.join("")).toBe(text);
        for (const piece of pieces) {
          expect(hasLoneSurrogateAtEdge(piece)).toBe(false);
          expect(piece.length).toBeGreaterThan(0);
          // Only a limit of one unit is ever exceeded, by the second half of one character.
          expect(piece.length).toBeLessThanOrEqual(Math.max(limit, 2));
        }
      }
    }
  });

  it("keeps an astral character whole next to every kind of break", () => {
    for (const breakText of ["\n\n", "\n", " ", "\t", "\r\n"]) {
      for (let lead = 0; lead <= 12; lead += 1) {
        const text = `${"é".repeat(lead)}😀${breakText}😀${"字".repeat(12)}😀`;
        for (let limit = 2; limit <= 16; limit += 1) {
          const pieces = splitTextAtBoundaries(text, limit);
          expect(pieces.join("")).toBe(text);
          expect(pieces.some(hasLoneSurrogateAtEdge)).toBe(false);
          expect(pieces.every((piece) => piece.length <= limit)).toBe(true);
        }
      }
    }
  });

  it("leaves an unpaired surrogate in the input where it is", () => {
    const text = `${"a".repeat(9)}\ud83d${"b".repeat(10)}`;
    const pieces = splitTextAtBoundaries(text, 10);
    expect(pieces.join("")).toBe(text);
    expect(pieces[0]).toHaveLength(10);
  });

  it("loses nothing of right-to-left and combining text", () => {
    const text = `${"שלום עולם ".repeat(30)}\n${"e\u0301".repeat(50)}\n${"مرحبا ".repeat(30)}`;
    for (const limit of [7, 16, 64, 200]) {
      const pieces = splitTextAtBoundaries(text, limit);
      expect(pieces.join("")).toBe(text);
      expect(pieces.every((piece) => piece.length <= limit)).toBe(true);
    }
  });

  it("splits a multi-megabyte text without breaks in pieces of exactly the limit", () => {
    const text = "0123456789abcdef".repeat(200_000);
    const pieces = splitTextAtBoundaries(text, 512 * 1024);
    expect(pieces).toHaveLength(Math.ceil(text.length / (512 * 1024)));
    expect(pieces.slice(0, -1).every((piece) => piece.length === 512 * 1024)).toBe(true);
    expect(pieces.join("")).toBe(text);
  });

  it("splits a multi-megabyte text of lines only at line ends", () => {
    const line = `${"word ".repeat(15)}end\n`;
    const text = line.repeat(40_000);
    const pieces = splitTextAtBoundaries(text, 500_000);
    expect(pieces.join("")).toBe(text);
    expect(pieces.length).toBeGreaterThan(Math.floor(text.length / 500_000));
    expect(pieces.slice(0, -1).every((piece) => piece.endsWith("end\n"))).toBe(true);
    expect(pieces.every((piece) => piece.length <= 500_000)).toBe(true);
  });

  it("handles a text made only of line breaks", () => {
    const text = "\n".repeat(250);
    const pieces = splitTextAtBoundaries(text, 100);
    expect(pieces.join("")).toBe(text);
    expect(pieces.every((piece) => piece.length <= 100)).toBe(true);
  });
});

describe("renderTextParts", () => {
  const header = (part: number, parts: number): string =>
    part === 1 ? "# Title\n\n" : `# Title (part ${part} of ${parts})\n\n`;

  it("yields one part declared whole for a body within the limit", () => {
    for (const body of ["", "short body", "x".repeat(100)]) {
      const parts = renderTextParts({ externalId: "doc-1", maxChars: 100, body, header });
      expect(parts).toEqual([
        {
          externalId: "doc-1",
          content: `# Title\n\n${body}`,
          part: 1,
          parts: 1,
          continuation: { of: "doc-1", part: 1, parts: 1 },
        },
      ]);
    }
  });

  it("keeps a single part's leading and trailing blank space exactly", () => {
    const body = "\n\n  indented\n\n";
    const [only] = renderTextParts({
      externalId: "doc-1",
      maxChars: 100,
      body,
      header,
      footer: () => "\n---\nfooter",
    });
    expect(only?.content).toBe(`# Title\n\n${body}\n---\nfooter`);
  });

  it("starts a second part one unit past the limit", () => {
    const parts = renderTextParts({
      externalId: "doc-1",
      maxChars: 100,
      body: "x".repeat(101),
      header,
    });
    expect(parts).toEqual([
      {
        externalId: "doc-1",
        content: `# Title\n\n${"x".repeat(100)}`,
        part: 1,
        parts: 2,
        continuation: { of: "doc-1", part: 1, parts: 2 },
      },
      {
        externalId: "doc-1#part-2",
        content: "# Title (part 2 of 2)\n\nx",
        part: 2,
        parts: 2,
        continuation: { of: "doc-1", part: 2, parts: 2 },
      },
    ]);
  });

  it("declares a sound continuation on every part", () => {
    const parts = renderTextParts({
      externalId: "doc-1",
      maxChars: 64,
      body: "line of text\n".repeat(100),
      header,
    });
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
      expect(part.continuation?.parts).toBe(parts.length);
      expect(part.parts).toBe(parts.length);
    }
    expect(parts.map((part) => part.externalId)).toEqual(
      continuationExternalIds("doc-1", parts.length),
    );
  });

  it("does not repeat the break a cut falls on, and loses no line", () => {
    const lines = Array.from({ length: 120 }, (_, index) => `line ${index} 😀`);
    const body = lines.join("\n\n");
    const parts = renderTextParts({ externalId: "d", maxChars: 150, body, header: () => "" });
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.content).toBe(part.content.trim());
      expect(part.content.length).toBeLessThanOrEqual(150);
    }
    expect(parts.flatMap((part) => part.content.split("\n\n"))).toEqual(lines);
  });

  it("keeps indentation at the start of a later part", () => {
    const body = `${"a".repeat(80)}\n    indented ${"b".repeat(60)}`;
    const parts = renderTextParts({ externalId: "d", maxChars: 100, body, header: () => "" });
    expect(parts.map((part) => part.content)).toEqual([
      "a".repeat(80),
      `    indented ${"b".repeat(60)}`,
    ]);
  });

  it("makes no part of a piece that held only blank space", () => {
    const body = `${"a".repeat(100)}${"\n".repeat(150)}${"b".repeat(10)}`;
    const parts = renderTextParts({ externalId: "d", maxChars: 100, body, header: () => "" });
    expect(parts.map((part) => part.content)).toEqual(["a".repeat(100), "b".repeat(10)]);
    expect(parts.map((part) => part.continuation)).toEqual([
      { of: "d", part: 1, parts: 2 },
      { of: "d", part: 2, parts: 2 },
    ]);
  });

  it("collapses to one part declared whole when only one piece holds anything", () => {
    const body = `${"a".repeat(100)}${"\n".repeat(150)}`;
    const parts = renderTextParts({ externalId: "d", maxChars: 100, body, header: () => "" });
    expect(parts).toEqual([
      {
        externalId: "d",
        content: "a".repeat(100),
        part: 1,
        parts: 1,
        continuation: { of: "d", part: 1, parts: 1 },
      },
    ]);
  });

  it("yields one empty part for a body of nothing but line breaks", () => {
    const parts = renderTextParts({
      externalId: "d",
      maxChars: 100,
      body: "\n".repeat(250),
      header: () => "H|",
      footer: () => "|F",
    });
    expect(parts).toEqual([
      {
        externalId: "d",
        content: "H||F",
        part: 1,
        parts: 1,
        continuation: { of: "d", part: 1, parts: 1 },
      },
    ]);
  });

  it("gives the header and footer each part's position and the final count", () => {
    const seen: string[] = [];
    const parts = renderTextParts({
      externalId: "d",
      maxChars: 10,
      body: "x".repeat(35),
      header: (part, total) => {
        seen.push(`h${part}/${total}`);
        return `[${part}/${total}]`;
      },
      footer: (part, total) => {
        seen.push(`f${part}/${total}`);
        return part === 1 ? "<first>" : "";
      },
    });
    expect(seen).toEqual(["h1/4", "f1/4", "h2/4", "f2/4", "h3/4", "f3/4", "h4/4", "f4/4"]);
    expect(parts.map((part) => part.content)).toEqual([
      `[1/4]${"x".repeat(10)}<first>`,
      `[2/4]${"x".repeat(10)}`,
      `[3/4]${"x".repeat(10)}`,
      `[4/4]${"x".repeat(5)}`,
    ]);
  });

  it("never leaves half a character at the edge of a part, at every cut position", () => {
    for (let lead = 0; lead < 6; lead += 1) {
      const body = `${"a".repeat(lead)}${"😀".repeat(30)}`;
      for (let maxChars = 2; maxChars <= 9; maxChars += 1) {
        const parts = renderTextParts({ externalId: "d", maxChars, body, header: () => "" });
        expect(parts.map((part) => part.content).join("")).toBe(body);
        expect(parts.some((part) => hasLoneSurrogateAtEdge(part.content))).toBe(false);
      }
    }
  });

  it("grows and shrinks its part count with the body, part 1 keeping the id", () => {
    const render = (length: number) =>
      renderTextParts({ externalId: "d", maxChars: 100, body: "x".repeat(length), header });
    expect(render(250).map((part) => part.externalId)).toEqual(["d", "d#part-2", "d#part-3"]);
    expect(render(150).map((part) => part.continuation)).toEqual([
      { of: "d", part: 1, parts: 2 },
      { of: "d", part: 2, parts: 2 },
    ]);
    const shrunk = render(100);
    expect(shrunk).toHaveLength(1);
    expect(shrunk[0]?.externalId).toBe("d");
    expect(shrunk[0]?.continuation).toEqual({ of: "d", part: 1, parts: 1 });
  });

  it("splits a multi-megabyte body and keeps all of it", () => {
    const paragraph = `${"Lorem ipsum dolor sit amet.".repeat(40)}\n\n`;
    const body = paragraph.repeat(3_000).trimEnd();
    const parts = renderTextParts({ externalId: "d", maxChars: 512 * 1024, body, header });
    expect(parts.length).toBe(Math.ceil(body.length / (512 * 1024)));
    const sentences = parts
      .map((part) => part.content.replace(/^# Title[^\n]*\n\n/, ""))
      .join("\n\n")
      .split("\n\n");
    expect(sentences).toHaveLength(3_000);
    expect(new Set(sentences).size).toBe(1);
  });

  it("refuses a body that needs more parts than one thing may have", () => {
    expect(() =>
      renderTextParts({
        externalId: "huge",
        maxChars: 1,
        body: "x".repeat(DOCUMENT_CONTINUATION_MAX_PARTS + 1),
        header: () => "",
      }),
    ).toThrow(/huge needs 1001 documents/);
    expect(
      renderTextParts({
        externalId: "huge",
        maxChars: 1,
        body: "x".repeat(DOCUMENT_CONTINUATION_MAX_PARTS),
        header: () => "",
      }),
    ).toHaveLength(DOCUMENT_CONTINUATION_MAX_PARTS);
  });
});

describe("continuationExternalIds", () => {
  it("names the base id, then every later part", () => {
    expect(continuationExternalIds("a", 1)).toEqual(["a"]);
    expect(continuationExternalIds("a", 3)).toEqual(["a", "a#part-2", "a#part-3"]);
  });

  it("names only the base for a count below one", () => {
    expect(continuationExternalIds("a", 0)).toEqual(["a"]);
  });

  it("refuses a count no whole can have before naming anything", () => {
    expect(continuationExternalIds("a", 1_000)).toHaveLength(1_000);
    expect(() => continuationExternalIds("a", 1_001)).toThrow(/at most 1000/);
    expect(() => continuationExternalIds("a", 2 ** 60)).toThrow();
    expect(() => continuationExternalIds("a", 2.5)).toThrow();
    expect(() => continuationExternalIds("a", Number.POSITIVE_INFINITY)).toThrow();
  });
});
