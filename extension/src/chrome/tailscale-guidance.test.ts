// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { isLikelyTailscaleAddress } from "./tailscale-guidance.js";

test.each([
  "https://gateway.tail-example.ts.net:7600",
  "https://GATEWAY.TAIL-EXAMPLE.TS.NET/",
  "https://gateway.tail-example.ts.net./",
])("recognizes a likely Tailscale address without probing the computer: %s", (value) => {
  expect(isLikelyTailscaleAddress(value)).toBe(true);
});

test.each([
  "https://gateway.example.test",
  "https://gateway.ts.net.example.test",
  "https://notts.net",
  "https://ts.net",
  "http://gateway.tail-example.ts.net",
  "invalid",
])("does not mistake an unrelated or invalid URL for Tailscale: %s", (value) => {
  expect(isLikelyTailscaleAddress(value)).toBe(false);
});
