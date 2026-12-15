// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { computeContentHash } from "@omnesis/core";
import { documentContinuationProblem, ProviderId, SourceId } from "@omnesis/types";
import {
  callIsPending,
  formatDuration,
  MAX_CALL_BODY_CHARS,
  normalizeCall as normalizeCallParts,
} from "./calls-normalizer.js";
import { quoCallSchema } from "./schemas.js";
import {
  FAKE_ORG_ID,
  FakeQuo,
  JAMIE,
  MAIN_LINE,
  MAYA,
  OWNER,
  SUPPORT_LINE,
} from "./testing/fake-quo.js";
import type { NormalizeCallContext } from "./calls-normalizer.js";
import type { QuoCall, QuoCallTranscript } from "./schemas.js";
import type { FakeCall } from "./testing/fake-quo.js";
import type { DocumentInput } from "@omnesis/types";

/** The one document a call of ordinary length makes. */
function normalizeCall(...args: Parameters<typeof normalizeCallParts>): DocumentInput {
  const documents = normalizeCallParts(...args);
  expect(documents).toHaveLength(1);
  expect(documents[0]!.continuation).toEqual({ of: documents[0]!.externalId, part: 1, parts: 1 });
  return documents[0]!;
}

const lines = new Map([
  [MAIN_LINE.id, { id: MAIN_LINE.id, number: MAIN_LINE.phoneNumber, name: MAIN_LINE.name }],
  [SUPPORT_LINE.id, { id: SUPPORT_LINE.id, number: SUPPORT_LINE.phoneNumber }],
]);

const ctx: NormalizeCallContext = {
  providerId: ProviderId(`quo:${FAKE_ORG_ID}`),
  sourceId: SourceId(`quo-calls:${FAKE_ORG_ID}`),
  organizationId: FAKE_ORG_ID,
  lines,
  names: new Map([[MAYA, "Maya"]]),
  users: new Map([[OWNER.id, "Robin"]]),
};

/** A call as the source reads it: Quo's JSON parsed through the schema. */
function call(overrides: Partial<FakeCall> = {}): QuoCall {
  const raw = new FakeQuo().addCall({ createdAt: "2026-10-01T09:00:00.000Z", ...overrides });
  return quoCallSchema.parse(JSON.parse(JSON.stringify(raw)));
}

function transcript(
  lines: Array<{ speaker: string | null; actorId?: string | null; text: string; start?: number }>,
  status = "completed",
): QuoCallTranscript {
  return {
    recordingId: "CRexample01",
    status,
    startTime: "2026-10-01T09:00:05.000Z",
    createdAt: "2026-10-01T09:06:00.000Z",
    dialogue: lines.map((l, i) => ({
      content: l.text,
      start: l.start ?? i * 7,
      end: (l.start ?? i * 7) + 5,
      identifier: l.speaker,
      actorId: l.actorId ?? null,
    })),
  };
}

describe("normalizeCall", () => {
  test("an answered incoming call: title, summary, transcript with speakers, facts and people", () => {
    const doc = normalizeCall(
      call(),
      [
        transcript([
          { speaker: MAYA, text: "Is the studio free on Saturday?" },
          { speaker: MAIN_LINE.phoneNumber, actorId: OWNER.id, text: "Yes, from ten." },
          { speaker: MAIN_LINE.phoneNumber, text: "I will hold it for you.", start: 75 },
        ]),
      ],
      ctx,
    );
    expect(doc.externalId).toBe("ACcall0001");
    expect(doc.title).toBe(`Call from ${MAYA} (Maya)`);
    expect(doc.content).toBe(
      [
        "## Summary",
        "- Call 1 covered the studio booking.",
        "",
        "## Next steps",
        "- Send the booking form.",
        "",
        "## Transcript",
        `**${MAYA} (Maya)** [0:00]: Is the studio free on Saturday?`,
        "**Robin** [0:07]: Yes, from ten.",
        `**Main line (${MAIN_LINE.phoneNumber})** [1:15]: I will hold it for you.`,
        "",
        "---",
        `Incoming call to the Quo number ${MAIN_LINE.phoneNumber} (Main line), answered by Robin`,
        `From: ${MAYA} (Maya)`,
        "Status: completed · Duration: 2:00",
      ].join("\n"),
    );
    expect(doc.metadata.documentType).toBe("conversation");
    expect(doc.metadata.people).toEqual([
      {
        role: "participant",
        identifiers: [
          { kind: "lid", value: `quo:${FAKE_ORG_ID}` },
          { kind: "phone", value: MAIN_LINE.phoneNumber },
        ],
      },
      { role: "participant", name: "Maya", identifiers: [{ kind: "phone", value: MAYA }] },
    ]);
    expect(doc.metadata.extra).toEqual({
      direction: "incoming",
      fromSelf: false,
      callStatus: "completed",
      durationSeconds: 120,
      answered: true,
      answeredBy: "Robin",
      aiHandled: false,
      hasSummary: true,
      hasTranscript: true,
      hasVoicemail: false,
      nextSteps: ["Send the booking form."],
      isGroup: false,
      counterparts: [MAYA],
      quoNumberId: MAIN_LINE.id,
      quoNumber: MAIN_LINE.phoneNumber,
      quoNumberName: "Main line",
    });
    expect(doc.metadata.sourceUrl).toBeUndefined();
  });

  test("timestamps are UTC, and the update time moves with a later transcript", () => {
    const doc = normalizeCall(call(), [transcript([{ speaker: MAYA, text: "Hi." }])], ctx);
    expect(doc.sourceCreatedAt).toBe("2026-10-01T09:00:00.000Z");
    expect(doc.sourceUpdatedAt).toBe("2026-10-01T09:06:00.000Z");
    const seen = normalizeCall(call(), "skipped", {
      ...ctx,
      observedAt: "2026-10-01T10:00:00.000Z",
    });
    expect(seen.sourceUpdatedAt).toBe("2026-10-01T10:00:00.000Z");
  });

  test("a missed call with a voicemail is titled as a voicemail and carries its transcript", () => {
    const doc = normalizeCall(
      call({
        status: "missed",
        answeredAt: null,
        answeredBy: null,
        duration: 0,
        summary: {
          status: "absent",
          type: null,
          summary: null,
          nextSteps: null,
          jobs: null,
          title: null,
        },
        voicemail: {
          id: "VMexample01",
          status: "completed",
          duration: 18,
          recordingUrl: null,
          transcript: "Hi, please call me back about Saturday.",
        },
      }),
      "skipped",
      ctx,
    );
    expect(doc.title).toBe(`Voicemail from ${MAYA} (Maya)`);
    expect(doc.content.startsWith("## Voicemail\nHi, please call me back about Saturday.")).toBe(
      true,
    );
    expect(doc.content).toContain("not answered");
    expect(doc.metadata.extra).toMatchObject({ hasVoicemail: true, answered: false });
  });

  test("a missed call without a voicemail says so, and has no body to search but its facts", () => {
    const doc = normalizeCall(
      call({ status: "no-answer", answeredAt: null, answeredBy: null, duration: 0 }),
      "skipped",
      ctx,
    );
    expect(doc.title).toBe(`Missed call from ${MAYA} (Maya)`);
    expect(doc.content.startsWith("## Summary")).toBe(true);
  });

  test("an outgoing group call names who placed it and every outside party", () => {
    const doc = normalizeCall(
      call({
        direction: "outgoing",
        answeredBy: null,
        initiatedBy: OWNER.id,
        phoneNumberId: SUPPORT_LINE.id,
        participants: [
          { phoneNumber: SUPPORT_LINE.phoneNumber, actorId: OWNER.id },
          { phoneNumber: MAYA, actorId: null },
          { phoneNumber: JAMIE, actorId: null },
        ],
      }),
      "skipped",
      ctx,
    );
    expect(doc.title).toBe(`Call to ${MAYA} (Maya), ${JAMIE}`);
    expect(doc.content).toContain(
      `Outgoing call from the Quo number ${SUPPORT_LINE.phoneNumber}, placed by Robin`,
    );
    expect(doc.metadata.extra).toMatchObject({
      fromSelf: true,
      isGroup: true,
      counterparts: [MAYA, JAMIE],
    });
    expect(doc.metadata.extra).not.toHaveProperty("quoNumberName");
    expect(doc.metadata.people!.map((p) => p.identifiers?.[0]?.value)).toEqual([
      `quo:${FAKE_ORG_ID}`,
      MAYA,
      JAMIE,
    ]);
  });

  test("an AI agent's summary title is appended, and the call says the agent answered", () => {
    const doc = normalizeCall(
      call({
        answeredBy: null,
        aiHandled: "ai-agent",
        summary: {
          status: "completed",
          type: "agent",
          summary: ["The caller asked about prices."],
          nextSteps: null,
          jobs: null,
          title: "Pricing enquiry",
        },
      }),
      "skipped",
      ctx,
    );
    expect(doc.title).toBe(`Call from ${MAYA} (Maya): Pricing enquiry`);
    expect(doc.content).toContain("answered by an AI agent");
    expect(doc.metadata.extra).toMatchObject({ aiHandled: true });
  });

  test("a withheld caller becomes nobody", () => {
    const doc = normalizeCall(
      call({
        participants: [
          { phoneNumber: "anonymous", actorId: null },
          { phoneNumber: MAIN_LINE.phoneNumber, actorId: OWNER.id },
        ],
      }),
      "skipped",
      ctx,
    );
    expect(doc.title).toBe("Call from a withheld number");
    expect(doc.metadata.people).toHaveLength(1);
  });

  test("a transcript in several segments keeps their order and marks each resumption", () => {
    const doc = normalizeCall(
      call(),
      [
        transcript([{ speaker: MAYA, text: "Part one." }]),
        transcript([{ speaker: MAYA, text: "Part two." }]),
      ],
      ctx,
    );
    expect(doc.content).toMatch(/Part one\.\n\n_\(recording resumed\)_\n\n.*Part two\./);
  });

  test("an unfinished summary or transcript is left out rather than shown half-written", () => {
    const doc = normalizeCall(
      call({
        summary: {
          status: "in-progress",
          type: null,
          summary: ["draft"],
          nextSteps: null,
          jobs: null,
          title: null,
        },
      }),
      [transcript([{ speaker: MAYA, text: "Draft" }], "in-progress")],
      ctx,
    );
    expect(doc.content).not.toContain("draft");
    expect(doc.content).not.toContain("Draft");
    expect(doc.metadata.extra).toMatchObject({ hasSummary: false, hasTranscript: false });
  });

  test("a transcript that was once cut at 100,000 characters is one whole document", () => {
    const long = "word ".repeat(25_000).trim();
    const doc = normalizeCall(call(), [transcript([{ speaker: MAYA, text: long }])], ctx);
    expect(doc.content).toContain(long);
    expect(doc.content).not.toContain("…");
  });
});

describe("a call longer than one document carries", () => {
  const dialogue = (lines: number) =>
    Array.from({ length: lines }, (_, i) => ({
      speaker: i % 2 === 0 ? MAYA : MAIN_LINE.phoneNumber,
      text: `Line ${i} of a long conversation about the delivery schedule.`,
      start: i * 4,
    }));
  const NO_SUMMARY = {
    status: "absent",
    type: null,
    summary: null,
    nextSteps: null,
    jobs: null,
    title: null,
  } as const;
  /** A missed call whose only body is a voicemail of `transcript`. */
  const voicemailCall = (transcript: string) =>
    call({
      direction: "incoming",
      status: "no-answer",
      answeredAt: null,
      summary: NO_SUMMARY,
      voicemail: {
        id: "VMexample01",
        status: "completed",
        duration: 18,
        recordingUrl: null,
        transcript,
      },
    });
  const footerOf = (content: string) => content.slice(content.lastIndexOf("\n\n---\n"));
  const bodyOf = (content: string, index: number, parts: number) =>
    content.slice(
      index === 0 ? 0 : `_(part ${index + 1} of ${parts})_\n\n`.length,
      content.lastIndexOf("\n\n---\n"),
    );

  test("a body exactly at the limit is one document and one over it is two", () => {
    const fill = (length: number) => {
      const overhead = "## Voicemail\n".length;
      return normalizeCallParts(voicemailCall("v".repeat(length - overhead)), "skipped", ctx);
    };
    const at = fill(MAX_CALL_BODY_CHARS);
    expect(at).toHaveLength(1);
    expect(at[0]!.continuation).toEqual({ of: at[0]!.externalId, part: 1, parts: 1 });
    expect(bodyOf(at[0]!.content, 0, 1)).toHaveLength(MAX_CALL_BODY_CHARS);
    const under = fill(MAX_CALL_BODY_CHARS - 1);
    expect(under).toHaveLength(1);
    const over = fill(MAX_CALL_BODY_CHARS + 1);
    expect(over).toHaveLength(2);
    expect(over[1]!.content.startsWith("_(part 2 of 2)_\n\nv")).toBe(true);
    expect(over.map((d) => d.continuation?.parts)).toEqual([2, 2]);
  });

  test("a voicemail once cut at 20,000 characters is kept whole", () => {
    const words = "message ".repeat(6_000).trim();
    const doc = normalizeCall(voicemailCall(words), "skipped", ctx);
    expect(doc.content.startsWith(`## Voicemail\n${words}\n\n---\n`)).toBe(true);
  });

  test("a transcript of megabytes is kept whole, cut between its lines", () => {
    const lines = dialogue(30_000);
    const docs = normalizeCallParts(call({ summary: NO_SUMMARY }), [transcript(lines)], ctx);
    expect(docs.length).toBeGreaterThan(10);
    const bodies = docs.map((d, index) => bodyOf(d.content, index, docs.length));
    const joined = bodies.join("\n");
    expect(joined.startsWith("## Transcript\n")).toBe(true);
    const spoken = joined.split("\n").slice(1);
    expect(spoken).toHaveLength(lines.length);
    spoken.forEach((line, i) => {
      expect(line.endsWith(`: Line ${i} of a long conversation about the delivery schedule.`)).toBe(
        true,
      );
    });
    docs.forEach((d, index) => {
      expect(documentContinuationProblem(d.externalId, d.continuation)).toBeNull();
      expect(d.continuation).toEqual({
        of: docs[0]!.externalId,
        part: index + 1,
        parts: docs.length,
      });
      expect(d.contentHash).toBe(computeContentHash(d.content));
      expect(bodies[index]!.length).toBeLessThanOrEqual(MAX_CALL_BODY_CHARS);
      expect(footerOf(d.content)).toBe(footerOf(docs[0]!.content));
      expect(d.metadata).toEqual(docs[0]!.metadata);
      expect(d.title).toBe(
        index === 0 ? docs[0]!.title : `${docs[0]!.title} (part ${index + 1} of ${docs.length})`,
      );
      expect(d.content).not.toContain("…");
    });
  });

  test("a line with no break, and astral characters on the cut, lose nothing", () => {
    for (let lead = 0; lead < 4; lead += 1) {
      const prefix = "## Voicemail\n".length;
      const text = `${"a".repeat(MAX_CALL_BODY_CHARS - prefix - 3 + lead)}${"😀".repeat(6)}${"b".repeat(30)}`;
      const docs = normalizeCallParts(voicemailCall(text), "skipped", ctx);
      expect(docs).toHaveLength(2);
      const bodies = docs.map((d, index) => bodyOf(d.content, index, 2));
      expect(bodies.join("")).toBe(`## Voicemail\n${text}`);
      expect(/[\ud800-\udbff]$/.test(bodies[0]!)).toBe(false);
      expect(/^[\udc00-\udfff]/.test(bodies[1]!)).toBe(false);
    }
  });

  test("a voicemail in CJK, right-to-left text or repeated paragraphs is split whole", () => {
    for (const { body, mark } of scriptBodies(MAX_CALL_BODY_CHARS)) {
      const source = voicemailCall(body);
      expectWholeScript(normalizeCallParts(source, "skipped", ctx), source.id, body, mark);
    }
  });
});

describe("callIsPending", () => {
  test("waits for a live call, an unfinished summary, voicemail or transcript", () => {
    expect(callIsPending(call({ status: "in-progress" }), "skipped")).toBe(true);
    expect(
      callIsPending(
        call({
          summary: {
            status: "in-progress",
            type: null,
            summary: null,
            nextSteps: null,
            jobs: null,
            title: null,
          },
        }),
        "skipped",
      ),
    ).toBe(true);
    expect(callIsPending(call(), [])).toBe(true);
    expect(callIsPending(call(), [transcript([], "in-progress")])).toBe(true);
  });

  test("does not wait for what will never come", () => {
    expect(callIsPending(call(), [transcript([{ speaker: MAYA, text: "Hi." }])])).toBe(false);
    expect(callIsPending(call(), "unavailable")).toBe(false);
    expect(callIsPending(call(), "none")).toBe(false);
    expect(
      callIsPending(call({ status: "missed", answeredAt: null, duration: 0 }), "skipped"),
    ).toBe(false);
    expect(
      callIsPending(
        call({
          summary: {
            status: "failed",
            type: null,
            summary: null,
            nextSteps: null,
            jobs: null,
            title: null,
          },
        }),
        [transcript([], "absent")],
      ),
    ).toBe(false);
  });
});

test("formatDuration", () => {
  expect(formatDuration(0)).toBe("0:00");
  expect(formatDuration(75)).toBe("1:15");
  expect(formatDuration(3_725)).toBe("1:02:05");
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
