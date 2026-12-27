// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signedDigest, useSignedRelease } from "./updates.js";
import type { ReadPublic } from "./public.js";

// Only gpgv's machine-readable output is interpreted here. No fixtures
// contain key material, third-party binaries or an actual signature.
const fingerprint = "AC0CBBE6848D6A873464AF4E57CF65933B5A7581";
const version = "2030.01.01";
const time = Date.parse("2030-01-01T12:00:00Z") / 1000;
const digest = "a".repeat(64);
const sums = digest + "  yt-dlp_linux\n";
const status =
  "[GNUPG:] VALIDSIG " + fingerprint + " 2030-01-01 " + time + " 0 4 0 1 10 00 " + fingerprint;

afterEach(() => {
  vi.restoreAllMocks();
});
describe("independent helper update trust", () => {
  it("selects one exact asset from the signed release", () => {
    vi.spyOn(Date, "now").mockReturnValue(time * 1000);
    expect(signedDigest(status, sums, "yt-dlp_linux", version)).toEqual({
      digest,
      timestamp: time,
    });
  });
  it.each([
    ["unknown signer", status.replace(fingerprint, "0".repeat(40)), sums],
    ["weak digest", status.replace(" 10 ", " 2 "), sums],
    ["ambiguous asset", status, sums + sums],
    ["other architecture", status, sums.replace("linux", "linux_aarch64")],
    ["unverified text", "GOODSIG", sums],
    ["rollback", status.replace(String(time), "1797120954"), sums],
    ["mismatched tag", status.replace(String(time), String(time - 10 * 86400)), sums],
    ["future signature", status.replace(String(time), String(time + 2 * 86400)), sums],
  ])("rejects %s", (_reason, report, manifest) => {
    vi.spyOn(Date, "now").mockReturnValue(time * 1000);
    expect(() => signedDigest(report, manifest, "yt-dlp_linux", version)).toThrow(
      "Untrusted helper",
    );
  });
  it("never installs an update with an unpinned key and does not poll again for the next link", async () => {
    const dir = await mkdtemp(join(tmpdir(), "helper-update-"));
    const install = vi.fn();
    const read = vi.fn<ReadPublic>(async (url, { check }) => {
      check!(url);
      return {
        url,
        type: "application/octet-stream",
        body: Buffer.from(JSON.stringify({ tag_name: version })),
      };
    });
    try {
      const signal = new AbortController().signal;
      expect(await useSignedRelease(dir, "yt-dlp_linux", signal, read, install)).toBeUndefined();
      const calls = read.mock.calls.length;
      expect(await useSignedRelease(dir, "yt-dlp_linux", signal, read, install)).toBeUndefined();
      expect(read).toHaveBeenCalledTimes(calls);
      expect(install).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
