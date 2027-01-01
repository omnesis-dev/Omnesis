// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { isPublicAddress, publicFetch } from "./public-fetch.js";

describe("isPublicAddress", () => {
  test.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "64:ff9b::a00:1",
    "fe80::1",
    "fd00::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "not-an-address",
  ])("%s is not", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  test.each(["8.8.8.8", "172.32.0.1", "2606:4700:4700::1111"])("%s is", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe("publicFetch", () => {
  const init = { headers: {}, signal: AbortSignal.timeout(5_000) };

  test.each([
    "https://127.0.0.1/a.png",
    "https://[::1]/a.png",
    "https://[::ffff:10.0.0.1]/a.png",
    // WHATWG URLs write these as 127.0.0.1.
    "https://2130706433/a.png",
    "https://0x7f.1/a.png",
    // A name, refused once it is resolved.
    "https://localhost/a.png",
  ])("opens no connection to %s", async (address) => {
    await expect(publicFetch(new URL(address), init)).rejects.toThrow(
      "is not on the public internet",
    );
  });
});
