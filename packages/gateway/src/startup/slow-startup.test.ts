// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { StartupManager } from "./manager.js";
import { reportSlowStartup } from "./slow-startup.js";

describe("reportSlowStartup", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("names the running steps and the work in flight until startup is ready", () => {
    let clock = 1_000_000;
    const startup = new StartupManager({ now: () => clock });
    const lines: string[] = [];
    let inFlight: string[] = [];
    reportSlowStartup({
      startup,
      inFlight: () => inFlight,
      log: { info: (line: string) => lines.push(line) },
      everyMs: 20_000,
      now: () => clock,
    });
    for (const id of ["launcher", "ownership", "tls", "runtime", "configuration"] as const) {
      startup.start(id);
      startup.succeed(id);
    }
    startup.start("analytics");
    clock += 20_000;
    vi.advanceTimersByTime(20_000);
    expect(lines).toEqual(["Startup still running after 20s: analytics for 20s"]);

    startup.succeed("analytics");
    inFlight = ["startup.privacyPolicy"];
    clock += 20_000;
    vi.advanceTimersByTime(20_000);
    expect(lines[1]).toBe(
      "Startup still running after 40s: between steps; waiting on startup.privacyPolicy",
    );

    startup.stop();
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
