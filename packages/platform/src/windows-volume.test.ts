// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { describeWindowsVolume, windowsVolumeResult } from "./windows-volume.js";

it("accepts only a complete description", () => {
  const volume = { remote: false, accessLists: true, format: "NTFS" };
  expect(windowsVolumeResult(Buffer.from(JSON.stringify(volume)))).toEqual(volume);
  for (const value of [null, {}, { ...volume, remote: "no" }])
    expect(() => windowsVolumeResult(Buffer.from(JSON.stringify(value)))).toThrow("unknown way");
});

it.runIf(process.platform === "win32")("describes the system drive", async () => {
  await expect(describeWindowsVolume(tmpdir())).resolves.toEqual({
    remote: false,
    accessLists: true,
    format: "NTFS",
  });
});
