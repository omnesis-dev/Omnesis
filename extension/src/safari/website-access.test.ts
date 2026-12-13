// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { createWebsiteAccessReporter } from "./website-access.js";
import type { NativeMessage } from "./native-bridge.js";

const ORIGINS = ["https://*/*"];

function harness(options: { allowed: boolean[]; reply?: unknown }) {
  const answers = [...options.allowed];
  const contains = vi.fn((origins: string[]) => {
    expect(origins).toEqual(ORIGINS);
    return Promise.resolve(answers.length > 1 ? answers.shift()! : answers[0]!);
  });
  const sent: NativeMessage[] = [];
  const send = vi.fn((message: NativeMessage) => {
    sent.push(message);
    return Promise.resolve("reply" in options ? options.reply : { ok: true });
  });
  return {
    reporter: createWebsiteAccessReporter({ contains, send, origins: ORIGINS }),
    sent,
    contains,
  };
}

describe("website access reports", () => {
  it("sends Safari's answer once, and again only when it changes", async () => {
    const { reporter, sent } = harness({ allowed: [false, false, true, true, false] });
    for (let wake = 0; wake < 5; wake += 1) await reporter.report();
    expect(sent).toEqual([
      { type: "access", websites: false },
      { type: "access", websites: true },
      { type: "access", websites: false },
    ]);
  });

  it("sends again on the next wake when the host did not accept the report", async () => {
    const { reporter, sent } = harness({
      allowed: [true],
      reply: { ok: false, reason: "refused" },
    });
    await reporter.report();
    await reporter.report();
    expect(sent).toHaveLength(2);
  });

  it("shares one read between events that arrive together", async () => {
    const { reporter, sent, contains } = harness({ allowed: [true] });
    await Promise.all([reporter.report(), reporter.report(), reporter.report()]);
    expect(contains).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([{ type: "access", websites: true }]);
  });

  it("says nothing when Safari cannot answer, and never throws", async () => {
    const send = vi.fn(() => Promise.resolve({ ok: true }));
    const reporter = createWebsiteAccessReporter({
      contains: () => Promise.reject(new Error("unsupported")),
      send,
      origins: ORIGINS,
    });
    await expect(reporter.report()).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();

    const failing = createWebsiteAccessReporter({
      contains: () => Promise.resolve(true),
      send: () => Promise.reject(new Error("no host")),
      origins: ORIGINS,
    });
    await expect(failing.report()).resolves.toBeUndefined();
  });

  it("gives up on a host that never answers", async () => {
    vi.useFakeTimers();
    try {
      const reporter = createWebsiteAccessReporter({
        contains: () => Promise.resolve(true),
        send: () => new Promise(() => undefined),
        origins: ORIGINS,
        timeoutMs: 50,
      });
      const done = reporter.report();
      await vi.advanceTimersByTimeAsync(60);
      await expect(done).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
