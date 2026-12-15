// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { computeContentHash } from "@omnesis/core";
import { documentContinuationProblem, ProviderId, SourceId } from "@omnesis/types";
import { DAVID, FAKE_ORG_ID, JAMIE, MAIN_LINE, MAYA, SUPPORT_LINE } from "./testing/fake-quo.js";
import {
  MAX_TEXT_CHARS,
  normalizeMessage as normalizeMessageParts,
  QUO_MESSAGE_URL_PATTERN,
  quoLid,
  quoMessageUrl,
} from "./normalizer.js";
import { quoMessageSchema } from "./schemas.js";
import type { NormalizeContext } from "./normalizer.js";
import type { QuoMessage } from "./schemas.js";
import type { DocumentInput } from "@omnesis/types";

/** The one document a message of ordinary length makes. */
function normalizeMessage(...args: Parameters<typeof normalizeMessageParts>): DocumentInput {
  const documents = normalizeMessageParts(...args);
  expect(documents).toHaveLength(1);
  expect(documents[0]!.continuation).toEqual({ of: documents[0]!.externalId, part: 1, parts: 1 });
  return documents[0]!;
}

const ctx: NormalizeContext = {
  providerId: ProviderId(`quo:${FAKE_ORG_ID}`),
  sourceId: SourceId(`quo-messages:${FAKE_ORG_ID}`),
  organizationId: FAKE_ORG_ID,
  lines: new Map([
    [MAIN_LINE.id, { id: MAIN_LINE.id, number: MAIN_LINE.phoneNumber, name: MAIN_LINE.name }],
    [SUPPORT_LINE.id, { id: SUPPORT_LINE.id, number: SUPPORT_LINE.phoneNumber }],
  ]),
};

const SELF_LID = { kind: "lid", value: quoLid(FAKE_ORG_ID) };

function message(overrides: Partial<QuoMessage> & Pick<QuoMessage, "direction">): QuoMessage {
  const outgoing = overrides.direction === "outgoing";
  return quoMessageSchema.parse({
    id: "ACtest0001",
    from: outgoing ? MAIN_LINE.phoneNumber : MAYA,
    to: outgoing ? [MAYA] : [MAIN_LINE.phoneNumber],
    text: "Is the rehearsal still at six?",
    phoneNumberId: MAIN_LINE.id,
    conversationId: "CNmaya0001",
    userId: outgoing ? "USowner001" : null,
    status: outgoing ? "delivered" : "received",
    createdAt: "2026-10-04T18:30:00Z",
    updatedAt: "2026-10-04T18:30:02Z",
    media: [],
    ...overrides,
  });
}

describe("normalizeMessage", () => {
  test("an incoming text: the other party sends, the workspace's line receives", () => {
    const doc = normalizeMessage(message({ direction: "incoming" }), ctx);

    expect(doc.externalId).toBe("ACtest0001");
    expect(doc.title).toBe(`Text from ${MAYA}`);
    expect(doc.content.split("\n")[0]).toBe("Is the rehearsal still at six?");
    expect(doc.content).toContain(
      "Incoming text, received on the Quo number +15550100100 (Main line)",
    );
    expect(doc.sourceCreatedAt).toBe("2026-10-04T18:30:00.000Z");
    expect(doc.sourceUpdatedAt).toBe("2026-10-04T18:30:02.000Z");
    expect(doc.metadata).toMatchObject({
      documentType: "conversation",
      sourceUrl: "https://my.quo.com/inbox/PNmainline01/c/CNmaya0001?at=ACtest0001",
      extra: {
        direction: "incoming",
        threadId: "CNmaya0001",
        isGroup: false,
        deliveryStatus: "received",
        counterparts: [MAYA],
        quoNumber: MAIN_LINE.phoneNumber,
        quoNumberName: "Main line",
      },
    });
    expect(doc.metadata.automatedSender).toBeUndefined();
    expect(doc.metadata.people).toEqual([
      {
        role: "recipient",
        identifiers: [SELF_LID, { kind: "phone", value: MAIN_LINE.phoneNumber }],
      },
      { role: "sender", identifiers: [{ kind: "phone", value: MAYA }] },
    ]);
  });

  test("an outgoing text is the owner's own: the self LID sends from the line", () => {
    const doc = normalizeMessage(message({ direction: "outgoing", text: "Yes, six sharp." }), ctx);

    expect(doc.title).toBe(`Text to ${MAYA}`);
    expect(doc.content).toContain(
      "Outgoing text, sent from the Quo number +15550100100 (Main line)",
    );
    expect(doc.metadata.extra).toMatchObject({
      direction: "outgoing",
      deliveryStatus: "delivered",
    });
    expect(doc.metadata.people).toEqual([
      { role: "sender", identifiers: [SELF_LID, { kind: "phone", value: MAIN_LINE.phoneNumber }] },
      { role: "recipient", identifiers: [{ kind: "phone", value: MAYA }] },
    ]);
    expect(doc.metadata.people!.some((p) => p.isSelf)).toBe(false);
  });

  test("an incoming group text names every other member, and only the sender sends", () => {
    const doc = normalizeMessage(
      message({
        direction: "incoming",
        from: JAMIE,
        to: [MAIN_LINE.phoneNumber, MAYA, DAVID],
        conversationId: "CNgroup0001",
      }),
      ctx,
    );
    expect(doc.title).toBe(`Group text from ${JAMIE}`);
    expect(doc.metadata.extra).toMatchObject({
      isGroup: true,
      threadId: "CNgroup0001",
      counterparts: [JAMIE, MAYA, DAVID],
    });
    expect(doc.metadata.people!.map((p) => [p.role, p.identifiers?.at(-1)?.value])).toEqual([
      ["recipient", MAIN_LINE.phoneNumber],
      ["sender", JAMIE],
      ["recipient", MAYA],
      ["recipient", DAVID],
    ]);
  });

  test("an outgoing group text and the group's incoming texts share one thread", () => {
    const out = normalizeMessage(
      message({ direction: "outgoing", to: [MAYA, JAMIE, DAVID], conversationId: "CNgroup0001" }),
      ctx,
    );
    const back = normalizeMessage(
      message({
        id: "ACtest0002",
        direction: "incoming",
        from: MAYA,
        to: [MAIN_LINE.phoneNumber, JAMIE, DAVID],
        conversationId: "CNgroup0001",
      }),
      ctx,
    );
    expect(out.title).toBe(`Group text to ${MAYA}, ${JAMIE}, ${DAVID}`);
    expect(out.metadata.extra?.isGroup).toBe(true);
    expect(out.metadata.extra?.threadId).toBe(back.metadata.extra?.threadId);
    expect(out.metadata.people!.filter((p) => p.role === "recipient")).toHaveLength(3);
  });

  test("a short code or a sender name is an automated sender, never a person", () => {
    for (const from of ["72345", "ACMEBANK"]) {
      const doc = normalizeMessage(message({ direction: "incoming", from }), ctx);
      expect(doc.metadata.automatedSender).toBe(true);
      expect(doc.metadata.people).toEqual([
        {
          role: "recipient",
          identifiers: [SELF_LID, { kind: "phone", value: MAIN_LINE.phoneNumber }],
        },
      ]);
      expect(doc.metadata.extra?.counterparts).toEqual([from]);
    }
  });

  test("a withheld caller is no person and no automated sender", () => {
    const doc = normalizeMessage(message({ direction: "incoming", from: "Anonymous" }), ctx);
    expect(doc.title).toBe("Text from a withheld number");
    expect(doc.metadata.automatedSender).toBeUndefined();
    expect(doc.metadata.people).toHaveLength(1);
  });

  test("a line Quo no longer lists is recognised from the message itself", () => {
    const bare: NormalizeContext = { ...ctx, lines: new Map() };
    const out = normalizeMessage(
      message({ direction: "outgoing", phoneNumberId: "PNgone0001" }),
      bare,
    );
    expect(out.metadata.extra?.quoNumber).toBe(MAIN_LINE.phoneNumber);
    expect(out.metadata.extra?.quoNumberName).toBeUndefined();
    expect(out.metadata.extra?.counterparts).toEqual([MAYA]);

    const unknownIncoming = normalizeMessage(
      message({ direction: "incoming", phoneNumberId: null }),
      bare,
    );
    expect(unknownIncoming.metadata.sourceUrl).toBeUndefined();
    expect(unknownIncoming.metadata.extra?.quoNumber).toBeUndefined();
    expect(unknownIncoming.content).toContain("received on the Quo number of this workspace");
  });

  test("attachments are summarised by type; their URLs stay out of the document", () => {
    const doc = normalizeMessage(
      message({
        direction: "incoming",
        text: "",
        media: [
          { url: "https://media.example.com/a?sig=secret", type: "image/jpeg" },
          { url: "https://media.example.com/b?sig=secret", type: "image/jpeg" },
        ],
      }),
      ctx,
    );
    expect(doc.content.split("\n").slice(0, 2)).toEqual([
      "_(no text)_",
      "_2 attachments (image/jpeg)_",
    ]);
    expect(JSON.stringify(doc)).not.toContain("sig=secret");
  });

  test("an update stamp older than creation never moves the document back in time", () => {
    const doc = normalizeMessage(
      message({ direction: "incoming", updatedAt: "2026-10-04T18:29:00Z" }),
      ctx,
    );
    expect(doc.sourceUpdatedAt).toBe(doc.sourceCreatedAt);
  });

  test("the content hash follows the text", () => {
    const a = normalizeMessage(message({ direction: "incoming" }), ctx);
    const b = normalizeMessage(message({ direction: "incoming", text: "Different" }), ctx);
    expect(a.contentHash).not.toBe(b.contentHash);
    expect(normalizeMessage(message({ direction: "incoming" }), ctx).contentHash).toBe(
      a.contentHash,
    );
  });
});

describe("contact names", () => {
  const named: NormalizeContext = {
    ...ctx,
    names: new Map([
      [MAYA, "Maya Reeves"],
      [JAMIE, "Jamie Lopez"],
    ]),
  };

  test("an incoming text shows the sender's name beside the number and on the person", () => {
    const doc = normalizeMessage(message({ direction: "incoming" }), named);

    expect(doc.title).toBe(`Text from ${MAYA} (Maya Reeves)`);
    expect(doc.content).toContain(`From: ${MAYA} (Maya Reeves)`);
    expect(doc.content).toContain(`To: ${MAIN_LINE.phoneNumber}`);
    expect(doc.metadata.people).toContainEqual({
      role: "sender",
      name: "Maya Reeves",
      identifiers: [{ kind: "phone", value: MAYA }],
    });
    expect(doc.metadata.extra).toMatchObject({ counterparts: [MAYA] });
  });

  test("an outgoing group text names each member the contacts know, and only those", () => {
    const doc = normalizeMessage(
      message({ direction: "outgoing", to: [MAYA, DAVID, JAMIE], conversationId: "CNgroup0001" }),
      named,
    );

    expect(doc.title).toBe(`Group text to ${MAYA} (Maya Reeves), ${DAVID}, ${JAMIE} (Jamie Lopez)`);
    expect(doc.content).toContain(`From: ${MAIN_LINE.phoneNumber}`);
    expect(doc.content).toContain(`To: ${MAYA} (Maya Reeves), ${DAVID}, ${JAMIE} (Jamie Lopez)`);
    const david = doc.metadata.people?.find((p) => p.identifiers?.[0]?.value === DAVID);
    expect(david).toEqual({ role: "recipient", identifiers: [{ kind: "phone", value: DAVID }] });
  });

  test("a number the contacts do not name reads exactly as before", () => {
    const plain = normalizeMessage(message({ direction: "incoming", from: DAVID }), ctx);
    const withNames = normalizeMessage(message({ direction: "incoming", from: DAVID }), named);

    expect(withNames).toEqual(plain);
  });
});

describe("deep links", () => {
  test("the declared URL pattern recovers the external id from an emitted sourceUrl", () => {
    const doc = normalizeMessage(message({ direction: "outgoing" }), ctx);
    const match = new RegExp(QUO_MESSAGE_URL_PATTERN).exec(doc.metadata.sourceUrl!);
    expect(match?.[1]).toBe(doc.externalId);
  });

  test("the pattern also matches with other query parameters, and nothing without a message", () => {
    const re = new RegExp(QUO_MESSAGE_URL_PATTERN);
    expect(re.exec("https://my.quo.com/inbox/PNa1/c/CNb2?foo=1&at=ACc3")?.[1]).toBe("ACc3");
    expect(re.exec("https://my.quo.com/inbox/PNa1/c/CNb2")).toBeNull();
    expect(re.exec("https://my.quo.com/contacts/CT123")).toBeNull();
  });

  test("a message without a number has no inbox to open", () => {
    expect(quoMessageUrl(message({ direction: "incoming", phoneNumberId: null }))).toBeUndefined();
  });
});

describe("the message schema at the boundary", () => {
  test("accepts Quo's documented shape and ignores fields it does not know", () => {
    const parsed = quoMessageSchema.safeParse({
      ...message({ direction: "incoming" }),
      somethingNew: { nested: true },
      media: null,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.media).toEqual([]);
  });

  test.each([
    ["an id without its prefix", { id: "12345" }],
    ["an unknown direction", { direction: "sideways" }],
    ["an unreadable timestamp", { createdAt: "yesterday" }],
    ["recipients that are not a list", { to: MAYA }],
  ])("rejects %s", (_label, patch) => {
    expect(
      quoMessageSchema.safeParse({ ...message({ direction: "incoming" }), ...patch }).success,
    ).toBe(false);
  });
  test("an incoming text exposes the conversation and line ids a reply names", () => {
    const extra = normalizeMessage(message({ direction: "incoming" }), ctx).metadata.extra!;
    expect(extra).toMatchObject({
      fromSelf: false,
      threadId: "CNmaya0001",
      quoNumberId: MAIN_LINE.id,
      quoNumber: MAIN_LINE.phoneNumber,
      counterparts: [MAYA],
    });
  });

  test("an outgoing text is from self and carries the same reply identifiers", () => {
    const extra = normalizeMessage(message({ direction: "outgoing" }), ctx).metadata.extra!;
    expect(extra).toMatchObject({
      fromSelf: true,
      threadId: "CNmaya0001",
      quoNumberId: MAIN_LINE.id,
      quoNumber: MAIN_LINE.phoneNumber,
      counterparts: [MAYA],
    });
  });
});

describe("a message longer than one document carries", () => {
  const FACTS = [
    "",
    "---",
    `Incoming text, received on the Quo number ${MAIN_LINE.phoneNumber} (${MAIN_LINE.name})`,
    `From: ${MAYA}`,
    `To: ${MAIN_LINE.phoneNumber}`,
  ].join("\n");
  const incoming = (text: string, extra: Partial<QuoMessage> = {}) =>
    normalizeMessageParts(message({ direction: "incoming", text, ...extra }), ctx);

  test("a text under or exactly at the limit is one document, rendered as ever", () => {
    for (const length of [1, MAX_TEXT_CHARS - 1, MAX_TEXT_CHARS]) {
      const text = "x".repeat(length);
      const docs = incoming(text);
      expect(docs).toHaveLength(1);
      expect(docs[0]!.content).toBe(`${text}\n${FACTS}`);
      expect(docs[0]!.content).not.toContain("…");
      expect(docs[0]!.continuation).toEqual({ of: docs[0]!.externalId, part: 1, parts: 1 });
    }
  });

  test("one character over the limit continues in a second document", () => {
    const docs = incoming("x".repeat(MAX_TEXT_CHARS + 1));
    expect(docs.map((d) => d.externalId)).toEqual([
      docs[0]!.externalId,
      `${docs[0]!.externalId}#part-2`,
    ]);
    expect(docs[0]!.content).toBe(`${"x".repeat(MAX_TEXT_CHARS)}\n${FACTS}`);
    expect(docs[1]!.content).toBe(`_(part 2 of 2)_\n\nx\n${FACTS}`);
    expect(docs[1]!.title).toBe(`${docs[0]!.title} (part 2 of 2)`);
    expect(docs.map((d) => d.continuation)).toEqual([
      { of: docs[0]!.externalId, part: 1, parts: 2 },
      { of: docs[0]!.externalId, part: 2, parts: 2 },
    ]);
  });

  test("a text of megabytes is kept whole, every part a complete document", () => {
    const sentence = "Reminder: your appointment is confirmed for Thursday.";
    const text = Array.from({ length: 40_000 }, () => sentence).join("\n");
    expect(text.length).toBeGreaterThan(2_000_000);
    const docs = incoming(text, {
      media: [{ url: "https://example.com/a.jpg", type: "image/jpeg" }],
    });
    expect(docs.length).toBeGreaterThanOrEqual(Math.ceil(text.length / MAX_TEXT_CHARS));
    for (const d of docs) expect(d.content.length).toBeLessThan(MAX_TEXT_CHARS + 500);
    const bodies = docs.map((d, index) => {
      const end = d.content.lastIndexOf(
        `\n${index === 0 ? "_1 attachment (image/jpeg)_\n" : ""}${FACTS}`,
      );
      expect(end).toBeGreaterThan(0);
      const start = index === 0 ? 0 : `_(part ${index + 1} of ${docs.length})_\n\n`.length;
      expect(d.content.startsWith(index === 0 ? "Reminder" : `_(part ${index + 1} of`)).toBe(true);
      return d.content.slice(start, end);
    });
    expect(bodies.join("\n")).toBe(text);
    docs.forEach((d, index) => {
      expect(documentContinuationProblem(d.externalId, d.continuation)).toBeNull();
      expect(d.contentHash).toBe(computeContentHash(d.content));
      expect(d.metadata).toEqual(docs[0]!.metadata);
      expect(d.sourceCreatedAt).toBe(docs[0]!.sourceCreatedAt);
      // The attachments are said once, on the first part.
      expect(d.content.includes("_1 attachment")).toBe(index === 0);
    });
  });

  test("a text with no break, and astral characters on the cut, lose nothing", () => {
    for (let lead = 0; lead < 4; lead += 1) {
      const text = `${"a".repeat(MAX_TEXT_CHARS - 3 + lead)}${"😀".repeat(6)}${"b".repeat(30)}`;
      const docs = incoming(text);
      expect(docs).toHaveLength(2);
      const first = docs[0]!.content.slice(0, -`\n${FACTS}`.length);
      const second = docs[1]!.content.slice("_(part 2 of 2)_\n\n".length, -`\n${FACTS}`.length);
      expect(first + second).toBe(text);
      expect(/[\ud800-\udbff]$/.test(first)).toBe(false);
      expect(/^[\udc00-\udfff]/.test(second)).toBe(false);
    }
  });

  test("CJK, right-to-left and repeated paragraphs are split whole", () => {
    for (const { body, mark } of scriptBodies(MAX_TEXT_CHARS)) {
      expectWholeScript(incoming(body), "ACtest0001", body, mark);
    }
  });

  test("the part count follows the text as it shrinks and grows", () => {
    const ids = (length: number) => incoming("z".repeat(length)).map((d) => d.continuation?.parts);
    expect(ids(MAX_TEXT_CHARS * 2 + 1)).toEqual([3, 3, 3]);
    expect(ids(MAX_TEXT_CHARS + 1)).toEqual([2, 2]);
    expect(ids(MAX_TEXT_CHARS)).toEqual([1]);
  });
});

/**
 * Bodies several documents long in scripts whose cut points are not ASCII
 * spaces: CJK lines, right-to-left lines, and one paragraph with a joined
 * emoji repeated word for word. `mark` occurs only in the body.
 */
function scriptBodies(limit: number): Array<{ body: string; mark: string }> {
  const repeated = (line: string, separator: string): string =>
    Array.from(
      { length: Math.ceil((limit * 2.3) / (line.length + separator.length)) },
      () => line,
    ).join(separator);
  return [
    {
      body: repeated(
        "\u6f22\u5b57\u304b\u306a\u4ea4\u3058\u308a\u6587\u306e\u4e00\u884c\u3067\u3059\u3002",
        "\n",
      ),
      mark: "\u6f22",
    },
    {
      body: repeated(
        "\u0645\u0631\u062d\u0628\u0627 \u0628\u0627\u0644\u0639\u0627\u0644\u0645 \u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd",
        "\n",
      ),
      mark: "\u0645",
    },
    {
      body: repeated(
        "The same paragraph, word for word. \u{1F469}\u200D\u{1F469}\u200D\u{1F467}",
        "\n\n",
      ),
      mark: "\u{1F467}",
    },
  ];
}

/** How many times `mark` occurs in `text`. */
function occurrences(text: string, mark: string): number {
  return text.split(mark).length - 1;
}

/** Every part is sound, whole characters only, and together they hold every `mark` of `body`. */
function expectWholeScript(
  parts: readonly DocumentInput[],
  baseId: string,
  body: string,
  mark: string,
): void {
  expect(parts.length).toBeGreaterThan(2);
  parts.forEach((part, index) => {
    expect(part.continuation).toEqual({ of: baseId, part: index + 1, parts: parts.length });
    expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
    expect(part.content.isWellFormed()).toBe(true);
    expect(part.contentHash).toBe(computeContentHash(part.content));
  });
  expect(parts.reduce((total, part) => total + occurrences(part.content, mark), 0)).toBe(
    occurrences(body, mark),
  );
}
