// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { withKnowledgeSourceReadReceipts } from "./source-read-receipts.js";
import { createKnowledgeTables } from "./storage.js";
import type { ToolResult } from "@omnesis/core";

const context = { sessionId: "unit", messageId: "owner" };
const batch = {
  phases: ["interpretation", "organization"],
  id: "source:one",
  review: "unchanged",
  additionalReviews: [
    { id: "source:two", review: "wait" },
    { id: "source:three", review: "unrelated" },
  ],
};
const action = "knowledge_discovery_complete";

function setup() {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  db.exec("CREATE TABLE documents(id TEXT PRIMARY KEY,content TEXT,content_hash TEXT)");
  createKnowledgeTables(db);
  const items = ["one", "two", "three"].map((id) => {
    const content = "Fictional delivery " + id;
    db.prepare("INSERT INTO documents VALUES(?,?,?)").run(id, content, "v1");
    return {
      id: "source:" + id,
      inputFingerprint: "stamp-" + id,
      source: { id, contentHash: "v1", content, contentTruncated: false },
    };
  });
  const controller = new AbortController();
  const accepted: unknown[] = [];
  const settings: { after?: () => void; reject?: string; joint?: boolean } = {};
  const tools = withKnowledgeSourceReadReceipts(db, [
    {
      name: "knowledge_next_frontier",
      description: "",
      schema: z.object({}),
      async invoke() {
        return {
          kind: "structured",
          resultType: "knowledge_next_frontier",
          data: {
            items: structuredClone(items),
            ...(settings.joint
              ? {
                  organization: {
                    sourceIds: items.map((x) => x.source.id),
                    readyToComplete: false,
                  },
                }
              : {}),
          },
        };
      },
    },
    {
      name: action,
      description: "",
      mutates: true,
      schema: z.strictObject({
        id: z.string(),
        review: z.string(),
        phases: z.array(z.string()),
        inputFingerprint: z.string().min(1).optional(),
        targets: z.array(z.string().min(1).max(256)).max(32).optional(),
      }),
      async invoke(args): Promise<ToolResult> {
        const { id } = z.object({ id: z.string() }).parse(args);
        if (id === "source:two" && settings.reject)
          return { kind: "error", code: settings.reject, message: "Refused" };
        accepted.push(args);
        if (id === "source:one") settings.after?.();
        return {
          kind: "structured",
          resultType: action,
          data: {
            id,
            settled: true,
            reviewedPhases: ["interpretation", "organization"],
            targetsRequested:
              z.object({ targets: z.array(z.string()).optional() }).parse(args).targets?.length ??
              0,
          },
        };
      },
    },
    {
      name: "knowledge_reference",
      description: "",
      schema: z.object({}),
      async invoke(args) {
        const { source, id } = items[1]!;
        const { offset, end } = z.object({ offset: z.number(), end: z.number() }).parse(args);
        return {
          kind: "structured",
          resultType: "knowledge_reference",
          data: {
            ref: id,
            revision: source.contentHash,
            text: source.content.slice(offset, end),
            contentRange: {
              offset,
              returnedCharacters: end - offset,
              totalCharacters: source.content.length,
              truncated: true,
            },
          },
        };
      },
    },
  ]);
  const page = (offset = 0, end = 7) =>
    tools[2]!.invoke({ ref: items[1]!.id, offset, end }, context);
  const frontier = () => tools[0]!.invoke({}, context);
  const invoke = (args: unknown = batch) =>
    tools[1]!.invoke(args, { ...context, abortSignal: controller.signal });
  return {
    db,
    items,
    accepted,
    settings,
    controller,
    frontier,
    page,
    invoke,
    schema: tools[1]!.schema,
  };
}

it("names the missing offsets for every open read without sharing IDs or writing a prefix", async () => {
  const f = setup();
  f.items[1]!.source.contentTruncated = true;
  f.items[2]!.source.contentTruncated = true;
  await f.frontier();
  await f.page();
  const refused = await f.invoke();
  expect(refused).toMatchObject({
    code: "review_group_ineligible",
    completedPrefixLength: 0,
    message: expect.stringMatching(/Review 2.*contentOffset=7.*Review 3.*contentOffset=0/),
  });
  expect(JSON.stringify(refused)).not.toContain("source:");
  f.db.exec("UPDATE documents SET content_hash='v2' WHERE id='two'");
  const changed = await f.invoke();
  expect(changed).toMatchObject({ code: "review_group_ineligible" });
  expect(JSON.stringify(changed)).not.toContain("contentOffset=7");
  expect(f.accepted).toEqual([]);
});

it("allows real progress on a long member but still stops retries at the same gap", async () => {
  const f = setup();
  f.items[1]!.source.contentTruncated = true;
  await f.frontier();
  for (const offset of [0, 4, 8, 12]) {
    expect(await f.invoke()).toMatchObject({
      code: "review_group_ineligible",
      message: expect.stringContaining(`contentOffset=${offset}`),
    });
    await f.page(offset, offset + 4);
  }
  for (let i = 0; i < 3; i++) {
    await f.page(0, 4);
    expect(await f.invoke()).toMatchObject({
      code: "review_group_ineligible",
      message: expect.stringContaining("contentOffset=16"),
    });
  }
  expect(await f.invoke()).toMatchObject({ code: "tool_iteration_cap" });
  expect(f.accepted).toEqual([]);
  await f.page(16, f.items[1]!.source.content.length);
  expect(await f.invoke()).toMatchObject({ kind: "structured" });
  expect(f.accepted).toHaveLength(3);
});

it.each(["revision", "privacy"] as const)(
  "starts the blocked member's progress at zero after a new %s without resetting on identical offers",
  async (change) => {
    const f = setup();
    f.db
      .exec(`CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL);
      INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)`);
    const primary = f.items[1]!;
    primary.source.contentTruncated = true;
    const request = {
      ...batch,
      id: primary.id,
      inputFingerprint: primary.inputFingerprint,
      additionalReviews: [{ id: batch.id, review: "wait" }],
    };
    await f.frontier();
    await f.page(0, 18);
    expect(await f.invoke(request)).toMatchObject({
      message: expect.stringContaining("contentOffset=18"),
    });
    if (change === "privacy") {
      f.db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
    } else {
      f.db.exec("UPDATE documents SET content_hash='v2' WHERE id='two'");
      primary.source.contentHash = "v2";
      primary.inputFingerprint = request.inputFingerprint = "stamp-replacement";
    }
    for (const offset of [0, 4, 8, 8, 8]) {
      await f.frontier();
      if (offset) await f.page(0, offset);
      expect(await f.invoke(request)).toMatchObject({
        code: "review_group_ineligible",
        message: expect.stringContaining(`contentOffset=${offset}`),
      });
    }
    await f.frontier();
    expect(await f.invoke(request)).toMatchObject({ code: "tool_iteration_cap" });
    expect(f.accepted).toEqual([]);
  },
);

it("uses a separate stamp, explicit verdict and ordinary guard for each group member", async () => {
  const f = setup();
  expect(f.schema.safeParse(batch).success).toBe(true);
  expect(await f.invoke()).toMatchObject({ code: "review_group_ineligible" });
  await f.frontier();
  expect(await f.invoke({ ...batch, review: "use" })).toMatchObject({
    code: "review_group_ineligible",
  });
  expect(f.accepted).toEqual([]);
  expect(await f.invoke()).toMatchObject({
    resultType: action,
    data: {
      reviews: [
        { id: "source:one", settled: true, recordedAction: false },
        { id: "source:two", settled: true, recordedAction: false },
        { id: "source:three", settled: true, recordedAction: false },
      ],
    },
  });
  expect(await f.invoke()).toMatchObject({ code: "review_group_ineligible" });
  expect(f.accepted).toEqual([
    { id: "source:one", inputFingerprint: "stamp-one", phases: batch.phases, review: "unchanged" },
    { id: "source:two", inputFingerprint: "stamp-two", phases: batch.phases, review: "wait" },
    {
      id: "source:three",
      inputFingerprint: "stamp-three",
      phases: batch.phases,
      review: "unrelated",
    },
  ]);
});

it("scopes a supplied stamp and review targets to the first source, sharing only phases", async () => {
  const f = setup();
  await f.frontier();
  const proposal = {
    ...batch,
    review: "use",
    inputFingerprint: "stamp-one",
    targets: ["loop_fixture"],
  };
  expect(f.schema.safeParse(proposal).success).toBe(true);
  expect(await f.invoke({ ...proposal, inputFingerprint: "stamp-two" })).toMatchObject({
    code: "review_group_stopped",
    completedPrefixLength: 0,
  });
  expect(
    await f.invoke({ ...proposal, additionalReviews: [{ id: "source:two", review: "use" }] }),
  ).toMatchObject({
    code: "review_group_ineligible",
  });
  expect(f.accepted).toEqual([]);
  expect(await f.invoke(proposal)).toMatchObject({
    data: {
      reviews: [
        { id: batch.id, targetsRequested: 1, recordedAction: false },
        { id: "source:two", targetsRequested: 0, recordedAction: false },
        { id: "source:three", targetsRequested: 0, recordedAction: false },
      ],
    },
  });
  expect(f.accepted).toEqual([
    {
      id: batch.id,
      review: "use",
      inputFingerprint: "stamp-one",
      phases: batch.phases,
      targets: ["loop_fixture"],
    },
    { id: "source:two", review: "wait", inputFingerprint: "stamp-two", phases: batch.phases },
    {
      id: "source:three",
      review: "unrelated",
      inputFingerprint: "stamp-three",
      phases: batch.phases,
    },
  ]);
});

it("accepts empty additionalReviews as one ordinary decision with every check intact", async () => {
  const f = setup();
  const solo = { id: batch.id, review: "use", phases: batch.phases, additionalReviews: [] };
  expect(f.schema.safeParse(solo).success).toBe(true);
  await f.frontier();
  expect(await f.invoke(solo)).toMatchObject({ code: "source_use_required" });
  expect(await f.invoke({ ...solo, targets: ["wiki_fixture"] })).toMatchObject({
    data: { id: batch.id, targetsRequested: 1 },
  });
  expect(f.accepted).toEqual([
    {
      id: batch.id,
      review: "use",
      phases: batch.phases,
      inputFingerprint: "stamp-one",
      targets: ["wiki_fixture"],
    },
  ]);
});

it("tells the caller how to split an oversized group before invoking the tool", () => {
  const { schema } = setup();
  const additionalReviews = ["two", "three", "four", "five"].map((id) => ({
    id: "source:" + id,
    review: "wait",
  }));
  const result = schema.safeParse({ ...batch, additionalReviews });
  expect(result.success).toBe(false);
  if (!result.success)
    expect(result.error.issues[0]!.message).toContain("the first source and up to three more");
  expect(
    schema.safeParse({ ...batch, additionalReviews: additionalReviews.slice(0, 3) }).success,
  ).toBe(true);
});

it("stops a repeated malformed group while allowing a corrected decision", async () => {
  const f = setup();
  await f.frontier();
  const invalid = { ...batch, phases: undefined };
  for (let i = 0; i < 3; i++)
    expect(await f.invoke(invalid)).toMatchObject({
      code: "invalid_args",
      completedPrefixLength: 0,
    });
  expect(await f.invoke(invalid)).toMatchObject({ code: "tool_iteration_cap" });
  expect(f.accepted).toEqual([]);
  expect(await f.invoke()).toMatchObject({ kind: "structured" });
});

it("allows an exact explicit first stamp after re-offer without relaxing any sibling", async () => {
  const f = setup();
  await f.frontier();
  f.items[0]!.inputFingerprint = "new-first";
  await f.frontier();
  expect(await f.invoke()).toMatchObject({ code: "review_group_ineligible" });
  expect(await f.invoke({ ...batch, inputFingerprint: "stamp-one" })).toMatchObject({
    kind: "error",
  });
  expect(f.accepted).toEqual([]);
  expect(await f.invoke({ ...batch, inputFingerprint: "new-first" })).toMatchObject({
    kind: "structured",
  });
  expect(f.accepted).toMatchObject([
    { inputFingerprint: "new-first" },
    { inputFingerprint: "stamp-two" },
    { inputFingerprint: "stamp-three" },
  ]);
});

it("keeps the joint decision open without attributing work to the group", async () => {
  const f = setup();
  f.settings.joint = true;
  await f.frontier();
  expect(await f.invoke({ ...batch, review: "use" })).toMatchObject({
    data: {
      reviews: Array.from({ length: 3 }, () => ({
        recordedAction: false,
        jointDecisionPending: true,
      })),
    },
  });
});

it("rejects ambiguous, duplicate, partially read and undeclared decisions before the first write", async () => {
  const f = setup();
  f.items[1]!.source.contentTruncated = true;
  await f.frontier();
  expect(await f.invoke()).toMatchObject({ code: "review_group_ineligible" });
  f.items[1]!.source.contentTruncated = false;
  await f.frontier();
  for (const invalid of [
    { ...batch, review: undefined },
    { ...batch, targets: [""] },
    { ...batch, inputFingerprint: "" },
    { ...batch, phases: undefined },
    { ...batch, targets: Array.from({ length: 33 }, () => "target") },
    { ...batch, additionalReviews: [{ id: batch.id, review: "wait" }] },
    { ...batch, additionalReviews: [{ ...batch.additionalReviews[0], targets: ["other"] }] },
    {
      ...batch,
      additionalReviews: [
        ...batch.additionalReviews,
        { id: "source:four", review: "wait" },
        { id: "source:five", review: "wait" },
      ],
    },
  ])
    expect(await f.invoke(invalid)).toMatchObject({ code: "invalid_args" });
  f.items[1]!.inputFingerprint = "second-stamp";
  await f.frontier();
  expect(await f.invoke()).toMatchObject({ code: "review_group_ineligible" });
  expect(f.accepted).toEqual([]);
});

it("accepts transport-shaped empty targets and resumes only unconfirmed members", async () => {
  const f = setup();
  await f.frontier();
  f.settings.after = () => {
    f.settings.reject = "revision_conflict";
  };
  const stopped = await f.invoke({ ...batch, targets: [] });
  expect(stopped).toMatchObject({ code: "review_group_stopped", completedPrefixLength: 1 });
  expect(f.accepted).toHaveLength(1);
  delete f.settings.after;
  delete f.settings.reject;
  f.items.shift();
  await f.frontier();
  const [first, second] = batch.additionalReviews;
  expect(
    await f.invoke({ ...first, phases: batch.phases, additionalReviews: [second] }),
  ).toMatchObject({ kind: "structured" });
  expect(f.accepted).toEqual(
    ["one", "two", "three"].map((id) => expect.objectContaining({ id: "source:" + id })),
  );
});

it.each([
  "replace",
  "erase",
  "abort",
  "maintenance_handoff",
  "tool_iteration_cap",
  "revision_conflict",
])("stops on %s between independent reviews and never replays committed work", async (reason) => {
  const f = setup();
  f.db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  await f.frontier();
  f.settings.after = () => {
    if (reason === "replace") f.db.exec("UPDATE documents SET content_hash='v2' WHERE id='two'");
    else if (reason === "erase")
      f.db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
    else if (reason === "abort") f.controller.abort();
    else f.settings.reject = reason;
  };
  expect(await f.invoke()).toMatchObject({
    kind: "error",
    code:
      reason === "maintenance_handoff" || reason === "tool_iteration_cap"
        ? reason
        : "review_group_stopped",
    completedPrefixLength: reason === "erase" ? 0 : 1,
    // Erasure during the first await voids the confirmation itself.
    message: expect.stringContaining(
      reason === "erase" ? "Stopped at review 1" : "Stopped at review 2",
    ),
  });
  expect(await f.invoke()).toMatchObject({ kind: "error" });
  expect(f.accepted).toHaveLength(1);
});
