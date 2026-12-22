// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import {
  directProcessLauncher,
  setProcessLauncher,
  type ProcessResult,
} from "../process-launcher/index.js";
import { macosSdkVersion } from "./swift-helper.js";

const result = (exitCode: number, stdout = ""): ProcessResult => ({
  exitCode,
  signal: null,
  stdout: Buffer.from(stdout),
  stderr: "",
});

afterEach(() => setProcessLauncher(directProcessLauncher));

test("never runs a developer tool on a Mac that has none, which would open a dialog", async () => {
  const run = vi.fn(async () => result(2));
  setProcessLauncher({ run });
  expect(await macosSdkVersion()).toBeNull();
  expect(run.mock.calls.map((call: unknown[]) => call[0])).toEqual(["/usr/bin/xcode-select"]);
});

test("reads the major SDK version", async () => {
  setProcessLauncher({
    run: async (command) => result(0, command.endsWith("xcrun") ? "26.2\n" : ""),
  });
  expect(await macosSdkVersion()).toBe(26);
});
