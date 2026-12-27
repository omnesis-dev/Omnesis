// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { addressState } from "./address.js";

const status = {
  enabled: true,
  account: { linked: true },
  certificate: { state: "valid" },
  publicMcp: { ready: false, lastError: "timeout" },
};
const failed = { ...status, certificate: { state: "failed" } };
const LOCAL = "http://127.0.0.1:7600";

describe("where to look when the address can’t be used", () => {
  it("is Setup, on the computer that keeps the library", () => {
    for (const relay of [status, failed]) {
      expect(addressState(relay, LOCAL, "this computer")).toMatchObject({
        state: "missing",
        message: expect.stringMatching(/Review remote access in Setup\.$/) as string,
      });
    }
  });

  it("names that computer on every other one", () => {
    for (const relay of [status, failed]) {
      expect(addressState(relay, LOCAL, "this computer", "Studio")).toMatchObject({
        message: expect.stringMatching(/Review remote access in Setup on Studio\.$/) as string,
      });
    }
  });
});
