// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A model server that misbehaves while a real gateway has it describe
 * pictures: it is down, over its limit, drops connections, or answers with
 * something that is not a description. No picture is taken for one there is
 * nothing to say about, one bad picture holds back no other, the owner is told
 * what is wrong, and what is sent stays bounded, also by a gateway that is
 * killed again and again.
 */

import Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import {
  PictureLibrary,
  WAIT,
  answer,
  chatReply,
  dropConnection,
  sceneName,
  sentence,
  startScriptedVision,
  type Answer,
  type ScriptedVision,
} from "./scripted-vision.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 90_000 });

let harness: MultiCollectorHarness;
let vision: ScriptedVision;
let library: PictureLibrary;
/** The number of the last picture sent; each test sends its own. */
let last = 0;

const describedAs = (n: number): string | null | undefined => {
  const db = new Database(harness.getDbPath(), { readonly: true });
  try {
    return db
      .prepare<[string], string>(
        `SELECT c.text FROM document_captions c JOIN documents d ON d.id = c.document_id
          WHERE d.title = ?`,
      )
      .pluck()
      .get(sceneName(n));
  } finally {
    db.close();
  }
};
const reachesText = (n: number, text: string) =>
  vi.waitFor(() => expect(describedAs(n)).toBe(text), WAIT);
/** Sends `count` pictures and answers their numbers, the newest last. */
async function send(count: number): Promise<number[]> {
  const sent: number[] = [];
  for (let i = 0; i < count; i++) {
    await library.add(++last);
    sent.push(last);
  }
  return sent;
}
/** Sends pictures while nothing describes them, so that they are asked about together. */
async function sendTogether(count: number): Promise<number[]> {
  await library.assign(null);
  const sent = await send(count);
  await library.assign("vision/sees");
  return sent;
}
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  vision = await startScriptedVision();
  harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
  await harness.start();
  library = new PictureLibrary(harness);
  await library.pair();
  await library.owner("PATCH", "/admin/config", {
    inference: { backends: { vision: { type: "http", url: vision.url } } },
  });
  await library.assign("vision/sees");
}, gatewayBootBudgetMs() + 60_000);

afterAll(async () => {
  await harness?.destroy();
  await vision?.close();
}, 30_000);

beforeEach(() => {
  vision.asked.length = 0;
  vision.checks = 0;
  vision.script = undefined;
  vision.outage = undefined;
  vision.release();
});

describe("a vision server that misbehaves", () => {
  test.each<[string, Answer, RegExp]>([
    ["answers every request with an error", answer(500), /not answering/],
    ["is starting", answer(503, "loading"), /not answering/],
    ["drops every connection", dropConnection, /not answering/],
    ["sends pages of a proxy", answer(200, "<html>hello</html>"), /cannot read/],
  ])(
    "%s: the owner is told, and it goes on once the server does",
    async (_name, outage, reason) => {
      const [first] = await send(1);
      await library.reaches({ state: "ready", waiting: 0 });
      const before = await library.details();
      vision.outage = outage;
      const sent = await send(2);
      await library.reaches({ state: "unavailable", waiting: 2, nothing: before.nothing });
      expect((await library.details()).reason).toMatch(reason);
      // Pictures that arrive meanwhile are counted and wait like the others.
      const asked = vision.asked.length;
      sent.push(...(await send(3)));
      await library.reaches({ waiting: 5 });
      await settle(300);
      expect(vision.asked).toHaveLength(asked);

      vision.outage = undefined;
      for (const n of [first!, ...sent]) await reachesText(n, sentence(sceneName(n)));
      await library.reaches({
        state: "ready",
        waiting: 0,
        nothing: before.nothing,
        failed: before.failed,
      });
    },
  );

  test("over its limit, it is left alone for as long as it asks", async () => {
    vision.outage = answer(429, undefined, { "Retry-After": "600" });
    const sent = await send(2);
    await vi.waitFor(() => expect(vision.asked.length).toBeGreaterThan(0), WAIT);
    await settle(300);
    const asked = vision.asked.length;
    expect(asked).toBeLessThanOrEqual(2);
    // Longer than the pause a server that names none is given at first.
    await settle(7_000);
    expect(vision.asked).toHaveLength(asked);
    expect(vision.checks).toBe(0);

    // The owner need not wait: any change of the settings asks again.
    vision.outage = undefined;
    await library.assign("vision/sees-too");
    for (const n of sent) await reachesText(n, sentence(sceneName(n)));
    await library.assign("vision/sees");
  });

  test("one picture it cannot take holds back no other, and nothing is made of a bad reply", async () => {
    const before = await library.details();
    // The newest go first, so the bad ones are met before every good one.
    vision.hold();
    const [good1, good2, ...bad] = await send(9);
    const replies: Answer[] = [
      dropConnection,
      answer(502, "bad gateway"),
      answer(200, "{ not json"),
      answer(200, { unexpected: true }),
      answer(200, { error: { code: 503, message: "upstream" } }),
      answer(200, chatReply([{ text: "a list" }])),
      // Far more than is ever read of a reply.
      answer(200, chatReply("word ".repeat(4_000_000))),
    ];
    vision.script = (scene) => replies[bad.findIndex((n) => sceneName(n) === scene)];
    vision.release();
    for (const n of [good1!, good2!]) await reachesText(n, sentence(sceneName(n)));
    await library.reaches({
      state: "describing",
      waiting: bad.length,
      nothing: before.nothing,
      described: before.described + 2,
    });
    for (const n of bad) expect(describedAs(n)).toBeUndefined();
    // Each is set aside for a while, not asked about at once again.
    await settle(300);
    expect(bad.map((n) => vision.timesAsked(sceneName(n)))).toEqual(bad.map(() => 1));

    vision.script = undefined;
    await library.assign("vision/sees-too");
    for (const n of bad) await reachesText(n, sentence(sceneName(n)));
    await library.reaches({ state: "ready", waiting: 0 });
    await library.assign("vision/sees");
  });

  test("a long reply is cut, and an empty one is an answer", async () => {
    const { nothing } = await library.details();
    vision.hold();
    const [long, empty] = await send(2);
    vision.script = (scene) =>
      scene === sceneName(long!)
        ? answer(200, chatReply("A long tale of a boat. ".repeat(20_000)))
        : scene === sceneName(empty!)
          ? answer(200, chatReply(""))
          : undefined;
    vision.release();
    await library.reaches({ state: "ready", waiting: 0, nothing: nothing + 1 });
    expect(describedAs(long!)!.length).toBeLessThanOrEqual(1_200);
    expect(describedAs(empty!)).toBeUndefined();
    await settle(300);
    expect(vision.timesAsked(sceneName(empty!))).toBe(1);
  });

  test("while it does not answer at all, the gateway works on and stops at once", async () => {
    vision.hold();
    const sent = await sendTogether(2);
    await vi.waitFor(() => expect(vision.waiting()).toHaveLength(2), WAIT);
    const [later] = await send(1);
    await library.reaches({ state: "describing", waiting: 3 });
    const search = await library.owner<{ results: unknown[] }>("POST", "/search", {
      text: sceneName(later!),
    });
    expect(search.results.length).toBeGreaterThan(0);
    // A clean stop gives the calls up, and they do not count against the pictures.
    await harness.restartGateway({ whileStopped: async () => vision.release() });
    for (const n of [...sent, later!]) await reachesText(n, sentence(sceneName(n)));
  });

  test("a gateway killed again and again stops paying for the same pictures", async () => {
    vision.hold();
    const sent = await sendTogether(2);
    await vi.waitFor(() => expect(vision.waiting()).toHaveLength(2), WAIT);
    // It has seen the model read pictures, and does not pay to see it again.
    vision.checks = 0;
    for (let kill = 1; kill <= 3; kill++) {
      await vi.waitFor(() => expect(vision.waiting()).toHaveLength(2), WAIT);
      await harness.restartGateway({ signal: "SIGKILL" });
    }
    await library.reaches({ state: "ready", waiting: 0, failed: 2 });
    expect(sent.map((n) => vision.timesAsked(sceneName(n)))).toEqual([3, 3]);
    expect(vision.checks).toBe(0);

    vision.release();
    await library.owner("POST", "/admin/image-captions/redescribe?only=failed");
    for (const n of sent) await reachesText(n, sentence(sceneName(n)));
    await library.reaches({ state: "ready", failed: 0, waiting: 0 });
  });
});
