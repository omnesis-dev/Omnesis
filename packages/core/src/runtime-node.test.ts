// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { assertNodeRuntimeSupported } from "./runtime-node.js";

describe("application Node runtime qualification", () => {
  it.each([
    "20.0.0",
    "22.23.4",
    "24.0.0",
    "24.21.0",
    "24.22.0",
    "25.0.0",
    "26.12.0",
    "24.22.1-rc.1",
    "invalid",
  ])("refuses Node %s", (version) => {
    expect(() => assertNodeRuntimeSupported(version)).toThrow("requires Node");
  });
  it.each(["24.22.1", "24.23.0", "26.12.1", "26.13.0", "27.0.0"])("accepts Node %s", (version) => {
    expect(() => assertNodeRuntimeSupported(version)).not.toThrow();
  });
});
