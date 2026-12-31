// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";

import { IntegrationHttpError } from "./http.js";
import { FRONTIER_INTERVAL_MS, SourceFrontierReporter } from "./source-frontier.js";

const START = 1_800_000_000_000;
const iso = (at: number) => new Date(at).toISOString();
const signal = new AbortController().signal;

function setup(offers = true) {
  const clock = { now: START };
  const offered = vi.fn(async () => offers);
  const send = vi.fn(async (_report: Record<string, unknown>) => {});
  const reporter = new SourceFrontierReporter({ offered, send }, () => clock.now);
  const round = (extra: object = {}) =>
    reporter.report({ startedAt: clock.now - 100, uploaded: 0, ...extra }, signal);
  return { clock, offered, send, round };
}

describe("SourceFrontierReporter", () => {
  test("reports a round that found nothing new, then hourly while nothing changes", async () => {
    const { clock, offered, send, round } = setup();
    await round();
    expect(send.mock.calls[0][0]).toEqual({
      readStartedAt: iso(START - 100),
      sentAt: iso(START),
      normalDelayMs: 86_400_000,
    });
    clock.now += FRONTIER_INTERVAL_MS - 1;
    await round();
    expect(send).toHaveBeenCalledTimes(1);
    clock.now += 1;
    await round();
    expect(send).toHaveBeenCalledTimes(2);
    expect(offered).toHaveBeenCalledTimes(1);
  });

  test("reports a delivery, a backlog appearing and a backlog clearing at once", async () => {
    const { send, round } = setup();
    await round();
    await round({ uploaded: 3 });
    expect(send).toHaveBeenCalledTimes(2);
    const queued = { count: 2, oldestAt: START - 5_000 };
    await round({ queued });
    await round({ queued });
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][0]).toMatchObject({
      queued: { count: 2, oldestAt: iso(START - 5_000) },
    });
    await round();
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls[3][0]).not.toHaveProperty("queued");
  });

  test("names what could not be read", async () => {
    const { send, round } = setup();
    await round({ gaps: ["1 conversation could not be read"] });
    expect(send.mock.calls[0][0]).toMatchObject({ gaps: ["1 conversation could not be read"] });
  });

  test("leaves a gateway that takes no reports alone, and asks it again hourly", async () => {
    const { clock, offered, send, round } = setup(false);
    await round();
    await round({ uploaded: 1 });
    expect(offered).toHaveBeenCalledTimes(1);
    clock.now += FRONTIER_INTERVAL_MS;
    await round();
    expect(offered).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
  });

  test.each([
    [404, "a gateway without the route"],
    [403, "a gateway that keeps the source under another device"],
  ])("a refusal with %i, from %s, is asked again an hour later", async (status) => {
    const { round, send, clock } = setup();
    send.mockRejectedValue(new IntegrationHttpError(status, "refused"));
    await round({ uploaded: 1 });
    await round({ uploaded: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    clock.now += FRONTIER_INTERVAL_MS;
    await round({ uploaded: 1 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("swallows every other failure", async () => {
    const down = setup();
    down.offered.mockRejectedValue(new Error("fictional gateway outage"));
    await expect(down.round()).resolves.toBeUndefined();
    await down.round();
    expect(down.offered).toHaveBeenCalledTimes(1);
    expect(down.send).not.toHaveBeenCalled();
  });
});
