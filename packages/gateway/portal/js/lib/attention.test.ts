// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import {
  APPROVALS_PATH,
  WAITING_ACCESS_PATH,
  WAITING_DEVICES_PATH,
  attentionText,
  settingsTabAttention,
  waitingDevicesHref,
  waitingKinds,
  waitingSummary,
  // @ts-expect-error — portal modules are plain JS.
} from "./attention.js";

const devices = (cloud: string[] = [], tailscale = 0) => ({
  cloud: cloud.map((requestId) => ({ requestId })),
  tailscale: Array.from({ length: tailscale }, (_, i) => ({ id: `t${i}` })),
  count: cloud.length + tailscale,
});
const attention = ({
  cloud = [] as string[],
  tailscale = 0,
  access = 0,
  answers = 0,
  watches = 0,
  instructionChanges = 0,
  taskConfirmations = 0,
  watchId = null as string | null,
} = {}) => ({
  devices: devices(cloud, tailscale),
  access: { count: access },
  answers: { count: answers },
  watches: { count: watches, instructionChanges, taskConfirmations, watchId },
});

describe("the sentence each mark carries", () => {
  test.each([
    ["devices", 1, "A device is waiting for your approval to pair to this gateway."],
    ["devices", 3, "3 devices are waiting for your approval to pair to this gateway."],
    ["access", 1, "An agent is waiting for your approval to connect."],
    ["access", 2, "2 agents are waiting for your approval to connect."],
    ["answers", 1, "An answer is waiting for your review."],
    ["answers", 140, "140 answers are waiting for your review."],
    ["watches", 1, "A watch is waiting for your approval."],
    ["watches", 5, "5 watch decisions are waiting for your approval."],
  ])("%s × %i", (topic, count, sentence) => {
    expect(attentionText(topic, count)).toBe(sentence);
  });

  test("nothing waiting says nothing", () => {
    expect(attentionText("answers", 0)).toBe("");
  });
});

describe("the kinds of decision that wait", () => {
  test("nothing waiting is no kind and no entry", () => {
    expect(waitingKinds(attention())).toEqual([]);
    expect(waitingSummary([])).toBeNull();
  });

  test("each kind has its own name, number and page", () => {
    const all = attention({
      cloud: ["a"], tailscale: 1, access: 2, answers: 3, watches: 6, instructionChanges: 2, taskConfirmations: 1,
    });
    expect(waitingKinds(all).map(({ label, count, href }: Record<string, unknown>) => [label, count, href])).toEqual([
      ["Devices asking to join", 2, WAITING_DEVICES_PATH],
      ["Apps asking to connect", 2, WAITING_ACCESS_PATH],
      ["Answers to review", 3, "/portal/audit"],
      ["New watches", 3, "/portal/watches"],
      ["Changes to watch instructions", 2, "/portal/watches"],
      ["Claude tasks to confirm", 1, "/portal/watches"],
    ]);
    expect(waitingSummary(waitingKinds(all))).toMatchObject({ count: 13, href: APPROVALS_PATH });
  });

  test("a gateway that sends one total for watches counts them all as new watches", () => {
    const old = { ...attention(), watches: { count: 4 } };
    expect(waitingKinds(old).map((item: Record<string, unknown>) => [item.kind, item.count])).toEqual([["watches", 4]]);
  });
});

describe("one kind waiting is named and opened directly", () => {
  const only = (waiting: Parameters<typeof attention>[0]) => waitingSummary(waitingKinds(attention(waiting)));

  test.each([
    [{ cloud: ["req/1"] }, `${WAITING_DEVICES_PATH}?request=req%2F1`, "A device is waiting for your approval to pair to this gateway."],
    [{ access: 2 }, WAITING_ACCESS_PATH, "2 agents are waiting for your approval to connect."],
    [{ answers: 3 }, "/portal/audit", "3 answers are waiting for your review."],
    [{ watches: 1, watchId: "a/b" }, "/portal/watches/a%2Fb", "A watch is waiting for your approval."],
    [{ watches: 1, instructionChanges: 1, watchId: "a/b" }, "/portal/watches/a%2Fb", "A watch is waiting for your approval."],
    [{ watches: 5 }, "/portal/watches", "5 watch decisions are waiting for your approval."],
  ])("%o", (waiting, href, text) => {
    expect(only(waiting)).toMatchObject({ href, text });
  });

  test("a waiting Claude task opens the page that confirms it", () => {
    expect(only({ watches: 1, taskConfirmations: 1, watchId: "a/b" })?.href).toBe("/portal/watches/a%2Fb/delivery");
  });
});

test("Settings tabs: Devices for devices, Access for agents, nothing else", () => {
  const both = attention({ tailscale: 2, access: 1 });
  expect(settingsTabAttention("devices", both)).toBe("2 devices are waiting for your approval to pair to this gateway.");
  expect(settingsTabAttention("access", both)).toBe("An agent is waiting for your approval to connect.");
  expect(settingsTabAttention("models", both)).toBe("");
  expect(settingsTabAttention("devices", attention())).toBe("");
  expect(settingsTabAttention("devices", null)).toBe("");
});

test("waitingDevicesHref opens one sign-in request, anything else the list", () => {
  expect(waitingDevicesHref(devices(["a"]))).toBe(`${WAITING_DEVICES_PATH}?request=a`);
  expect(waitingDevicesHref(devices([], 1))).toBe(WAITING_DEVICES_PATH);
  expect(waitingDevicesHref(devices(["a"], 1))).toBe(WAITING_DEVICES_PATH);
});
