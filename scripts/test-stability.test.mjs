// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { countRules, regressions, scanSource } from "./test-stability.mjs";

const rulesFound = (source) => scanSource(source).map((finding) => finding.rule);

describe("test-stability rules", () => {
  it("flags an upper bound on elapsed wall-clock time", () => {
    expect(rulesFound("expect(Date.now() - started).toBeLessThan(2_000);")).toEqual([
      "elapsed-upper-bound",
    ]);
    expect(rulesFound("expect(elapsedMs).toBeLessThanOrEqual(500);")).toEqual([
      "elapsed-upper-bound",
    ]);
    expect(rulesFound("expect(performance.now() - t0, label).toBeLessThan(50);")).toEqual([
      "elapsed-upper-bound",
    ]);
  });

  it("leaves other numeric bounds alone", () => {
    expect(rulesFound("expect(items.length).toBeLessThan(10);")).toEqual([]);
    expect(rulesFound("expect(week.fromMs).toBeLessThan(now);")).toEqual([]);
    expect(rulesFound("expect(elapsedMs).toBeGreaterThanOrEqual(100);")).toEqual([]);
  });

  it("flags a fixed sleep and leaves a turn of the event loop alone", () => {
    expect(rulesFound("await new Promise((resolve) => setTimeout(resolve, 250));")).toEqual([
      "fixed-sleep",
    ]);
    expect(rulesFound("await new Promise<void>((r) => setTimeout(r, 1_300));")).toEqual([
      "fixed-sleep",
    ]);
    expect(rulesFound("await delay(150);")).toEqual(["fixed-sleep"]);
    expect(rulesFound("await new Promise((resolve) => setTimeout(resolve, 0));")).toEqual([]);
    expect(rulesFound("await delay(pollIntervalMs);")).toEqual([]);
  });

  it("flags creating a fixed path under /tmp, not naming one", () => {
    expect(rulesFound('mkdirSync("/tmp/omnesis-fixture", { recursive: true });')).toEqual([
      "shared-temp-path",
    ]);
    expect(rulesFound('const db = createDatabase("/tmp/fixture.db");')).toEqual([
      "shared-temp-path",
    ]);
    expect(
      rulesFound("const db = createDatabase(`/tmp/omnesis-test-${randomUUID()}.db`);"),
    ).toEqual([]);
    expect(rulesFound('expect(seenConfigDir).toBe("/tmp/fictional-config");')).toEqual([]);
  });

  it("flags listening on a fixed port", () => {
    expect(rulesFound('server.listen(17650, "127.0.0.1");')).toEqual(["fixed-listen-port"]);
    expect(rulesFound('server.listen(0, "127.0.0.1");')).toEqual([]);
    expect(rulesFound("server.listen(port);")).toEqual([]);
  });

  it("honours an opt-out with a reason on the line or the line above", () => {
    expect(
      rulesFound("await delay(150); // stability-ok: the debounce under test is 100 ms"),
    ).toEqual([]);
    expect(rulesFound("// stability-ok: measures the timer itself\nawait delay(150);")).toEqual([]);
    expect(rulesFound("await delay(150); // stability-ok:")).toEqual(["fixed-sleep"]);
  });

  it("ignores commented-out code", () => {
    expect(rulesFound("// await delay(150);")).toEqual([]);
  });
});

describe("test-stability comparison with the base branch", () => {
  const now = countRules(scanSource("await delay(150);\nawait delay(200);\nserver.listen(17650);"));

  it("fails a file that holds more of a rule than its base version, and a new file with any", () => {
    expect(
      regressions([
        { file: "a.test.ts", now, before: { "fixed-sleep": 1, "fixed-listen-port": 1 } },
        { file: "new.test.ts", now: { "fixed-listen-port": 1 }, before: {} },
      ]),
    ).toEqual([
      { file: "a.test.ts", rule: "fixed-sleep", count: 2, allowed: 1 },
      { file: "new.test.ts", rule: "fixed-listen-port", count: 1, allowed: 0 },
    ]);
  });

  it("passes a file that holds as many or fewer", () => {
    expect(
      regressions([
        { file: "a.test.ts", now, before: { "fixed-sleep": 5, "fixed-listen-port": 1 } },
      ]),
    ).toEqual([]);
  });
});
