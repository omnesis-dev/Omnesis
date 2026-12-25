// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { privateFileResultBytes } from "./windows-private-file-operation.js";
import type { WindowsJobResult } from "./windows-owned-process.js";

const timedOut = (extra: Partial<WindowsJobResult> = {}): WindowsJobResult => ({
  exitCode: null,
  signal: null,
  stdout: Buffer.alloc(0),
  stderr: "",
  failure: "timeout",
  ...extra,
});

describe("private file helper failures", () => {
  it("says the helper exited when only its output kept the run open", () => {
    expect(() => privateFileResultBytes(timedOut({ helperExitedAfterMs: 140 }))).toThrow(
      "trusted Windows owner and ACL (helper timed out: it exited after 140ms but its output stayed open)",
    );
  });

  it("says the helper was still running when it timed out", () => {
    expect(() => privateFileResultBytes(timedOut())).toThrow(
      "(helper timed out while still running)",
    );
  });

  it("keeps the native stage when the helper names one", () => {
    expect(() =>
      privateFileResultBytes({
        ...timedOut(),
        failure: undefined,
        exitCode: 1,
        stderr: "EPRIVATE:rename:5",
      }),
    ).toThrow("(rename; native error 5)");
  });
});
