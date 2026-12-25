// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { readWindowsCredentialSync, runWindowsCredential } from "./windows-credential.js";

it.runIf(process.platform === "win32")(
  "stores, refuses to replace, reads both ways and deletes one entry",
  async () => {
    const target = `omnesis-test-${randomUUID()}/entry`;
    const write = (value: string, replace: boolean) =>
      runWindowsCredential({ action: "credential-write", target, user: "entry", value, replace });
    expect(readWindowsCredentialSync(target)).toBeNull();
    try {
      await write("first-\u00e9", false);
      expect(readWindowsCredentialSync(target)?.toString("utf8")).toBe("first-\u00e9");
      await expect(write("second", false)).rejects.toMatchObject({ code: "EEXIST" });
      await write("third", true);
      const read = await runWindowsCredential({ action: "credential-read", target });
      expect(read?.toString("utf8")).toBe("third");
      const probe = await runWindowsCredential({ action: "credential-probe", target });
      expect(probe).toHaveLength(0);
    } finally {
      await runWindowsCredential({ action: "credential-delete", target });
    }
    expect(await runWindowsCredential({ action: "credential-probe", target })).toBeNull();
    expect(await runWindowsCredential({ action: "credential-delete", target })).toBeNull();
  },
);
