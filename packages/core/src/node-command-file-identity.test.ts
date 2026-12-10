// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { nativeFileIdentityNumber } from "./node-command.js";

describe("nativeFileIdentityNumber", () => {
  it("prints the unsigned value the native app writes for a high pipe inode", () => {
    // Node reported this inode as -4489568632780803573; Swift's st_ino prints it unsigned.
    expect(nativeFileIdentityNumber(-4489568632780803573n)).toBe("13957175440928748043");
  });

  it("leaves ordinary values unchanged", () => {
    expect(nativeFileIdentityNumber(0n)).toBe("0");
    expect(nativeFileIdentityNumber(8666912723449229525n)).toBe("8666912723449229525");
  });

  it("matches a sign-extended negative device number", () => {
    // Swift writes UInt64(bitPattern: Int64(st_dev)) for a negative 32-bit dev_t.
    expect(nativeFileIdentityNumber(-1n)).toBe("18446744073709551615");
  });
});
