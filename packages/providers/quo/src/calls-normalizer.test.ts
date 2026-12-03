// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { callIsPending, formatDuration, normalizeCall } from "./calls-normalizer.js";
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

  test("a very long transcript is cut, not dropped", () => {
    const long = "word ".repeat(30_000);
    const doc = normalizeCall(call(), [transcript([{ speaker: MAYA, text: long }])], ctx);
    expect(doc.content.length).toBeLessThan(110_000);
    expect(doc.content).toContain("…");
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
